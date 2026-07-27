import { basename, join, resolve } from "node:path";
import { open, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { spawn } from "node:child_process";
import { createRuntime, type AppRuntime } from "../bootstrap.js";
import { loadConfig, type AppConfig } from "../core/config.js";
import { pathExists, readJson, writeText } from "../core/file-store.js";
import { runRuntimePreflight, type RuntimePreflightResult } from "../doctor.js";
import type {
  RoleConfigurationScope,
  RoleConfigurationSnapshot,
  RoleExecutionSelection
} from "../core/role-configuration.js";
import { listWorkspaceChoices, prepareWorkspace, resolveWorkspacePath } from "../core/workspace.js";
import { loadTaskSessionDetails } from "../core/task-session-details.js";
import {
  MessageContextReferencesSchema,
  TaskIdSchema,
  WorkerStatusSchema,
  type MessageContextReference
} from "../domain/schemas.js";
import type { WorkerLogRef } from "../orchestrator/orchestrator.js";
import {
  inspectSupervisorRuns,
  requestSupervisorFeatureCommand,
  requestSupervisorRunCancellation,
  submitSupervisorRun,
  submitSupervisorTaskOperation
} from "../supervisor/operations.js";
import {
  DAEMON_API_VERSION,
  type DaemonControlCenterSnapshot,
  type DaemonEvent,
  type DaemonFeatureRequestSchema,
  type DaemonMainConversationCatalog,
  type DaemonNativeTerminalOutput,
  type DaemonNativeTerminalSession,
  type DaemonRoleTarget,
  type DaemonRoleConfigurationUpdate,
  type DaemonSetupStatus,
  type DaemonTaskDiffSnapshot,
  type DaemonTaskSnapshot,
  type DaemonWorkerOutputChunk,
  type DaemonWorkspaceSnapshot,
  type DaemonWorkspaceSummary
} from "./protocol.js";
import type { z } from "zod";
import {
  buildNativeAttachLaunch,
  buildNativeForkLaunch,
  startNativeAttachProcess,
  type NativeAttachProcessRef
} from "../workers/native-attach.js";
import {
  buildMessageContextSnapshot,
  uniqueMessageContextReferences
} from "./message-context.js";

const SNAPSHOT_INTERVAL_MS = 750;
const MAX_WORKER_OUTPUT_BYTES = 256 * 1024;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const MAX_NATIVE_TERMINAL_BYTES = 4 * 1024 * 1024;
const NATIVE_TERMINAL_RETENTION_MS = 10 * 60 * 1000;

export type WorkerOutputReadMode = "forward" | "tail" | "before";

interface WorkspaceObserver {
  sequence: number;
  listeners: Set<(event: DaemonEvent) => void>;
  timer: ReturnType<typeof setTimeout> | null;
  lastFingerprint: string | null;
  refreshing: boolean;
}

interface NativeTerminalState {
  session: DaemonNativeTerminalSession;
  process: NativeAttachProcessRef | null;
  output: Buffer;
  baseCursor: number;
  endCursor: number;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

export interface DaemonServiceOptions {
  appRoot: string;
  cwd?: string;
  now?: () => Date;
  instanceId?: string;
  snapshotIntervalMs?: number;
  runtimePreflight?: RuntimePreflightRunner;
}

export type RuntimePreflightRunner = (
  config: AppConfig,
  workspaceRoot: string
) => Promise<RuntimePreflightResult>;

export class DaemonService {
  readonly appRoot: string;
  readonly instanceId: string;
  readonly startedAt: string;
  private readonly cwd: string;
  private readonly now: () => Date;
  private readonly snapshotIntervalMs: number;
  private readonly runtimePreflight: RuntimePreflightRunner;
  private readonly runtimes = new Map<string, Promise<AppRuntime>>();
  private readonly observers = new Map<string, WorkspaceObserver>();
  private readonly nativeTerminals = new Map<string, NativeTerminalState>();
  private readonly nativeTerminalKeys = new Map<string, string>();
  private closed = false;

  constructor(options: DaemonServiceOptions) {
    this.appRoot = resolve(options.appRoot);
    this.cwd = resolve(options.cwd ?? process.cwd());
    this.now = options.now ?? (() => new Date());
    this.instanceId = options.instanceId ?? randomUUID();
    this.startedAt = this.now().toISOString();
    this.snapshotIntervalMs = Math.max(100, options.snapshotIntervalMs ?? SNAPSHOT_INTERVAL_MS);
    this.runtimePreflight = options.runtimePreflight
      ?? ((config, workspaceRoot) => runRuntimePreflight(
        config,
        workspaceRoot,
        process.env,
        { checkCodexAuthentication: true }
      ));
  }

  async listWorkspaces(): Promise<DaemonWorkspaceSummary[]> {
    this.assertOpen();
    return Promise.all((await listWorkspaceChoices(this.appRoot)).map(async (choice) => {
      const path = resolve(choice.path);
      return {
        path,
        name: basename(path) || path,
        exists: choice.exists,
        lastUsedAt: choice.lastUsedAt,
        open: this.runtimes.has(path)
      };
    }));
  }

  async openWorkspace(requestedPath: string): Promise<DaemonWorkspaceSnapshot> {
    const workspace = this.workspacePath(requestedPath);
    await prepareWorkspace(this.appRoot, workspace);
    await this.runtimeFor(workspace, { rememberWorkspace: false });
    return this.snapshot(workspace);
  }

  async setupStatus(requestedPath: string): Promise<DaemonSetupStatus> {
    const runtime = await this.runtimeFor(requestedPath);
    const activeTaskId = await runtime.index.activeTaskId();
    const roles = await runtime.orchestrator.roleConfigurationSnapshot(activeTaskId);
    const selection = roles.next ?? (activeTaskId ? roles.task : null) ?? roles.future;
    const config: AppConfig = {
      ...runtime.config,
      pairing: {
        ...runtime.config.pairing,
        main: selection.main.engine,
        judge: selection.judge.engine,
        actor: selection.actor.engine,
        critic: selection.critic.engine
      }
    };
    const preflight = await this.runtimePreflight(config, runtime.workspaceRoot);
    return {
      version: DAEMON_API_VERSION,
      generatedAt: this.now().toISOString(),
      ok: preflight.ok,
      lines: preflight.lines
    };
  }

  async controlCenterSnapshot(): Promise<DaemonControlCenterSnapshot> {
    this.assertOpen();
    const [choices, config] = await Promise.all([
      listWorkspaceChoices(this.appRoot),
      loadConfig(this.appRoot)
    ]);
    const workspaces = await Promise.all(choices.filter((choice) => choice.exists).map(async (choice) => {
      const path = resolve(choice.path);
      const workspace: DaemonWorkspaceSummary = {
        path,
        name: basename(path) || path,
        exists: true,
        lastUsedAt: choice.lastUsedAt,
        open: this.runtimes.has(path)
      };
      try {
        const runtime = await this.runtimeFor(path, { rememberWorkspace: false });
        const [tasks, activeTaskId, runs] = await Promise.all([
          runtime.index.listTasks(200, { includeArchived: true }),
          runtime.index.activeTaskId(),
          inspectSupervisorRuns(runtime.workspaceRoot, runtime.config.dataDir)
        ]);
        const selectedTaskId = typeof activeTaskId === "string" ? activeTaskId : null;
        const roles = await runtime.orchestrator.roleConfigurationSnapshot(selectedTaskId);
        return {
          workspace: { ...workspace, open: true },
          snapshot: {
            generatedAt: this.now().toISOString(),
            activeTaskId: selectedTaskId,
            tasks,
            runs: runs.runs,
            roleTargets: effectiveRoleTargets(config, roles, selectedTaskId !== null)
          },
          error: null
        };
      } catch (cause) {
        return {
          workspace,
          snapshot: null,
          error: cause instanceof Error ? cause.message : String(cause)
        };
      }
    }));
    return {
      version: DAEMON_API_VERSION,
      generatedAt: this.now().toISOString(),
      workspaces
    };
  }

  async snapshot(requestedPath: string): Promise<DaemonWorkspaceSnapshot> {
    this.assertOpen();
    const runtime = await this.runtimeFor(requestedPath);
    const [tasks, activeTaskId, runs, config] = await Promise.all([
      runtime.index.listTasks(200, { includeArchived: true }),
      runtime.index.activeTaskId(),
      inspectSupervisorRuns(runtime.workspaceRoot, runtime.config.dataDir),
      loadConfig(this.appRoot)
    ]);
    const selectedTaskId = typeof activeTaskId === "string" ? activeTaskId : null;
    const relatedRoundIds = runs.runs
      .filter((run) => run.chat_round_id && (selectedTaskId
        ? run.task_id === selectedTaskId
        : Boolean(run.task_id)))
      .map((run) => run.chat_round_id!);
    const [mainConversation, chat, roles] = await Promise.all([
      runtime.sessions.readMainConversationState(),
      runtime.sessions.readScopedChatHistory(selectedTaskId, 1000, { relatedRoundIds }),
      runtime.orchestrator.roleConfigurationSnapshot(selectedTaskId)
    ]);
    return {
      version: DAEMON_API_VERSION,
      generatedAt: this.now().toISOString(),
      workspace: {
        path: runtime.workspaceRoot,
        name: basename(runtime.workspaceRoot) || runtime.workspaceRoot,
        exists: true,
        lastUsedAt: this.now().toISOString(),
        open: true
      },
      activeTaskId: selectedTaskId,
      activeMainConversationId: mainConversation?.id ?? null,
      tasks,
      chat,
      runs: runs.runs,
      roles,
      roleTargets: effectiveRoleTargets(config, roles, selectedTaskId !== null)
    };
  }

  async listMainConversations(
    requestedPath: string,
    includeArchived = false
  ): Promise<DaemonMainConversationCatalog> {
    const runtime = await this.runtimeFor(requestedPath);
    return {
      version: DAEMON_API_VERSION,
      generatedAt: this.now().toISOString(),
      conversations: await runtime.sessions.listMainConversations(500, { includeArchived })
    };
  }

  async startMainConversation(requestedPath: string) {
    const runtime = await this.runtimeFor(requestedPath);
    const conversation = await runtime.sessions.startNewMainConversation();
    await runtime.index.setActiveTaskId(null);
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, conversation };
  }

  async activateMainConversation(requestedPath: string, conversationId: string | null) {
    const runtime = await this.runtimeFor(requestedPath);
    const activation = await runtime.sessions.activateMainConversation(conversationId);
    await runtime.index.setActiveTaskId(null);
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, activation };
  }

  async renameMainConversation(
    requestedPath: string,
    conversationId: string | null,
    title: string
  ) {
    const runtime = await this.runtimeFor(requestedPath);
    const conversation = await runtime.sessions.renameMainConversation(conversationId, title);
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, conversation };
  }

  async setMainConversationArchived(
    requestedPath: string,
    conversationId: string | null,
    archived: boolean
  ) {
    const runtime = await this.runtimeFor(requestedPath);
    const conversation = await runtime.sessions.setMainConversationArchived(conversationId, archived);
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, conversation };
  }

  async exportMainConversation(requestedPath: string, conversationId: string | null) {
    const runtime = await this.runtimeFor(requestedPath);
    const exported = await runtime.sessions.exportMainConversation(conversationId);
    return { version: DAEMON_API_VERSION, exported };
  }

  async renameTask(requestedPath: string, taskId: string, title: string) {
    const runtime = await this.runtimeFor(requestedPath);
    const task = await runtime.sessions.renameTask(TaskIdSchema.parse(taskId), title);
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, task };
  }

  async setTaskArchived(requestedPath: string, taskId: string, archived: boolean) {
    const runtime = await this.runtimeFor(requestedPath);
    const task = await runtime.sessions.setTaskArchived(TaskIdSchema.parse(taskId), archived);
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, task };
  }

  async exportTask(requestedPath: string, taskId: string) {
    const runtime = await this.runtimeFor(requestedPath);
    const exported = await runtime.sessions.exportTask(TaskIdSchema.parse(taskId));
    return { version: DAEMON_API_VERSION, exported };
  }

  async taskSnapshot(requestedPath: string, taskId: string): Promise<DaemonTaskSnapshot> {
    const validTaskId = TaskIdSchema.parse(taskId);
    const runtime = await this.runtimeFor(requestedPath);
    const task = (await runtime.index.listTasks(500, { includeArchived: true }))
      .find((candidate) => candidate.id === validTaskId);
    if (!task) {
      throw new DaemonNotFoundError(`Task not found: ${validTaskId}`);
    }
    const [details, collaboration, canRetry] = await Promise.all([
      loadTaskSessionDetails({
        task,
        taskDir: runtime.sessions.taskFromId(validTaskId).dir,
        modelNames: Object.fromEntries(Object.entries(runtime.config.workers).map(
          ([id, worker]) => [id, worker.model.name]
        ))
      }),
      runtime.sessions.readCollaborationTimeline(validTaskId),
      runtime.orchestrator.canRetryTask(validTaskId)
    ]);
    return {
      version: DAEMON_API_VERSION,
      generatedAt: this.now().toISOString(),
      details,
      collaboration,
      canRetry
    };
  }

  async activateTask(requestedPath: string, taskId: string | null): Promise<void> {
    const runtime = await this.runtimeFor(requestedPath);
    if (taskId !== null) {
      const validTaskId = TaskIdSchema.parse(taskId);
      if (!(await runtime.sessions.hasTask(validTaskId))) {
        throw new DaemonNotFoundError(`Task not found: ${validTaskId}`);
      }
    }
    await runtime.index.setActiveTaskId(taskId);
    this.refreshObserver(runtime.workspaceRoot, true);
  }

  async workerOutput(
    requestedPath: string,
    taskId: string,
    workerId: string,
    cursor: number,
    maxBytes = MAX_WORKER_OUTPUT_BYTES,
    mode: WorkerOutputReadMode = "forward"
  ): Promise<DaemonWorkerOutputChunk> {
    const snapshot = await this.taskSnapshot(requestedPath, taskId);
    const worker = snapshot.details.workers.find((candidate) => candidate.id === workerId);
    if (!worker) {
      throw new DaemonNotFoundError(`Worker not found: ${workerId}`);
    }
    const boundedMax = Math.min(MAX_WORKER_OUTPUT_BYTES, Math.max(1024, Math.trunc(maxBytes)));
    let size = 0;
    try {
      size = (await stat(worker.outputLogPath)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    const requestedCursor = Number.isFinite(cursor) ? Math.max(0, Math.trunc(cursor)) : 0;
    const reset = mode === "forward" && requestedCursor > size;
    const end = mode === "tail"
      ? size
      : mode === "before"
        ? Math.min(size, requestedCursor)
        : Math.min(size, (reset ? 0 : requestedCursor) + boundedMax);
    const start = mode === "tail" || mode === "before"
      ? Math.max(0, end - boundedMax)
      : reset ? 0 : requestedCursor;
    const length = Math.max(0, end - start);
    if (length === 0) {
      return {
        version: DAEMON_API_VERSION,
        workerId,
        cursor: start,
        nextCursor: start,
        reset,
        eof: true,
        text: ""
      };
    }
    const handle = await open(worker.outputLogPath, "r");
    try {
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, start);
      const rawSlice = buffer.subarray(0, bytesRead);
      const leadingBytes = start > 0 ? incompleteUtf8LeadingBytes(rawSlice) : 0;
      const readableSlice = rawSlice.subarray(leadingBytes);
      const completeBytes = completeUtf8PrefixLength(readableSlice);
      const actualStart = start + leadingBytes;
      return {
        version: DAEMON_API_VERSION,
        workerId,
        cursor: actualStart,
        nextCursor: actualStart + completeBytes,
        reset,
        eof: actualStart + completeBytes >= size,
        text: readableSlice.toString("utf8", 0, completeBytes)
      };
    } finally {
      await handle.close();
    }
  }

  async taskDiff(requestedPath: string, taskId: string): Promise<DaemonTaskDiffSnapshot> {
    const validTaskId = TaskIdSchema.parse(taskId);
    const snapshot = await this.taskSnapshot(requestedPath, validTaskId);
    const workspace = await readWorkspaceDiff(snapshot.details.task.cwd);
    const workerSources = await Promise.all(snapshot.details.workers.map(async (worker) => {
      const patchPath = join(worker.dir, "patch.diff");
      const patch = await readBoundedUtf8File(patchPath, MAX_DIFF_BYTES);
      if (!patch.text.trim()) {
        return null;
      }
      return {
        id: `worker:${worker.id}`,
        kind: "worker" as const,
        label: worker.featureTitle || `${worker.role}/${worker.engine}`,
        workerId: worker.id,
        workerRole: worker.role,
        path: patchPath,
        text: patch.text,
        truncated: patch.truncated
      };
    }));
    return {
      version: DAEMON_API_VERSION,
      taskId: validTaskId,
      generatedAt: this.now().toISOString(),
      sources: [
        {
          id: "workspace",
          kind: "workspace",
          label: "Workspace changes",
          path: snapshot.details.task.cwd,
          text: workspace.text,
          truncated: workspace.truncated
        },
        ...workerSources.filter((source): source is NonNullable<typeof source> => source !== null)
      ]
    };
  }

  async updateRoleConfiguration(input: DaemonRoleConfigurationUpdate) {
    const runtime = await this.runtimeFor(input.workspace);
    const taskId = input.taskId ? TaskIdSchema.parse(input.taskId) : null;
    const validation = await runtime.orchestrator.validateRoleConfiguration(input.roles);
    if (!validation.ok) {
      throw new Error(validation.lines.join("; ") || "Role configuration preflight failed");
    }
    const roles = await runtime.orchestrator.updateRoleConfiguration({
      scope: input.scope,
      roles: input.roles,
      taskId
    });
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, roles, validation };
  }

  async clearRoleConfiguration(input: {
    workspace: string;
    scope: RoleConfigurationScope;
    taskId?: string | null;
  }) {
    const runtime = await this.runtimeFor(input.workspace);
    const taskId = input.taskId ? TaskIdSchema.parse(input.taskId) : null;
    const roles = await runtime.orchestrator.clearRoleConfiguration(input.scope, taskId);
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, roles };
  }

  async createNativeTerminal(input: {
    workspace: string;
    taskId: string;
    workerId: string;
    mode: "resume" | "fork";
    cols: number;
    rows: number;
  }): Promise<DaemonNativeTerminalSession> {
    const workspace = this.workspacePath(input.workspace);
    const taskId = TaskIdSchema.parse(input.taskId);
    const key = `${workspace}\u0000${taskId}\u0000${input.workerId}\u0000${input.mode}`;
    const existingId = this.nativeTerminalKeys.get(key);
    const existing = existingId ? this.nativeTerminals.get(existingId) : null;
    if (existing && ["starting", "running"].includes(existing.session.status)) {
      existing.process?.resize(input.cols, input.rows);
      return { ...existing.session };
    }

    const [runtime, task] = await Promise.all([
      this.runtimeFor(workspace),
      this.taskSnapshot(workspace, taskId)
    ]);
    const worker = task.details.workers.find((candidate) => candidate.id === input.workerId);
    if (!worker) {
      throw new DaemonNotFoundError(`Worker not found: ${input.workerId}`);
    }
    const runtimeStatus = await readJson(worker.statusPath, WorkerStatusSchema).catch(() => undefined);
    const workerRef: WorkerLogRef = {
      id: worker.id,
      ...(worker.featureId ? { featureId: worker.featureId } : {}),
      role: worker.role,
      engine: worker.engine,
      label: worker.featureTitle || `${worker.role}/${worker.engine}`,
      logPath: worker.outputLogPath,
      statusPath: worker.statusPath,
      ...(runtimeStatus ? { runtimeStatus } : {})
    };
    const launch = input.mode === "fork"
      ? await buildNativeForkLaunch({ config: runtime.config, worker: workerRef })
      : await buildNativeAttachLaunch({ config: runtime.config, worker: workerRef });
    const id = randomUUID();
    const now = this.now().toISOString();
    const state: NativeTerminalState = {
      session: {
        version: DAEMON_API_VERSION,
        id,
        workspace,
        taskId,
        workerId: worker.id,
        label: launch.label,
        engine: worker.engine,
        nativeSessionId: launch.sessionId,
        cwd: launch.cwd,
        mode: input.mode,
        status: "starting",
        exitCode: null,
        error: null,
        startedAt: now,
        updatedAt: now
      },
      process: null,
      output: Buffer.alloc(0),
      baseCursor: 0,
      endCursor: 0,
      cleanupTimer: null
    };
    this.nativeTerminals.set(id, state);
    this.nativeTerminalKeys.set(key, id);
    try {
      state.process = startNativeAttachProcess(
        { ...launch, cols: input.cols, rows: input.rows },
        {
          onOutput: (chunk) => {
            appendNativeTerminalOutput(state, chunk);
            state.session.updatedAt = this.now().toISOString();
          },
          onClose: (code) => {
            state.process = null;
            state.session.status = state.session.status === "closed" ? "closed" : "exited";
            state.session.exitCode = code;
            state.session.updatedAt = this.now().toISOString();
            this.nativeTerminalKeys.delete(key);
            this.scheduleNativeTerminalCleanup(id, state);
          },
          onError: (error) => {
            state.process = null;
            state.session.status = "failed";
            state.session.error = error.message;
            state.session.updatedAt = this.now().toISOString();
            this.nativeTerminalKeys.delete(key);
            this.scheduleNativeTerminalCleanup(id, state);
          }
        }
      );
      state.session.status = "running";
      state.session.updatedAt = this.now().toISOString();
      return { ...state.session };
    } catch (error) {
      this.nativeTerminals.delete(id);
      this.nativeTerminalKeys.delete(key);
      throw error;
    }
  }

  nativeTerminalOutput(
    sessionId: string,
    cursor: number,
    maxBytes = MAX_WORKER_OUTPUT_BYTES
  ): DaemonNativeTerminalOutput {
    const state = this.nativeTerminal(sessionId);
    const boundedMax = Math.min(MAX_WORKER_OUTPUT_BYTES, Math.max(1024, Math.trunc(maxBytes)));
    const requested = Number.isFinite(cursor) ? Math.max(0, Math.trunc(cursor)) : 0;
    const reset = requested < state.baseCursor || requested > state.endCursor;
    const start = reset ? state.baseCursor : requested;
    const startIndex = start - state.baseCursor;
    const length = Math.min(boundedMax, state.output.length - startIndex);
    const slice = length > 0 ? state.output.subarray(startIndex, startIndex + length) : Buffer.alloc(0);
    const completeBytes = completeUtf8PrefixLength(slice);
    const nextCursor = start + completeBytes;
    return {
      version: DAEMON_API_VERSION,
      session: { ...state.session },
      cursor: start,
      nextCursor,
      reset,
      eof: nextCursor >= state.endCursor && !["starting", "running"].includes(state.session.status),
      text: slice.toString("utf8", 0, completeBytes)
    };
  }

  writeNativeTerminal(sessionId: string, data: string): DaemonNativeTerminalSession {
    const state = this.nativeTerminal(sessionId);
    if (state.session.status !== "running" || !state.process) {
      throw new Error(`Native terminal is not active: ${sessionId}`);
    }
    state.process.write(data);
    state.session.updatedAt = this.now().toISOString();
    return { ...state.session };
  }

  resizeNativeTerminal(sessionId: string, cols: number, rows: number): DaemonNativeTerminalSession {
    const state = this.nativeTerminal(sessionId);
    if (state.session.status !== "running" || !state.process) {
      throw new Error(`Native terminal is not active: ${sessionId}`);
    }
    state.process.resize(cols, rows);
    state.session.updatedAt = this.now().toISOString();
    return { ...state.session };
  }

  closeNativeTerminal(sessionId: string): DaemonNativeTerminalSession {
    const state = this.nativeTerminal(sessionId);
    state.process?.kill();
    state.process = null;
    state.session.status = "closed";
    state.session.updatedAt = this.now().toISOString();
    for (const [key, id] of this.nativeTerminalKeys) {
      if (id === sessionId) this.nativeTerminalKeys.delete(key);
    }
    this.scheduleNativeTerminalCleanup(sessionId, state);
    return { ...state.session };
  }

  async submitMessage(input: {
    workspace: string;
    request: string;
    taskId?: string | null;
    idempotencyKey?: string | null;
    contextReferences?: MessageContextReference[];
  }) {
    const runtime = await this.runtimeFor(input.workspace);
    const taskId = input.taskId ? TaskIdSchema.parse(input.taskId) : null;
    if (taskId && !(await runtime.sessions.hasTask(taskId))) {
      throw new DaemonNotFoundError(`Task not found: ${taskId}`);
    }
    const idempotencyKey = normalizedMessageIdempotencyKey(input.idempotencyKey);
    const roundId = idempotencyKey ? `round-${idempotencyKey}` : `round-${randomUUID()}`;
    const conversationId = taskId
      ? undefined
      : (await runtime.sessions.readMainConversationState())?.id ?? null;
    const contextReferences = uniqueMessageContextReferences(
      MessageContextReferencesSchema.parse(input.contextReferences ?? [])
    );
    const existingRequest = (await runtime.sessions.readChatHistory(1000))
      .find((message) => message.from === "user" && message.round_id === roundId);
    if (existingRequest && existingRequest.text !== input.request) {
      throw new Error("Idempotency key already belongs to a different chat request");
    }
    if (existingRequest && !isDeepStrictEqual(
      existingRequest.context_references ?? [],
      contextReferences
    )) {
      throw new Error("Idempotency key already belongs to different context references");
    }
    const contextSnapshotPath = contextReferences.length > 0
      ? await this.ensureMessageContextSnapshot(
        runtime,
        taskId,
        roundId,
        contextReferences
      )
      : undefined;
    if (!existingRequest) {
      await runtime.sessions.appendChatMessage({
        from: "user",
        text: input.request,
        taskId: taskId ?? undefined,
        conversationId,
        roundId,
        contextReferences
      });
    }
    try {
      const submission = await submitSupervisorRun({
        appRoot: this.appRoot,
        workspaceRoot: runtime.workspaceRoot,
        dataDir: runtime.config.dataDir,
        cwd: runtime.workspaceRoot,
        request: input.request,
        taskId,
        idempotencyKey,
        chatRoundId: roundId,
        chatConversationId: conversationId,
        contextReferences,
        contextSnapshotPath
      });
      this.refreshObserver(runtime.workspaceRoot, true);
      return { version: DAEMON_API_VERSION, submission, roundId };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (!existingRequest) {
        await runtime.sessions.appendChatMessage({
          from: "system",
          text,
          taskId: taskId ?? undefined,
          conversationId,
          roundId
        }).catch(() => undefined);
      }
      this.refreshObserver(runtime.workspaceRoot, true);
      throw error;
    }
  }

  private async ensureMessageContextSnapshot(
    runtime: AppRuntime,
    taskId: string | null,
    roundId: string,
    references: MessageContextReference[]
  ): Promise<string> {
    const contextRoot = taskId
      ? join(runtime.sessions.taskFromId(taskId).dir, "chat-context")
      : join(runtime.workspaceRoot, runtime.config.dataDir, "sessions", "main", "chat-context");
    const snapshotPath = join(contextRoot, `${roundId}.md`);
    if (await pathExists(snapshotPath)) return snapshotPath;

    const task = taskId
      ? await Promise.all([
        this.taskSnapshot(runtime.workspaceRoot, taskId),
        this.taskDiff(runtime.workspaceRoot, taskId)
      ]).then(([snapshot, diff]) => ({
        details: snapshot.details,
        diffSources: diff.sources
      }))
      : null;
    const snapshot = await buildMessageContextSnapshot({
      workspaceRoot: runtime.workspaceRoot,
      references,
      task
    });
    await writeText(snapshotPath, snapshot);
    return snapshotPath;
  }

  async retryTask(requestedPath: string, taskId: string) {
    const runtime = await this.runtimeFor(requestedPath);
    const submission = await submitSupervisorTaskOperation({
      appRoot: this.appRoot,
      workspaceRoot: runtime.workspaceRoot,
      dataDir: runtime.config.dataDir,
      cwd: runtime.workspaceRoot,
      kind: "retry-task",
      taskId: TaskIdSchema.parse(taskId)
    });
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, submission };
  }

  async resumeFeature(input: z.infer<typeof DaemonFeatureRequestSchema>) {
    const runtime = await this.runtimeFor(input.workspace);
    const submission = await submitSupervisorTaskOperation({
      appRoot: this.appRoot,
      workspaceRoot: runtime.workspaceRoot,
      dataDir: runtime.config.dataDir,
      cwd: runtime.workspaceRoot,
      kind: "resume-feature",
      taskId: TaskIdSchema.parse(input.taskId),
      featureId: input.featureId
    });
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, submission };
  }

  async featureCommand(
    action: "pause" | "cancel",
    input: z.infer<typeof DaemonFeatureRequestSchema>
  ) {
    const runtime = await this.runtimeFor(input.workspace);
    const result = await requestSupervisorFeatureCommand(
      runtime.workspaceRoot,
      runtime.config.dataDir,
      {
        action,
        taskId: TaskIdSchema.parse(input.taskId),
        featureId: input.featureId
      }
    );
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, result };
  }

  async cancelRun(requestedPath: string, runId?: string | null) {
    const runtime = await this.runtimeFor(requestedPath);
    const result = await requestSupervisorRunCancellation(
      runtime.workspaceRoot,
      runtime.config.dataDir,
      runId
    );
    this.refreshObserver(runtime.workspaceRoot, true);
    return { version: DAEMON_API_VERSION, result };
  }

  subscribe(requestedPath: string, listener: (event: DaemonEvent) => void): () => void {
    const workspace = this.workspacePath(requestedPath);
    const observer = this.observers.get(workspace) ?? {
      sequence: 0,
      listeners: new Set(),
      timer: null,
      lastFingerprint: null,
      refreshing: false
    };
    observer.listeners.add(listener);
    this.observers.set(workspace, observer);
    this.refreshObserver(workspace, true);
    return () => {
      observer.listeners.delete(listener);
      if (observer.listeners.size === 0) {
        if (observer.timer) {
          clearTimeout(observer.timer);
        }
        this.observers.delete(workspace);
      }
    };
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const observer of this.observers.values()) {
      if (observer.timer) {
        clearTimeout(observer.timer);
      }
    }
    this.observers.clear();
    for (const terminal of this.nativeTerminals.values()) {
      if (terminal.cleanupTimer) {
        clearTimeout(terminal.cleanupTimer);
      }
      terminal.process?.kill();
      terminal.process = null;
    }
    this.nativeTerminals.clear();
    this.nativeTerminalKeys.clear();
    const runtimes = await Promise.allSettled(this.runtimes.values());
    this.runtimes.clear();
    for (const settled of runtimes) {
      if (settled.status === "fulfilled") {
        settled.value.index.close();
      }
    }
  }

  private async runtimeFor(
    requestedPath: string,
    options: { rememberWorkspace?: boolean } = {}
  ): Promise<AppRuntime> {
    this.assertOpen();
    const workspace = this.workspacePath(requestedPath);
    const existing = this.runtimes.get(workspace);
    if (existing) {
      return existing;
    }
    const pending = createRuntime(this.appRoot, workspace, options).catch((error) => {
      this.runtimes.delete(workspace);
      throw error;
    });
    this.runtimes.set(workspace, pending);
    return pending;
  }

  private workspacePath(requestedPath: string): string {
    return resolveWorkspacePath(this.cwd, requestedPath);
  }

  private nativeTerminal(sessionId: string): NativeTerminalState {
    const state = this.nativeTerminals.get(sessionId);
    if (!state) {
      throw new DaemonNotFoundError(`Native terminal not found: ${sessionId}`);
    }
    return state;
  }

  private scheduleNativeTerminalCleanup(sessionId: string, state: NativeTerminalState): void {
    if (state.cleanupTimer) {
      clearTimeout(state.cleanupTimer);
    }
    state.cleanupTimer = setTimeout(() => {
      const current = this.nativeTerminals.get(sessionId);
      if (current === state && !current.process) {
        this.nativeTerminals.delete(sessionId);
      }
    }, NATIVE_TERMINAL_RETENTION_MS);
    state.cleanupTimer.unref();
  }

  private refreshObserver(workspace: string, immediate: boolean): void {
    const observer = this.observers.get(workspace);
    if (!observer || observer.listeners.size === 0 || observer.refreshing) {
      return;
    }
    if (observer.timer) {
      clearTimeout(observer.timer);
      observer.timer = null;
    }
    const run = async () => {
      observer.refreshing = true;
      try {
        const snapshot = await this.snapshot(workspace);
        const fingerprint = snapshotFingerprint(snapshot);
        if (fingerprint !== observer.lastFingerprint) {
          observer.lastFingerprint = fingerprint;
          this.emit(observer, workspace, "snapshot", snapshot);
        }
      } catch (error) {
        this.emit(observer, workspace, "error", {
          message: error instanceof Error ? error.message : String(error)
        });
      } finally {
        observer.refreshing = false;
        if (this.observers.get(workspace) === observer && observer.listeners.size > 0) {
          observer.timer = setTimeout(() => this.refreshObserver(workspace, true), this.snapshotIntervalMs);
          observer.timer.unref?.();
        }
      }
    };
    if (immediate) {
      void run();
    } else {
      observer.timer = setTimeout(run, this.snapshotIntervalMs);
      observer.timer.unref?.();
    }
  }

  private emit(
    observer: WorkspaceObserver,
    workspace: string,
    type: DaemonEvent["type"],
    payload: DaemonWorkspaceSnapshot | { message: string }
  ): void {
    const event = {
      version: DAEMON_API_VERSION,
      instanceId: this.instanceId,
      sequence: observer.sequence,
      at: this.now().toISOString(),
      workspace,
      type,
      payload
    } as DaemonEvent;
    observer.sequence += 1;
    for (const listener of observer.listeners) {
      listener(event);
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error("Daemon service is closed");
    }
  }
}

