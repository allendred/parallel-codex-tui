import type {
  ControlCenterSnapshot,
  DaemonEvent,
  DesktopSetupStatus,
  MainConversationCatalog,
  MessageContextReference,
  NativeTerminalOutput,
  NativeTerminalSession,
  RoleConfigurationScope,
  RoleExecutionSelection,
  TaskDiffSnapshot,
  TaskSnapshot,
  WorkerOutputChunk,
  WorkspaceSnapshot,
  WorkspaceSummary
} from "./types";
import type { ControlCenterEntry } from "./control-center";

export async function listWorkspaces(): Promise<WorkspaceSummary[]> {
  const result = await window.parallelCodex.request<{ version: 1; workspaces: WorkspaceSummary[] }>({
    path: "/api/v1/workspaces"
  });
  return result.workspaces;
}

export async function loadControlCenterEntries(): Promise<ControlCenterEntry[]> {
  const result = await window.parallelCodex.request<ControlCenterSnapshot>({
    path: "/api/v1/control-center"
  });
  return result.workspaces;
}

export function openWorkspace(workspace: string): Promise<WorkspaceSnapshot> {
  return window.parallelCodex.request({
    path: "/api/v1/workspaces/open",
    method: "POST",
    body: { workspace }
  });
}

export function loadSnapshot(workspace: string): Promise<WorkspaceSnapshot> {
  return window.parallelCodex.request({
    path: `/api/v1/snapshot?workspace=${encodeURIComponent(workspace)}`
  });
}

export function loadSetupStatus(workspace: string): Promise<DesktopSetupStatus> {
  return window.parallelCodex.request({
    path: `/api/v1/setup?workspace=${encodeURIComponent(workspace)}`
  });
}

export function loadTask(workspace: string, taskId: string): Promise<TaskSnapshot> {
  return window.parallelCodex.request({
    path: `/api/v1/tasks/${encodeURIComponent(taskId)}?workspace=${encodeURIComponent(workspace)}`
  });
}

export async function activateTask(workspace: string, taskId: string | null): Promise<void> {
  await window.parallelCodex.request({
    path: "/api/v1/active-task",
    method: "PUT",
    body: { workspace, taskId }
  });
}

export function listMainConversations(
  workspace: string,
  includeArchived = false
): Promise<MainConversationCatalog> {
  const query = new URLSearchParams({ workspace, includeArchived: String(includeArchived) });
  return window.parallelCodex.request({ path: `/api/v1/main-conversations?${query}` });
}

export function startMainConversation(workspace: string): Promise<unknown> {
  return window.parallelCodex.request({
    path: "/api/v1/main-conversations",
    method: "POST",
    body: { workspace }
  });
}

export function activateMainConversation(workspace: string, conversationId: string | null): Promise<unknown> {
  return window.parallelCodex.request({
    path: "/api/v1/main-conversations/active",
    method: "PUT",
    body: { workspace, conversationId }
  });
}

export function renameMainConversation(
  workspace: string,
  conversationId: string | null,
  title: string
): Promise<unknown> {
  return window.parallelCodex.request({
    path: "/api/v1/main-conversations/title",
    method: "PUT",
    body: { workspace, conversationId, title }
  });
}

export function archiveMainConversation(
  workspace: string,
  conversationId: string | null,
  archived: boolean
): Promise<unknown> {
  return window.parallelCodex.request({
    path: "/api/v1/main-conversations/archive",
    method: "PUT",
    body: { workspace, conversationId, archived }
  });
}

export function exportMainConversation(
  workspace: string,
  conversationId: string | null
): Promise<{ version: 1; exported: { path: string; createdAt: string } }> {
  return window.parallelCodex.request({
    path: "/api/v1/main-conversations/export",
    method: "POST",
    body: { workspace, conversationId }
  });
}

export function renameTask(workspace: string, taskId: string, title: string): Promise<unknown> {
  return window.parallelCodex.request({
    path: `/api/v1/tasks/${encodeURIComponent(taskId)}/title`,
    method: "PUT",
    body: { workspace, title }
  });
}

export function archiveTask(workspace: string, taskId: string, archived: boolean): Promise<unknown> {
  return window.parallelCodex.request({
    path: `/api/v1/tasks/${encodeURIComponent(taskId)}/archive`,
    method: "PUT",
    body: { workspace, archived }
  });
}

export function exportTask(
  workspace: string,
  taskId: string
): Promise<{ version: 1; exported: { path: string; createdAt: string } }> {
  return window.parallelCodex.request({
    path: `/api/v1/tasks/${encodeURIComponent(taskId)}/export`,
    method: "POST",
    body: { workspace }
  });
}

