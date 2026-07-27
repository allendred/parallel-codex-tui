export type TaskState =
  | "created"
  | "routed"
  | "judging"
  | "ready_for_pair"
  | "actor_running"
  | "critic_running"
  | "revision_needed"
  | "integrating"
  | "verifying"
  | "paused"
  | "done"
  | "failed"
  | "cancelled";

export interface WorkspaceSummary {
  path: string;
  name: string;
  exists: boolean;
  lastUsedAt: string | null;
  open: boolean;
}

export interface TaskSummary {
  id: string;
  title: string;
  created_at: string;
  cwd: string;
  mode: "simple" | "complex";
  status: TaskState;
  archived_at?: string;
  turnCount: number;
  workerCount: number;
  nativeSessionCount: number;
}

export interface ChatRecord {
  time: string;
  from: "user" | "system";
  text: string;
  task_id?: string;
  conversation_id?: string;
  round_id?: string;
  turn_id?: string;
  recovered?: boolean;
  context_references?: MessageContextReference[];
}

export type MessageContextReference =
  | { kind: "file"; path: string }
  | { kind: "turn"; turnId: string }
  | { kind: "worker"; workerId: string }
  | { kind: "diff"; sourceId: string }
  | {
      kind: "architecture";
      scope: "system" | "execution";
      nodeId: string;
      label: string;
      description?: string;
      sourcePath?: string;
      relationships?: string[];
      memoryRevision?: number;
      memoryState?:
        | "current"
        | "workspace-changed"
        | "source-invalid"
        | "source-missing"
        | "historical";
      memoryCapturedAt?: string;
    };

export interface RunView {
  run_id: string;
  kind: string;
  status: "queued" | "running" | "cancelling" | "completed" | "failed" | "cancelled";
  control: string;
  task_id: string | null;
  chat_round_id?: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  process_active: boolean;
}

export interface RoleTarget {
  engine: string;
  model: string;
  provider: string;
}

export type ConfigurableRole = "main" | "judge" | "actor" | "critic";
export type RoleConfigurationScope = "next" | "task" | "future";

export interface RoleExecutionTarget {
  engine: string;
  model: string;
}

export type RoleExecutionSelection = Record<ConfigurableRole, RoleExecutionTarget>;

export interface RoleProviderOption {
  id: string;
  model: string;
  modelProvider: string;
  assignable: boolean;
}

export interface RoleConfigurationSnapshot {
  baseline: RoleExecutionSelection;
  future: RoleExecutionSelection;
  next: RoleExecutionSelection | null;
  task: RoleExecutionSelection | null;
  activeTurn: RoleExecutionSelection | null;
  providers: RoleProviderOption[];
}

export interface WorkspaceSnapshot {
  version: 1;
  generatedAt: string;
  workspace: WorkspaceSummary;
  activeTaskId: string | null;
  activeMainConversationId: string | null;
  tasks: TaskSummary[];
  chat: ChatRecord[];
  runs: RunView[];
  roles: RoleConfigurationSnapshot;
  roleTargets: Record<"main" | "judge" | "actor" | "critic", RoleTarget>;
}

export interface DesktopSetupStatus {
  version: 1;
  generatedAt: string;
  ok: boolean;
  lines: string[];
}

export interface ControlCenterWorkspaceState {
  generatedAt: string;
  activeTaskId: string | null;
  tasks: TaskSummary[];
  runs: RunView[];
  roleTargets: Record<"main" | "judge" | "actor" | "critic", RoleTarget>;
}

export interface ControlCenterEntry {
  workspace: WorkspaceSummary;
  snapshot: ControlCenterWorkspaceState | null;
  error: string | null;
}

export interface ControlCenterSnapshot {
  version: 1;
  generatedAt: string;
  workspaces: ControlCenterEntry[];
}

export interface MainConversationSummary {
  id: string | null;
  title: string;
  createdAt: string;
  lastActivityAt: string;
  messageCount: number;
  userMessageCount: number;
  nativeSessionCount: number;
  current: boolean;
  archivedAt?: string;
}

export interface MainConversationCatalog {
  version: 1;
  generatedAt: string;
  conversations: MainConversationSummary[];
}

export interface SessionExportResult {
  path: string;
  createdAt: string;
}

export interface NativeSessionDetail {
  sessionId: string;
  cwd: string;
  writableDirs: string[];
  createdAt: string;
  lastUsedAt: string;
  source: string;
}

export interface WorkerDetail {
  id: string;
  turnId: string;
  featureId?: string;
  featureTitle?: string;
  role: "main" | "judge" | "actor" | "critic";
  engine: string;
  model: string;
  modelProvider?: string;
  state: "idle" | "starting" | "running" | "waiting" | "done" | "failed" | "cancelled";
  phase: string;
  summary: string;
  lastActivityAt: string;
  dir: string;
  statusPath: string;
  outputLogPath: string;
  nativeSession: NativeSessionDetail | null;
}

export interface TurnDetail {
  turnId: string;
  createdAt: string;
  request: string;
  workers: WorkerDetail[];
  contextReferences?: MessageContextReference[];
}

export interface CollaborationEvent {
  id: string;
  time: string;
  type: string;
  action: string;
  message: string;
  featureId?: string;
  turnId?: string;
  role?: string;
  engine?: string;
}

export interface CollaborationFeature {
  id: string;
  title: string;
  description: string;
  dependsOn: string[];
  turnId: string;
  state: string;
  updatedAt: string;
  actorEngine?: string;
  criticEngine?: string;
  actorModel?: string;
  criticModel?: string;
  findings: number;
  replies: number;
  resolvedFindings?: number;
  unresolvedFindings?: number;
}

export interface TaskSnapshot {
  version: 1;
  generatedAt: string;
  details: {
    task: TaskSummary;
    projectName: string;
    projectPath: string;
    turns: TurnDetail[];
    workers: WorkerDetail[];
  };
  collaboration: {
    taskId: string;
    features: CollaborationFeature[];
    events: CollaborationEvent[];
  };
  canRetry: boolean;
}

export interface DaemonEvent {
  version: 1;
  instanceId?: string;
  sequence?: number;
  type: "snapshot" | "error";
  payload: WorkspaceSnapshot | { message: string };
}

export interface WorkerOutputChunk {
  version: 1;
  workerId: string;
  cursor: number;
  nextCursor: number;
  reset: boolean;
  eof: boolean;
  text: string;
}

export interface DiffSource {
  id: string;
  kind: "workspace" | "worker";
  label: string;
  workerId?: string;
  workerRole?: string;
  path?: string;
  text: string;
  truncated: boolean;
}

export interface TaskDiffSnapshot {
  version: 1;
  taskId: string;
  generatedAt: string;
  sources: DiffSource[];
}

export interface NativeTerminalSession {
  version: 1;
  id: string;
  workspace: string;
  taskId: string;
  workerId: string;
  label: string;
  engine: string;
  nativeSessionId: string;
  cwd: string;
  mode: "resume" | "fork";
  status: "starting" | "running" | "exited" | "closed" | "failed";
  exitCode: number | null;
  error: string | null;
  startedAt: string;
  updatedAt: string;
}

export interface NativeTerminalOutput {
  version: 1;
  session: NativeTerminalSession;
  cursor: number;
  nextCursor: number;
  reset: boolean;
  eof: boolean;
  text: string;
}
