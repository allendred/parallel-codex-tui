import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  ArchitectureDiagnostic,
  ArchitectureMemoryDriftSummary,
  ArchitectureMemoryHistory,
  ArchitectureMemoryRevisionSummary,
  ArchitectureMemoryState,
  ArchitectureModelSnapshot,
  ArchitectureRevisionProvenance
} from "../shared/architecture.js";

const MEMORY_VERSION = 1;
const MAX_MEMORY_BYTES = 32 * 1024 * 1024;
const MAX_HISTORY_INDEX_BYTES = 64 * 1024;
const MAX_HISTORY = 20;
const MAX_MARKDOWN_BYTES = 128 * 1024;
const MAX_WORKSPACE_FILES = 25_000;
const MAX_DRIFT_PATHS_PER_KIND = 40;

export interface ArchitectureWorkspaceFile {
  path: string;
  size: number;
  mtimeMs: number;
}

interface StoredArchitectureSnapshot extends Omit<
  ArchitectureModelSnapshot,
  "sourceFiles" | "memory"
> {
  sourceFiles: string[];
}

export interface ArchitectureMemoryRecord {
  version: 1;
  revision: number;
  capturedAt: string;
  sourceFingerprint: string;
  workspaceFingerprint: string;
  workspaceFiles?: ArchitectureWorkspaceFile[];
  provenance: ArchitectureRevisionProvenance;
  snapshot: StoredArchitectureSnapshot;
}

export interface LoadedArchitectureMemory {
  record: ArchitectureMemoryRecord;
  historyCount: number;
}

export async function loadArchitectureMemory(
  workspace: string
): Promise<LoadedArchitectureMemory | null> {
  const paths = architectureMemoryPaths(workspace);
  const latest = await readMemoryRecord(paths.latest);
  const historyFiles = await architectureHistoryFiles(paths.history);
  if (latest) {
    return {
      record: latest,
      historyCount: Math.max(1, historyFiles.length)
    };
  }

  for (const filename of [...historyFiles].reverse()) {
    const record = await readMemoryRecord(join(paths.history, filename));
    if (record) {
      return { record, historyCount: historyFiles.length };
    }
  }
  return null;
}

export async function loadArchitectureMemoryHistory(
  workspace: string
): Promise<ArchitectureMemoryHistory> {
  const paths = architectureMemoryPaths(workspace);
  const latest = await readMemoryRecord(paths.latest);
  const indexed = await readArchitectureHistoryIndex(paths.index);
  const historyFiles = await architectureHistoryFiles(paths.history);
  if (indexed && historyIndexMatchesFiles(indexed, historyFiles)) {
    return {
      ...indexed,
      currentRevision: latest?.revision
        ?? indexed.currentRevision
        ?? indexed.revisions[0]?.revision
        ?? null
    };
  }

  const history = await rebuildArchitectureHistoryIndex(
    paths.history,
    latest?.revision ?? null,
    historyFiles
  );
  await atomicWrite(paths.index, `${JSON.stringify(history, null, 2)}\n`).catch(() => undefined);
  return history;
}

export async function loadArchitectureMemoryRevision(
  workspace: string,
  revision: number
): Promise<LoadedArchitectureMemory | null> {
  if (!Number.isInteger(revision) || revision < 1 || revision > 999_999) return null;
  const paths = architectureMemoryPaths(workspace);
  const record = await readMemoryRecord(
    join(paths.history, `revision-${String(revision).padStart(6, "0")}.json`)
  );
  if (!record || record.revision !== revision) return null;
  const history = await loadArchitectureMemoryHistory(workspace);
  return {
    record,
    historyCount: history.revisions.length
  };
}

