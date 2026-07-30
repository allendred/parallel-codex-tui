import type {
  ArchitectureCandidateSnapshot,
  ArchitectureModelSnapshot,
  ArchitectureRevisionProvenance,
  ArchitectureUpdateState
} from "../../shared/architecture.js";
import {
  architectureCandidateRecoveryDelay,
  architectureCandidateSubmissionRun,
  architectureReviewAttention,
  architectureRevisionProvenance,
  shouldFinalizeArchitectureCandidate,
  type ArchitectureReviewAttention
} from "./architecture-view-model.js";
import type { RunView, TaskSnapshot } from "./types.js";

export type ArchitectureRecoveryPhase =
  | "idle"
  | "waiting-run"
  | "waiting-active-run"
  | "waiting-grace"
  | "finalizing"
  | "review-ready"
  | "failed";

export interface ArchitectureRecoveryStatus {
  workspace: string | null;
  phase: ArchitectureRecoveryPhase;
  candidateId: string | null;
  submissionRoundId: string | null;
  runId: string | null;
  runStatus: RunView["status"] | null;
  retryAt: string | null;
  error: string | null;
}

export interface ArchitectureRecoveryApi {
  loadSystemArchitecture: (
    workspace: string,
    refresh?: boolean,
    provenance?: ArchitectureRevisionProvenance
  ) => Promise<ArchitectureModelSnapshot>;
  loadSystemArchitectureUpdate: (
    workspace: string
  ) => Promise<ArchitectureUpdateState>;
  finalizeSystemArchitectureUpdate: (
    workspace: string,
    provenance?: ArchitectureRevisionProvenance
  ) => Promise<ArchitectureUpdateState>;
}

export interface ArchitectureRecoveryInput {
  workspace: string;
  runs: RunView[];
  task: TaskSnapshot | null;
  previousRunCompletionSignal: string | null;
  runCompletionSignal: string;
  hasActiveRun: boolean;
  now?: number;
}

export interface ArchitectureRecoveryResult {
  snapshot: ArchitectureModelSnapshot;
  update: ArchitectureUpdateState;
  attention: ArchitectureReviewAttention | null;
  status: ArchitectureRecoveryStatus;
  finalized: boolean;
  recoveryDelay: number | null;
}

type ArchitectureRecoveryStatusListener = (
  status: ArchitectureRecoveryStatus
) => void;
type ArchitectureRecoveryGuard = () => boolean;

export class ArchitectureRecoveryStateError extends Error {
  readonly status: ArchitectureRecoveryStatus;

  constructor(message: string, status: ArchitectureRecoveryStatus) {
    super(message);
    this.name = "ArchitectureRecoveryStateError";
    this.status = status;
  }
}

export class ArchitectureRecoveryProbeCancelledError extends Error {
  constructor() {
    super("Architecture recovery probe was superseded");
    this.name = "ArchitectureRecoveryProbeCancelledError";
  }
}

export function idleArchitectureRecoveryStatus(
  workspace: string | null
): ArchitectureRecoveryStatus {
  return {
    workspace,
    phase: "idle",
    candidateId: null,
    submissionRoundId: null,
    runId: null,
    runStatus: null,
    retryAt: null,
    error: null
  };
}

export function architectureRecoveryLifecycleSignal(runs: RunView[]): string {
  return runs
    .map((run) => [
      run.run_id,
      run.status,
      run.chat_round_id ?? "",
      run.finished_at ?? ""
    ].join(":"))
    .sort()
    .join("|");
}

export async function runArchitectureRecoveryCycle(
  input: ArchitectureRecoveryInput,
  api: ArchitectureRecoveryApi,
  onStatus?: ArchitectureRecoveryStatusListener,
  isCurrent?: ArchitectureRecoveryGuard
): Promise<ArchitectureRecoveryResult> {
  assertCurrentRecoveryProbe(isCurrent);
  const now = input.now ?? Date.now();
  const latestProvenance = architectureRevisionProvenance(input.runs, input.task);
  let [snapshot, update] = await Promise.all([
    api.loadSystemArchitecture(
      input.workspace,
      false,
      latestProvenance ?? undefined
    ),
    api.loadSystemArchitectureUpdate(input.workspace)
  ]);
  assertCurrentRecoveryProbe(isCurrent);
  validateGeneratingCandidate(input.workspace, update.candidate);

  const submissionRun = architectureCandidateSubmissionRun(
    update.candidate,
    input.runs
  );
  if (shouldFinalizeArchitectureCandidate({
    candidate: update.candidate,
    runs: input.runs,
    previousRunCompletionSignal: input.previousRunCompletionSignal,
    runCompletionSignal: input.runCompletionSignal,
    hasActiveRun: input.hasActiveRun,
    now
  })) {
    assertCurrentRecoveryProbe(isCurrent);
    const finalizingStatus = recoveryStatus(
      input.workspace,
      update.candidate,
      submissionRun,
      "finalizing"
    );
    onStatus?.(finalizingStatus);
    const candidateProvenance = submissionRun
      ? architectureRevisionProvenance(
          input.runs,
          input.task,
          submissionRun.run_id
        )
      : update.candidate?.submissionRoundId
        ? null
        : latestProvenance;
    update = await api.finalizeSystemArchitectureUpdate(
      input.workspace,
      candidateProvenance ?? undefined
    );
    assertCurrentRecoveryProbe(isCurrent);
    snapshot = await api.loadSystemArchitecture(input.workspace, false);
    assertCurrentRecoveryProbe(isCurrent);
    const status = settledRecoveryStatus(
      input.workspace,
      update.candidate,
      input.runs,
      input.hasActiveRun,
      now
    );
    return {
      snapshot,
      update,
      attention: architectureReviewAttention(snapshot, update),
      status,
      finalized: true,
      recoveryDelay: null
    };
  }

  const status = settledRecoveryStatus(
    input.workspace,
    update.candidate,
    input.runs,
    input.hasActiveRun,
    now
  );
  const recoveryDelay = status.phase === "waiting-grace" && status.retryAt
    ? Math.max(0, Date.parse(status.retryAt) - now)
    : null;
  return {
    snapshot,
    update,
    attention: architectureReviewAttention(snapshot, update),
    status,
    finalized: false,
    recoveryDelay
  };
}

