import { describe, expect, it } from "vitest";
import {
  collectControlCenterRuns,
  controlCenterEntryTone,
  sortControlCenterEntries,
  summarizeControlCenter,
  type ControlCenterEntry
} from "../apps/desktop/src/renderer/src/control-center.js";
import type {
  ControlCenterWorkspaceState,
  RunView,
  TaskSummary,
  WorkspaceSummary
} from "../apps/desktop/src/renderer/src/types.js";

describe("desktop Control Center", () => {
  it("summarizes only visible tasks and non-terminal runs across Workspaces", () => {
    const entries = [
      entry("/work/one", {
        tasks: [
          task("task-one", "actor_running", 3),
          task("task-archived", "done", 7, "2026-07-01T00:00:00.000Z")
        ],
        runs: [
          run("run-live", "running", "task-one"),
          run("run-done", "completed", "task-one")
        ]
      }),
      entry("/work/two", {
        tasks: [task("task-two", "failed", 2)],
        runs: []
      })
    ];

    expect(summarizeControlCenter(entries)).toEqual({
      workspaceCount: 2,
      taskCount: 2,
      workerCount: 5,
      activeRunCount: 1,
      attentionTaskCount: 1
    });
    expect(collectControlCenterRuns(entries).map((item) => item.run.run_id)).toEqual(["run-live"]);
  });

  it("keeps running Workspaces ahead of the current and recently used Workspaces", () => {
    const current = entry("/work/current", { tasks: [], runs: [] });
    const live = entry("/work/live", {
      tasks: [task("task-live", "actor_running", 2)],
      runs: [run("run-live", "queued", "task-live")]
    });
    const failed = entry("/work/failed", {
      tasks: [task("task-failed", "failed", 1)],
      runs: []
    });

    expect(sortControlCenterEntries([failed, current, live], current.workspace.path)
      .map((item) => item.workspace.path)).toEqual([
      "/work/live",
      "/work/current",
      "/work/failed"
    ]);
    expect(controlCenterEntryTone(live)).toBe("active");
    expect(controlCenterEntryTone(failed)).toBe("danger");
  });

  it("surfaces an unreadable Workspace without losing the rest of the overview", () => {
    const unavailable = entry("/work/missing", null);
    unavailable.error = "Workspace unavailable";

    expect(summarizeControlCenter([unavailable]).workspaceCount).toBe(1);
    expect(controlCenterEntryTone(unavailable)).toBe("danger");
  });
});

function entry(
  path: string,
  data: { tasks: TaskSummary[]; runs: RunView[] } | null
): ControlCenterEntry {
  const workspace: WorkspaceSummary = {
    path,
    name: path.split("/").at(-1) ?? path,
    exists: true,
    lastUsedAt: "2026-07-20T10:00:00.000Z",
    open: true
  };
  return {
    workspace,
    snapshot: data ? {
      generatedAt: "2026-07-20T10:00:00.000Z",
      activeTaskId: data.tasks[0]?.id ?? null,
      tasks: data.tasks,
      runs: data.runs,
      roleTargets: {
        main: target("codex"),
        judge: target("codex"),
        actor: target("codex"),
        critic: target("claude")
      }
    } satisfies ControlCenterWorkspaceState : null,
    error: null
  };
}

function task(
  id: string,
  status: TaskSummary["status"],
  workerCount: number,
  archived_at?: string
): TaskSummary {
  return {
    id,
    title: id,
    created_at: "2026-07-20T09:00:00.000Z",
    cwd: `/work/${id}`,
    mode: "complex",
    status,
    archived_at,
    turnCount: 1,
    workerCount,
    nativeSessionCount: workerCount
  };
}

function run(id: string, status: RunView["status"], task_id: string): RunView {
  return {
    run_id: id,
    kind: "handle-request",
    status,
    control: "controlled",
    task_id,
    created_at: "2026-07-20T09:10:00.000Z",
    updated_at: "2026-07-20T09:20:00.000Z",
    finished_at: status === "completed" ? "2026-07-20T09:20:00.000Z" : null,
    process_active: status === "running"
  };
}

function target(engine: string) {
  return { engine, model: "model", provider: engine };
}
