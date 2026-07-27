import type { ArchitectureExecutionTask } from "../shared/architecture.js";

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

function isExecutionTaskShape(value: unknown): value is ArchitectureExecutionTask {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const task = value as Record<string, unknown>;
  return typeof task.id === "string"
    && typeof task.title === "string"
    && typeof task.status === "string"
    && Array.isArray(task.features)
    && Array.isArray(task.workers);
}
