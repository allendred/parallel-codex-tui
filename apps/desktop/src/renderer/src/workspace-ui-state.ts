import type { TaskSummary } from "./types.js";
import type { StorageLike, WorkbenchView } from "./workbench-state.js";

export interface WorkspaceUiState {
  selectedTaskId: string | null;
  recentTaskId: string | null;
  selectedWorkerByTask: Record<string, string>;
  view: WorkbenchView;
  navOpen: boolean;
}

export const defaultWorkspaceUiState: WorkspaceUiState = {
  selectedTaskId: null,
  recentTaskId: null,
  selectedWorkerByTask: {},
  view: "chat",
  navOpen: true
};

const views: readonly WorkbenchView[] = ["chat", "architecture", "plan", "workers", "diff", "activity"];

export function loadWorkspaceUiState(
  storage: StorageLike | null,
  workspace: string
): WorkspaceUiState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(workspaceUiStorageKey(workspace));
    return raw ? normalizeWorkspaceUiState(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveWorkspaceUiState(
  storage: StorageLike | null,
  workspace: string,
  state: WorkspaceUiState
): void {
  if (!storage) return;
  try {
    storage.setItem(
      workspaceUiStorageKey(workspace),
      JSON.stringify(normalizeWorkspaceUiState(state))
    );
  } catch {
    // Navigation persistence must never block the workspace.
  }
}

export function normalizeWorkspaceUiState(value: unknown): WorkspaceUiState {
  if (!value || typeof value !== "object") return { ...defaultWorkspaceUiState };
  const candidate = value as Partial<WorkspaceUiState>;
  return {
    selectedTaskId: stringOrNull(candidate.selectedTaskId),
    recentTaskId: stringOrNull(candidate.recentTaskId),
    selectedWorkerByTask: stringRecord(candidate.selectedWorkerByTask),
    view: views.includes(candidate.view as WorkbenchView) ? candidate.view! : "chat",
    navOpen: typeof candidate.navOpen === "boolean" ? candidate.navOpen : true
  };
}

export function resolveWorkspaceUiState(
  activeTaskId: string | null,
  tasks: TaskSummary[],
  stored: WorkspaceUiState | null
): WorkspaceUiState {
  const available = new Set(
    tasks.filter((task) => !task.archived_at).map((task) => task.id)
  );
  const daemonTaskId = activeTaskId && available.has(activeTaskId) ? activeTaskId : null;
  const storedTaskId = stored?.selectedTaskId && available.has(stored.selectedTaskId)
    ? stored.selectedTaskId
    : null;
  const selectedTaskId = daemonTaskId ?? storedTaskId;
  const storedRecentTaskId = stored?.recentTaskId && available.has(stored.recentTaskId)
    ? stored.recentTaskId
    : null;
  const recentTaskId = selectedTaskId ?? storedRecentTaskId ?? tasks.find(
    (task) => !task.archived_at
  )?.id ?? null;
  const selectedWorkerByTask = Object.fromEntries(
    Object.entries(stored?.selectedWorkerByTask ?? {})
      .filter(([taskId]) => available.has(taskId))
  );
  return {
    selectedTaskId,
    recentTaskId,
    selectedWorkerByTask,
    view: selectedTaskId
      ? stored?.view ?? "chat"
      : stored?.view === "architecture" ? "architecture" : "chat",
    navOpen: stored?.navOpen ?? true
  };
}

export function workspaceUiStorageKey(workspace: string): string {
  return `parallel-codex:workspace-ui:${encodeURIComponent(workspace)}`;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, entry]) => key.length > 0 && typeof entry === "string" && entry.length > 0)
  );
}
