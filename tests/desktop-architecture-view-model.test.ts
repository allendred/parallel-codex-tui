import { describe, expect, it } from "vitest";
import {
  architectureCandidateRecoveryDelay,
  architectureCandidateSubmissionRun,
  architectureChangeCoverage,
  architectureCodeChanges,
  architectureDifference,
  architectureImpactDiffSourceIds,
  architectureNodeImpact,
  architectureReviewAttention,
  architectureRevisionProvenance,
  architectureRunCompletionSignal,
  architectureScopeLabel,
  architectureReferenceForNode,
  executionArchitectureTask,
  shouldFinalizeArchitectureCandidate,
  shouldAutomaticallyAnalyzeArchitecture
} from "../apps/desktop/src/renderer/src/architecture-view-model.js";
import {
  architectureCandidateIdempotencyKey,
  architectureCandidateSubmissionRoundId,
  type ArchitectureCandidateSnapshot,
  type ArchitectureModelSnapshot
} from "../apps/desktop/src/shared/architecture.js";
import type {
  DiffSource,
  TaskSnapshot
} from "../apps/desktop/src/renderer/src/types.js";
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

  it("automatically analyzes only a missing, idle Project model once", () => {
    const ready = {
      scope: "system" as const,
      status: "missing" as const,
      hasModel: false,
      loading: false,
      generating: false,
      generationDisabled: false,
      alreadyRequested: false
    };

    expect(shouldAutomaticallyAnalyzeArchitecture(ready)).toBe(true);
    expect(shouldAutomaticallyAnalyzeArchitecture({
      ...ready,
      scope: "execution"
    })).toBe(false);
    expect(shouldAutomaticallyAnalyzeArchitecture({
      ...ready,
      status: "ready"
    })).toBe(false);
    expect(shouldAutomaticallyAnalyzeArchitecture({
      ...ready,
      hasModel: true
    })).toBe(false);
    expect(shouldAutomaticallyAnalyzeArchitecture({
      ...ready,
      loading: true
    })).toBe(false);
    expect(shouldAutomaticallyAnalyzeArchitecture({
      ...ready,
      generating: true
    })).toBe(false);
    expect(shouldAutomaticallyAnalyzeArchitecture({
      ...ready,
      generationDisabled: true
    })).toBe(false);
    expect(shouldAutomaticallyAnalyzeArchitecture({
      ...ready,
      alreadyRequested: true
    })).toBe(false);
  });

  it("changes the Project refresh signal only when the latest run reaches a terminal state", () => {
    const running = runView("run-2", "running", "2026-07-28T01:02:00.000Z");
    const completed = runView(
      "run-1",
      "completed",
      "2026-07-28T01:01:00.000Z",
      "2026-07-28T01:01:01.000Z"
    );
    const failed = runView(
      "run-3",
      "failed",
      "2026-07-28T01:03:00.000Z",
      "2026-07-28T01:03:01.000Z"
    );

    expect(architectureRunCompletionSignal([running])).toBe("none");
    expect(architectureRunCompletionSignal([running, completed])).toBe(
      "run-1:completed:2026-07-28T01:01:01.000Z"
    );
    expect(architectureRunCompletionSignal([failed, completed, running])).toBe(
      "run-3:failed:2026-07-28T01:03:01.000Z"
    );
  });

  it("surfaces architecture drift and candidate review attention", () => {
    const current = architectureSnapshot({});
    const drift = {
      total: 3,
      addedCount: 1,
      removedCount: 1,
      changedCount: 1,
      added: ["src/new.ts"],
      removed: ["src/old.ts"],
      changed: ["src/app.ts"],
      truncated: false
    };
    const stale: ArchitectureModelSnapshot = {
      ...current,
      stale: true,
      memory: {
        revision: 4,
        capturedAt: "2026-07-28T01:00:00.000Z",
        historyCount: 4,
        state: "workspace-changed",
        drift
      }
    };
    const emptyUpdate = { candidate: null, rollback: null };

    expect(architectureReviewAttention(stale, emptyUpdate)).toEqual({
      kind: "drift",
      count: 3
    });
    expect(architectureReviewAttention(current, emptyUpdate)).toBeNull();
    expect(architectureReviewAttention(stale, {
      candidate: {
        version: 1,
        id: "candidate-1",
        createdAt: "2026-07-28T01:05:00.000Z",
        state: "ready",
        baseRevision: 4,
        sourceChanges: {
          total: 2,
          addedCount: 1,
          removedCount: 0,
          changedCount: 1,
          added: ["architecture/api.c4"],
          removed: [],
          changed: ["architecture/system.c4"],
          truncated: false
        },
        snapshot: current
      },
      rollback: null
    })).toEqual({
      kind: "candidate-ready",
      count: 2
    });
    expect(architectureReviewAttention(current, {
      candidate: {
        version: 1,
        id: "candidate-2",
        createdAt: "2026-07-28T01:06:00.000Z",
        state: "generating",
        baseRevision: 4,
        sourceChanges: {
          total: 0,
          addedCount: 0,
          removedCount: 0,
          changedCount: 0,
          added: [],
          removed: [],
          changed: [],
          truncated: false
        },
        snapshot: null
      },
      rollback: null
    })).toEqual({
      kind: "candidate-generating",
      count: 1
    });
  });

  it("resumes candidate finalization from its persisted Supervisor round after restart", () => {
    const candidate = generatingArchitectureCandidate("candidate-restart");
    const completed = {
      ...runView(
        "run-architecture",
        "completed",
        "2026-07-28T01:05:00.000Z",
        "2026-07-28T01:05:01.000Z"
      ),
      chat_round_id: candidate.submissionRoundId
    };
    const ready = {
      candidate,
      runs: [completed],
      previousRunCompletionSignal: null,
      runCompletionSignal: architectureRunCompletionSignal([completed]),
      hasActiveRun: false,
      now: Date.parse("2026-07-28T01:05:02.000Z")
    };

    expect(architectureCandidateIdempotencyKey(candidate.id)).toBe(
      "architecture:candidate-restart"
    );
    expect(candidate.submissionRoundId).toBe(
      architectureCandidateSubmissionRoundId(candidate.id)
    );
    expect(architectureCandidateSubmissionRun(candidate, [completed])?.run_id)
      .toBe("run-architecture");
    expect(shouldFinalizeArchitectureCandidate(ready)).toBe(true);
    expect(shouldFinalizeArchitectureCandidate({
      ...ready,
      runs: [{ ...completed, status: "running", finished_at: null }],
      hasActiveRun: true
    })).toBe(false);
    expect(shouldFinalizeArchitectureCandidate({
      ...ready,
      candidate: { ...candidate, state: "ready" }
    })).toBe(false);
  });

  it("waits for the bound run and recovers orphaned or legacy candidates", () => {
    const candidate = generatingArchitectureCandidate("candidate-orphan");
    const unrelated = runView(
      "run-unrelated",
      "completed",
      "2026-07-28T01:04:10.000Z",
      "2026-07-28T01:04:11.000Z"
    );
    const createdAt = Date.parse(candidate.createdAt);
    const waiting = {
      candidate,
      runs: [unrelated],
      previousRunCompletionSignal: null,
      runCompletionSignal: architectureRunCompletionSignal([unrelated]),
      hasActiveRun: false,
      now: createdAt + 30_000
    };

    expect(shouldFinalizeArchitectureCandidate(waiting)).toBe(false);
    expect(architectureCandidateRecoveryDelay(
      candidate,
      [unrelated],
      false,
      createdAt + 30_000
    )).toBe(30_000);
    expect(shouldFinalizeArchitectureCandidate({
      ...waiting,
      now: createdAt + 60_000
    })).toBe(true);

    const legacyCandidate = {
      ...candidate,
      submissionRoundId: undefined
    };
    expect(shouldFinalizeArchitectureCandidate({
      ...waiting,
      candidate: legacyCandidate,
      previousRunCompletionSignal: "run-old:completed:2026-07-28T01:03:00.000Z"
    })).toBe(true);
  });

  it("attributes an architecture revision to its terminal run and latest Task turn", () => {
    const task = taskSnapshot();
    const completed = runView(
      "run-architecture",
      "completed",
      "2026-07-28T01:03:00.000Z",
      "2026-07-28T01:03:01.000Z"
    );

    expect(architectureRevisionProvenance([completed], task)).toEqual({
      origin: "run",
      runId: "run-architecture",
      runStatus: "completed",
      taskId: "task-architecture",
      turnId: "0002",
      workerIds: ["actor-ui"]
    });
    expect(architectureRevisionProvenance([
      { ...completed, task_id: "another-task" }
    ], task)).toEqual({
      origin: "run",
      runId: "run-architecture",
      runStatus: "completed",
      taskId: "another-task",
      workerIds: []
    });
    expect(architectureRevisionProvenance([
      runView("run-running", "running", "2026-07-28T01:04:00.000Z")
    ], task)).toBeNull();
    const newer = runView(
      "run-newer",
      "failed",
      "2026-07-28T01:05:00.000Z",
      "2026-07-28T01:05:01.000Z"
    );
    expect(architectureRevisionProvenance(
      [completed, newer],
      task,
      completed.run_id
    )?.runId).toBe("run-architecture");
  });

  it("compares architecture revisions by stable node and view ids", () => {
    const before = architectureSnapshot({
      app: {
        id: "app",
        label: "应用 || App",
        kind: "system",
        description: "旧说明 || Old description",
        relationships: ["应用 读取 数据库 || App Reads Database"]
      },
      database: {
        id: "database",
        label: "数据库 || Database",
        kind: "system",
        relationships: ["应用 读取 数据库 || App Reads Database"]
      }
    }, [{ id: "index", title: "工程 || Project" }]);
    const after = architectureSnapshot({
      api: {
        id: "api",
        label: "接口 || API",
        kind: "component",
        relationships: []
      },
      app: {
        id: "app",
        label: "应用 || App",
        kind: "system",
        description: "新说明 || New description",
        relationships: ["应用 调用 接口 || App Calls API"]
      }
    }, [
      { id: "index", title: "系统全貌 || System landscape" },
      { id: "runtime", title: "运行时 || Runtime" }
    ]);

    expect(architectureDifference(before, after)).toEqual({
      nodes: [
        {
          id: "api",
          kind: "added",
          before: null,
          after: after.nodes.api,
          fields: []
        },
        {
          id: "database",
          kind: "removed",
          before: before.nodes.database,
          after: null,
          fields: []
        },
        {
          id: "app",
          kind: "changed",
          before: before.nodes.app,
          after: after.nodes.app,
          fields: ["description", "relationships"]
        }
      ],
      views: [
        {
          id: "runtime",
          kind: "added",
          beforeTitle: null,
          afterTitle: "运行时 || Runtime"
        },
        {
          id: "index",
          kind: "changed",
          beforeTitle: "工程 || Project",
          afterTitle: "系统全貌 || System landscape"
        }
      ]
    });
  });

  it("does not treat relationship ordering as an architecture change", () => {
    const before = architectureSnapshot({
      app: {
        id: "app",
        label: "App",
        kind: "system",
        relationships: ["App calls API", "App reads Store"]
      }
    });
    const after = architectureSnapshot({
      app: {
        ...before.nodes.app!,
        relationships: ["App reads Store", "App calls API"]
      }
    });

    expect(architectureDifference(before, after)).toEqual({ nodes: [], views: [] });
  });

  it("maps Workspace and attributed Worker changes back to architecture source paths", () => {
    const nodes: ArchitectureModelSnapshot["nodes"] = {
      application: {
        id: "application",
        label: "Application",
        kind: "system",
        sourcePath: "src/app.ts",
        relationships: []
      },
      ui: {
        id: "ui",
        label: "UI",
        kind: "component",
        sourcePath: "./src/ui",
        relationships: []
      },
      exactUi: {
        id: "exactUi",
        label: "UI entry",
        kind: "component",
        sourcePath: "src/ui/index.tsx",
        relationships: []
      }
    };
    const changes = architectureCodeChanges(nodes, [
      diffSource("workspace", "workspace", [
        diff("src/app.ts", 2, 1),
        diff("src/ui/index.tsx", 1, 0)
      ].join("\n")),
      diffSource("worker:actor-ui", "worker", diff("src/ui/index.tsx", 1, 0), "actor-ui"),
      diffSource("worker:old", "worker", diff("src/ignored.ts", 1, 0), "old-worker")
    ], ["actor-ui"]);

    expect(changes).toEqual([
      {
        id: "src/app.ts",
        path: "src/app.ts",
        additions: 2,
        deletions: 1,
        sourceIds: ["workspace"],
        workerIds: [],
        nodeIds: ["application"]
      },
      {
        id: "src/ui/index.tsx",
        path: "src/ui/index.tsx",
        additions: 1,
        deletions: 0,
        sourceIds: ["workspace", "worker:actor-ui"],
        workerIds: ["actor-ui"],
        nodeIds: ["exactUi", "ui"]
      }
    ]);
  });

  it("uses the previous path to map deleted or renamed files", () => {
    const nodes: ArchitectureModelSnapshot["nodes"] = {
      legacy: {
        id: "legacy",
        label: "Legacy API",
        kind: "component",
        sourcePath: "src/legacy.ts",
        relationships: []
      }
    };
    const renamed = [
      "diff --git a/src/legacy.ts b/src/api.ts",
      "similarity index 90%",
      "rename from src/legacy.ts",
      "rename to src/api.ts"
    ].join("\n");

    expect(architectureCodeChanges(nodes, [
      diffSource("workspace", "workspace", renamed)
    ])).toEqual([{
      id: "src/api.ts",
      path: "src/api.ts",
      previousPath: "src/legacy.ts",
      additions: 0,
      deletions: 0,
      sourceIds: ["workspace"],
      workerIds: [],
      nodeIds: ["legacy"]
    }]);
  });

  it("decodes Git-quoted Chinese paths before matching architecture nodes", () => {
    const nodes: ArchitectureModelSnapshot["nodes"] = {
      localized: {
        id: "localized",
        label: "Localized entry",
        kind: "component",
        sourcePath: "src/中文 文件.ts",
        relationships: []
      }
    };
    const quotedPath = "\\344\\270\\255\\346\\226\\207 \\346\\226\\207\\344\\273\\266.ts";
    const patch = [
      `diff --git "a/src/${quotedPath}" "b/src/${quotedPath}"`,
      `--- "a/src/${quotedPath}"`,
      `+++ "b/src/${quotedPath}"`,
      "@@ -1 +1 @@",
      "-old",
      "+new"
    ].join("\n");

    expect(architectureCodeChanges(nodes, [
      diffSource("workspace", "workspace", patch)
    ])[0]).toMatchObject({
      path: "src/中文 文件.ts",
      nodeIds: ["localized"]
    });
  });

  it("summarizes changed-file architecture coverage without overstating an empty diff", () => {
    expect(architectureChangeCoverage([])).toEqual({
      total: 0,
      mapped: 0,
      unmapped: 0,
      percentage: null,
      state: "empty"
    });
    expect(architectureChangeCoverage([
      codeChange("src/app.ts", ["app"]),
      codeChange("src/new.ts", [])
    ])).toEqual({
      total: 2,
      mapped: 1,
      unmapped: 1,
      percentage: 50,
      state: "partial"
    });
    expect(architectureChangeCoverage([
      codeChange("src/app.ts", ["app"])
    ])).toMatchObject({ percentage: 100, state: "complete" });
    expect(architectureChangeCoverage([
      codeChange("src/new.ts", [])
    ])).toMatchObject({ percentage: 0, state: "none" });
  });

  it("calculates direct architecture impact with relationship direction and changed files", () => {
    const nodes: ArchitectureModelSnapshot["nodes"] = {
      desktop: {
        id: "desktop",
        label: "桌面端 || Desktop",
        kind: "application",
        relationships: [
          "桌面端 调用 守护进程 || Desktop Calls Daemon",
          "启动器 打开 桌面端 || Launcher Opens Desktop"
        ],
        connections: [
          { nodeId: "daemon", direction: "outgoing", label: "调用 || Calls" },
          { nodeId: "daemon", direction: "outgoing", label: "监控 || Observes" },
          { nodeId: "launcher", direction: "incoming", label: "打开 || Opens" },
          { nodeId: "missing", direction: "incoming", label: "invalid" },
          { nodeId: "desktop", direction: "outgoing", label: "self" }
        ]
      },
      daemon: {
        id: "daemon",
        label: "守护进程 || Daemon",
        kind: "service",
        sourcePath: "src/daemon",
        relationships: []
      },
      launcher: {
        id: "launcher",
        label: "启动器 || Launcher",
        kind: "application",
        sourcePath: "src/bootstrap.ts",
        relationships: []
      }
    };

    const changes = [
      codeChange("src/daemon/service.ts", ["daemon"]),
      codeChange("src/daemon/protocol.ts", ["daemon"]),
      codeChange("src/bootstrap.ts", ["launcher"]),
      codeChange("src/unrelated.ts", [])
    ];
    const impact = architectureNodeImpact("desktop", nodes, changes);

    expect(impact).toEqual({
      incoming: [{
        nodeId: "launcher",
        direction: "incoming",
        relationshipLabels: ["打开 || Opens"],
        changedPaths: ["src/bootstrap.ts"]
      }],
      outgoing: [{
        nodeId: "daemon",
        direction: "outgoing",
        relationshipLabels: ["调用 || Calls", "监控 || Observes"],
        changedPaths: ["src/daemon/protocol.ts", "src/daemon/service.ts"]
      }],
      connectedNodeCount: 2,
      changedNodeCount: 2
    });
    expect(architectureImpactDiffSourceIds("desktop", impact, [
      {
        ...codeChange("src/desktop.ts", ["desktop"]),
        sourceIds: ["workspace", "worker:desktop"]
      },
      {
        ...codeChange("src/daemon/service.ts", ["daemon"]),
        sourceIds: ["workspace", "worker:daemon"]
      },
      {
        ...codeChange("src/bootstrap.ts", ["launcher"]),
        sourceIds: ["worker:launcher"]
      },
      {
        ...codeChange("src/unrelated.ts", ["unrelated"]),
        sourceIds: ["worker:unrelated"]
      }
    ], 3)).toEqual(["workspace", "worker:desktop", "worker:daemon"]);
    expect(architectureNodeImpact("legacy", {
      legacy: {
        id: "legacy",
        label: "Legacy",
        kind: "system",
        relationships: []
      }
    }, [])).toEqual({
      incoming: [],
      outgoing: [],
      connectedNodeCount: 0,
      changedNodeCount: 0
    });
    expect(architectureImpactDiffSourceIds("legacy", {
      incoming: [],
      outgoing: [],
      connectedNodeCount: 0,
      changedNodeCount: 0
    }, [], 0)).toEqual([]);
  });
});

