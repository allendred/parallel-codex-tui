import type {
  ControlCenterEntry,
  ControlCenterWorkspaceState,
  RunView,
  TaskSummary,
  WorkspaceSummary
} from "./types.js";
export type { ControlCenterEntry } from "./types.js";

const terminalRunStates = new Set<RunView["status"]>([
  "completed",
  "failed",
  "cancelled"
]);
const attentionTaskStates = new Set<TaskSummary["status"]>([
  "failed",
  "paused",
  "revision_needed"
]);

export interface ControlCenterRun {
  workspace: WorkspaceSummary;
  run: RunView;
  task: TaskSummary | null;
}

export interface ControlCenterMetrics {
  workspaceCount: number;
  taskCount: number;
  workerCount: number;
  activeRunCount: number;
  attentionTaskCount: number;
}

export function isActiveControlCenterRun(run: RunView): boolean {
  return !terminalRunStates.has(run.status);
}

export function visibleControlCenterTasks(snapshot: ControlCenterWorkspaceState | null): TaskSummary[] {
  return snapshot?.tasks.filter((task) => !task.archived_at) ?? [];
}

export function attentionControlCenterTasks(snapshot: ControlCenterWorkspaceState | null): TaskSummary[] {
  return visibleControlCenterTasks(snapshot).filter((task) => attentionTaskStates.has(task.status));
}

export function collectControlCenterRuns(entries: ControlCenterEntry[]): ControlCenterRun[] {
  return entries.flatMap((entry) => (
    entry.snapshot?.runs
      .filter(isActiveControlCenterRun)
      .map((run) => ({
        workspace: entry.workspace,
        run,
        task: run.task_id
          ? entry.snapshot?.tasks.find((task) => task.id === run.task_id) ?? null
          : null
      })) ?? []
  )).sort((left, right) => (
    Date.parse(right.run.updated_at) - Date.parse(left.run.updated_at)
  ));
}

export function summarizeControlCenter(entries: ControlCenterEntry[]): ControlCenterMetrics {
  const tasks = entries.flatMap((entry) => visibleControlCenterTasks(entry.snapshot));
  return {
    workspaceCount: entries.length,
    taskCount: tasks.length,
    workerCount: tasks.reduce((total, task) => total + task.workerCount, 0),
    activeRunCount: collectControlCenterRuns(entries).length,
    attentionTaskCount: entries.reduce(
      (total, entry) => total + attentionControlCenterTasks(entry.snapshot).length,
      0
    )
  };
}

export function sortControlCenterEntries(
  entries: ControlCenterEntry[],
  currentWorkspace: string
): ControlCenterEntry[] {
  return [...entries].sort((left, right) => {
    const priority = entryPriority(right, currentWorkspace) - entryPriority(left, currentWorkspace);
    if (priority !== 0) return priority;
    return entryTimestamp(right) - entryTimestamp(left)
      || left.workspace.name.localeCompare(right.workspace.name);
  });
}

export function controlCenterEntryTone(
  entry: ControlCenterEntry
): "active" | "danger" | "warning" | "success" | "muted" {
  if (entry.error) return "danger";
  if (entry.snapshot?.runs.some(isActiveControlCenterRun)) return "active";
  if (attentionControlCenterTasks(entry.snapshot).some((task) => task.status === "failed")) {
    return "danger";
  }
  if (attentionControlCenterTasks(entry.snapshot).length > 0) return "warning";
  if (entry.snapshot) return "success";
  return "muted";
}

function entryPriority(entry: ControlCenterEntry, currentWorkspace: string): number {
  let score = entry.workspace.path === currentWorkspace ? 4 : 0;
  if (entry.snapshot?.runs.some(isActiveControlCenterRun)) score += 8;
  if (attentionControlCenterTasks(entry.snapshot).length > 0) score += 2;
  if (entry.error) score -= 1;
  return score;
}

function entryTimestamp(entry: ControlCenterEntry): number {
  const values = [
    entry.workspace.lastUsedAt,
    entry.snapshot?.generatedAt,
    ...(entry.snapshot?.runs.map((run) => run.updated_at) ?? [])
  ].filter((value): value is string => Boolean(value));
  return Math.max(0, ...values.map((value) => Date.parse(value) || 0));
}
