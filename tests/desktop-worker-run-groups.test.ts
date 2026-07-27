import { describe, expect, it } from "vitest";
import {
  groupWorkerRunsForDisplay,
  preferredWorkerForCurrentView,
  resumedWorkerRecordIds,
  workerStateDisplayLabel,
  workerRunContinuityById,
  workerTurnExecutionSummary,
  workerRunsInTurn
} from "../apps/desktop/src/renderer/src/worker-run-groups.js";
import type { WorkerDetail } from "../apps/desktop/src/renderer/src/types.js";
import { createTranslator } from "../apps/desktop/src/renderer/src/i18n.js";

describe("desktop Worker run groups", () => {
  it("organizes a feature turn into planning, feature and verification phases", () => {
    const workers = [
      worker("judge-2", "judge", "Requirements and acceptance"),
      worker("actor-a", "actor", "Keyboard input", "feature-a"),
      worker("actor-b", "actor", "Gameplay", "feature-b"),
      worker("critic-a", "critic", "Keyboard input", "feature-a"),
      worker("critic-b", "critic", "Gameplay", "feature-b"),
      worker("critic-wave", "critic", "Wave 1/1"),
      worker("judge-final", "judge", "Turn 2 final")
    ];

    expect(groupWorkerRunsForDisplay(workers).map((group) => ({
      id: group.id,
      kind: group.kind,
      label: group.label,
      workers: group.workers.map((item) => item.id)
    }))).toEqual([
      {
        id: "planning",
        kind: "planning",
        label: "需求规划",
        workers: ["judge-2"]
      },
      {
        id: "feature:feature-a",
        kind: "feature",
        label: "Keyboard input",
        workers: ["actor-a", "critic-a"]
      },
      {
        id: "feature:feature-b",
        kind: "feature",
        label: "Gameplay",
        workers: ["actor-b", "critic-b"]
      },
      {
        id: "verification",
        kind: "verification",
        label: "集成验收",
        workers: ["critic-wave", "judge-final"]
      }
    ]);
  });

  it("marks only later records that continue an existing native session", () => {
    const first = worker("judge-1", "judge", "Planning");
    const resumed = worker("judge-2", "judge", "Planning");
    const fresh = worker("actor-2", "actor", "Feature", "feature-a");
    first.nativeSession = nativeSession("session-judge");
    resumed.nativeSession = nativeSession("session-judge");
    fresh.nativeSession = nativeSession("session-actor");

    expect([...resumedWorkerRecordIds([first, resumed, fresh])]).toEqual(["judge-2"]);
  });

  it("selects only runs from the requested Turn", () => {
    const first = worker("actor-1", "actor", "Feature", "feature-a", "0001");
    const second = worker("actor-2", "actor", "Feature", "feature-a", "0002");
    expect(workerRunsInTurn([first, second], "0002").map((item) => item.id)).toEqual(["actor-2"]);
    expect(workerRunsInTurn([first, second], null)).toEqual([]);
  });

  it("counts logical Actor and Critic workers separately from execution records", () => {
    const workers = [
      worker("judge-2", "judge", "Requirements", undefined, "0002"),
      worker("actor-alpha", "actor", "Alpha", "0002-alpha", "0002", "running"),
      worker("critic-alpha", "critic", "Alpha", "0002-alpha", "0002", "waiting"),
      worker("critic-wave", "critic", "Wave 1/1", undefined, "0002"),
      worker("judge-final", "judge", "Turn 2 final", undefined, "0002")
    ];

    expect(workerTurnExecutionSummary(workers, "0002")).toEqual({
      logicalWorkers: 2,
      activeWorkers: 2,
      executionRuns: 5
    });
  });

  it("tracks run numbers for one logical worker across turns", () => {
    const first = worker("actor-alpha-1", "actor", "Alpha", "0001-alpha", "0001");
    const second = worker("actor-alpha-2", "actor", "Alpha", "0002-alpha", "0002");
    const beta = worker("actor-beta-2", "actor", "Beta", "0002-beta", "0002");

    expect(Object.fromEntries(workerRunContinuityById([first, second, beta]))).toEqual({
      "actor-alpha-1": {
        logicalId: "actor:feature:alpha",
        runNumber: 1,
        runCount: 2
      },
      "actor-alpha-2": {
        logicalId: "actor:feature:alpha",
        runNumber: 2,
        runCount: 2
      },
      "actor-beta-2": {
        logicalId: "actor:feature:beta",
        runNumber: 1,
        runCount: 1
      }
    });
  });

  it("localizes generated phase labels without translating Feature titles", () => {
    const workers = [
      worker("judge-2", "judge", "Requirements"),
      worker("actor-a", "actor", "Keyboard input", "feature-a"),
      worker("judge-final", "judge", "Turn 2 final")
    ];

    expect(groupWorkerRunsForDisplay(workers, createTranslator("en-US")).map((group) => group.label))
      .toEqual(["Requirements planning", "Keyboard input", "Integration verification"]);
  });

  it("presents buffered workers as running while preserving real startup states", () => {
    const buffered = worker("critic-buffered", "critic", "Review", "feature-a", "0002", "starting");
    buffered.phase = "process-buffered";
    const launching = worker("actor-starting", "actor", "Build", "feature-b", "0002", "starting");
    launching.phase = "process-starting";

    expect(workerStateDisplayLabel(buffered)).toBe("运行中");
    expect(workerStateDisplayLabel(buffered, createTranslator("en-US"))).toBe("Running");
    expect(workerStateDisplayLabel(launching)).toBe("启动中");
  });

  it("prefers a visible feature pair unless another phase needs attention", () => {
    const planning = worker("judge-plan", "judge", "Requirements");
    const actor = worker("actor-a", "actor", "Keyboard input", "feature-a");
    const critic = worker("critic-a", "critic", "Keyboard input", "feature-a");
    const verification = worker("judge-final", "judge", "Turn 2 final");

    expect(preferredWorkerForCurrentView([planning, actor, critic, verification])?.id)
      .toBe("critic-a");

    verification.state = "failed";
    expect(preferredWorkerForCurrentView([planning, actor, critic, verification])?.id)
      .toBe("judge-final");
  });
});

function worker(
  id: string,
  role: WorkerDetail["role"],
  featureTitle: string,
  featureId?: string,
  turnId = "0002",
  state: WorkerDetail["state"] = "done"
): WorkerDetail {
  return {
    id,
    turnId,
    ...(featureId ? { featureId } : {}),
    featureTitle,
    role,
    engine: "codex",
    model: "",
    state,
    phase: "done",
    summary: "",
    lastActivityAt: "2026-07-23T00:00:00.000Z",
    dir: `/tmp/${id}`,
    statusPath: `/tmp/${id}/status.json`,
    outputLogPath: `/tmp/${id}/output.log`,
    nativeSession: null
  };
}

function nativeSession(sessionId: string): NonNullable<WorkerDetail["nativeSession"]> {
  return {
    sessionId,
    cwd: "/tmp/project",
    writableDirs: [],
    createdAt: "2026-07-23T00:00:00.000Z",
    lastUsedAt: "2026-07-23T00:00:00.000Z",
    source: "test"
  };
}