export class DaemonNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DaemonNotFoundError";
  }
}

function appendNativeTerminalOutput(state: NativeTerminalState, chunk: string): void {
  const incoming = Buffer.from(chunk, "utf8");
  if (incoming.length === 0) {
    return;
  }
  state.output = Buffer.concat([state.output, incoming]);
  state.endCursor += incoming.length;
  if (state.output.length <= MAX_NATIVE_TERMINAL_BYTES) {
    return;
  }
  let drop = state.output.length - MAX_NATIVE_TERMINAL_BYTES;
  while (drop < state.output.length && (state.output[drop]! & 0xc0) === 0x80) {
    drop += 1;
  }
  state.output = state.output.subarray(drop);
  state.baseCursor += drop;
}

function effectiveRoleTargets(
  config: Awaited<ReturnType<typeof loadConfig>>,
  roles: RoleConfigurationSnapshot,
  hasActiveTask: boolean
): DaemonWorkspaceSnapshot["roleTargets"] {
  const selection = roles.next ?? (hasActiveTask ? roles.task : null) ?? roles.future;
  return Object.fromEntries(([
    "main",
    "judge",
    "actor",
    "critic"
  ] as const).map((role) => {
    const engine = selection[role].engine;
    const worker = config.workers[engine];
    const target: DaemonRoleTarget = {
      engine,
      model: selection[role].model || worker?.model.name || "",
      provider: worker?.model.provider ?? ""
    };
    return [role, target];
  })) as DaemonWorkspaceSnapshot["roleTargets"];
}

