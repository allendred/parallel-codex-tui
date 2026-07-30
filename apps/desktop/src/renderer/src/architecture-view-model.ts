import type {
  ArchitectureCandidateSnapshot,
  ArchitectureExecutionTask,
  ArchitectureMemorySummary,
  ArchitectureModelSnapshot,
  ArchitectureNodeContext,
  ArchitectureRevisionProvenance,
  ArchitectureScope,
  ArchitectureUpdateState
} from "../../shared/architecture.js";
import type {
  DiffSource,
  MessageContextReference,
  RunView,
  TaskSnapshot
} from "./types.js";
import { defaultTranslator, type Translator } from "./i18n.js";
import {
  normalizeDiffPath,
  parseUnifiedDiff,
  unifiedDiffFilePath
} from "./unified-diff.js";

export type ArchitectureChangeKind = "added" | "removed" | "changed";
export type ArchitectureNodeChangeField =
  | "label"
  | "kind"
  | "description"
  | "relationships"
  | "sourcePath";

export interface ArchitectureNodeDifference {
  id: string;
  kind: ArchitectureChangeKind;
  before: ArchitectureNodeContext | null;
  after: ArchitectureNodeContext | null;
  fields: ArchitectureNodeChangeField[];
}

export interface ArchitectureViewDifference {
  id: string;
  kind: ArchitectureChangeKind;
  beforeTitle: string | null;
  afterTitle: string | null;
}

export interface ArchitectureDifference {
  nodes: ArchitectureNodeDifference[];
  views: ArchitectureViewDifference[];
}

export interface ArchitectureCodeChange {
  id: string;
  path: string;
  previousPath?: string;
  additions: number;
  deletions: number;
  sourceIds: string[];
  workerIds: string[];
  nodeIds: string[];
}

export interface ArchitectureChangeCoverage {
  total: number;
  mapped: number;
  unmapped: number;
  percentage: number | null;
  state: "empty" | "complete" | "partial" | "none";
}

export interface ArchitectureImpactNode {
  nodeId: string;
  direction: "incoming" | "outgoing";
  relationshipLabels: string[];
  changedPaths: string[];
}

export interface ArchitectureNodeImpact {
  incoming: ArchitectureImpactNode[];
  outgoing: ArchitectureImpactNode[];
  connectedNodeCount: number;
  changedNodeCount: number;
}

export type ArchitectureReviewAttentionKind =
  | "drift"
  | "candidate-generating"
  | "candidate-ready"
  | "candidate-invalid";

export interface ArchitectureReviewAttention {
  kind: ArchitectureReviewAttentionKind;
  count: number;
}

export const ARCHITECTURE_CANDIDATE_RECOVERY_GRACE_MS = 60_000;

export function architectureScopeLabel(
  scope: ArchitectureScope,
  t: Translator = defaultTranslator
): string {
  return scope === "system" ? t("工程") : t("执行");
}

export function shouldAutomaticallyAnalyzeArchitecture({
  scope,
  status,
  hasModel,
  loading,
  generating,
  generationDisabled,
  alreadyRequested
}: {
  scope: ArchitectureScope;
  status: ArchitectureModelSnapshot["status"] | null;
  hasModel: boolean;
  loading: boolean;
  generating: boolean;
  generationDisabled: boolean;
  alreadyRequested: boolean;
}): boolean {
  return scope === "system"
    && status === "missing"
    && !hasModel
    && !loading
    && !generating
    && !generationDisabled
    && !alreadyRequested;
}

export function architectureRunCompletionSignal(runs: RunView[]): string {
  const latest = latestTerminalRun(runs);
  return latest
    ? `${latest.run_id}:${latest.status}:${latest.finished_at ?? latest.updated_at}`
    : "none";
}

