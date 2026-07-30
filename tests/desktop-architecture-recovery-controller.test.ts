import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ArchitectureService } from "../apps/desktop/src/main/architecture-service.js";
import {
  ArchitectureRecoveryController,
  runArchitectureRecoveryCycle,
  type ArchitectureRecoveryApi,
  type ArchitectureRecoveryInput
} from "../apps/desktop/src/renderer/src/architecture-recovery-controller.js";
import {
  architectureCandidateSubmissionRoundId,
  type ArchitectureCandidateSnapshot,
  type ArchitectureModelSnapshot,
  type ArchitectureRevisionProvenance,
  type ArchitectureUpdateState
} from "../apps/desktop/src/shared/architecture.js";
import {
  architectureRunCompletionSignal
} from "../apps/desktop/src/renderer/src/architecture-view-model.js";
import type { RunView } from "../apps/desktop/src/renderer/src/types.js";

describe("desktop Architecture recovery controller", () => {
  it("recovers the exact completed candidate Run after an application restart", async () => {
    const candidate = generatingCandidate("candidate-restart");
    const completed = runView("run-architecture", "completed", {
      chatRoundId: candidate.submissionRoundId
    });
    const harness = recoveryApi({ candidate, rollback: null });
    const phases: string[] = [];

    const result = await runArchitectureRecoveryCycle(
      recoveryInput([completed], {
        previousRunCompletionSignal: null
      }),
      harness.api,
      (status) => phases.push(status.phase)
    );

    expect(result.finalized).toBe(true);
    expect(result.status).toMatchObject({
      phase: "review-ready",
      candidateId: candidate.id,
      runId: completed.run_id,
      runStatus: "completed"
    });
    expect(phases).toEqual(["finalizing"]);
    expect(harness.finalize).toHaveBeenCalledTimes(1);
    expect(harness.finalize).toHaveBeenCalledWith("/workspace", {
      origin: "run",
      runId: completed.run_id,
      runStatus: "completed",
      taskId: "task-architecture",
      workerIds: []
    } satisfies ArchitectureRevisionProvenance);
  });

  it("recovers a persisted candidate through a real ArchitectureService restart", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-recovery-restart-"));
    const architectureDirectory = join(workspace, "architecture");
    const sourcePath = join(architectureDirectory, "system.c4");
    try {
      await mkdir(architectureDirectory, { recursive: true });
      await writeFile(sourcePath, validSystemSource("Accepted"), "utf8");
      const beforeCrash = new ArchitectureService();
      await beforeCrash.loadSystem(workspace);
      const pending = await beforeCrash.beginSystemUpdate(workspace);
      const candidate = pending.candidate!;
      await writeFile(sourcePath, validSystemSource("Recovered candidate"), "utf8");

      const afterRestart = new ArchitectureService();
      const api: ArchitectureRecoveryApi = {
        loadSystemArchitecture: (
          path,
          refresh,
          provenance
        ) => afterRestart.loadSystem(path, refresh, provenance),
        loadSystemArchitectureUpdate: (path) => afterRestart.loadSystemUpdate(path),
        finalizeSystemArchitectureUpdate: (
          path,
          provenance
        ) => afterRestart.finalizeSystemUpdate(path, provenance)
      };
      const completed = runView("run-after-restart", "completed", {
        chatRoundId: candidate.submissionRoundId
      });
      const result = await new ArchitectureRecoveryController(api).run({
        ...recoveryInput([completed]),
        workspace,
        previousRunCompletionSignal: null
      });

      expect(result.finalized).toBe(true);
      expect(result.update.candidate).toMatchObject({
        id: candidate.id,
        state: "ready",
        provenance: {
          runId: completed.run_id,
          runStatus: "completed"
        }
      });
      expect(await readFile(sourcePath, "utf8")).toContain("'Accepted'");
      expect(await readFile(sourcePath, "utf8")).not.toContain("'Recovered candidate'");
      await expect(afterRestart.loadSystemUpdate(workspace)).resolves.toMatchObject({
        candidate: {
          id: candidate.id,
          state: "ready"
        }
      });
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("shows the bound Run and waits without using an unrelated terminal Run", async () => {
    const candidate = generatingCandidate("candidate-wait");
    const bound = runView("run-bound", "running", {
      chatRoundId: candidate.submissionRoundId
    });
    const unrelated = runView("run-unrelated", "completed");
    const harness = recoveryApi({ candidate, rollback: null });

    const result = await runArchitectureRecoveryCycle(
      recoveryInput([unrelated, bound], {
        hasActiveRun: true,
        now: Date.parse(candidate.createdAt) + 30_000
      }),
      harness.api
    );

    expect(result.finalized).toBe(false);
    expect(result.status).toMatchObject({
      phase: "waiting-run",
      candidateId: candidate.id,
      runId: bound.run_id,
      runStatus: "running"
    });
    expect(harness.finalize).not.toHaveBeenCalled();
  });

  it("waits for unrelated active work before finalizing a completed candidate Run", async () => {
    const candidate = generatingCandidate("candidate-active");
    const completed = runView("run-bound", "completed", {
      chatRoundId: candidate.submissionRoundId
    });
    const active = runView("run-other", "running");
    const harness = recoveryApi({ candidate, rollback: null });

    const result = await runArchitectureRecoveryCycle(
      recoveryInput([completed, active], { hasActiveRun: true }),
      harness.api
    );

    expect(result.finalized).toBe(false);
    expect(result.status).toMatchObject({
      phase: "waiting-active-run",
      runId: completed.run_id,
      runStatus: "completed"
    });
    expect(harness.finalize).not.toHaveBeenCalled();
  });

  it("schedules orphan recovery after the persisted grace period", async () => {
    const candidate = generatingCandidate("candidate-orphan");
    const unrelated = runView("run-unrelated", "completed");
    const harness = recoveryApi({ candidate, rollback: null });
    const now = Date.parse(candidate.createdAt) + 25_000;

    const result = await runArchitectureRecoveryCycle(
      recoveryInput([unrelated], { now }),
      harness.api
    );

    expect(result.finalized).toBe(false);
    expect(result.recoveryDelay).toBe(35_000);
    expect(result.status).toMatchObject({
      phase: "waiting-grace",
      candidateId: candidate.id,
      runId: null,
      retryAt: new Date(now + 35_000).toISOString()
    });
  });

  it("serializes concurrent probes so a candidate is finalized once", async () => {
    const candidate = generatingCandidate("candidate-concurrent");
    const completed = runView("run-bound", "completed", {
      chatRoundId: candidate.submissionRoundId
    });
    const harness = recoveryApi({ candidate, rollback: null });
    const controller = new ArchitectureRecoveryController(harness.api);
    const input = recoveryInput([completed]);

    const results = await Promise.all([
      controller.run(input),
      controller.run(input)
    ]);

    expect(results.map((result) => result.finalized)).toEqual([true, false]);
    expect(results.every((result) => result.status.phase === "review-ready")).toBe(true);
    expect(harness.finalize).toHaveBeenCalledTimes(1);
  });

  it("cancels a superseded probe before it can finalize from stale Run state", async () => {
    const candidate = generatingCandidate("candidate-superseded");
    const completed = runView("run-bound", "completed", {
      chatRoundId: candidate.submissionRoundId
    });
    const harness = recoveryApi({ candidate, rollback: null });
    const updateStarted = deferred<void>();
    const releaseUpdate = deferred<void>();
    harness.api.loadSystemArchitectureUpdate = vi.fn(async () => {
      updateStarted.resolve();
      await releaseUpdate.promise;
      return { candidate, rollback: null };
    });
    const controller = new ArchitectureRecoveryController(harness.api);
    let current = true;

    const result = controller.run(
      recoveryInput([completed]),
      undefined,
      () => current
    );
    await updateStarted.promise;
    current = false;
    releaseUpdate.resolve();

    await expect(result).rejects.toMatchObject({
      name: "ArchitectureRecoveryProbeCancelledError"
    });
    expect(harness.finalize).not.toHaveBeenCalled();
  });

  it("surfaces a corrupt persisted candidate instead of retrying forever", async () => {
    const candidate = {
      ...generatingCandidate("candidate-corrupt"),
      createdAt: "not-a-timestamp"
    };
    const harness = recoveryApi({ candidate, rollback: null });

    await expect(runArchitectureRecoveryCycle(
      recoveryInput([], { now: Date.parse("2026-07-30T01:01:00.000Z") }),
      harness.api
    )).rejects.toMatchObject({
      name: "ArchitectureRecoveryStateError",
      status: {
        phase: "failed",
        candidateId: candidate.id
      }
    });
    expect(harness.finalize).not.toHaveBeenCalled();
  });

  it("keeps candidate finalization out of the Architecture view", async () => {
    const viewSource = await readFile(resolve(
      "apps/desktop/src/renderer/src/ArchitectureView.tsx"
    ), "utf8");
    const controllerSource = await readFile(resolve(
      "apps/desktop/src/renderer/src/architecture-recovery-controller.ts"
    ), "utf8");

    expect(viewSource).not.toContain("finalizeSystemArchitectureUpdate");
    expect(controllerSource).toContain("api.finalizeSystemArchitectureUpdate");
  });
});

function recoveryApi(initialUpdate: ArchitectureUpdateState): {
  api: ArchitectureRecoveryApi;
  finalize: ReturnType<typeof vi.fn>;
} {
  let update = initialUpdate;
  const finalize = vi.fn(async (
    _workspace: string,
    provenance?: ArchitectureRevisionProvenance
  ): Promise<ArchitectureUpdateState> => {
    const candidate = update.candidate;
    update = candidate
      ? {
          ...update,
          candidate: {
            ...candidate,
            state: "ready",
            snapshot: architectureSnapshot(),
            ...(provenance ? { provenance } : {})
          }
        }
      : update;
    return update;
  });
  return {
    api: {
      loadSystemArchitecture: vi.fn(async () => architectureSnapshot()),
      loadSystemArchitectureUpdate: vi.fn(async () => update),
      finalizeSystemArchitectureUpdate: finalize
    },
    finalize
  };
}

function recoveryInput(
  runs: RunView[],
  overrides: Partial<ArchitectureRecoveryInput> = {}
): ArchitectureRecoveryInput {
  return {
    workspace: "/workspace",
    runs,
    task: null,
    previousRunCompletionSignal: null,
    runCompletionSignal: architectureRunCompletionSignal(runs),
    hasActiveRun: runs.some((run) => (
      ["queued", "running", "cancelling"].includes(run.status)
    )),
    now: Date.parse("2026-07-30T01:02:00.000Z"),
    ...overrides
  };
}

function generatingCandidate(id: string): ArchitectureCandidateSnapshot {
  return {
    version: 1,
    id,
    createdAt: "2026-07-30T01:01:30.000Z",
    state: "generating",
    submissionRoundId: architectureCandidateSubmissionRoundId(id),
    baseRevision: 2,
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

function architectureSnapshot(): ArchitectureModelSnapshot {
  return {
    version: 1,
    scope: "system",
    generatedAt: "2026-07-30T01:02:01.000Z",
    status: "ready",
    model: {},
    stale: false,
    defaultViewId: "index",
    views: [{ id: "index", title: "工程 || Project" }],
    nodes: {},
    diagnostics: [],
    sourceFiles: ["architecture/system.c4"],
    memory: null
  };
}

function runView(
  id: string,
  status: RunView["status"],
  {
    chatRoundId
  }: {
    chatRoundId?: string;
  } = {}
): RunView {
  const terminal = ["completed", "failed", "cancelled"].includes(status);
  return {
    run_id: id,
    kind: "submit",
    status,
    control: "run",
    task_id: "task-architecture",
    ...(chatRoundId ? { chat_round_id: chatRoundId } : {}),
    created_at: "2026-07-30T01:01:31.000Z",
    updated_at: terminal
      ? "2026-07-30T01:01:40.000Z"
      : "2026-07-30T01:01:35.000Z",
    finished_at: terminal ? "2026-07-30T01:01:40.000Z" : null,
    process_active: !terminal
  };
}

function validSystemSource(title: string): string {
  return `
    specification {
      element system
    }
    model {
      app = system '${title}'
    }
    views {
      view index {
        include *
      }
    }
  `;
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}