function codeChange(path: string, nodeIds: string[]) {
  return {
    id: path,
    path,
    additions: 1,
    deletions: 0,
    sourceIds: ["workspace"],
    workerIds: [],
    nodeIds
  };
}

function diffSource(
  id: string,
  kind: DiffSource["kind"],
  text: string,
  workerId?: string
): DiffSource {
  return {
    id,
    kind,
    label: id,
    ...(workerId ? { workerId } : {}),
    text,
    truncated: false
  };
}

function diff(path: string, additions: number, deletions: number): string {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1 +1 @@",
    ...Array.from({ length: deletions }, (_, index) => `-old ${index}`),
    ...Array.from({ length: additions }, (_, index) => `+new ${index}`)
  ].join("\n");
}

function architectureSnapshot(
  nodes: ArchitectureModelSnapshot["nodes"],
  views: ArchitectureModelSnapshot["views"] = []
): ArchitectureModelSnapshot {
  return {
    version: 1,
    scope: "system",
    generatedAt: "2026-07-28T01:00:00.000Z",
    status: "ready",
    model: {},
    stale: false,
    defaultViewId: views[0]?.id ?? null,
    views,
    nodes,
    diagnostics: [],
    sourceFiles: [],
    memory: null
  };
}

function generatingArchitectureCandidate(id: string): ArchitectureCandidateSnapshot {
  return {
    version: 1,
    id,
    createdAt: "2026-07-28T01:04:00.000Z",
    state: "generating",
    submissionRoundId: architectureCandidateSubmissionRoundId(id),
    baseRevision: 4,
    sourceChanges: {
      total: 0,
      addedCount: 0,
      removedCount: 0,
      changedCount: 0,
      added: [],
      removed: [],
      changed: [],
      truncated: false
    },
    snapshot: null
  };
}

function runView(
  run_id: string,
  status: "running" | "completed" | "failed" | "cancelled",
  updated_at: string,
  finished_at: string | null = null
) {
  return {
    run_id,
    kind: "submit",
    status,
    control: "run",
    task_id: "task-architecture",
    created_at: "2026-07-28T01:00:00.000Z",
    updated_at,
    finished_at,
    process_active: status === "running"
  } as const;
}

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
