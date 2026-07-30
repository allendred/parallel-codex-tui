export type ArchitectureScope = "system" | "execution";
export type ArchitectureStatus = "ready" | "missing" | "invalid" | "error";

export interface ArchitectureDiagnostic {
  severity: "error" | "warning";
  message: string;
  path?: string;
  line?: number;
  column?: number;
}

export interface ArchitectureViewSummary {
  id: string;
  title: string;
}

export type ArchitectureMemoryState =
  | "current"
  | "workspace-changed"
  | "source-invalid"
  | "source-missing"
  | "historical";

export interface ArchitectureRevisionProvenance {
  origin: "workspace" | "run";
  runId?: string;
  runStatus?: "completed" | "failed" | "cancelled";
  taskId?: string;
  turnId?: string;
  workerIds: string[];
}

export interface ArchitectureMemoryDriftSummary {
  total: number;
  addedCount: number;
  removedCount: number;
  changedCount: number;
  added: string[];
  removed: string[];
  changed: string[];
  truncated: boolean;
}

export type ArchitectureCandidateState = "generating" | "ready" | "invalid";

const ARCHITECTURE_CANDIDATE_IDEMPOTENCY_PREFIX = "architecture:";

export function architectureCandidateIdempotencyKey(candidateId: string): string {
  return `${ARCHITECTURE_CANDIDATE_IDEMPOTENCY_PREFIX}${candidateId}`;
}

export function architectureCandidateSubmissionRoundId(candidateId: string): string {
  return `round-${architectureCandidateIdempotencyKey(candidateId)}`;
}

export interface ArchitectureSourceChangeSummary {
  total: number;
  addedCount: number;
  removedCount: number;
  changedCount: number;
  added: string[];
  removed: string[];
  changed: string[];
  truncated: boolean;
}

export interface ArchitectureCandidateSnapshot {
  version: 1;
  id: string;
  createdAt: string;
  state: ArchitectureCandidateState;
  submissionRoundId?: string;
  baseRevision: number | null;
  sourceChanges: ArchitectureSourceChangeSummary;
  snapshot: ArchitectureModelSnapshot | null;
  provenance?: ArchitectureRevisionProvenance;
}

export interface ArchitectureRollbackSummary {
  version: 1;
  candidateId: string;
  appliedAt: string;
  fromRevision: number | null;
  toRevision: number | null;
}

export interface ArchitectureUpdateState {
  candidate: ArchitectureCandidateSnapshot | null;
  rollback: ArchitectureRollbackSummary | null;
}

export interface ArchitectureMemorySummary {
  revision: number;
  capturedAt: string;
  historyCount: number;
  state: ArchitectureMemoryState;
  provenance?: ArchitectureRevisionProvenance;
  drift?: ArchitectureMemoryDriftSummary;
}

export interface ArchitectureMemoryRevisionSummary {
  revision: number;
  capturedAt: string;
  sourceCount: number;
  nodeCount: number;
  viewCount: number;
  provenance?: ArchitectureRevisionProvenance;
}

export interface ArchitectureMemoryHistory {
  version: 1;
  currentRevision: number | null;
  revisions: ArchitectureMemoryRevisionSummary[];
}

export type ArchitectureNodeNavigation =
  | { kind: "plan"; featureId?: string }
  | { kind: "worker"; workerId: string };

export interface ArchitectureNodeConnection {
  nodeId: string;
  direction: "incoming" | "outgoing";
  label: string;
}

export interface ArchitectureNodeContext {
  id: string;
  label: string;
  kind: string;
  description?: string;
  sourcePath?: string;
  relationships: string[];
  connections?: ArchitectureNodeConnection[];
  navigation?: ArchitectureNodeNavigation;
}

export interface ArchitectureModelSnapshot {
  version: 1;
  scope: ArchitectureScope;
  generatedAt: string;
  status: ArchitectureStatus;
  model: unknown | null;
  stale: boolean;
  defaultViewId: string | null;
  views: ArchitectureViewSummary[];
  nodes: Record<string, ArchitectureNodeContext>;
  diagnostics: ArchitectureDiagnostic[];
  sourceFiles: string[];
  memory: ArchitectureMemorySummary | null;
}

export interface ArchitectureExecutionFeature {
  id: string;
  title: string;
  description: string;
  dependsOn: string[];
  turnId: string;
  state: string;
}

export interface ArchitectureExecutionWorker {
  id: string;
  turnId: string;
  featureId?: string;
  featureTitle?: string;
  role: "main" | "judge" | "actor" | "critic";
  engine: string;
  model: string;
  state: string;
  phase: string;
  summary: string;
}

export interface ArchitectureExecutionTask {
  id: string;
  title: string;
  status: string;
  features: ArchitectureExecutionFeature[];
  workers: ArchitectureExecutionWorker[];
}
