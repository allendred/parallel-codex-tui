import { describe, expect, it } from "vitest";
import {
  architectureScopeLabel,
  architectureReferenceForNode,
  executionArchitectureTask
} from "../apps/desktop/src/renderer/src/architecture-view-model.js";
import type { TaskSnapshot } from "../apps/desktop/src/renderer/src/types.js";
import { createTranslator } from "../apps/desktop/src/renderer/src/i18n.js";

describe("desktop Architecture view model", () => {
  it("converts the active Task into the bounded Execution DTO", () => {
    const task = taskSnapshot();

    expect(executionArchitectureTask(task)).toEqual({
      id: "task-architecture",
      title: "Architecture integration",
      status: "critic_running",
      features: [{
        id: "feature-ui",
        title: "Architecture UI",
        description: "Render System and Execution diagrams",
        dependsOn: ["feature-service"],
        turnId: "0002",
        state: "critic_running"
      }],
      workers: [{
        id: "actor-ui",
        turnId: "0002",
        featureId: "feature-ui",
        featureTitle: "Architecture UI",
        role: "actor",
        engine: "codex",
        model: "gpt-5.6",
        state: "done",
        phase: "implementation",
        summary: "UI complete"
      }]
    });
    expect(executionArchitectureTask(null)).toBeNull();
  });

  it("creates an architecture context reference from a selected node", () => {
    expect(architectureReferenceForNode("system", {
      id: "desktop.renderer",
      label: "Renderer",
      kind: "component",
      description: "React application",
      sourcePath: "architecture/system.c4",
      relationships: ["Renderer calls Local daemon"]
    }, {
      revision: 3,
      capturedAt: "2026-07-26T05:00:00.000Z",
      historyCount: 3,
      state: "historical"
    })).toEqual({
      kind: "architecture",
      scope: "system",
      nodeId: "desktop.renderer",
      label: "Renderer",
      description: "React application",
      sourcePath: "architecture/system.c4",
      relationships: ["Renderer calls Local daemon"],
      memoryRevision: 3,
      memoryState: "historical",
      memoryCapturedAt: "2026-07-26T05:00:00.000Z"
    });
  });

  it("presents the persisted system scope as the current Project", () => {
    expect(architectureScopeLabel("system")).toBe("工程");
    expect(architectureScopeLabel("execution")).toBe("执行");
    expect(architectureScopeLabel("system", createTranslator("en-US"))).toBe("Project");
    expect(architectureScopeLabel("execution", createTranslator("en-US"))).toBe("Execution");
  });
});

function taskSnapshot(): TaskSnapshot {
  return {
    version: 1,
    generatedAt: "2026-07-24T00:00:00.000Z",
    details: {
      task: {
        id: "task-architecture",
        title: "Architecture integration",
        created_at: "2026-07-24T00:00:00.000Z",
        cwd: "/tmp/project",
        mode: "complex",
        status: "critic_running",
        turnCount: 2,
        workerCount: 1,
        nativeSessionCount: 1
      },
      projectName: "project",
      projectPath: "/tmp/project",
      turns: [],
      workers: [{
        id: "actor-ui",
        turnId: "0002",
        featureId: "feature-ui",
        featureTitle: "Architecture UI",
        role: "actor",
        engine: "codex",
        model: "gpt-5.6",
        state: "done",
        phase: "implementation",
        summary: "UI complete",
        lastActivityAt: "2026-07-24T00:01:00.000Z",
        dir: "/tmp/project/.parallel-codex/workers/actor-ui",
        statusPath: "/tmp/status.json",
        outputLogPath: "/tmp/output.log",
        nativeSession: null
      }]
    },
    collaboration: {
      taskId: "task-architecture",
      features: [{
        id: "feature-ui",
        title: "Architecture UI",
        description: "Render System and Execution diagrams",
        dependsOn: ["feature-service"],
        turnId: "0002",
        state: "critic_running",
        updatedAt: "2026-07-24T00:01:00.000Z",
        findings: 0,
        replies: 0
      }],
      events: []
    },
    canRetry: false
  };
}
