import { describe, expect, it } from "vitest";
import {
  normalizeArchitectureRevision,
  normalizeArchitectureWorkspace,
  normalizeExecutionArchitectureTask
} from "../apps/desktop/src/main/architecture-ipc.js";
import type { ArchitectureExecutionTask } from "../apps/desktop/src/shared/architecture.js";

const task: ArchitectureExecutionTask = {
  id: "task-1",
  title: "Architecture",
  status: "running",
  features: [],
  workers: []
};

describe("desktop architecture IPC validation", () => {
  it("accepts a non-empty Workspace path", () => {
    expect(normalizeArchitectureWorkspace("/tmp/project")).toBe("/tmp/project");
  });

  it("rejects empty or non-string Workspace values", () => {
    expect(() => normalizeArchitectureWorkspace("   ")).toThrow("Workspace path");
    expect(() => normalizeArchitectureWorkspace(null)).toThrow("Workspace path");
  });

  it("accepts a bounded Execution task snapshot", () => {
    expect(normalizeExecutionArchitectureTask(task)).toBe(task);
  });

  it("accepts only bounded positive integer architecture revisions", () => {
    expect(normalizeArchitectureRevision(12)).toBe(12);
    for (const value of [0, -1, 1.5, "12", 1_000_000, null]) {
      expect(() => normalizeArchitectureRevision(value)).toThrow("Architecture revision");
    }
  });

  it("rejects malformed and oversized Execution task snapshots", () => {
    expect(() => normalizeExecutionArchitectureTask({ ...task, workers: null })).toThrow(
      "Execution architecture task"
    );
    expect(() => normalizeExecutionArchitectureTask({
      ...task,
      title: "x".repeat(1024 * 1024 + 1)
    })).toThrow("no larger than 1 MiB");
  });
});