export async function rememberArchitecture(
  workspace: string,
  snapshot: ArchitectureModelSnapshot,
  sourceFingerprint: string,
  workspaceFingerprint: string,
  provenance: ArchitectureRevisionProvenance = workspaceProvenance(),
  workspaceFiles?: ArchitectureWorkspaceFile[]
): Promise<LoadedArchitectureMemory> {
  if (snapshot.scope !== "system" || snapshot.status !== "ready" || !snapshot.model) {
    throw new Error("Only a ready system architecture can be remembered");
  }

  const root = resolve(workspace);
  const paths = architectureMemoryPaths(root);
  const previous = await loadArchitectureMemory(root);
  if (previous?.record.sourceFingerprint === sourceFingerprint) {
    if (previous.record.workspaceFingerprint === workspaceFingerprint) {
      return previous;
    }
    const refreshed = memoryRecord(
      root,
      snapshot,
      previous.record.revision,
      sourceFingerprint,
      workspaceFingerprint,
      previous.record.provenance,
      workspaceFiles
    );
    const encoded = `${JSON.stringify(refreshed, null, 2)}\n`;
    await atomicWrite(paths.latest, encoded);
    await atomicWrite(paths.summary, architectureMemoryMarkdown(refreshed));
    return {
      record: refreshed,
      historyCount: previous.historyCount
    };
  }

  const revision = (previous?.record.revision ?? 0) + 1;
  const record = memoryRecord(
    root,
    snapshot,
    revision,
    sourceFingerprint,
    workspaceFingerprint,
    provenance,
    workspaceFiles
  );

  await mkdir(paths.history, { recursive: true });
  const encoded = `${JSON.stringify(record, null, 2)}\n`;
  const historyRecord = {
    ...record,
    workspaceFiles: undefined
  };
  await atomicWrite(paths.latest, encoded);
  await atomicWrite(
    join(paths.history, `revision-${String(revision).padStart(6, "0")}.json`),
    `${JSON.stringify(historyRecord, null, 2)}\n`
  );
  await atomicWrite(paths.summary, architectureMemoryMarkdown(record));
  await pruneArchitectureHistory(paths.history);
  await writeArchitectureHistoryIndex(root).catch(() => undefined);

  return {
    record,
    historyCount: (await architectureHistoryFiles(paths.history)).length
  };
}

function memoryRecord(
  workspace: string,
  snapshot: ArchitectureModelSnapshot,
  revision: number,
  sourceFingerprint: string,
  workspaceFingerprint: string,
  provenance: ArchitectureRevisionProvenance,
  workspaceFiles?: ArchitectureWorkspaceFile[]
): ArchitectureMemoryRecord {
  const capturedAt = new Date().toISOString();
  return {
    version: MEMORY_VERSION,
    revision,
    capturedAt,
    sourceFingerprint,
    workspaceFingerprint,
    ...(workspaceFiles !== undefined
      ? { workspaceFiles: normalizeWorkspaceFiles(workspaceFiles) }
      : {}),
    provenance,
    snapshot: {
      ...snapshot,
      generatedAt: capturedAt,
      stale: false,
      diagnostics: [],
      sourceFiles: snapshot.sourceFiles.map((path) => storedSourcePath(workspace, path))
    }
  };
}

export function architectureSnapshotFromMemory(
  workspace: string,
  memory: LoadedArchitectureMemory,
  state: ArchitectureMemoryState,
  options: {
    status?: ArchitectureModelSnapshot["status"];
    diagnostics?: ArchitectureDiagnostic[];
    sourceFiles?: string[];
    drift?: ArchitectureMemoryDriftSummary;
  } = {}
): ArchitectureModelSnapshot {
  const root = resolve(workspace);
  return {
    ...memory.record.snapshot,
    generatedAt: new Date().toISOString(),
    status: options.status ?? "ready",
    stale: state !== "current",
    diagnostics: options.diagnostics ?? [],
    sourceFiles: options.sourceFiles ?? memory.record.snapshot.sourceFiles
      .map((path) => resolveStoredSourcePath(root, path)),
    memory: {
      revision: memory.record.revision,
      capturedAt: memory.record.capturedAt,
      historyCount: memory.historyCount,
      state,
      provenance: memory.record.provenance,
      ...(options.drift ? { drift: options.drift } : {})
    }
  };
}

