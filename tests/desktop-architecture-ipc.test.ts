import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  normalizeArchitectureProvenance,
  normalizeArchitectureRevision,
  normalizeArchitectureWorkspace,
  normalizeExecutionArchitectureTask,
  resolveArchitectureWorkspaceSource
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

  it("resolves only Workspace-relative architecture source paths", () => {
    expect(resolveArchitectureWorkspaceSource("/tmp/project", "src/app.ts")).toBe(
      "/tmp/project/src/app.ts"
    );
    expect(resolveArchitectureWorkspaceSource("/tmp/project", ".")).toBe("/tmp/project");
    for (const value of ["../secret", "/etc/passwd", "", "\0bad"]) {
      expect(() => resolveArchitectureWorkspaceSource("/tmp/project", value)).toThrow(
        "Architecture source path"
      );
    }
  });

  it("normalizes bounded run provenance and rejects malformed values", () => {
    expect(normalizeArchitectureProvenance({
      origin: "run",
      runId: "run-1",
      runStatus: "completed",
      taskId: "task-1",
      turnId: "0002",
      workerIds: ["actor-1", "critic-1", "actor-1"]
    })).toEqual({
      origin: "run",
      runId: "run-1",
      runStatus: "completed",
      taskId: "task-1",
      turnId: "0002",
      workerIds: ["actor-1", "critic-1"]
    });
    expect(normalizeArchitectureProvenance(null)).toBeUndefined();
    expect(() => normalizeArchitectureProvenance({
      origin: "run",
      runId: "",
      runStatus: "running",
      workerIds: []
    })).toThrow("Architecture provenance");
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

  it("exposes the complete architecture candidate transaction IPC surface", async () => {
    const [preload, main] = await Promise.all([
      readFile(new URL("../apps/desktop/src/preload/index.ts", import.meta.url), "utf8"),
      readFile(new URL("../apps/desktop/src/main/index.ts", import.meta.url), "utf8")
    ]);
    for (const channel of [
      "architecture:update-state",
      "architecture:update-begin",
      "architecture:update-finalize",
      "architecture:update-apply",
      "architecture:update-discard",
      "architecture:update-rollback"
    ]) {
      expect(preload).toContain(channel);
      expect(main).toContain(channel);
    }
  });
});
