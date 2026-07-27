import type { TaskState } from "./types.js";
import { defaultTranslator, localizedToken, type Translator } from "./i18n.js";

const terminalTaskStates = new Set<TaskState>(["done", "failed", "cancelled"]);
const unfinishedFeatureStates = new Set([
  "created",
  "queued",
  "actor_running",
  "actor_done",
  "critic_running",
  "critic_done",
  "revision_needed",
  "integrating",
  "verifying",
  "paused"
]);

export interface FeatureStatePresentation {
  label: string;
  recordedLabel: string | null;
  toneOverride: "warning" | null;
  terminalCheckpoint: boolean;
  controlsAllowed: boolean;
}

export function presentFeatureState(
  taskState: TaskState,
  featureState: string,
  t: Translator = defaultTranslator
): FeatureStatePresentation {
  const recordedLabel = localizedToken(t, featureState);
  const terminalCheckpoint = terminalTaskStates.has(taskState)
    && unfinishedFeatureStates.has(featureState);

  if (!terminalCheckpoint) {
    return {
      label: recordedLabel,
      recordedLabel: null,
      toneOverride: null,
      terminalCheckpoint: false,
      controlsAllowed: !terminalTaskStates.has(taskState)
    };
  }

  return {
    label: taskState === "done" ? t("过期检查点") : t("已中断"),
    recordedLabel,
    toneOverride: "warning",
    terminalCheckpoint: true,
    controlsAllowed: false
  };
}