export function architectureWorkspaceDrift(
  previousFiles: ArchitectureWorkspaceFile[] | undefined,
  currentFiles: ArchitectureWorkspaceFile[]
): ArchitectureMemoryDriftSummary | null {
  if (previousFiles === undefined) return null;
  const previous = workspaceFileMap(previousFiles);
  const current = workspaceFileMap(currentFiles);
  if (!previous || !current) return null;
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const [path, file] of current) {
    const before = previous.get(path);
    if (!before) {
      added.push(path);
    } else if (before.size !== file.size || before.mtimeMs !== file.mtimeMs) {
      changed.push(path);
    }
  }
  for (const path of previous.keys()) {
    if (!current.has(path)) removed.push(path);
  }
  added.sort();
  removed.sort();
  changed.sort();
  return {
    total: added.length + removed.length + changed.length,
    addedCount: added.length,
    removedCount: removed.length,
    changedCount: changed.length,
    added: added.slice(0, MAX_DRIFT_PATHS_PER_KIND),
    removed: removed.slice(0, MAX_DRIFT_PATHS_PER_KIND),
    changed: changed.slice(0, MAX_DRIFT_PATHS_PER_KIND),
    truncated: added.length > MAX_DRIFT_PATHS_PER_KIND
      || removed.length > MAX_DRIFT_PATHS_PER_KIND
      || changed.length > MAX_DRIFT_PATHS_PER_KIND
  };
}

export function architectureMemorySummaryPath(workspace: string): string {
  return architectureMemoryPaths(workspace).summary;
}

function architectureMemoryPaths(workspace: string): {
  root: string;
  latest: string;
  history: string;
  index: string;
  summary: string;
} {
  const root = join(resolve(workspace), ".parallel-codex", "architecture");
  return {
    root,
    latest: join(root, "memory.json"),
    history: join(root, "history"),
    index: join(root, "history-index.json"),
    summary: join(root, "memory.md")
  };
}

async function readArchitectureHistoryIndex(
  path: string
): Promise<ArchitectureMemoryHistory | null> {
  try {
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size > MAX_HISTORY_INDEX_BYTES) return null;
    return parseArchitectureHistoryIndex(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
}

function parseArchitectureHistoryIndex(value: unknown): ArchitectureMemoryHistory | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const index = value as Partial<ArchitectureMemoryHistory>;
  if (
    index.version !== 1
    || (index.currentRevision !== null
      && (!Number.isInteger(index.currentRevision) || Number(index.currentRevision) < 1))
    || !Array.isArray(index.revisions)
    || index.revisions.length > MAX_HISTORY
  ) {
    return null;
  }
  const revisions = index.revisions as Array<Partial<ArchitectureMemoryRevisionSummary>>;
  const seen = new Set<number>();
  const normalizedRevisions: ArchitectureMemoryRevisionSummary[] = [];
  for (const revision of revisions) {
    const provenance = revision.provenance === undefined
      ? null
      : parseArchitectureProvenance(revision.provenance);
    if (
      !Number.isInteger(revision.revision)
      || Number(revision.revision) < 1
      || seen.has(Number(revision.revision))
      || typeof revision.capturedAt !== "string"
      || !Number.isFinite(Date.parse(revision.capturedAt))
      || !isNonNegativeInteger(revision.sourceCount)
      || !isNonNegativeInteger(revision.nodeCount)
      || !isNonNegativeInteger(revision.viewCount)
      || !provenance
    ) {
      return null;
    }
    seen.add(Number(revision.revision));
    normalizedRevisions.push({
      revision: Number(revision.revision),
      capturedAt: revision.capturedAt,
      sourceCount: Number(revision.sourceCount),
      nodeCount: Number(revision.nodeCount),
      viewCount: Number(revision.viewCount),
      provenance
    });
  }
  return {
    version: 1,
    currentRevision: index.currentRevision ?? null,
    revisions: normalizedRevisions
  };
}

async function writeArchitectureHistoryIndex(workspace: string): Promise<void> {
  const paths = architectureMemoryPaths(workspace);
  const latest = await readMemoryRecord(paths.latest);
  const index = await rebuildArchitectureHistoryIndex(paths.history, latest?.revision ?? null);
  await atomicWrite(paths.index, `${JSON.stringify(index, null, 2)}\n`);
}

