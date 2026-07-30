import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ArchitectureRevisionProvenance } from "../shared/architecture.js";

const UPDATE_VERSION = 1;
const MAX_UPDATE_BYTES = 32 * 1024 * 1024;
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SOURCE_FILES = 500;

export interface StoredArchitectureSource {
  path: string;
  content: string;
}

export interface StoredArchitectureCandidate {
  version: 1;
  id: string;
  createdAt: string;
  state: "generating" | "ready" | "invalid";
  submissionRoundId?: string;
  baseRevision: number | null;
  baselineSources: StoredArchitectureSource[];
  proposedSources?: StoredArchitectureSource[];
  provenance?: ArchitectureRevisionProvenance;
}

export interface StoredArchitectureRollback {
  version: 1;
  candidateId: string;
  appliedAt: string;
  state: "applying" | "ready";
  fromRevision: number | null;
  toRevision: number | null;
  previousSources: StoredArchitectureSource[];
  appliedSources: StoredArchitectureSource[];
}

export async function readArchitectureCandidate(
  workspace: string
): Promise<StoredArchitectureCandidate | null> {
  return readUpdateRecord(
    architectureUpdatePaths(workspace).candidate,
    (value) => parseCandidate(workspace, value)
  );
}

export async function writeArchitectureCandidate(
  workspace: string,
  candidate: StoredArchitectureCandidate
): Promise<void> {
  const normalized = parseCandidate(workspace, candidate);
  if (!normalized) throw new Error("Architecture candidate is malformed");
  await atomicWrite(
    architectureUpdatePaths(workspace).candidate,
    `${JSON.stringify(normalized, null, 2)}\n`
  );
}

export async function removeArchitectureCandidate(workspace: string): Promise<void> {
  await rm(architectureUpdatePaths(workspace).candidate, { force: true });
}

export async function readArchitectureRollback(
  workspace: string
): Promise<StoredArchitectureRollback | null> {
  return readUpdateRecord(
    architectureUpdatePaths(workspace).rollback,
    (value) => parseRollback(workspace, value)
  );
}

export async function writeArchitectureRollback(
  workspace: string,
  rollback: StoredArchitectureRollback
): Promise<void> {
  const normalized = parseRollback(workspace, rollback);
  if (!normalized) throw new Error("Architecture rollback record is malformed");
  await atomicWrite(
    architectureUpdatePaths(workspace).rollback,
    `${JSON.stringify(normalized, null, 2)}\n`
  );
}

export async function removeArchitectureRollback(workspace: string): Promise<void> {
  await rm(architectureUpdatePaths(workspace).rollback, { force: true });
}

function architectureUpdatePaths(workspace: string): {
  candidate: string;
  rollback: string;
} {
  const root = join(resolve(workspace), ".parallel-codex", "architecture");
  return {
    candidate: join(root, "update-candidate.json"),
    rollback: join(root, "update-rollback.json")
  };
}

async function readUpdateRecord<T>(
  path: string,
  parse: (value: unknown) => T | null
): Promise<T | null> {
  try {
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size > MAX_UPDATE_BYTES) return null;
    return parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
}

function parseCandidate(
  workspace: string,
  value: unknown
): StoredArchitectureCandidate | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Partial<StoredArchitectureCandidate>;
  const baselineSources = normalizeSources(workspace, candidate.baselineSources);
  const proposedSources = candidate.proposedSources === undefined
    ? undefined
    : normalizeSources(workspace, candidate.proposedSources);
  const provenance = candidate.provenance === undefined
    ? undefined
    : normalizeProvenance(candidate.provenance);
  if (
    candidate.version !== UPDATE_VERSION
    || !boundedIdentifier(candidate.id)
    || typeof candidate.createdAt !== "string"
    || !Number.isFinite(Date.parse(candidate.createdAt))
    || !["generating", "ready", "invalid"].includes(candidate.state ?? "")
    || !optionalIdentifier(candidate.submissionRoundId)
    || !optionalRevision(candidate.baseRevision)
    || !baselineSources
    || (candidate.state === "generating" && proposedSources !== undefined)
    || (candidate.state !== "generating" && !proposedSources)
    || (candidate.provenance !== undefined && !provenance)
  ) {
    return null;
  }
  return {
    version: UPDATE_VERSION,
    id: candidate.id,
    createdAt: candidate.createdAt,
    state: candidate.state as StoredArchitectureCandidate["state"],
    ...(candidate.submissionRoundId
      ? { submissionRoundId: candidate.submissionRoundId }
      : {}),
    baseRevision: candidate.baseRevision ?? null,
    baselineSources,
    ...(proposedSources ? { proposedSources } : {}),
    ...(provenance ? { provenance } : {})
  };
}

