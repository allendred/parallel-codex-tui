import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { LikeC4 } from "likec4";
import type { LikeC4Model } from "likec4/model";
import { buildExecutionArchitectureSource } from "./execution-architecture.js";
import {
  architectureSnapshotFromMemory,
  loadArchitectureMemory,
  loadArchitectureMemoryHistory,
  loadArchitectureMemoryRevision,
  rememberArchitecture
} from "./architecture-memory.js";
import type {
  ArchitectureDiagnostic,
  ArchitectureExecutionTask,
  ArchitectureMemoryHistory,
  ArchitectureModelSnapshot,
  ArchitectureNodeContext,
  ArchitectureScope,
  ArchitectureViewSummary
} from "../shared/architecture.js";

interface SystemCacheEntry {
  sourceFingerprint: string;
  workspaceFingerprint: string;
  snapshot: ArchitectureModelSnapshot;
}

const ignoredDirectories = new Set([".git", ".parallel-codex", "node_modules"]);
const ignoredFingerprintDirectories = new Set([
  ...ignoredDirectories,
  ".next",
  "build",
  "coverage",
  "dist",
  "out",
  "release"
]);
const ignoredFingerprintFiles = new Set([".DS_Store"]);
const MAX_FINGERPRINT_FILES = 25_000;
const FINGERPRINT_STAT_CONCURRENCY = 128;

export class ArchitectureService {
  private readonly systemCache = new Map<string, SystemCacheEntry>();
  private readonly systemLoads = new Map<string, Promise<ArchitectureModelSnapshot>>();

  async loadSystem(workspace: string, refresh = false): Promise<ArchitectureModelSnapshot> {
    const root = resolve(workspace);
    const previous = this.systemLoads.get(root);
    const load = (previous ? previous.catch(() => undefined) : Promise.resolve())
      .then(() => this.loadSystemSerialized(root, refresh));
    this.systemLoads.set(root, load);
    try {
      return await load;
    } finally {
      if (this.systemLoads.get(root) === load) this.systemLoads.delete(root);
    }
  }

  private async loadSystemSerialized(
    root: string,
    refresh: boolean
  ): Promise<ArchitectureModelSnapshot> {
    const sourceFiles = await discoverLikeC4Sources(root);
    const sourceHash = await sourceFingerprint(root, sourceFiles);
    const workspaceHash = await workspaceFingerprint(root);
    const cached = this.systemCache.get(root);
    if (
      !refresh
      && cached?.sourceFingerprint === sourceHash
      && cached.workspaceFingerprint === workspaceHash
    ) {
      return cached.snapshot;
    }
    const remembered = await loadArchitectureMemory(root);

    if (sourceFiles.length === 0) {
      const snapshot = remembered
        ? architectureSnapshotFromMemory(root, remembered, "source-missing", {
          status: "missing",
          sourceFiles: [],
          diagnostics: [{
            severity: "warning",
            message: "Architecture source files are missing; showing the last remembered model."
          }]
        })
        : emptySnapshot("system", "missing", sourceFiles);
      this.systemCache.set(root, {
        sourceFingerprint: sourceHash,
        workspaceFingerprint: workspaceHash,
        snapshot
      });
      return snapshot;
    }

    if (!refresh && remembered?.record.sourceFingerprint === sourceHash) {
      const state = remembered.record.workspaceFingerprint === workspaceHash
        ? "current"
        : "workspace-changed";
      const snapshot = architectureSnapshotFromMemory(root, remembered, state, {
        sourceFiles,
        ...(state === "workspace-changed" ? {
          diagnostics: [{
            severity: "warning" as const,
            message: "Project files changed after this architecture revision. Re-analyze the project to refresh its memory."
          }]
        } : {})
      });
      this.systemCache.set(root, {
        sourceFingerprint: sourceHash,
        workspaceFingerprint: workspaceHash,
        snapshot
      });
      return snapshot;
    }

    try {
      const likec4 = await LikeC4.fromSource(await combineSources(sourceFiles), likec4Options);
      const diagnostics = diagnosticsFromLikeC4(likec4.getErrors());
      if (diagnostics.length > 0) {
        const snapshot = remembered
          ? architectureSnapshotFromMemory(root, remembered, "source-invalid", {
            status: "invalid",
            sourceFiles,
            diagnostics
          })
          : {
            ...emptySnapshot("system", "invalid", sourceFiles),
            diagnostics
          };
        this.systemCache.set(root, {
          sourceFingerprint: sourceHash,
          workspaceFingerprint: workspaceHash,
          snapshot
        });
        return snapshot;
      }

      const ready = await readySnapshot("system", await likec4.layoutedModel(), sourceFiles);
      let snapshot = ready;
      try {
        const memory = await rememberArchitecture(
          root,
          ready,
          sourceHash,
          workspaceHash
        );
        snapshot = architectureSnapshotFromMemory(root, memory, "current", { sourceFiles });
      } catch (error) {
        snapshot = {
          ...ready,
          diagnostics: [{
            severity: "warning",
            message: `Architecture is valid but could not be remembered: ${error instanceof Error ? error.message : String(error)}`
          }]
        };
      }
      this.systemCache.set(root, {
        sourceFingerprint: sourceHash,
        workspaceFingerprint: workspaceHash,
        snapshot
      });
      return snapshot;
    } catch (error) {
      const diagnostics = [diagnosticFromError(error)];
      const snapshot = remembered
        ? architectureSnapshotFromMemory(root, remembered, "source-invalid", {
          status: "error",
          sourceFiles,
          diagnostics
        })
        : {
          ...emptySnapshot("system", "error", sourceFiles),
          diagnostics
        };
      this.systemCache.set(root, {
        sourceFingerprint: sourceHash,
        workspaceFingerprint: workspaceHash,
        snapshot
      });
      return snapshot;
    }
  }