function snapshotFingerprint(snapshot: DaemonWorkspaceSnapshot): string {
  return JSON.stringify({
    activeTaskId: snapshot.activeTaskId,
    activeMainConversationId: snapshot.activeMainConversationId,
    tasks: snapshot.tasks,
    chat: snapshot.chat,
    runs: snapshot.runs,
    roles: snapshot.roles,
    roleTargets: snapshot.roleTargets
  });
}

function completeUtf8PrefixLength(buffer: Buffer): number {
  if (buffer.length === 0) {
    return 0;
  }
  let continuationBytes = 0;
  let leadIndex = buffer.length - 1;
  while (leadIndex >= 0 && continuationBytes < 3 && (buffer[leadIndex]! & 0xc0) === 0x80) {
    continuationBytes += 1;
    leadIndex -= 1;
  }
  if (leadIndex < 0) {
    return buffer.length - continuationBytes;
  }
  const lead = buffer[leadIndex]!;
  const expected = lead >= 0xf0 ? 3 : lead >= 0xe0 ? 2 : lead >= 0xc0 ? 1 : 0;
  return expected > continuationBytes ? leadIndex : buffer.length;
}

function incompleteUtf8LeadingBytes(buffer: Buffer): number {
  let offset = 0;
  while (offset < buffer.length && offset < 3 && (buffer[offset]! & 0xc0) === 0x80) {
    offset += 1;
  }
  return offset;
}

