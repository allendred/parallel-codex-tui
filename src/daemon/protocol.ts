import { z } from "zod";
import type {
  RoleConfigurationScope,
  RoleConfigurationSnapshot,
  RoleExecutionSelection
} from "../core/role-configuration.js";
import type { MainConversationSummary } from "../core/session-manager.js";
import type { TaskIndexSummary } from "../core/session-index.js";
import {
  ConversationIdSchema,
  EngineNameSchema,
  MessageContextReferencesSchema,
  WorkerModelNameSchema,
  type ChatRecord,
  type MessageContextReference
} from "../domain/schemas.js";
import type { SupervisorRunsReport, SupervisorSubmissionResult } from "../supervisor/operations.js";
import type { TaskSessionDetails } from "../core/task-session-details.js";
import type { CollaborationTimeline } from "../core/collaboration-timeline.js";

export const DAEMON_API_VERSION = 1 as const;

export const DaemonWorkspaceRequestSchema = z.object({
  workspace: z.string().min(1)
}).strict();

export const DaemonMessageRequestSchema = DaemonWorkspaceRequestSchema.extend({
  request: z.string().trim().min(1),
  taskId: z.string().min(1).nullable().optional(),
  idempotencyKey: z.string().min(1).nullable().optional(),
  contextReferences: MessageContextReferencesSchema.optional()
}).strict();

export type DaemonMessageContextReference = MessageContextReference;

export const DaemonTaskRequestSchema = DaemonWorkspaceRequestSchema.extend({
  taskId: z.string().min(1)
}).strict();

export const DaemonMainConversationRequestSchema = DaemonWorkspaceRequestSchema.extend({
  conversationId: ConversationIdSchema.nullable()
}).strict();

export const DaemonMainConversationRenameRequestSchema = DaemonMainConversationRequestSchema.extend({
  title: z.string().trim().min(1).max(160)
}).strict();

export const DaemonMainConversationArchiveRequestSchema = DaemonMainConversationRequestSchema.extend({
  archived: z.boolean()
}).strict();

export const DaemonTaskRenameRequestSchema = DaemonTaskRequestSchema.extend({
  title: z.string().trim().min(1).max(160)
}).strict();

export const DaemonTaskArchiveRequestSchema = DaemonTaskRequestSchema.extend({
  archived: z.boolean()
}).strict();

export const DaemonFeatureRequestSchema = DaemonTaskRequestSchema.extend({
  featureId: z.string().min(1)
}).strict();

const DaemonRoleExecutionTargetSchema = z.object({
  engine: EngineNameSchema,
  model: WorkerModelNameSchema
}).strict();

export const DaemonRoleConfigurationRequestSchema = DaemonWorkspaceRequestSchema.extend({
  scope: z.enum(["next", "task", "future"]),
  taskId: z.string().min(1).nullable().optional(),
  roles: z.object({
    main: DaemonRoleExecutionTargetSchema,
    judge: DaemonRoleExecutionTargetSchema,
    actor: DaemonRoleExecutionTargetSchema,
    critic: DaemonRoleExecutionTargetSchema
  }).strict()
}).strict();

export const DaemonRoleConfigurationClearRequestSchema = DaemonWorkspaceRequestSchema.extend({
  scope: z.enum(["next", "task", "future"]),
  taskId: z.string().min(1).nullable().optional()
}).strict();

export const DaemonNativeSessionCreateSchema = DaemonTaskRequestSchema.extend({
  workerId: z.string().min(1),
  mode: z.enum(["resume", "fork"]).default("resume"),
  cols: z.number().int().min(20).max(500).default(120),
  rows: z.number().int().min(5).max(300).default(36)
}).strict();

export const DaemonNativeSessionInputSchema = z.object({
  data: z.string().max(128 * 1024)
}).strict();

export const DaemonNativeSessionResizeSchema = z.object({
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(5).max(300)
}).strict();

export interface DaemonHealth {
  version: typeof DAEMON_API_VERSION;
  instanceId: string;
  pid: number;
  startedAt: string;
}

