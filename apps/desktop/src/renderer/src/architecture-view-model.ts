import type {
  ArchitectureExecutionTask,
  ArchitectureMemorySummary,
  ArchitectureNodeContext,
  ArchitectureScope
} from "../../shared/architecture.js";
import type { MessageContextReference, TaskSnapshot } from "./types.js";
import { defaultTranslator, type Translator } from "./i18n.js";

export function architectureScopeLabel(
  scope: ArchitectureScope,
  t: Translator = defaultTranslator
): string {
  return scope === "system" ? t("工程") : t("执行");
}

export function executionArchitectureTask(
  task: TaskSnapshot | null
): ArchitectureExecutionTask | null {
  if (!task) return null;
  return {
    id: task.details.task.id,
    title: task.details.task.title,
    status: task.details.task.status,
    features: task.collaboration.features.map((feature) => ({
      id: feature.id,
      title: feature.title,
      description: feature.description,
      dependsOn: feature.dependsOn,
      turnId: feature.turnId,
      state: feature.state
    })),
    workers: task.details.workers.map((worker) => ({
      id: worker.id,
      turnId: worker.turnId,
      ...(worker.featureId ? { featureId: worker.featureId } : {}),
      ...(worker.featureTitle ? { featureTitle: worker.featureTitle } : {}),
      role: worker.role,
      engine: worker.engine,
      model: worker.model,
      state: worker.state,
      phase: worker.phase,
      summary: worker.summary
    }))
  };
}

export function architectureReferenceForNode(
  scope: ArchitectureScope,
  node: ArchitectureNodeContext,
  memory: ArchitectureMemorySummary | null = null
): MessageContextReference {
  return {
    kind: "architecture",
    scope,
    nodeId: node.id,
    label: node.label,
    ...(node.description ? { description: node.description } : {}),
    ...(node.sourcePath ? { sourcePath: node.sourcePath } : {}),
    ...(node.relationships.length > 0 ? { relationships: node.relationships } : {}),
    ...(scope === "system" && memory ? {
      memoryRevision: memory.revision,
      memoryState: memory.state,
      memoryCapturedAt: memory.capturedAt
    } : {})
  };
}