function parseRollback(
  workspace: string,
  value: unknown
): StoredArchitectureRollback | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rollback = value as Partial<StoredArchitectureRollback>;
  const previousSources = normalizeSources(workspace, rollback.previousSources);
  const appliedSources = normalizeSources(workspace, rollback.appliedSources);
  if (
    rollback.version !== UPDATE_VERSION
    || !boundedIdentifier(rollback.candidateId)
    || typeof rollback.appliedAt !== "string"
    || !Number.isFinite(Date.parse(rollback.appliedAt))
    || !["applying", "ready"].includes(rollback.state ?? "")
    || !optionalRevision(rollback.fromRevision)
    || !optionalRevision(rollback.toRevision)
    || !previousSources
    || !appliedSources
  ) {
    return null;
  }
  return {
    version: UPDATE_VERSION,
    candidateId: rollback.candidateId,
    appliedAt: rollback.appliedAt,
    state: rollback.state as StoredArchitectureRollback["state"],
    fromRevision: rollback.fromRevision ?? null,
    toRevision: rollback.toRevision ?? null,
    previousSources,
    appliedSources
  };
}

function normalizeSources(
  workspace: string,
  value: unknown
): StoredArchitectureSource[] | null {
  if (!Array.isArray(value) || value.length > MAX_SOURCE_FILES) return null;
  const root = resolve(workspace);
  const sources = new Map<string, StoredArchitectureSource>();
  let totalBytes = 0;
  for (const source of value) {
    if (!source || typeof source !== "object" || Array.isArray(source)) return null;
    const path = (source as Partial<StoredArchitectureSource>).path;
    const content = (source as Partial<StoredArchitectureSource>).content;
    if (
      typeof path !== "string"
      || typeof content !== "string"
      || !safeSourcePath(root, path)
    ) {
      return null;
    }
    const contentBytes = Buffer.byteLength(content, "utf8");
    totalBytes += contentBytes;
    if (contentBytes > MAX_SOURCE_FILE_BYTES || totalBytes > MAX_SOURCE_BYTES) {
      return null;
    }
    sources.set(path, { path, content });
  }
  return [...sources.values()].sort((left, right) => left.path.localeCompare(right.path));
}

function safeSourcePath(workspace: string, path: string): boolean {
  if (
    path.length === 0
    || path.length > 1024
    || path.includes("\0")
    || isAbsolute(path)
    || /^[A-Za-z]:[\\/]/.test(path)
    || path.split(/[\\/]/).includes("..")
    || extname(path).toLowerCase() !== ".c4"
  ) {
    return false;
  }
  const absolutePath = resolve(workspace, path);
  const workspacePath = relative(workspace, absolutePath);
  return Boolean(
    workspacePath
    && workspacePath === path
    && workspacePath !== ".."
    && !workspacePath.startsWith(`..${sep}`)
    && !isAbsolute(workspacePath)
  );
}

function normalizeProvenance(value: unknown): ArchitectureRevisionProvenance | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const provenance = value as Partial<ArchitectureRevisionProvenance>;
  if (
    (provenance.origin !== "workspace" && provenance.origin !== "run")
    || !Array.isArray(provenance.workerIds)
    || provenance.workerIds.length > 500
    || !provenance.workerIds.every(boundedIdentifier)
    || !optionalIdentifier(provenance.runId)
    || !optionalIdentifier(provenance.taskId)
    || !optionalIdentifier(provenance.turnId)
    || (
      provenance.runStatus !== undefined
      && !["completed", "failed", "cancelled"].includes(provenance.runStatus)
    )
    || (
      provenance.origin === "run"
      && (!provenance.runId || !provenance.runStatus)
    )
  ) {
    return null;
  }
  return {
    origin: provenance.origin,
    ...(provenance.runId ? { runId: provenance.runId } : {}),
    ...(provenance.runStatus ? { runStatus: provenance.runStatus } : {}),
    ...(provenance.taskId ? { taskId: provenance.taskId } : {}),
    ...(provenance.turnId ? { turnId: provenance.turnId } : {}),
    workerIds: [...new Set(provenance.workerIds)]
  };
}

function optionalRevision(value: unknown): boolean {
  return value === null
    || value === undefined
    || (Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 999_999);
}

function boundedIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function optionalIdentifier(value: unknown): boolean {
  return value === undefined || boundedIdentifier(value);
}

async function atomicWrite(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}
