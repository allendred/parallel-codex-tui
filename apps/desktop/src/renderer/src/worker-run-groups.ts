import type { WorkerDetail } from "./types.js";
import { defaultTranslator, localizedToken, type Translator } from "./i18n.js";

export interface WorkerRunDisplayGroup {
  id: string;
  kind: "planning" | "feature" | "verification" | "implementation";
  label: string;
  workers: WorkerDetail[];
}

export interface WorkerRunContinuity {
  logicalId: string;
  runNumber: number;
  runCount: number;
}

export interface WorkerTurnExecutionSummary {
  logicalWorkers: number;
  activeWorkers: number;
  executionRuns: number;
}

export function groupWorkerRunsForDisplay(
  workers: WorkerDetail[],
  t: Translator = defaultTranslator
): WorkerRunDisplayGroup[] {
  const groups = new Map<string, WorkerRunDisplayGroup>();
  for (const worker of workers) {
    const definition = workerRunGroupDefinition(worker, t);
    const current = groups.get(definition.id);
    if (current) {
      current.workers.push(worker);
    } else {
      groups.set(definition.id, { ...definition, workers: [worker] });
    }
  }
  return [...groups.values()];
}

export function resumedWorkerRecordIds(workers: WorkerDetail[]): Set<string> {
  const seen = new Set<string>();
  const resumed = new Set<string>();
  for (const worker of workers) {
    const sessionId = worker.nativeSession?.sessionId;
    if (!sessionId) continue;
    if (seen.has(sessionId)) resumed.add(worker.id);
    seen.add(sessionId);
  }
  return resumed;
}

export function workerRunsInTurn(
  workers: WorkerDetail[],
  turnId: string | null | undefined
): WorkerDetail[] {
  return turnId ? workers.filter((worker) => worker.turnId === turnId) : [];
}

export function workerRunContinuityById(
  workers: WorkerDetail[]
): Map<string, WorkerRunContinuity> {
  const runsByLogicalId = new Map<string, WorkerDetail[]>();
  const ordered = [...workers].sort(compareWorkerRuns);
  for (const worker of ordered) {
    const logicalId = logicalWorkerId(worker);
    const runs = runsByLogicalId.get(logicalId);
    if (runs) runs.push(worker);
    else runsByLogicalId.set(logicalId, [worker]);
  }

  const continuity = new Map<string, WorkerRunContinuity>();
  for (const [logicalId, runs] of runsByLogicalId) {
    runs.forEach((worker, index) => continuity.set(worker.id, {
      logicalId,
      runNumber: index + 1,
      runCount: runs.length
    }));
  }
  return continuity;
}

export function workerTurnExecutionSummary(
  workers: WorkerDetail[],
  turnId: string | null | undefined
): WorkerTurnExecutionSummary {
  const turnWorkers = workerRunsInTurn(workers, turnId);
  const logicalWorkers = new Set<string>();
  const activeWorkers = new Set<string>();
  for (const worker of turnWorkers) {
    if (!isPrimaryPairWorker(worker)) continue;
    const logicalId = logicalWorkerId(worker);
    logicalWorkers.add(logicalId);
    if (["starting", "running", "waiting"].includes(worker.state)) {
      activeWorkers.add(logicalId);
    }
  }
  return {
    logicalWorkers: logicalWorkers.size,
    activeWorkers: activeWorkers.size,
    executionRuns: turnWorkers.length
  };
}

export function workerStateDisplayLabel(
  worker: Pick<WorkerDetail, "state" | "phase">,
  t: Translator = defaultTranslator
): string {
  if (worker.state === "starting" && worker.phase === "process-buffered") {
    return t("运行中");
  }
  return localizedToken(t, worker.state);
}

export function preferredWorkerForCurrentView(
  workers: WorkerDetail[]
): WorkerDetail | null {
  const visibleWorkers = groupWorkerRunsForDisplay(workers)
    .filter((group) => group.kind === "feature"
      || group.kind === "implementation"
      || group.workers.some((worker) => workerNeedsAttention(worker.state)))
    .flatMap((group) => group.workers);
  const reversed = [...visibleWorkers].reverse();
  return reversed.find((worker) => workerNeedsAttention(worker.state))
    ?? reversed.find(isPrimaryPairWorker)
    ?? visibleWorkers.at(-1)
    ?? workers.at(-1)
    ?? null;
}

function workerRunGroupDefinition(
  worker: WorkerDetail,
  t: Translator
): Omit<WorkerRunDisplayGroup, "workers"> {
  const title = worker.featureTitle?.trim() ?? "";
  if (isVerificationWorker(worker)) {
    return {
      id: "verification",
      kind: "verification",
      label: t("集成验收")
    };
  }
  if (worker.role === "judge") {
    return {
      id: "planning",
      kind: "planning",
      label: t("需求规划")
    };
  }
  if (worker.featureId) {
    return {
      id: `feature:${worker.featureId}`,
      kind: "feature",
      label: title || worker.featureId
    };
  }
  return {
    id: "implementation",
    kind: "implementation",
    label: t("实现阶段")
  };
}

function logicalWorkerId(worker: WorkerDetail): string {
  if (worker.featureId) {
    return `${worker.role}:feature:${logicalFeatureId(worker)}`;
  }
  if (isVerificationWorker(worker)) {
    return `${worker.role}:verification`;
  }
  if (worker.role === "judge") {
    return "judge:planning";
  }
  return `${worker.role}:implementation`;
}

function logicalFeatureId(worker: WorkerDetail): string {
  const featureId = worker.featureId ?? "feature";
  const prefix = `${worker.turnId}-`;
  return featureId.startsWith(prefix) && featureId.length > prefix.length
    ? featureId.slice(prefix.length)
    : featureId;
}

function isPrimaryPairWorker(worker: WorkerDetail): boolean {
  return (worker.role === "actor" || worker.role === "critic")
    && !isVerificationWorker(worker);
}

function workerNeedsAttention(state: WorkerDetail["state"]): boolean {
  return ["starting", "running", "waiting", "failed", "cancelled"].includes(state);
}

function isVerificationWorker(worker: WorkerDetail): boolean {
  const title = worker.featureTitle?.trim() ?? "";
  return /^wave \d+\/\d+$/i.test(title)
    || (worker.role === "judge" && (worker.id.includes("-final") || /\bfinal\b/i.test(title)));
}

function compareWorkerRuns(left: WorkerDetail, right: WorkerDetail): number {
  return left.turnId.localeCompare(right.turnId)
    || left.lastActivityAt.localeCompare(right.lastActivityAt)
    || left.id.localeCompare(right.id);
}
