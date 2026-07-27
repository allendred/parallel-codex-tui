import { describe, expect, it } from "vitest";
import {
  defaultWorkspaceUiState,
  loadWorkspaceUiState,
  normalizeWorkspaceUiState,
  resolveWorkspaceUiState,
  saveWorkspaceUiState,
  workspaceUiStorageKey
} from "../apps/desktop/src/renderer/src/workspace-ui-state.js";
import type { TaskSummary } from "../apps/desktop/src/renderer/src/types.js";
import type { StorageLike } from "../apps/desktop/src/renderer/src/workbench-state.js";

describe("desktop Workspace UI state", () => {
  it("repairs malformed persisted navigation", () => {
    expect(loadWorkspaceUiState(null, "/tmp/project")).toBeNull();
    expect(normalizeWorkspaceUiState({
      selectedTaskId: 42,
      recentTaskId: "task-2",
      selectedWorkerByTask: {
        "": "worker-empty-task",
        "task-1": 42,
        "task-2": "critic-claude-2"
      },
      view: "terminal",
      navOpen: "yes"
    })).toEqual({
      selectedTaskId: null,
      recentTaskId: "task-2",
      selectedWorkerByTask: {
        "task-2": "critic-claude-2"
      },
      view: "chat",
      navOpen: true
    });
    expect(normalizeWorkspaceUiState(null)).toEqual(defaultWorkspaceUiState);
  });

  it("persists navigation independently for each Workspace", () => {
    const storage = memoryStorage();
    saveWorkspaceUiState(storage, "/tmp/one", {
      selectedTaskId: "task-1",
      recentTaskId: "task-1",
      selectedWorkerByTask: {
        "task-1": "actor-codex-1"
      },
      view: "workers",
      navOpen: false
    });

    expect(loadWorkspaceUiState(storage, "/tmp/one")).toEqual({
      selectedTaskId: "task-1",
      recentTaskId: "task-1",
      selectedWorkerByTask: {
        "task-1": "actor-codex-1"
      },
      view: "workers",
      navOpen: false
    });
    expect(loadWorkspaceUiState(storage, "/tmp/two")).toBeNull();
    expect(workspaceUiStorageKey("/tmp/one")).not.toBe(workspaceUiStorageKey("/tmp/two"));
  });

  it("restores a valid task and its view when the daemon has no active task", () => {
    expect(resolveWorkspaceUiState(null, [task("task-1")], {
      selectedTaskId: "task-1",
      recentTaskId: "task-1",
      selectedWorkerByTask: {
        "task-1": "critic-claude-1"
      },
      view: "workers",
      navOpen: false
    })).toEqual({
      selectedTaskId: "task-1",
      recentTaskId: "task-1",
      selectedWorkerByTask: {
        "task-1": "critic-claude-1"
      },
      view: "workers",
      navOpen: false
    });
  });

  it("restores the Workspace-scoped Architecture view without an active Task", () => {
    expect(resolveWorkspaceUiState(null, [], {
      selectedTaskId: null,
      recentTaskId: null,
      selectedWorkerByTask: {},
      view: "architecture",
      navOpen: true
    })).toEqual({
      selectedTaskId: null,
      recentTaskId: null,
      selectedWorkerByTask: {},
      view: "architecture",
      navOpen: true
    });
  });

  it("keeps the daemon selection authoritative and ignores archived tasks", () => {
    expect(resolveWorkspaceUiState("task-2", [
      task("task-1", "2026-01-01T00:00:00.000Z"),
      task("task-2")
    ], {
      selectedTaskId: "task-1",
      recentTaskId: "task-1",
      selectedWorkerByTask: {
        "task-1": "actor-codex-1",
        "task-2": "critic-claude-2",
        "task-missing": "actor-codex-9"
      },
      view: "plan",
      navOpen: true
    })).toMatchObject({
      selectedTaskId: "task-2",
      selectedWorkerByTask: {
        "task-2": "critic-claude-2"
      }
    });

    expect(resolveWorkspaceUiState(null, [
      task("task-1", "2026-01-01T00:00:00.000Z")
    ], {
      selectedTaskId: "task-1",
      recentTaskId: "task-1",
      selectedWorkerByTask: {
        "task-1": "actor-codex-1"
      },
      view: "workers",
      navOpen: true
    })).toEqual({
      selectedTaskId: null,
      recentTaskId: null,
      selectedWorkerByTask: {},
      view: "chat",
      navOpen: true
    });
  });
});

function task(id: string, archivedAt?: string): TaskSummary {
  return {
    id,
    title: id,
    created_at: "2026-01-01T00:00:00.000Z",
    cwd: "/tmp/project",
    mode: "complex",
    status: "done",
    archived_at: archivedAt,
    turnCount: 1,
    workerCount: 2,
    nativeSessionCount: 2
  };
}

function memoryStorage(): StorageLike {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); }
  };
}
