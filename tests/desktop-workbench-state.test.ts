import { describe, expect, it } from "vitest";
import {
  defaultWorkbenchLayout,
  inspectorViews,
  inspectorViewForPrimary,
  layoutForPrimaryView,
  loadWorkbenchLayout,
  normalizeWorkbenchLayout,
  primaryRatioFromPointer,
  saveWorkbenchLayout,
  workbenchGridTemplate,
  workbenchStorageKey,
  type StorageLike
} from "../apps/desktop/src/renderer/src/workbench-state.js";

describe("desktop Workbench state", () => {
  it("starts with a focused primary view and repairs malformed persisted values", () => {
    expect(loadWorkbenchLayout(null, "/tmp/project")).toEqual(defaultWorkbenchLayout);
    expect(defaultWorkbenchLayout.inspectorOpen).toBe(false);
    expect(normalizeWorkbenchLayout({
      inspectorOpen: "yes",
      inspectorView: "chat",
      primaryRatio: 9
    })).toEqual({
      inspectorOpen: false,
      inspectorView: "diff",
      primaryRatio: 0.72
    });
  });

  it("persists layouts independently for each Workspace", () => {
    const storage = memoryStorage();
    saveWorkbenchLayout(storage, "/tmp/one", {
      inspectorOpen: false,
      inspectorView: "workers",
      primaryRatio: 0.55
    });
    saveWorkbenchLayout(storage, "/tmp/two", {
      inspectorOpen: true,
      inspectorView: "activity",
      primaryRatio: 0.68
    });

    expect(loadWorkbenchLayout(storage, "/tmp/one")).toEqual({
      inspectorOpen: false,
      inspectorView: "workers",
      primaryRatio: 0.55
    });
    expect(loadWorkbenchLayout(storage, "/tmp/two").inspectorView).toBe("activity");
    expect(workbenchStorageKey("/tmp/one")).not.toBe(workbenchStorageKey("/tmp/two"));
  });

  it("clamps pointer resizing to usable pane ratios", () => {
    expect(primaryRatioFromPointer(100, 0, 1000)).toBe(0.42);
    expect(primaryRatioFromPointer(620, 0, 1000)).toBe(0.62);
    expect(primaryRatioFromPointer(900, 0, 1000)).toBe(0.72);
    expect(primaryRatioFromPointer(500, 0, 0)).toBe(defaultWorkbenchLayout.primaryRatio);
  });

  it("fills the workbench while preserving both pane minimums", () => {
    expect(workbenchGridTemplate(0.62)).toBe(
      "clamp(360px, calc((100% - 5px) * 0.62), calc(100% - 325px)) 5px minmax(320px, 1fr)"
    );
    expect(workbenchGridTemplate(2)).toContain("* 0.72)");
  });

  it("moves the Inspector away from a view selected in the main pane", () => {
    expect(inspectorViewForPrimary("chat", "diff")).toBe("diff");
    expect(inspectorViewForPrimary("diff", "diff")).not.toBe("diff");
  });

  it("prioritizes Worker logs while keeping the Inspector available on demand", () => {
    const layout = {
      inspectorOpen: true,
      inspectorView: "activity" as const,
      primaryRatio: 0.62
    };
    expect(layoutForPrimaryView(layout, "workers")).toEqual({
      ...layout,
      inspectorOpen: false
    });
    expect(layoutForPrimaryView(layout, "chat")).toEqual(layout);
  });

  it("keeps Architecture primary-only and closes the Inspector when selected", () => {
    const layout = {
      inspectorOpen: true,
      inspectorView: "diff" as const,
      primaryRatio: 0.62
    };

    expect(inspectorViews).not.toContain("architecture");
    expect(layoutForPrimaryView(layout, "architecture")).toEqual({
      ...layout,
      inspectorOpen: false
    });
  });
});

function memoryStorage(): StorageLike {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); }
  };
}
