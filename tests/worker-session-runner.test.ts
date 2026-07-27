import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/core/config.js";
import { writeJson } from "../src/core/file-store.js";
import { SessionManager, type WorkerFiles } from "../src/core/session-manager.js";
import { WorkerSessionRunner } from "../src/orchestrator/worker-session-runner.js";
import type { WorkerAdapter, WorkerResult, WorkerRunSpec } from "../src/workers/types.js";

describe("WorkerSessionRunner", () => {
  it("projects a compatible inherited session onto the current worker", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-worker-session-runner-"));
    const config = defaultConfig(root);
    const sessions = new SessionManager({ projectRoot: root, dataDir: config.dataDir });
    const { previous, current } = await initializeActorWorkers(sessions, root);
    await sessions.writeNativeSession(previous, {
      engine: "mock",
      role: "actor",
      worker_id: previous.workerId,
      session_id: "native-actor-1",
      scope: "task",
      cwd: root,
      created_at: "2026-07-25T08:00:00.000Z",
      last_used_at: "2026-07-25T08:00:00.000Z",
      source: "manual"
    });
    const adapter = new CapturingAdapter(async (spec) => {
      await spec.onNativeSession?.("native-actor-1");
    });
    const runner = new WorkerSessionRunner(config, sessions, new Map([["mock", adapter]]));

    await runner.run("mock", workerSpec(current, root, [root, root, current.dir]), "task", previous);

    expect(adapter.runs[0]?.nativeSession).toMatchObject({
      engine: "mock",
      role: "actor",
      worker_id: current.workerId,
      session_id: "native-actor-1",
      scope: "task",
      cwd: root,
      writable_dirs: [root, current.dir],
      source: "manual"
    });
    expect(adapter.runs[0]?.modelConfig).toEqual(config.workers.mock.model);
    expect(adapter.runs[0]?.nativeSessionConfig).toEqual(config.workers.mock.nativeSession);
    await expect(sessions.readNativeSession(current)).resolves.toMatchObject({
      worker_id: current.workerId,
      session_id: "native-actor-1",
      source: "manual"
    });
    await expect(sessions.readNativeSession(previous)).resolves.toMatchObject({
      worker_id: previous.workerId,
      last_used_at: "2026-07-25T08:00:00.000Z"
    });
  });

  it("does not inherit through a current-worker retirement barrier", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-worker-session-retired-"));
    const config = defaultConfig(root);
    const sessions = new SessionManager({ projectRoot: root, dataDir: config.dataDir });
    const { previous, current } = await initializeActorWorkers(sessions, root);
    const previousSession = {
      engine: "mock" as const,
      role: "actor" as const,
      worker_id: previous.workerId,
      session_id: "native-retired-ancestor",
      scope: "task" as const,
      cwd: root,
      created_at: "2026-07-25T08:00:00.000Z",
      last_used_at: "2026-07-25T08:00:00.000Z",
      source: "manual" as const
    };
    await sessions.writeNativeSession(previous, previousSession);
    await writeJson(join(current.dir, "native-session.retired.json"), {
      ...previousSession,
      worker_id: current.workerId,
      retired_at: "2026-07-25T08:05:00.000Z",
      retired_reason: "context window full"
    });
    const adapter = new CapturingAdapter();
    const runner = new WorkerSessionRunner(config, sessions, new Map([["mock", adapter]]));

    await runner.run("mock", workerSpec(current, root), "task", previous);

    expect(adapter.runs[0]?.nativeSession).toBeNull();
    await expect(sessions.readNativeSession(current)).resolves.toBeNull();
  });
});

class CapturingAdapter implements WorkerAdapter {
  readonly name = "mock" as const;
  readonly runs: WorkerRunSpec[] = [];

  constructor(private readonly onRun?: (spec: WorkerRunSpec) => Promise<void>) {}

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.runs.push(spec);
    await this.onRun?.(spec);
    return { workerId: spec.workerId, exitCode: 0, signal: null };
  }
}

async function initializeActorWorkers(
  sessions: SessionManager,
  root: string
): Promise<{ previous: WorkerFiles; current: WorkerFiles }> {
  const task = await sessions.createTask({
    request: "Build it.",
    cwd: root,
    route: {
      mode: "complex",
      reason: "Requires workers.",
      suggested_roles: ["judge", "actor", "critic"],
      judge_engine: "mock",
      actor_engine: "mock",
      critic_engine: "mock"
    }
  });
  const previous = await sessions.initializeWorker(task, {
    workerId: "actor-mock-0001",
    role: "actor",
    engine: "mock",
    prompt: "Implement the first turn."
  });
  const current = await sessions.initializeWorker(task, {
    workerId: "actor-mock-0002",
    role: "actor",
    engine: "mock",
    prompt: "Continue the task."
  });
  return { previous, current };
}

function workerSpec(
  worker: WorkerFiles,
  cwd: string,
  writableDirs?: string[]
): WorkerRunSpec {
  return {
    workerId: worker.workerId,
    role: "actor",
    engine: "mock",
    cwd,
    ...(writableDirs ? { writableDirs } : {}),
    filesDir: worker.dir,
    promptPath: worker.promptPath,
    outputLogPath: worker.outputLogPath,
    statusPath: worker.statusPath,
    prompt: "Continue the task."
  };
}