export function architectureReviewAttention(
  snapshot: ArchitectureModelSnapshot | null,
  update: ArchitectureUpdateState
): ArchitectureReviewAttention | null {
  const candidate = update.candidate;
  if (candidate) {
    return {
      kind: `candidate-${candidate.state}`,
      count: Math.max(1, candidate.sourceChanges.total)
    };
  }
  const drift = snapshot?.memory?.state === "workspace-changed"
    ? snapshot.memory.drift
    : null;
  return drift
    ? {
        kind: "drift",
        count: Math.max(1, drift.total)
      }
    : null;
}

export function architectureCandidateSubmissionRun(
  candidate: ArchitectureCandidateSnapshot | null,
  runs: RunView[]
): RunView | null {
  if (!candidate?.submissionRoundId) return null;
  return runs.find((run) => run.chat_round_id === candidate.submissionRoundId) ?? null;
}

export function architectureCandidateRecoveryDelay(
  candidate: ArchitectureCandidateSnapshot | null,
  runs: RunView[],
  hasActiveRun: boolean,
  now = Date.now()
): number | null {
  if (
    candidate?.state !== "generating"
    || hasActiveRun
    || architectureCandidateSubmissionRun(candidate, runs)
  ) {
    return null;
  }
  return Math.max(
    0,
    Date.parse(candidate.createdAt) + ARCHITECTURE_CANDIDATE_RECOVERY_GRACE_MS - now
  );
}

export function shouldFinalizeArchitectureCandidate({
  candidate,
  runs,
  previousRunCompletionSignal,
  runCompletionSignal,
  hasActiveRun,
  now = Date.now()
}: {
  candidate: ArchitectureCandidateSnapshot | null;
  runs: RunView[];
  previousRunCompletionSignal: string | null;
  runCompletionSignal: string;
  hasActiveRun: boolean;
  now?: number;
}): boolean {
  if (candidate?.state !== "generating" || hasActiveRun) return false;
  const submissionRun = architectureCandidateSubmissionRun(candidate, runs);
  if (submissionRun) {
    return ["completed", "failed", "cancelled"].includes(submissionRun.status);
  }
  if (
    !candidate.submissionRoundId
    && previousRunCompletionSignal !== null
    && runCompletionSignal !== "none"
    && previousRunCompletionSignal !== runCompletionSignal
  ) {
    return true;
  }
  return now - Date.parse(candidate.createdAt)
    >= ARCHITECTURE_CANDIDATE_RECOVERY_GRACE_MS;
}

export function architectureRevisionProvenance(
  runs: RunView[],
  task: TaskSnapshot | null,
  runId?: string
): ArchitectureRevisionProvenance | null {
  const run = runId
    ? runs.find((candidate) => candidate.run_id === runId) ?? null
    : latestTerminalRun(runs);
  if (
    !run
    || !["completed", "failed", "cancelled"].includes(run.status)
  ) {
    return null;
  }
  const matchingTask = task?.details.task.id === run.task_id ? task : null;
  const turn = matchingTask?.details.turns.at(-1) ?? null;
  const turnId = turn?.turnId ?? matchingTask?.details.workers.at(-1)?.turnId;
  const workers = turn?.workers
    ?? matchingTask?.details.workers.filter((worker) => worker.turnId === turnId)
    ?? [];
  return {
    origin: "run",
    runId: run.run_id,
    runStatus: run.status as "completed" | "failed" | "cancelled",
    ...(run.task_id ? { taskId: run.task_id } : {}),
    ...(turnId ? { turnId } : {}),
    workerIds: [...new Set(workers.map((worker) => worker.id))]
  };
}

function latestTerminalRun(runs: RunView[]): RunView | null {
  let latest: RunView | null = null;
  for (const run of runs) {
    if (!["completed", "failed", "cancelled"].includes(run.status)) continue;
    const timestamp = run.finished_at ?? run.updated_at;
    const latestTimestamp = latest?.finished_at ?? latest?.updated_at ?? "";
    if (
      !latest
      || timestamp > latestTimestamp
      || (timestamp === latestTimestamp && run.run_id > latest.run_id)
    ) {
      latest = run;
    }
  }
  return latest;
}