export function submitMessage(
  workspace: string,
  request: string,
  taskId: string | null,
  contextReferences: MessageContextReference[] = [],
  idempotencyKey?: string
): Promise<unknown> {
  return window.parallelCodex.request({
    path: "/api/v1/messages",
    method: "POST",
    body: {
      workspace,
      request,
      taskId,
      contextReferences,
      ...(idempotencyKey ? { idempotencyKey } : {})
    }
  });
}

export function retryTask(workspace: string, taskId: string): Promise<unknown> {
  return window.parallelCodex.request({
    path: `/api/v1/tasks/${encodeURIComponent(taskId)}/retry`,
    method: "POST",
    body: { workspace }
  });
}

export function featureCommand(
  workspace: string,
  taskId: string,
  featureId: string,
  action: "pause" | "cancel" | "resume"
): Promise<unknown> {
  return window.parallelCodex.request({
    path: `/api/v1/features/${encodeURIComponent(featureId)}/${action}`,
    method: "POST",
    body: { workspace, taskId }
  });
}

export function cancelRun(workspace: string, runId: string): Promise<unknown> {
  return window.parallelCodex.request({
    path: `/api/v1/runs/${encodeURIComponent(runId)}/cancel`,
    method: "POST",
    body: { workspace }
  });
}

export function loadWorkerOutput(
  workspace: string,
  taskId: string,
  workerId: string,
  cursor: number,
  options: {
    mode?: "forward" | "tail" | "before";
    maxBytes?: number;
  } = {}
): Promise<WorkerOutputChunk> {
  const query = new URLSearchParams({
    workspace,
    taskId,
    workerId,
    cursor: String(cursor),
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.maxBytes ? { maxBytes: String(options.maxBytes) } : {})
  });
  return window.parallelCodex.request({ path: `/api/v1/worker-output?${query}` });
}

export function loadTaskDiff(workspace: string, taskId: string): Promise<TaskDiffSnapshot> {
  const query = new URLSearchParams({ workspace, taskId });
  return window.parallelCodex.request({ path: `/api/v1/diff?${query}` });
}

export function updateRoleConfiguration(input: {
  workspace: string;
  scope: RoleConfigurationScope;
  taskId: string | null;
  roles: RoleExecutionSelection;
}): Promise<unknown> {
  return window.parallelCodex.request({
    path: "/api/v1/roles",
    method: "PUT",
    body: input
  });
}

export function clearRoleConfiguration(input: {
  workspace: string;
  scope: RoleConfigurationScope;
  taskId: string | null;
}): Promise<unknown> {
  return window.parallelCodex.request({
    path: "/api/v1/roles",
    method: "DELETE",
    body: input
  });
}

export function createNativeTerminal(input: {
  workspace: string;
  taskId: string;
  workerId: string;
  mode?: "resume" | "fork";
  cols: number;
  rows: number;
}): Promise<NativeTerminalSession> {
  return window.parallelCodex.request({
    path: "/api/v1/native-sessions",
    method: "POST",
    body: { ...input, mode: input.mode ?? "resume" }
  });
}

export function loadNativeTerminalOutput(
  sessionId: string,
  cursor: number
): Promise<NativeTerminalOutput> {
  const query = new URLSearchParams({ cursor: String(cursor) });
  return window.parallelCodex.request({
    path: `/api/v1/native-sessions/${encodeURIComponent(sessionId)}/output?${query}`
  });
}

export async function writeNativeTerminal(sessionId: string, data: string): Promise<void> {
  await window.parallelCodex.request({
    path: `/api/v1/native-sessions/${encodeURIComponent(sessionId)}/input`,
    method: "POST",
    body: { data }
  });
}

export async function resizeNativeTerminal(sessionId: string, cols: number, rows: number): Promise<void> {
  await window.parallelCodex.request({
    path: `/api/v1/native-sessions/${encodeURIComponent(sessionId)}/size`,
    method: "PUT",
    body: { cols, rows }
  });
}

export async function closeNativeTerminal(sessionId: string): Promise<void> {
  await window.parallelCodex.request({
    path: `/api/v1/native-sessions/${encodeURIComponent(sessionId)}`,
    method: "DELETE"
  });
}

export function subscribeWorkspace(
  workspace: string,
  listener: (event: DaemonEvent) => void
): () => void {
  return window.parallelCodex.subscribeWorkspace(workspace, (event) => listener(event as DaemonEvent));
}
