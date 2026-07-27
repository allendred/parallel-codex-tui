import { describe, expect, it } from "vitest";
import { presentFeatureState } from "../apps/desktop/src/renderer/src/feature-state-presentation.js";
import { createTranslator } from "../apps/desktop/src/renderer/src/i18n.js";

describe("desktop Feature state presentation", () => {
  it("marks unfinished Feature evidence as stale after a Task completes", () => {
    expect(presentFeatureState("done", "critic_running")).toEqual({
      label: "过期检查点",
      recordedLabel: "审查中",
      toneOverride: "warning",
      terminalCheckpoint: true,
      controlsAllowed: false
    });
  });

  it("marks unfinished Feature evidence as interrupted after failure", () => {
    expect(presentFeatureState("failed", "actor_done")).toEqual({
      label: "已中断",
      recordedLabel: "实现完成",
      toneOverride: "warning",
      terminalCheckpoint: true,
      controlsAllowed: false
    });
  });

  it("keeps live Feature state and controls while the Task is active", () => {
    expect(presentFeatureState("critic_running", "critic_running")).toEqual({
      label: "审查中",
      recordedLabel: null,
      toneOverride: null,
      terminalCheckpoint: false,
      controlsAllowed: true
    });
  });

  it("keeps terminal Feature evidence unchanged", () => {
    expect(presentFeatureState("done", "approved")).toEqual({
      label: "已通过",
      recordedLabel: null,
      toneOverride: null,
      terminalCheckpoint: false,
      controlsAllowed: false
    });
  });

  it("presents stale Feature evidence in English", () => {
    expect(presentFeatureState("done", "critic_running", createTranslator("en-US"))).toEqual({
      label: "Stale checkpoint",
      recordedLabel: "Reviewing",
      toneOverride: "warning",
      terminalCheckpoint: true,
      controlsAllowed: false
    });
  });
});