export function architectureDifference(
  before: ArchitectureModelSnapshot,
  after: ArchitectureModelSnapshot
): ArchitectureDifference {
  const nodeIds = new Set([
    ...Object.keys(before.nodes),
    ...Object.keys(after.nodes)
  ]);
  const nodes = [...nodeIds].flatMap((id): ArchitectureNodeDifference[] => {
    const previous = before.nodes[id] ?? null;
    const current = after.nodes[id] ?? null;
    if (!previous && current) {
      return [{ id, kind: "added", before: null, after: current, fields: [] }];
    }
    if (previous && !current) {
      return [{ id, kind: "removed", before: previous, after: null, fields: [] }];
    }
    if (!previous || !current) return [];
    const fields = changedNodeFields(previous, current);
    return fields.length > 0
      ? [{ id, kind: "changed", before: previous, after: current, fields }]
      : [];
  }).sort(compareArchitectureChanges);

  const beforeViews = new Map(before.views.map((view) => [view.id, view]));
  const afterViews = new Map(after.views.map((view) => [view.id, view]));
  const viewIds = new Set([...beforeViews.keys(), ...afterViews.keys()]);
  const views = [...viewIds].flatMap((id): ArchitectureViewDifference[] => {
    const previous = beforeViews.get(id);
    const current = afterViews.get(id);
    if (!previous && current) {
      return [{
        id,
        kind: "added",
        beforeTitle: null,
        afterTitle: current.title
      }];
    }
    if (previous && !current) {
      return [{
        id,
        kind: "removed",
        beforeTitle: previous.title,
        afterTitle: null
      }];
    }
    if (previous && current && previous.title !== current.title) {
      return [{
        id,
        kind: "changed",
        beforeTitle: previous.title,
        afterTitle: current.title
      }];
    }
    return [];
  }).sort(compareArchitectureChanges);

  return { nodes, views };
}

