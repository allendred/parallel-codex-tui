import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/bootstrap.js";
import { listWorkspaceChoices } from "../src/core/workspace.js";
import { DaemonService } from "../src/daemon/service.js";
import type { DaemonEvent } from "../src/daemon/protocol.js";
import type { RouteDecision } from "../src/domain/schemas.js";

describe("DaemonService", () => {
  let root = "";
  let appRoot = "";
  let workspace = "";
  let service: DaemonService | null = null;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "pct-daemon-service-"));
    appRoot = join(root, "app");
    workspace = join(root, "workspace");
  });

  afterEach(async () => {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  });

  it("opens workspaces and exposes persisted Task, Worker and chat state", async () => {
    const seeded = await createRuntime(appRoot, workspace);
    const task = await seeded.sessions.createTask({
      request: "Build a desktop control surface",
      cwd: workspace,
      route: route()
    });
    const worker = await seeded.sessions.initializeWorker(task, {
      workerId: "actor-mock-0001-gui",
      featureId: "0001-gui",
      featureTitle: "Desktop shell",
      role: "actor",
      engine: "mock",
      prompt: "Implement the GUI"
    });
    await appendFile(worker.outputLogPath, "working 你好\n", "utf8");
    await writeFile(join(worker.dir, "patch.diff"), [
      "diff --git a/src/gui.ts b/src/gui.ts",
      "--- a/src/gui.ts",
      "+++ b/src/gui.ts",
      "@@ -1 +1,2 @@",
      " export const mode = 'tui';",
      "+export const desktop = true;",
      ""
    ].join("\n"), "utf8");
    await seeded.sessions.appendChatMessage({
      from: "user",
      text: "开始 GUI",
      taskId: task.id
    });
    seeded.index.close();

    service = new DaemonService({ appRoot, snapshotIntervalMs: 25 });
    const snapshot = await service.openWorkspace(workspace);

    expect(snapshot.workspace.path).toBe(workspace);
    expect(snapshot.activeTaskId).toBe(task.id);
    expect(snapshot.tasks).toEqual([
      expect.objectContaining({ id: task.id, workerCount: 1, turnCount: 1 })
    ]);
    expect(snapshot.chat.at(-1)).toEqual(expect.objectContaining({
      from: "user",
      text: "开始 GUI",
      task_id: task.id
    }));
    expect(snapshot.roleTargets).toEqual(expect.objectContaining({
      main: expect.objectContaining({ engine: "codex" }),
      critic: expect.objectContaining({ engine: "claude" })
    }));

    const details = await service.taskSnapshot(workspace, task.id);
    expect(details.details.workers).toEqual([
      expect.objectContaining({ id: worker.workerId, featureTitle: "Desktop shell" })
    ]);
    const output = await service.workerOutput(workspace, task.id, worker.workerId, 0);
    expect(output.text).toContain("working 你好\n");
    expect(output.text).toContain("Recovered after previous TUI exit");
    expect(output.eof).toBe(true);

    const diff = await service.taskDiff(workspace, task.id);
    expect(diff.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: `worker:${worker.workerId}`,
        kind: "worker",
        text: expect.stringContaining("+export const desktop = true;")
      })
    ]));
  });

  it("exposes a non-destructive setup check for the desktop workbench", async () => {
    service = new DaemonService({
      appRoot,
      runtimePreflight: async (_config, preparedWorkspace) => {
        expect(preparedWorkspace).toBe(workspace);
        return {
          ok: false,
          lines: ["codex: ok", "claude: missing"]
        };
      }
    });

    const setup = await service.setupStatus(workspace);

    expect(setup).toEqual({
      version: 1,
      generatedAt: expect.any(String),
      ok: false,
      lines: ["codex: ok", "claude: missing"]
    });
    expect((await service.snapshot(workspace)).tasks).toEqual([]);
  });

  it("checks the effective next-request roles instead of stale default roles", async () => {
    const seeded = await createRuntime(appRoot, workspace);
    const roles = seeded.roleConfiguration.futureRoles();
    roles.critic = { engine: "codex", model: "" };
    await seeded.roleConfiguration.apply("next", roles);
    seeded.index.close();

    service = new DaemonService({
      appRoot,
      runtimePreflight: async (config) => ({
        ok: true,
        lines: [`critic: ${config.pairing.critic}`]
      })
    });

    const setup = await service.setupStatus(workspace);

    expect(setup.lines).toEqual(["critic: codex"]);
  });

  it("builds a lightweight global overview without changing Workspace recency", async () => {
    const otherWorkspace = join(root, "other-workspace");
    for (const path of [workspace, otherWorkspace, workspace]) {
      const runtime = await createRuntime(appRoot, path);
      runtime.index.close();
    }
    const before = (await listWorkspaceChoices(appRoot)).map((choice) => choice.path);
    expect(before).toEqual([workspace, otherWorkspace]);

    service = new DaemonService({ appRoot });
    const overview = await service.controlCenterSnapshot();
    const after = (await listWorkspaceChoices(appRoot)).map((choice) => choice.path);

    expect(after).toEqual(before);
    expect(overview.workspaces.map((entry) => entry.workspace.path)).toEqual(before);
    expect(overview.workspaces).toEqual(expect.arrayContaining([
      expect.objectContaining({
        workspace: expect.objectContaining({ path: workspace }),
        snapshot: expect.objectContaining({
          tasks: [],
          runs: [],
          roleTargets: expect.objectContaining({
            main: expect.objectContaining({ engine: "codex" }),
            critic: expect.objectContaining({ engine: "claude" })
          })
        }),
        error: null
      })
    ]));
  });

  it("reports next-execution Task roles instead of the previous Turn's historical roles", async () => {
    const seeded = await createRuntime(appRoot, workspace);
    const task = await seeded.sessions.createTask({
      request: "Switch the Actor for the next Turn",
      cwd: workspace,
      route: route()
    });
    const historical = seeded.roleConfiguration.futureRoles();
    historical.actor = { engine: "codex", model: "gpt-history" };
    await seeded.roleConfiguration.writeTurnSelection(
      join(task.dir, "turns", "0001"),
      historical
    );
    const upcoming = seeded.roleConfiguration.futureRoles();
    upcoming.actor = { engine: "claude", model: "claude-next" };
    await seeded.roleConfiguration.apply("task", upcoming, task.dir);
    seeded.index.close();

    service = new DaemonService({ appRoot });
    const snapshot = await service.openWorkspace(workspace);

    expect(snapshot.roles.activeTurn?.actor).toEqual({
      engine: "codex",
      model: "gpt-history"
    });
    expect(snapshot.roles.task?.actor).toEqual({
      engine: "claude",
      model: "claude-next"
    });
    expect(snapshot.roleTargets.actor).toEqual(expect.objectContaining({
      engine: "claude",
      model: "claude-next"
    }));
  });

  it("never advances a Worker output cursor through an incomplete UTF-8 character", async () => {
    const seeded = await createRuntime(appRoot, workspace);
    const task = await seeded.sessions.createTask({
      request: "Unicode log",
      cwd: workspace,
      route: route()
    });
    const worker = await seeded.sessions.initializeWorker(task, {
      workerId: "actor-mock-0001-unicode",
      featureId: "0001-unicode",
      role: "actor",
      engine: "mock",
      prompt: "Write unicode"
    });
    await appendFile(worker.outputLogPath, `${"a".repeat(1023)}😀tail`, "utf8");
    seeded.index.close();

    service = new DaemonService({ appRoot });
    const first = await service.workerOutput(workspace, task.id, worker.workerId, 0, 1024);
    expect(first.text).toBe("a".repeat(1023));
    expect(first.nextCursor).toBe(1023);
    expect(first.eof).toBe(false);

    const second = await service.workerOutput(workspace, task.id, worker.workerId, first.nextCursor, 1024);
    expect(second.text).toMatch(/^😀tail/);
    expect(second.eof).toBe(true);
  });

  it("reads a large Worker log from the tail and pages backward on UTF-8 boundaries", async () => {
    const seeded = await createRuntime(appRoot, workspace);
    const task = await seeded.sessions.createTask({
      request: "Paged Unicode log",
      cwd: workspace,
      route: route()
    });
    const worker = await seeded.sessions.initializeWorker(task, {
      workerId: "actor-mock-0001-paged-unicode",
      featureId: "0001-paged-unicode",
      role: "actor",
      engine: "mock",
      prompt: "Write a large unicode log"
    });
    const content = `head-${"你😀".repeat(900)}-tail`;
    await appendFile(worker.outputLogPath, content, "utf8");
    seeded.index.close();

    service = new DaemonService({ appRoot });
    const tail = await service.workerOutput(
      workspace,
      task.id,
      worker.workerId,
      0,
      1024,
      "tail"
    );
    expect(tail.cursor).toBeGreaterThan(0);
    expect(tail.nextCursor).toBe((await stat(worker.outputLogPath)).size);
    expect(tail.text).toContain("-tail");
    expect(tail.text).not.toContain("\uFFFD");
    expect(tail.eof).toBe(true);

    const earlier = await service.workerOutput(
      workspace,
      task.id,
      worker.workerId,
      tail.cursor,
      1024,
      "before"
    );
    expect(earlier.cursor).toBeLessThan(tail.cursor);
    expect(earlier.nextCursor).toBe(tail.cursor);
    expect(earlier.text).not.toContain("\uFFFD");
    expect((await readFile(worker.outputLogPath, "utf8")).endsWith(earlier.text + tail.text)).toBe(true);
  });

  it("streams an initial snapshot and subsequent authoritative state changes", async () => {
    service = new DaemonService({ appRoot, snapshotIntervalMs: 20 });
    await service.openWorkspace(workspace);
    const events: DaemonEvent[] = [];
    const unsubscribe = service.subscribe(workspace, (event) => events.push(event));
    await waitFor(() => events.length >= 1);
    const external = await createRuntime(appRoot, workspace);
    await external.sessions.createTask({
      request: "Observed task",
      cwd: workspace,
      route: route()
    });
    external.index.close();
    await waitFor(() => events.length >= 2);
    unsubscribe();

    expect(events[0]).toEqual(expect.objectContaining({
      type: "snapshot",
      sequence: 0,
      workspace
    }));
    expect(events[1]).toEqual(expect.objectContaining({
      type: "snapshot",
      sequence: 1,
      workspace
    }));
  });

  it("manages Main conversations and terminal task sessions without losing history", async () => {
    const seeded = await createRuntime(appRoot, workspace);
    await seeded.sessions.appendChatMessage({ from: "user", text: "Legacy question" });
    const first = await seeded.sessions.startNewMainConversation();
    await seeded.sessions.appendChatMessage({ from: "user", text: "First named conversation" });
    const task = await seeded.sessions.createTask({
      request: "Keep this task session",
      cwd: workspace,
      route: route()
    });
    await seeded.sessions.updateTaskStatus(task, "failed");
    seeded.index.close();

    service = new DaemonService({ appRoot });
    const opened = await service.openWorkspace(workspace);
    expect(opened.activeMainConversationId).toBe(first.id);

    const initial = await service.listMainConversations(workspace, true);
    expect(initial.conversations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: null, title: "Legacy question" }),
      expect.objectContaining({ id: first.id, current: true })
    ]));

    await service.renameMainConversation(workspace, first.id, "GUI planning");
    const next = await service.startMainConversation(workspace);
    expect(next.conversation.id).not.toBe(first.id);
    await service.setMainConversationArchived(workspace, first.id, true);

    const catalog = await service.listMainConversations(workspace, true);
    expect(catalog.conversations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, title: "GUI planning", archivedAt: expect.any(String) }),
      expect.objectContaining({ id: next.conversation.id, current: true })
    ]));
    const conversationExport = await service.exportMainConversation(workspace, first.id);
    expect(conversationExport.exported.path).toContain(".parallel-codex/exports");

    await service.renameTask(workspace, task.id, "Preserved task");
    await service.setTaskArchived(workspace, task.id, true);
    const taskExport = await service.exportTask(workspace, task.id);
    expect(taskExport.exported.path).toContain(task.id);
    const snapshot = await service.snapshot(workspace);
    expect(snapshot.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: task.id, title: "Preserved task", archived_at: expect.any(String) })
    ]));
  });

  it("rejects an idempotency key reused for different chat text without polluting its round", async () => {
    const seeded = await createRuntime(appRoot, workspace);
    await seeded.sessions.appendChatMessage({
      from: "user",
      text: "Original request",
      roundId: "round-reused"
    });
    seeded.index.close();

    service = new DaemonService({ appRoot });
    await service.openWorkspace(workspace);
    await expect(service.submitMessage({
      workspace,
      request: "Different request",
      idempotencyKey: "reused"
    })).rejects.toThrow("already belongs to a different chat request");

    const snapshot = await service.snapshot(workspace);
    expect(snapshot.chat.filter((message) => message.round_id === "round-reused"))
      .toEqual([expect.objectContaining({ from: "user", text: "Original request" })]);
  });

  it("rejects an idempotency key reused with different context references", async () => {
    const seeded = await createRuntime(appRoot, workspace);
    await seeded.sessions.appendChatMessage({
      from: "user",
      text: "Review this",
      roundId: "round-context-reused",
      contextReferences: [{ kind: "file", path: "README.md" }]
    });
    seeded.index.close();

    service = new DaemonService({ appRoot });
    await service.openWorkspace(workspace);
    await expect(service.submitMessage({
      workspace,
      request: "Review this",
      idempotencyKey: "context-reused",
      contextReferences: [{ kind: "file", path: "package.json" }]
    })).rejects.toThrow("different context references");

    const snapshot = await service.snapshot(workspace);
    expect(snapshot.chat.filter((message) => message.round_id === "round-context-reused"))
      .toEqual([expect.objectContaining({
        context_references: [{ kind: "file", path: "README.md" }]
      })]);
  });
});

function route(): RouteDecision {
  return {
    mode: "complex" as const,
    reason: "test",
    source: "forced" as const,
    suggested_roles: ["judge", "actor", "critic"],
    judge_engine: "mock",
    actor_engine: "mock",
    critic_engine: "mock"
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timed out waiting for daemon event");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