  async loadSystemHistory(workspace: string): Promise<ArchitectureMemoryHistory> {
    return loadArchitectureMemoryHistory(resolve(workspace));
  }

  async loadSystemRevision(
    workspace: string,
    revision: number
  ): Promise<ArchitectureModelSnapshot> {
    const root = resolve(workspace);
    const memory = await loadArchitectureMemoryRevision(root, revision);
    if (!memory) {
      throw new Error(`Architecture memory revision ${revision} was not found`);
    }
    return architectureSnapshotFromMemory(root, memory, "historical", {
      diagnostics: [{
        severity: "warning",
        message: `Showing historical architecture memory revision ${revision}. Verify it against the current project before use.`
      }]
    });
  }

  async loadExecution(task: ArchitectureExecutionTask): Promise<ArchitectureModelSnapshot> {
    const generated = buildExecutionArchitectureSource(task);
    try {
      const likec4 = await LikeC4.fromSource(generated.source, likec4Options);
      const diagnostics = diagnosticsFromLikeC4(likec4.getErrors());
      if (diagnostics.length > 0) {
        return {
          ...emptySnapshot("execution", "invalid", []),
          nodes: generated.nodes,
          diagnostics
        };
      }
      return readySnapshot("execution", await likec4.layoutedModel(), [], generated.nodes);
    } catch (error) {
      return {
        ...emptySnapshot("execution", "error", []),
        nodes: generated.nodes,
        diagnostics: [diagnosticFromError(error)]
      };
    }
  }
}

const likec4Options = {
  logger: false,
  printErrors: false,
  graphviz: "wasm"
} as const;

async function readySnapshot(
  scope: ArchitectureScope,
  model: LikeC4Model,
  sourceFiles: string[],
  suppliedNodes?: Record<string, ArchitectureNodeContext>
): Promise<ArchitectureModelSnapshot> {
  const views = Array.from(model.views(), (view): ArchitectureViewSummary => ({
    id: view.id,
    title: view.titleOrId
  }));
  const preferredViewId = scope === "execution" ? "execution" : "index";
  const modelDefaultViewId = model.rootViewFolder.defaultView?.id;
  const defaultViewId = views.some((view) => view.id === preferredViewId)
    ? preferredViewId
    : views.some((view) => view.id === modelDefaultViewId)
      ? modelDefaultViewId ?? null
      : views[0]?.id ?? null;
  return {
    version: 1,
    scope,
    generatedAt: new Date().toISOString(),
    status: "ready",
    model: model.$data,
    stale: false,
    defaultViewId,
    views,
    nodes: suppliedNodes ?? nodesFromModel(model),
    diagnostics: [],
    sourceFiles,
    memory: null
  };
}

