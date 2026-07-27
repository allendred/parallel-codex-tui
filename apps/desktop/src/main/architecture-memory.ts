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
  ArchitectureMemoryHistory,
  ArchitectureMemoryRevisionSummary,
  ArchitectureMemoryState,
  ArchitectureModelSnapshot
} from "../shared/architecture.js";

const MEMORY_VERSION = 1;
const MAX_MEMORY_BYTES = 32 * 1024 * 1024;
const MAX_HISTORY_INDEX_BYTES = 64 * 1024;
const MAX_HISTORY = 20;
const MAX_MARKDOWN_BYTES = 128 * 1024;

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
  workspaceFingerprint: string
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
      workspaceFingerprint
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
    workspaceFingerprint
  );

  await mkdir(paths.history, { recursive: true });
  const encoded = `${JSON.stringify(record, null, 2)}\n`;
  await atomicWrite(paths.latest, encoded);
  await atomicWrite(
    join(paths.history, `revision-${String(revision).padStart(6, "0")}.json`),
    encoded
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
  workspaceFingerprint: string
): ArchitectureMemoryRecord {
  const capturedAt = new Date().toISOString();
  return {
    version: MEMORY_VERSION,
    revision,
    capturedAt,
    sourceFingerprint,
    workspaceFingerprint,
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
      state
    }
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
  for (const revision of revisions) {
    if (
      !Number.isInteger(revision.revision)
      || Number(revision.revision) < 1
      || seen.has(Number(revision.revision))
      || typeof revision.capturedAt !== "string"
      || !Number.isFinite(Date.parse(revision.capturedAt))
      || !isNonNegativeInteger(revision.sourceCount)
      || !isNonNegativeInteger(revision.nodeCount)
      || !isNonNegativeInteger(revision.viewCount)
    ) {
      return null;
    }
    seen.add(Number(revision.revision));
  }
  return {
    version: 1,
    currentRevision: index.currentRevision ?? null,
    revisions: revisions as ArchitectureMemoryRevisionSummary[]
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
    viewCount: record.snapshot.views.length
  };
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0;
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
  return record as ArchitectureMemoryRecord;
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

function truncateUtf8(value: string, maxBytes: number): string {
  const encoded = Buffer.from(value, "utf8");
  if (encoded.length <= maxBytes) return value;
  const suffix = "\n\n[Architecture memory truncated]\n";
  const suffixBytes = Buffer.byteLength(suffix);
  let end = Math.max(0, maxBytes - suffixBytes);
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end -= 1;
  return `${encoded.toString("utf8", 0, end)}${suffix}`;
}
