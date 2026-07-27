export type WorkbenchView = "chat" | "architecture" | "plan" | "workers" | "diff" | "activity";
export type InspectorView = Exclude<WorkbenchView, "chat" | "architecture">;

export interface WorkbenchLayoutState {
  inspectorOpen: boolean;
  inspectorView: InspectorView;
  primaryRatio: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const inspectorViews: readonly InspectorView[] = ["plan", "workers", "diff", "activity"];
export const defaultWorkbenchLayout: WorkbenchLayoutState = {
  inspectorOpen: false,
  inspectorView: "diff",
  primaryRatio: 0.62
};

const MIN_PRIMARY_RATIO = 0.42;
const MAX_PRIMARY_RATIO = 0.72;

export function loadWorkbenchLayout(
  storage: StorageLike | null,
  workspace: string
): WorkbenchLayoutState {
  if (!storage) return { ...defaultWorkbenchLayout };
  try {
    const raw = storage.getItem(workbenchStorageKey(workspace));
    return raw ? normalizeWorkbenchLayout(JSON.parse(raw)) : { ...defaultWorkbenchLayout };
  } catch {
    return { ...defaultWorkbenchLayout };
  }
}

export function saveWorkbenchLayout(
  storage: StorageLike | null,
  workspace: string,
  layout: WorkbenchLayoutState
): void {
  if (!storage) return;
  try {
    storage.setItem(workbenchStorageKey(workspace), JSON.stringify(normalizeWorkbenchLayout(layout)));
  } catch {
    // Layout persistence must never block the task UI.
  }
}

export function normalizeWorkbenchLayout(value: unknown): WorkbenchLayoutState {
  if (!value || typeof value !== "object") return { ...defaultWorkbenchLayout };
  const candidate = value as Partial<WorkbenchLayoutState>;
  return {
    inspectorOpen: typeof candidate.inspectorOpen === "boolean"
      ? candidate.inspectorOpen
      : defaultWorkbenchLayout.inspectorOpen,
    inspectorView: inspectorViewIsValid(candidate.inspectorView)
      ? candidate.inspectorView
      : defaultWorkbenchLayout.inspectorView,
    primaryRatio: clampPrimaryRatio(candidate.primaryRatio)
  };
}

export function clampPrimaryRatio(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_PRIMARY_RATIO, Math.max(MIN_PRIMARY_RATIO, value))
    : defaultWorkbenchLayout.primaryRatio;
}

export function primaryRatioFromPointer(clientX: number, left: number, width: number): number {
  if (!Number.isFinite(width) || width <= 0) return defaultWorkbenchLayout.primaryRatio;
  return clampPrimaryRatio((clientX - left) / width);
}

export function workbenchGridTemplate(primaryRatio: number): string {
  const ratio = clampPrimaryRatio(primaryRatio);
  return `clamp(360px, calc((100% - 5px) * ${ratio}), calc(100% - 325px)) 5px minmax(320px, 1fr)`;
}

export function inspectorViewForPrimary(
  primary: WorkbenchView,
  current: InspectorView
): InspectorView {
  if (primary !== current) return current;
  return inspectorViews.find((view) => view !== primary) ?? "diff";
}

export function layoutForPrimaryView(
  current: WorkbenchLayoutState,
  primary: WorkbenchView
): WorkbenchLayoutState {
  return {
    ...current,
    inspectorOpen: primary === "workers" || primary === "architecture"
      ? false
      : current.inspectorOpen,
    inspectorView: inspectorViewForPrimary(primary, current.inspectorView)
  };
}

export function workbenchStorageKey(workspace: string): string {
  return `parallel-codex:workbench:${encodeURIComponent(workspace)}`;
}

function inspectorViewIsValid(value: unknown): value is InspectorView {
  return inspectorViews.includes(value as InspectorView);
}