function normalizedMessageIdempotencyKey(value: string | null | undefined): string | null {
  const key = value?.trim() || null;
  if (key && !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
    throw new Error(
      "Invalid idempotency key: expected 1-128 letters, numbers, dot, underscore, colon, or hyphen"
    );
  }
  return key;
}

async function readBoundedUtf8File(
  path: string,
  maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { text: "", truncated: false };
    }
    throw error;
  }
  const length = Math.min(size, maxBytes);
  if (length === 0) {
    return { text: "", truncated: false };
  }
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    const completeBytes = completeUtf8PrefixLength(buffer.subarray(0, bytesRead));
    return {
      text: buffer.toString("utf8", 0, completeBytes),
      truncated: size > completeBytes
    };
  } finally {
    await handle.close();
  }
}

async function readWorkspaceDiff(cwd: string): Promise<{ text: string; truncated: boolean }> {
  const pathspecs = ["--", ".", ":(exclude).parallel-codex"];
  const againstHead = await captureGit(cwd, [
    "diff",
    "--no-ext-diff",
    "--no-color",
    "--find-renames",
    "--unified=3",
    "HEAD",
    ...pathspecs
  ]);
  if (againstHead.code === 0) {
    return { text: againstHead.stdout, truncated: againstHead.truncated };
  }
  const withoutHead = await captureGit(cwd, [
    "diff",
    "--no-ext-diff",
    "--no-color",
    "--find-renames",
    "--unified=3",
    ...pathspecs
  ]);
  return withoutHead.code === 0
    ? { text: withoutHead.stdout, truncated: withoutHead.truncated }
    : { text: "", truncated: false };
}

function captureGit(
  cwd: string,
  args: string[]
): Promise<{ code: number; stdout: string; truncated: boolean }> {
  return new Promise((resolveResult) => {
    const child = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }
    });
    const chunks: Buffer[] = [];
    let captured = 0;
    let truncated = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (captured >= MAX_DIFF_BYTES) {
        truncated = true;
        return;
      }
      const remaining = MAX_DIFF_BYTES - captured;
      const next = chunk.subarray(0, remaining);
      chunks.push(next);
      captured += next.length;
      truncated ||= next.length < chunk.length;
    });
    child.once("error", () => resolveResult({ code: -1, stdout: "", truncated: false }));
    child.once("close", (code) => {
      const buffer = Buffer.concat(chunks);
      const completeBytes = completeUtf8PrefixLength(buffer);
      resolveResult({
        code: code ?? -1,
        stdout: buffer.toString("utf8", 0, completeBytes),
        truncated: truncated || completeBytes < buffer.length
      });
    });
  });
}
