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

export interface ArchitectureMemorySummary {
  revision: number;
  capturedAt: string;
  historyCount: number;
  state: ArchitectureMemoryState;
}

export interface ArchitectureMemoryRevisionSummary {
  revision: number;
  capturedAt: string;
  sourceCount: number;
  nodeCount: number;
  viewCount: number;
}

export interface ArchitectureMemoryHistory {
  version: 1;
  currentRevision: number | null;
  revisions: ArchitectureMemoryRevisionSummary[];
}

export type ArchitectureNodeNavigation =
  | { kind: "plan"; featureId?: string }
  | { kind: "worker"; workerId: string };

export interface ArchitectureNodeContext {
  id: string;
  label: string;
  kind: string;
  description?: string;
  sourcePath?: string;
  relationships: string[];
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