async function rebuildArchitectureHistoryIndex(
  historyDirectory: string,
  currentRevision: number | null,
  files?: string[]
): Promise<ArchitectureMemoryHistory> {
  const records = (await Promise.all((files ?? await architectureHistoryFiles(historyDirectory))
    .map((name) => readMemoryRecord(join(historyDirectory, name)))))
    .filter((record): record is ArchitectureMemoryRecord => record !== null)
    .sort((left, right) => right.revision - left.revision);
  return {
    version: 1,
    currentRevision: currentRevision ?? records[0]?.revision ?? null,
    revisions: records.map(architectureMemoryRevisionSummary)
  };
}

function historyIndexMatchesFiles(
  index: ArchitectureMemoryHistory,
  files: string[]
): boolean {
  const fileRevisions = files
    .map((name) => Number(name.slice("revision-".length, -".json".length)))
    .sort((left, right) => right - left);
  return fileRevisions.length === index.revisions.length
    && fileRevisions.every((revision, position) => (
      revision === index.revisions[position]?.revision
    ));
}

function architectureMemoryRevisionSummary(
  record: ArchitectureMemoryRecord
): ArchitectureMemoryRevisionSummary {
  return {
    revision: record.revision,
    capturedAt: record.capturedAt,
    sourceCount: record.snapshot.sourceFiles.length,
    nodeCount: Object.keys(record.snapshot.nodes).length,
    viewCount: record.snapshot.views.length,
    provenance: record.provenance
  };
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0;
}

function normalizeWorkspaceFiles(
  files: ArchitectureWorkspaceFile[]
): ArchitectureWorkspaceFile[] {
  const normalized = workspaceFileMap(files);
  if (!normalized) {
    throw new Error("Architecture workspace file manifest is invalid");
  }
  return [...normalized.values()]
    .sort((left, right) => left.path.localeCompare(right.path));
}

function workspaceFileMap(
  files: ArchitectureWorkspaceFile[]
): Map<string, ArchitectureWorkspaceFile> | null {
  if (!Array.isArray(files) || files.length > MAX_WORKSPACE_FILES) return null;
  const normalized = new Map<string, ArchitectureWorkspaceFile>();
  for (const file of files) {
    if (
      !file
      || typeof file.path !== "string"
      || file.path.length === 0
      || file.path.length > 1024
      || isAbsolute(file.path)
      || file.path === ".."
      || file.path.startsWith(`..${sep}`)
      || !Number.isFinite(file.size)
      || file.size < 0
      || !Number.isFinite(file.mtimeMs)
      || file.mtimeMs < 0
    ) {
      return null;
    }
    normalized.set(file.path, {
      path: file.path,
      size: file.size,
      mtimeMs: file.mtimeMs
    });
  }
  return normalized;
}

async function readMemoryRecord(path: string): Promise<ArchitectureMemoryRecord | null> {
  try {
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size > MAX_MEMORY_BYTES) return null;
    return parseMemoryRecord(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
}

function parseMemoryRecord(value: unknown): ArchitectureMemoryRecord | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<ArchitectureMemoryRecord>;
  const snapshot = record.snapshot as Partial<StoredArchitectureSnapshot> | undefined;
  if (
    record.version !== MEMORY_VERSION
    || !Number.isInteger(record.revision)
    || Number(record.revision) < 1
    || typeof record.capturedAt !== "string"
    || typeof record.sourceFingerprint !== "string"
    || typeof record.workspaceFingerprint !== "string"
    || !snapshot
    || snapshot.version !== 1
    || snapshot.scope !== "system"
    || snapshot.status !== "ready"
    || !snapshot.model
    || !Array.isArray(snapshot.sourceFiles)
    || !snapshot.sourceFiles.every((path) => typeof path === "string" && !isAbsolute(path))
    || !snapshot.nodes
    || typeof snapshot.nodes !== "object"
    || !Array.isArray(snapshot.views)
  ) {
    return null;
  }
  const provenance = parseArchitectureProvenance(record.provenance);
  if (!provenance) return null;
  return {
    ...(record as Omit<ArchitectureMemoryRecord, "provenance">),
    provenance
  };
}

