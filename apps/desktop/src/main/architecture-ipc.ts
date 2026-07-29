import { isAbsolute, relative, resolve, sep } from "node:path";
import type {
  ArchitectureExecutionTask,
  ArchitectureRevisionProvenance
} from "../shared/architecture.js";

const maxExecutionPayloadBytes = 1024 * 1024;

export function normalizeArchitectureWorkspace(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error("Workspace path must be a non-empty string");
  }
  return value;
}

export function normalizeArchitectureRevision(value: unknown): number {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 999_999) {
    throw new Error("Architecture revision must be an integer from 1 to 999999");
  }
  return Number(value);
}

export function resolveArchitectureWorkspaceSource(
  workspaceValue: unknown,
  sourceValue: unknown
): string {
  const workspace = resolve(normalizeArchitectureWorkspace(workspaceValue));
  if (
    typeof sourceValue !== "string"
    || sourceValue.trim().length === 0
    || sourceValue.length > 4096
    || sourceValue.includes("\0")
    || isAbsolute(sourceValue)
  ) {
    throw new Error("Architecture source path must be a bounded Workspace-relative path");
  }
  const source = resolve(workspace, sourceValue);
  const relativePath = relative(workspace, source);
  if (
    relativePath === ".."
    || relativePath.startsWith(`..${sep}`)
    || isAbsolute(relativePath)
  ) {
    throw new Error("Architecture source path escapes the Workspace");
  }
  return source;
}

export function normalizeArchitectureProvenance(
  value: unknown
): ArchitectureRevisionProvenance | undefined {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Architecture provenance must be an object");
  }
  const provenance = value as Partial<ArchitectureRevisionProvenance>;
  if (
    provenance.origin !== "run"
    || !boundedIdentifier(provenance.runId)
    || !["completed", "failed", "cancelled"].includes(provenance.runStatus ?? "")
    || !optionalIdentifier(provenance.taskId)
    || !optionalIdentifier(provenance.turnId)
    || !Array.isArray(provenance.workerIds)
    || provenance.workerIds.length > 500
    || !provenance.workerIds.every(boundedIdentifier)
  ) {
    throw new Error("Architecture provenance is malformed");
  }
  return {
    origin: "run",
    runId: provenance.runId,
    runStatus: provenance.runStatus as "completed" | "failed" | "cancelled",
    ...(provenance.taskId ? { taskId: provenance.taskId } : {}),
    ...(provenance.turnId ? { turnId: provenance.turnId } : {}),
    workerIds: [...new Set(provenance.workerIds)]
  };
}

export function normalizeExecutionArchitectureTask(value: unknown): ArchitectureExecutionTask {
  if (!isExecutionTaskShape(value)) {
    throw new Error("Execution architecture task is malformed");
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new Error("Execution architecture task must be JSON serializable");
  }
  if (Buffer.byteLength(serialized, "utf8") > maxExecutionPayloadBytes) {
    throw new Error("Execution architecture task must be no larger than 1 MiB");
  }
  return value;
}

function boundedIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function optionalIdentifier(value: unknown): boolean {
  return value === undefined || boundedIdentifier(value);
}

function isExecutionTaskShape(value: unknown): value is ArchitectureExecutionTask {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const task = value as Record<string, unknown>;
  return typeof task.id === "string"
    && typeof task.title === "string"
    && typeof task.status === "string"
    && Array.isArray(task.features)
    && Array.isArray(task.workers);
}