export interface DaemonWorkspaceSummary {
  path: string;
  name: string;
  exists: boolean;
  lastUsedAt: string | null;
  open: boolean;
}

export interface DaemonRoleTarget {
  engine: string;
  model: string;
  provider: string;
}

export interface DaemonWorkspaceSnapshot {
  version: typeof DAEMON_API_VERSION;
  generatedAt: string;
  workspace: DaemonWorkspaceSummary;
  activeTaskId: string | null;
  activeMainConversationId: string | null;
  tasks: TaskIndexSummary[];
  chat: ChatRecord[];
  runs: SupervisorRunsReport["runs"];
  roles: RoleConfigurationSnapshot;
  roleTargets: Record<"main" | "judge" | "actor" | "critic", DaemonRoleTarget>;
}

export interface DaemonSetupStatus {
  version: typeof DAEMON_API_VERSION;
  generatedAt: string;
  ok: boolean;
  lines: string[];
}

export interface DaemonControlCenterWorkspaceState {
  generatedAt: string;
  activeTaskId: string | null;
  tasks: TaskIndexSummary[];
  runs: SupervisorRunsReport["runs"];
  roleTargets: Record<"main" | "judge" | "actor" | "critic", DaemonRoleTarget>;
}

export interface DaemonControlCenterEntry {
  workspace: DaemonWorkspaceSummary;
  snapshot: DaemonControlCenterWorkspaceState | null;
  error: string | null;
}

export interface DaemonControlCenterSnapshot {
  version: typeof DAEMON_API_VERSION;
  generatedAt: string;
  workspaces: DaemonControlCenterEntry[];
}

export interface DaemonMainConversationCatalog {
  version: typeof DAEMON_API_VERSION;
  generatedAt: string;
  conversations: MainConversationSummary[];
}

export interface DaemonTaskSnapshot {
  version: typeof DAEMON_API_VERSION;
  generatedAt: string;
  details: TaskSessionDetails;
  collaboration: CollaborationTimeline;
  canRetry: boolean;
}

export interface DaemonWorkerOutputChunk {
  version: typeof DAEMON_API_VERSION;
  workerId: string;
  cursor: number;
  nextCursor: number;
  reset: boolean;
  eof: boolean;
  text: string;
}

export interface DaemonDiffSource {
  id: string;
  kind: "workspace" | "worker";
  label: string;
  workerId?: string;
  workerRole?: string;
  path?: string;
  text: string;
  truncated: boolean;
}

export interface DaemonTaskDiffSnapshot {
  version: typeof DAEMON_API_VERSION;
  taskId: string;
  generatedAt: string;
  sources: DaemonDiffSource[];
}

export interface DaemonRoleConfigurationUpdate {
  workspace: string;
  scope: RoleConfigurationScope;
  taskId?: string | null;
  roles: RoleExecutionSelection;
}

export interface DaemonNativeTerminalSession {
  version: typeof DAEMON_API_VERSION;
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

export interface DaemonNativeTerminalOutput {
  version: typeof DAEMON_API_VERSION;
  session: DaemonNativeTerminalSession;
  cursor: number;
  nextCursor: number;
  reset: boolean;
  eof: boolean;
  text: string;
}

export interface DaemonSubmissionResponse {
  version: typeof DAEMON_API_VERSION;
  submission: SupervisorSubmissionResult;
}

export type DaemonEvent =
  | {
      version: typeof DAEMON_API_VERSION;
      instanceId: string;
      sequence: number;
      at: string;
      workspace: string;
      type: "snapshot";
      payload: DaemonWorkspaceSnapshot;
    }
  | {
      version: typeof DAEMON_API_VERSION;
      instanceId: string;
      sequence: number;
      at: string;
      workspace: string;
      type: "error";
      payload: { message: string };
    };

export interface DaemonErrorResponse {
  version: typeof DAEMON_API_VERSION;
  error: {
    code: string;
    message: string;
    requestId: string;
  };
}