export class ArchitectureRecoveryController {
  private readonly tails = new Map<string, Promise<void>>();

  constructor(private readonly api: ArchitectureRecoveryApi) {}

  run(
    input: ArchitectureRecoveryInput,
    onStatus?: ArchitectureRecoveryStatusListener,
    isCurrent?: ArchitectureRecoveryGuard
  ): Promise<ArchitectureRecoveryResult> {
    const previous = this.tails.get(input.workspace) ?? Promise.resolve();
    const result = previous
      .catch(() => undefined)
      .then(() => {
        assertCurrentRecoveryProbe(isCurrent);
        return runArchitectureRecoveryCycle(input, this.api, onStatus, isCurrent);
      });
    const tail = result.then(
      () => undefined,
      () => undefined
    );
    this.tails.set(input.workspace, tail);
    void tail.finally(() => {
      if (this.tails.get(input.workspace) === tail) {
        this.tails.delete(input.workspace);
      }
    });
    return result;
  }
}

function settledRecoveryStatus(
  workspace: string,
  candidate: ArchitectureCandidateSnapshot | null,
  runs: RunView[],
  hasActiveRun: boolean,
  now: number
): ArchitectureRecoveryStatus {
  if (!candidate) return idleArchitectureRecoveryStatus(workspace);
  const submissionRun = architectureCandidateSubmissionRun(candidate, runs);
  if (candidate.state !== "generating") {
    return recoveryStatus(
      workspace,
      candidate,
      submissionRun,
      "review-ready"
    );
  }
  validateGeneratingCandidate(workspace, candidate);
  if (
    submissionRun
    && !["completed", "failed", "cancelled"].includes(submissionRun.status)
  ) {
    return recoveryStatus(
      workspace,
      candidate,
      submissionRun,
      "waiting-run"
    );
  }
  if (hasActiveRun) {
    return recoveryStatus(
      workspace,
      candidate,
      submissionRun,
      "waiting-active-run"
    );
  }
  const recoveryDelay = architectureCandidateRecoveryDelay(
    candidate,
    runs,
    false,
    now
  );
  return {
    ...recoveryStatus(
      workspace,
      candidate,
      submissionRun,
      "waiting-grace"
    ),
    retryAt: new Date(now + Math.max(0, recoveryDelay ?? 0)).toISOString()
  };
}

function recoveryStatus(
  workspace: string,
  candidate: ArchitectureCandidateSnapshot | null,
  submissionRun: RunView | null,
  phase: ArchitectureRecoveryPhase
): ArchitectureRecoveryStatus {
  return {
    workspace,
    phase,
    candidateId: candidate?.id ?? null,
    submissionRoundId: candidate?.submissionRoundId ?? null,
    runId: submissionRun?.run_id ?? null,
    runStatus: submissionRun?.status ?? null,
    retryAt: null,
    error: null
  };
}

function validateGeneratingCandidate(
  workspace: string,
  candidate: ArchitectureCandidateSnapshot | null
): void {
  if (
    candidate?.state !== "generating"
    || Number.isFinite(Date.parse(candidate.createdAt))
  ) {
    return;
  }
  throw new ArchitectureRecoveryStateError(
    "Architecture candidate has an invalid creation timestamp",
    {
      ...recoveryStatus(workspace, candidate, null, "failed"),
      error: "Architecture candidate has an invalid creation timestamp"
    }
  );
}

export function architectureCandidateFingerprint(update: ArchitectureUpdateState): string {
  const candidate = update.candidate;
  return candidate
    ? [
        candidate.id,
        candidate.state,
        candidate.sourceChanges.total,
        candidate.snapshot?.generatedAt ?? ""
      ].join(":")
    : "none";
}

export function sameArchitectureRecoveryStatus(
  left: ArchitectureRecoveryStatus,
  right: ArchitectureRecoveryStatus
): boolean {
  return left.workspace === right.workspace
    && left.phase === right.phase
    && left.candidateId === right.candidateId
    && left.submissionRoundId === right.submissionRoundId
    && left.runId === right.runId
    && left.runStatus === right.runStatus
    && left.retryAt === right.retryAt
    && left.error === right.error;
}

function assertCurrentRecoveryProbe(
  isCurrent: ArchitectureRecoveryGuard | undefined
): void {
  if (isCurrent && !isCurrent()) {
    throw new ArchitectureRecoveryProbeCancelledError();
  }
}