async function architectureHistoryFiles(historyDirectory: string): Promise<string[]> {
  try {
    return (await readdir(historyDirectory))
      .filter((name) => /^revision-\d{6}\.json$/.test(name))
      .sort((left, right) => left.localeCompare(right));
  } catch {
    return [];
  }
}

async function pruneArchitectureHistory(historyDirectory: string): Promise<void> {
  const files = await architectureHistoryFiles(historyDirectory);
  await Promise.all(files.slice(0, Math.max(0, files.length - MAX_HISTORY))
    .map((name) => rm(join(historyDirectory, name), { force: true })));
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

function storedSourcePath(workspace: string, sourcePath: string): string {
  const path = relative(workspace, resolve(sourcePath));
  if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new Error(`Architecture source escapes the Workspace: ${sourcePath}`);
  }
  return path;
}

function resolveStoredSourcePath(workspace: string, sourcePath: string): string {
  const path = resolve(workspace, sourcePath);
  const relativePath = relative(workspace, path);
  if (
    !relativePath
    || relativePath === ".."
    || relativePath.startsWith(`..${sep}`)
    || isAbsolute(relativePath)
  ) {
    throw new Error(`Stored architecture source escapes the Workspace: ${sourcePath}`);
  }
  return path;
}

function architectureMemoryMarkdown(record: ArchitectureMemoryRecord): string {
  const lines = [
    "# Project architecture memory",
    "",
    `Revision: ${record.revision}`,
    `Captured: ${record.capturedAt}`,
    `Architecture source fingerprint: ${record.sourceFingerprint}`,
    `Workspace fingerprint: ${record.workspaceFingerprint}`,
    `Origin: ${record.provenance.origin}`,
    ...(record.provenance.runId ? [`Run: ${record.provenance.runId}`] : []),
    ...(record.provenance.taskId ? [`Task: ${record.provenance.taskId}`] : []),
    ...(record.provenance.turnId ? [`Turn: ${record.provenance.turnId}`] : []),
    ...(record.provenance.workerIds.length
      ? [`Workers: ${record.provenance.workerIds.join(", ")}`]
      : []),
    "",
    "This is a derived, fallible memory of the project architecture. Verify relevant claims against current source code before changing the project.",
    "",
    "Sources:",
    ...record.snapshot.sourceFiles.map((path) => `- ${path}`),
    "",
    "## Components",
    ""
  ];
  for (const node of Object.values(record.snapshot.nodes).slice(0, 500)) {
    lines.push(`### ${node.label} (${node.kind})`, "");
    if (node.description) lines.push(node.description, "");
    if (node.sourcePath) lines.push(`Source: ${node.sourcePath}`, "");
    if (node.relationships.length > 0) {
      lines.push("Relationships:");
      lines.push(...node.relationships.slice(0, 20).map((relationship) => `- ${relationship}`));
      lines.push("");
    }
  }
  return truncateUtf8(`${lines.join("\n").trim()}\n`, MAX_MARKDOWN_BYTES);
}

function workspaceProvenance(): ArchitectureRevisionProvenance {
  return { origin: "workspace", workerIds: [] };
}

function parseArchitectureProvenance(
  value: unknown
): ArchitectureRevisionProvenance | null {
  if (value === undefined) return workspaceProvenance();
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const provenance = value as Partial<ArchitectureRevisionProvenance>;
  if (
    (provenance.origin !== "workspace" && provenance.origin !== "run")
    || !Array.isArray(provenance.workerIds)
    || provenance.workerIds.length > 500
    || !provenance.workerIds.every(isBoundedIdentifier)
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

function isBoundedIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function optionalIdentifier(value: unknown): boolean {
  return value === undefined || isBoundedIdentifier(value);
}

function truncateUtf8(value: string, maxBytes: number): string {
  const encoded = Buffer.from(value, "utf8");
  if (encoded.length <= maxBytes) return value;
  const suffix = "\n\n[Architecture memory truncated]\n";
  const suffixBytes = Buffer.byteLength(suffix);
  let end = Math.max(0, maxBytes - suffixBytes);
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end -= 1;
  return `${encoded.toString("utf8", 0, end)}${suffix}`;
}