export function architectureCodeChanges(
  nodes: ArchitectureModelSnapshot["nodes"],
  sources: DiffSource[],
  workerIds: string[] = []
): ArchitectureCodeChange[] {
  const attributedWorkers = new Set(workerIds);
  const relevantSources = sources.filter((source) =>
    source.kind === "workspace"
    || Boolean(source.workerId && attributedWorkers.has(source.workerId)));
  const changes = new Map<string, {
    path: string;
    previousPath?: string;
    additions: number;
    deletions: number;
    sourceIds: Set<string>;
    workerIds: Set<string>;
    aliases: Set<string>;
  }>();

  for (const source of relevantSources) {
    for (const file of parseUnifiedDiff(source.text)) {
      const path = unifiedDiffFilePath(file);
      if (!isProjectPath(path)) continue;
      const previousPath = normalizeDiffPath(file.oldPath);
      const current = changes.get(path) ?? {
        path,
        additions: 0,
        deletions: 0,
        sourceIds: new Set<string>(),
        workerIds: new Set<string>(),
        aliases: new Set<string>()
      };
      current.additions = Math.max(current.additions, file.additions);
      current.deletions = Math.max(current.deletions, file.deletions);
      current.sourceIds.add(source.id);
      if (source.workerId) current.workerIds.add(source.workerId);
      current.aliases.add(path);
      if (
        isProjectPath(previousPath)
        && previousPath !== path
      ) {
        current.previousPath ??= previousPath;
        current.aliases.add(previousPath);
      }
      changes.set(path, current);
    }
  }

  return [...changes.values()]
    .map((change): ArchitectureCodeChange => ({
      id: change.path,
      path: change.path,
      ...(change.previousPath ? { previousPath: change.previousPath } : {}),
      additions: change.additions,
      deletions: change.deletions,
      sourceIds: [...change.sourceIds],
      workerIds: [...change.workerIds],
      nodeIds: matchingArchitectureNodeIds(nodes, change.aliases)
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

export function architectureChangeCoverage(
  changes: ArchitectureCodeChange[]
): ArchitectureChangeCoverage {
  const total = changes.length;
  const mapped = changes.filter((change) => change.nodeIds.length > 0).length;
  const unmapped = total - mapped;
  return {
    total,
    mapped,
    unmapped,
    percentage: total > 0 ? Math.round((mapped / total) * 100) : null,
    state: total === 0
      ? "empty"
      : mapped === total
        ? "complete"
        : mapped === 0
          ? "none"
          : "partial"
  };
}

export function architectureNodeImpact(
  nodeId: string,
  nodes: ArchitectureModelSnapshot["nodes"],
  changes: ArchitectureCodeChange[]
): ArchitectureNodeImpact {
  const node = nodes[nodeId];
  const connections = Array.isArray(node?.connections) ? node.connections : [];
  const impact = new Map<string, {
    nodeId: string;
    direction: "incoming" | "outgoing";
    relationshipLabels: Set<string>;
  }>();

  for (const connection of connections) {
    if (
      !connection
      || (connection.direction !== "incoming" && connection.direction !== "outgoing")
      || typeof connection.nodeId !== "string"
      || !nodes[connection.nodeId]
      || connection.nodeId === nodeId
      || typeof connection.label !== "string"
    ) {
      continue;
    }
    const key = `${connection.direction}:${connection.nodeId}`;
    const current = impact.get(key) ?? {
      nodeId: connection.nodeId,
      direction: connection.direction,
      relationshipLabels: new Set<string>()
    };
    if (connection.label.trim()) current.relationshipLabels.add(connection.label.trim());
    impact.set(key, current);
  }

  const changedPathsByNode = new Map<string, Set<string>>();
  for (const change of changes) {
    for (const changedNodeId of change.nodeIds) {
      const paths = changedPathsByNode.get(changedNodeId) ?? new Set<string>();
      paths.add(change.path);
      changedPathsByNode.set(changedNodeId, paths);
    }
  }

  const result = [...impact.values()]
    .map((connection): ArchitectureImpactNode => ({
      nodeId: connection.nodeId,
      direction: connection.direction,
      relationshipLabels: [...connection.relationshipLabels],
      changedPaths: [...(changedPathsByNode.get(connection.nodeId) ?? [])].sort()
    }))
    .sort((left, right) => left.nodeId.localeCompare(right.nodeId));
  const connectedNodeIds = new Set(result.map((connection) => connection.nodeId));
  const changedNodeIds = new Set(
    result
      .filter((connection) => connection.changedPaths.length > 0)
      .map((connection) => connection.nodeId)
  );

  return {
    incoming: result.filter((connection) => connection.direction === "incoming"),
    outgoing: result.filter((connection) => connection.direction === "outgoing"),
    connectedNodeCount: connectedNodeIds.size,
    changedNodeCount: changedNodeIds.size
  };
}

export function architectureImpactDiffSourceIds(
  nodeId: string,
  impact: ArchitectureNodeImpact,
  changes: ArchitectureCodeChange[],
  limit = 4
): string[] {
  const maximum = Number.isFinite(limit)
    ? Math.max(0, Math.min(12, Math.floor(limit)))
    : 4;
  if (maximum === 0) return [];
  const relevantNodeIds = new Set([
    nodeId,
    ...impact.incoming.map((connection) => connection.nodeId),
    ...impact.outgoing.map((connection) => connection.nodeId)
  ]);
  const sourceIds: string[] = [];
  const seen = new Set<string>();
  for (const change of changes) {
    if (!change.nodeIds.some((changedNodeId) => relevantNodeIds.has(changedNodeId))) {
      continue;
    }
    for (const sourceId of change.sourceIds) {
      if (!sourceId || seen.has(sourceId)) continue;
      seen.add(sourceId);
      sourceIds.push(sourceId);
      if (sourceIds.length >= maximum) return sourceIds;
    }
  }
  return sourceIds;
}

export function executionArchitectureTask(
  task: TaskSnapshot | null
): ArchitectureExecutionTask | null {
  if (!task) return null;
  return {
    id: task.details.task.id,
    title: task.details.task.title,
    status: task.details.task.status,
    features: task.collaboration.features.map((feature) => ({
      id: feature.id,
      title: feature.title,
      description: feature.description,
      dependsOn: feature.dependsOn,
      turnId: feature.turnId,
      state: feature.state
    })),
    workers: task.details.workers.map((worker) => ({
      id: worker.id,
      turnId: worker.turnId,
      ...(worker.featureId ? { featureId: worker.featureId } : {}),
      ...(worker.featureTitle ? { featureTitle: worker.featureTitle } : {}),
      role: worker.role,
      engine: worker.engine,
      model: worker.model,
      state: worker.state,
      phase: worker.phase,
      summary: worker.summary
    }))
  };
}

function matchingArchitectureNodeIds(
  nodes: ArchitectureModelSnapshot["nodes"],
  aliases: Set<string>
): string[] {
  return Object.values(nodes)
    .filter((node) => node.sourcePath && [...aliases].some((path) =>
      architectureSourceMatchesPath(node.sourcePath!, path)))
    .sort((left, right) => {
      const leftExact = [...aliases].some((path) =>
        normalizeProjectPath(left.sourcePath!) === path);
      const rightExact = [...aliases].some((path) =>
        normalizeProjectPath(right.sourcePath!) === path);
      return Number(rightExact) - Number(leftExact) || left.id.localeCompare(right.id);
    })
    .map((node) => node.id);
}

function architectureSourceMatchesPath(sourcePath: string, changedPath: string): boolean {
  const source = normalizeProjectPath(sourcePath);
  const changed = normalizeProjectPath(changedPath);
  return Boolean(source)
    && Boolean(changed)
    && (source === changed || changed.startsWith(`${source}/`));
}

function normalizeProjectPath(path: string): string {
  return normalizeDiffPath(path).replace(/^\/+|\/+$/g, "");
}

function isProjectPath(path: string): boolean {
  const normalized = normalizeProjectPath(path);
  return Boolean(normalized)
    && normalized !== "dev/null"
    && normalized !== "patch"
    && normalized !== ".."
    && !normalized.startsWith("../");
}

function changedNodeFields(
  before: ArchitectureNodeContext,
  after: ArchitectureNodeContext
): ArchitectureNodeChangeField[] {
  const fields: ArchitectureNodeChangeField[] = [];
  if (before.label !== after.label) fields.push("label");
  if (before.kind !== after.kind) fields.push("kind");
  if ((before.description ?? "") !== (after.description ?? "")) fields.push("description");
  if (!sameStringSet(before.relationships, after.relationships)) fields.push("relationships");
  if ((before.sourcePath ?? "") !== (after.sourcePath ?? "")) fields.push("sourcePath");
  return fields;
}

function sameStringSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const orderedLeft = [...left].sort();
  const orderedRight = [...right].sort();
  return orderedLeft.every((value, index) => value === orderedRight[index]);
}

function compareArchitectureChanges(
  left: { id: string; kind: ArchitectureChangeKind },
  right: { id: string; kind: ArchitectureChangeKind }
): number {
  const order: Record<ArchitectureChangeKind, number> = {
    added: 0,
    removed: 1,
    changed: 2
  };
  return order[left.kind] - order[right.kind] || left.id.localeCompare(right.id);
}

export function architectureReferenceForNode(
  scope: ArchitectureScope,
  node: ArchitectureNodeContext,
  memory: ArchitectureMemorySummary | null = null
): MessageContextReference {
  return {
    kind: "architecture",
    scope,
    nodeId: node.id,
    label: node.label,
    ...(node.description ? { description: node.description } : {}),
    ...(node.sourcePath ? { sourcePath: node.sourcePath } : {}),
    ...(node.relationships.length > 0 ? { relationships: node.relationships } : {}),
    ...(scope === "system" && memory ? {
      memoryRevision: memory.revision,
      memoryState: memory.state,
      memoryCapturedAt: memory.capturedAt
    } : {})
  };
}