function nodesFromModel(model: LikeC4Model): Record<string, ArchitectureNodeContext> {
  const nodes: Record<string, ArchitectureNodeContext> = {};
  for (const element of model.elements()) {
    const relationships = new Set<string>();
    for (const relation of element.outgoing()) {
      relationships.add(relationshipSummary(
        relation.source.title,
        relation.title ?? relation.kind ?? "connects to",
        relation.target.title
      ));
    }
    for (const relation of element.incoming()) {
      relationships.add(relationshipSummary(
        relation.source.title,
        relation.title ?? relation.kind ?? "connects to",
        relation.target.title
      ));
    }
    nodes[element.id] = {
      id: element.id,
      label: element.title,
      kind: element.kind,
      description: element.description.text ?? undefined,
      relationships: [...relationships]
    };
  }
  return nodes;
}

function relationshipSummary(source: string, label: string, target: string): string {
  return `${source} ${label} ${target}`;
}

function emptySnapshot(
  scope: ArchitectureScope,
  status: "missing" | "invalid" | "error",
  sourceFiles: string[]
): ArchitectureModelSnapshot {
  return {
    version: 1,
    scope,
    generatedAt: new Date().toISOString(),
    status,
    model: null,
    stale: false,
    defaultViewId: null,
    views: [],
    nodes: {},
    diagnostics: [],
    sourceFiles,
    memory: null
  };
}

function diagnosticsFromLikeC4(
  errors: ReturnType<Awaited<ReturnType<typeof LikeC4.fromSource>>["getErrors"]>
): ArchitectureDiagnostic[] {
  return errors.map((error) => ({
    severity: "error",
    message: error.message,
    path: error.sourceFsPath || undefined,
    line: error.line + 1,
    column: error.range.start.character + 1
  }));
}

function diagnosticFromError(error: unknown): ArchitectureDiagnostic {
  return {
    severity: "error",
    message: error instanceof Error ? error.message : String(error)
  };
}

async function discoverLikeC4Sources(workspace: string): Promise<string[]> {
  const files: string[] = [];
  await visit(workspace, files);
  return files.sort((left, right) => left.localeCompare(right));
}

async function combineSources(sourceFiles: string[]): Promise<string> {
  const sources = await Promise.all(sourceFiles.map((path) => readFile(path, "utf8")));
  return sources.join("\n\n");
}

async function visit(directory: string, files: string[]): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name)) await visit(path, files);
      return;
    }
    if (entry.isFile() && extname(entry.name).toLowerCase() === ".c4") {
      files.push(path);
    }
  }));
}

async function sourceFingerprint(workspace: string, sourceFiles: string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const path of sourceFiles) {
    hash.update(relative(workspace, path));
    hash.update("\0");
    hash.update(await readFile(path));
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function workspaceFingerprint(workspace: string): Promise<string> {
  const files: string[] = [];
  await visitWorkspaceFilePaths(workspace, files);
  const entries: string[] = [];
  for (let offset = 0; offset < files.length; offset += FINGERPRINT_STAT_CONCURRENCY) {
    const chunk = files.slice(offset, offset + FINGERPRINT_STAT_CONCURRENCY);
    entries.push(...(await Promise.all(chunk.map(async (path) => {
      try {
        const metadata = await stat(path);
        return `${relative(workspace, path)}:${metadata.size}:${Math.trunc(metadata.mtimeMs)}`;
      } catch {
        // A concurrently replaced file will be reflected by the next refresh.
        return "";
      }
    }))).filter(Boolean));
  }
  return createHash("sha256")
    .update(entries.sort((left, right) => left.localeCompare(right)).join("\n"))
    .digest("hex");
}

async function visitWorkspaceFilePaths(
  directory: string,
  files: string[]
): Promise<void> {
  if (files.length >= MAX_FINGERPRINT_FILES) return;
  let children: Dirent[];
  try {
    children = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  children.sort((left, right) => left.name.localeCompare(right.name));
  for (const child of children) {
    if (files.length >= MAX_FINGERPRINT_FILES) break;
    if (ignoredFingerprintFiles.has(child.name)) continue;
    const path = join(directory, child.name);
    if (child.isDirectory()) {
      if (!ignoredFingerprintDirectories.has(child.name)) {
        await visitWorkspaceFilePaths(path, files);
      }
      continue;
    }
    if (!child.isFile() || extname(child.name).toLowerCase() === ".c4") continue;
    files.push(path);
  }
}
