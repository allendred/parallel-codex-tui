import { describe, expect, it } from "vitest";
import { messagesForView } from "../apps/desktop/src/renderer/src/chat-history.js";
import type {
  ChatRecord,
  TaskSnapshot,
  WorkspaceSnapshot
} from "../apps/desktop/src/renderer/src/types.js";

describe("desktop chat history", () => {
  it("isolates the active Main conversation", () => {
    const snapshot = workspaceSnapshot([
      chat("legacy", undefined, undefined),
      chat("first", undefined, "conversation-first"),
      chat("active", undefined, "conversation-active"),
      chat("task", "task-one", undefined)
    ], null, "conversation-active");

    expect(messagesForView(snapshot, null).map((message) => message.text)).toEqual(["active"]);
  });

  it("recovers missing task requests from turn files without duplicating persisted requests", () => {
    const taskId = "task-one";
    const snapshot = workspaceSnapshot([
      chat("Already persisted", taskId, undefined, "2026-07-01T10:00:00.000Z"),
      chat("Agent response", taskId, undefined, "2026-07-01T10:02:00.000Z", "system")
    ], taskId, null);
    const task = taskSnapshot(taskId, [
      { turnId: "0001", createdAt: "2026-07-01T10:00:00.000Z", request: "Already   persisted", workers: [] },
      {
        turnId: "0002",
        createdAt: "2026-07-01T11:00:00.000Z",
        request: "Recovered request",
        workers: [],
        contextReferences: [{ kind: "file", path: "src/input.ts" }]
      }
    ]);

    const messages = messagesForView(snapshot, task);
    expect(messages.map((message) => message.text)).toEqual([
      "Already persisted",
      "Agent response",
      "Recovered request"
    ]);
    expect(messages.at(-1)?.recovered).toBe(true);
    expect(messages.at(-1)?.context_references).toEqual([
      { kind: "file", path: "src/input.ts" }
    ]);
  });

  it("moves an initial complex request from Main into the task by round id", () => {
    const taskId = "task-one";
    const records: ChatRecord[] = [
      { ...chat("Build it", undefined, "conversation-active"), round_id: "round-one" },
      { ...chat("Completed", taskId, undefined, "2026-07-01T10:02:00.000Z", "system"), round_id: "round-one" }
    ];
    const taskView = workspaceSnapshot(records, taskId, "conversation-active");
    const mainView = workspaceSnapshot(records, null, "conversation-active");

    expect(messagesForView(taskView, taskSnapshot(taskId, [])).map((message) => message.text))
      .toEqual(["Build it", "Completed"]);
    expect(messagesForView(mainView, null)).toEqual([]);
  });

  it("recovers repeated requests by occurrence instead of hiding later turns", () => {
    const taskId = "task-one";
    const snapshot = workspaceSnapshot([chat("Continue", taskId)], taskId, null);
    const task = taskSnapshot(taskId, [
      { turnId: "0001", createdAt: "2026-07-01T10:00:00.000Z", request: "Continue", workers: [] },
      { turnId: "0002", createdAt: "2026-07-01T11:00:00.000Z", request: "Continue", workers: [] }
    ]);

    const messages = messagesForView(snapshot, task);
    expect(messages.map((message) => message.text)).toEqual(["Continue", "Continue"]);
    expect(messages.filter((message) => message.recovered)).toHaveLength(1);
  });
});

function chat(
  text: string,
  taskId?: string,
  conversationId?: string,
  time = "2026-07-01T10:00:00.000Z",
  from: ChatRecord["from"] = "user"
): ChatRecord {
  return {
    time,
    from,
    text,
    ...(taskId ? { task_id: taskId } : {}),
    ...(conversationId ? { conversation_id: conversationId } : {})
  };
}

function workspaceSnapshot(
  messages: ChatRecord[],
  activeTaskId: string | null,
  activeMainConversationId: string | null
): WorkspaceSnapshot {
  return {
    version: 1,
    generatedAt: "2026-07-01T12:00:00.000Z",
    workspace: { path: "/tmp/project", name: "project", exists: true, lastUsedAt: null, open: true },
    activeTaskId,
    activeMainConversationId,
    tasks: [],
    chat: messages,
    runs: [],
    roles: {
      baseline: roleSelection(),
      future: roleSelection(),
      next: null,
      task: null,
      activeTurn: null,
      providers: []
    },
    roleTargets: {
      main: { engine: "codex", model: "", provider: "" },
      judge: { engine: "codex", model: "", provider: "" },
      actor: { engine: "codex", model: "", provider: "" },
      critic: { engine: "claude", model: "", provider: "" }
    }
  };
}

function taskSnapshot(taskId: string, turns: TaskSnapshot["details"]["turns"]): TaskSnapshot {
  return {
    version: 1,
    generatedAt: "2026-07-01T12:00:00.000Z",
    details: {
      task: {
        id: taskId,
        title: "Task",
        created_at: "2026-07-01T10:00:00.000Z",
        cwd: "/tmp/project",
        mode: "complex",
        status: "failed",
        turnCount: turns.length,
        workerCount: 0,
        nativeSessionCount: 0
      },
      projectName: "project",
      projectPath: "/tmp/project",
      turns,
      workers: []
    },
    collaboration: { taskId, features: [], events: [] },
    canRetry: true
  };
}

function roleSelection() {
  return {
    main: { engine: "codex", model: "" },
    judge: { engine: "codex", model: "" },
    actor: { engine: "codex", model: "" },
    critic: { engine: "claude", model: "" }
  } as const;
}
