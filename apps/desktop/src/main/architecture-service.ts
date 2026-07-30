import { createHash, randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { LikeC4 } from "likec4";
import type { LikeC4Model } from "likec4/model";
import { buildExecutionArchitectureSource } from "./execution-architecture.js";
import {
  architectureWorkspaceDrift,
  architectureSnapshotFromMemory,
  loadArchitectureMemory,
  loadArchitectureMemoryHistory,
  loadArchitectureMemoryRevision,
  rememberArchitecture,
  type ArchitectureWorkspaceFile
} from "./architecture-memory.js";
import {
  readArchitectureCandidate,
  readArchitectureRollback,
  removeArchitectureCandidate,
  removeArchitectureRollback,
  writeArchitectureCandidate,
  writeArchitectureRollback,
  type StoredArchitectureCandidate,
  type StoredArchitectureRollback,
  type StoredArchitectureSource
} from "./architecture-update-store.js";
import {
  architectureCandidateSubmissionRoundId,
  type ArchitectureCandidateSnapshot,
  type ArchitectureDiagnostic,
  type ArchitectureExecutionTask,
  type ArchitectureMemoryHistory,
  type ArchitectureModelSnapshot,
  type ArchitectureNodeContext,
  type ArchitectureRevisionProvenance,
  type ArchitectureRollbackSummary,
  type ArchitectureScope,
  type ArchitectureSourceChangeSummary,
  type ArchitectureUpdateState,
  type ArchitectureViewSummary
} from "../shared/architecture.js";
import { bilingualArchitectureSummary } from "../shared/architecture-localization.js";

interface SystemCacheEntry {
  sourceFingerprint: string;
  workspaceFingerprint: string;
  snapshot: ArchitectureModelSnapshot;
}

const ignoredDirectories = new Set([".git", ".parallel-codex", "node_modules"]);
const ignoredFingerprintDirectories = new Set([
  ...ignoredDirectories,
  ".cache",
  ".dart_tool",
  ".gradle",
  ".idea",
  ".mypy_cache",
  ".next",
  ".nyc_output",
  ".parcel-cache",
  ".pytest_cache",
  ".ruff_cache",
  ".tox",
  ".turbo",
  ".venv",
  ".vite",
  ".vscode",
  "__pycache__",
  "build",
  "coverage",
  "deriveddata",
  "dist",
  "logs",
  "obj",
  "out",
  "pods",
  "release",
  "target",
  "temp",
  "tmp",
  "vendor",
  "venv"
]);
const ignoredFingerprintFiles = new Set([
  ".ds_store",
  ".eslintcache",
  ".stylelintcache",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "composer.lock",
  "deno.lock",
  "gemfile.lock",
  "go.sum",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "poetry.lock",
  "thumbs.db",
  "uv.lock",
  "yarn.lock"
]);
const ignoredFingerprintSuffixes = [
  ".bak",
  ".log",
  ".map",
  ".orig",
  ".rej",
  ".swo",
  ".swp",
  ".temp",
  ".tmp",
  ".tsbuildinfo",
  "~"
];
const MAX_FINGERPRINT_FILES = 25_000;
const FINGERPRINT_STAT_CONCURRENCY = 128;

export class ArchitectureService {
  private readonly systemCache = new Map<string, SystemCacheEntry>();
  private readonly systemOperations = new Map<string, Promise<unknown>>();

  async loadSystem(
    workspace: string,
    refresh = false,
    provenance?: ArchitectureRevisionProvenance
  ): Promise<ArchitectureModelSnapshot> {
    const root = resolve(workspace);
    return this.serializeSystemOperation(
      root,
      () => this.loadSystemSerialized(root, refresh, provenance)
    );
  }

  private async loadSystemSerialized(
    root: string,
    refresh: boolean,
    provenance?: ArchitectureRevisionProvenance
  ): Promise<ArchitectureModelSnapshot> {
    const pendingCandidate = await readArchitectureCandidate(root);
    if (pendingCandidate?.state === "generating") {
      const remembered = await loadArchitectureMemory(root);
      if (remembered) {
        return architectureSnapshotFromMemory(root, remembered, "current", {
          sourceFiles: pendingCandidate.baselineSources
            .map((source) => resolve(root, source.path))
        });
      }
      if (pendingCandidate.baselineSources.length === 0) {
        return emptySnapshot("system", "missing", []);
      }
      return architectureSnapshotFromSources(root, pendingCandidate.baselineSources);
    }
    const sourceFiles = await discoverLikeC4Sources(root);
    const sourceHash = await sourceFingerprint(root, sourceFiles);
    const workspaceState = await workspaceFingerprint(root);
    const workspaceHash = workspaceState.fingerprint;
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
      const drift = state === "workspace-changed"
        ? architectureWorkspaceDrift(
          remembered.record.workspaceFiles,
          workspaceState.files
        )
        : null;
      const snapshot = architectureSnapshotFromMemory(root, remembered, state, {
        sourceFiles,
        ...(drift ? { drift } : {}),
        ...(state === "workspace-changed" ? {
          diagnostics: [{
            severity: "warning" as const,
            message: drift
              ? `Project files changed after this architecture revision (${drift.total} files). Re-analyze the project to refresh its memory.`
              : "Project files changed after this architecture revision. Re-analyze the project to refresh its memory."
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

      const ready = await readySnapshot(
        "system",
        await likec4.layoutedModel(),
        sourceFiles,
        undefined,
        root
      );
      let snapshot = ready;
      try {
        const memory = await rememberArchitecture(
          root,
          ready,
          sourceHash,
          workspaceHash,
          provenance,
          workspaceState.files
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

  async loadSystemUpdate(workspace: string): Promise<ArchitectureUpdateState> {
    const root = resolve(workspace);
    return this.serializeSystemOperation(
      root,
      () => this.loadSystemUpdateSerialized(root)
    );
  }

  async beginSystemUpdate(workspace: string): Promise<ArchitectureUpdateState> {
    const root = resolve(workspace);
    return this.serializeSystemOperation(root, async () => {
      const existing = await readArchitectureCandidate(root);
      if (existing) {
        if (existing.state === "generating") {
          return this.loadSystemUpdateSerialized(root);
        }
        throw new Error("Review or discard the current architecture candidate first");
      }
      const memory = await loadArchitectureMemory(root);
      const candidateId = randomUUID();
      const candidate: StoredArchitectureCandidate = {
        version: 1,
        id: candidateId,
        createdAt: new Date().toISOString(),
        state: "generating",
        submissionRoundId: architectureCandidateSubmissionRoundId(candidateId),
        baseRevision: memory?.record.revision ?? null,
        baselineSources: await readArchitectureSources(root)
      };
      await removeArchitectureRollback(root);
      await writeArchitectureCandidate(root, candidate);
      return this.loadSystemUpdateSerialized(root);
    });
  }

  async finalizeSystemUpdate(
    workspace: string,
    provenance?: ArchitectureRevisionProvenance
  ): Promise<ArchitectureUpdateState> {
    const root = resolve(workspace);
    return this.serializeSystemOperation(root, async () => {
      const candidate = await readArchitectureCandidate(root);
      if (!candidate) return this.loadSystemUpdateSerialized(root);
      if (candidate.state !== "generating") {
        return this.loadSystemUpdateSerialized(root);
      }

      const proposedSources = await readArchitectureSources(root);
      if (sameArchitectureSources(candidate.baselineSources, proposedSources)) {
        await removeArchitectureCandidate(root);
        return this.loadSystemUpdateSerialized(root);
      }
      const proposedSnapshot = await architectureSnapshotFromSources(root, proposedSources);
      const finalized: StoredArchitectureCandidate = {
        ...candidate,
        state: proposedSnapshot.status === "ready" ? "ready" : "invalid",
        proposedSources,
        ...(provenance ? { provenance } : {})
      };
      await writeArchitectureCandidate(root, finalized);
      await replaceArchitectureSources(root, candidate.baselineSources);
      this.systemCache.delete(root);
      return this.loadSystemUpdateSerialized(root);
    });
  }

  async applySystemUpdate(workspace: string): Promise<ArchitectureModelSnapshot> {
    const root = resolve(workspace);
    return this.serializeSystemOperation(root, async () => {
      const candidate = await readArchitectureCandidate(root);
      if (!candidate || candidate.state !== "ready" || !candidate.proposedSources) {
        throw new Error("No valid architecture candidate is ready to apply");
      }
      const validated = await architectureSnapshotFromSources(root, candidate.proposedSources);
      if (validated.status !== "ready" || !validated.model) {
        throw new Error("Architecture candidate is no longer valid");
      }
      const currentSources = await readArchitectureSources(root);
      if (!sameArchitectureSources(currentSources, candidate.baselineSources)) {
        throw new Error(
          "Architecture sources changed after the candidate was prepared; regenerate the candidate"
        );
      }

      const rollback: StoredArchitectureRollback = {
        version: 1,
        candidateId: candidate.id,
        appliedAt: new Date().toISOString(),
        state: "applying",
        fromRevision: candidate.baseRevision,
        toRevision: null,
        previousSources: candidate.baselineSources,
        appliedSources: candidate.proposedSources
      };
      await writeArchitectureRollback(root, rollback);
      try {
        await replaceArchitectureSources(root, candidate.proposedSources);
        this.systemCache.delete(root);
        const snapshot = await this.loadSystemSerialized(
          root,
          true,
          candidate.provenance
        );
        if (
          snapshot.status !== "ready"
          || !snapshot.model
          || snapshot.memory?.state !== "current"
        ) {
          throw new Error("Applied architecture could not be validated and remembered");
        }
        await writeArchitectureRollback(root, {
          ...rollback,
          state: "ready",
          toRevision: snapshot.memory.revision
        }).catch(() => undefined);
        await removeArchitectureCandidate(root);
        return snapshot;
      } catch (error) {
        await replaceArchitectureSources(root, candidate.baselineSources)
          .catch(() => undefined);
        this.systemCache.delete(root);
        await removeArchitectureRollback(root).catch(() => undefined);
        throw error;
      }
    });
  }

  async discardSystemUpdate(workspace: string): Promise<ArchitectureModelSnapshot> {
    const root = resolve(workspace);
    return this.serializeSystemOperation(root, async () => {
      const candidate = await readArchitectureCandidate(root);
      if (candidate) {
        const currentSources = await readArchitectureSources(root);
        const proposedSources = candidate.proposedSources;
        if (
          proposedSources
          && sameArchitectureSources(currentSources, proposedSources)
        ) {
          await replaceArchitectureSources(root, candidate.baselineSources);
        }
        await removeArchitectureCandidate(root);
        this.systemCache.delete(root);
      }
      return this.loadSystemSerialized(root, false);
    });
  }

  async rollbackSystemUpdate(workspace: string): Promise<ArchitectureModelSnapshot> {
    const root = resolve(workspace);
    return this.serializeSystemOperation(root, async () => {
      const rollback = await readArchitectureRollback(root);
      if (!rollback) throw new Error("No architecture update is available to roll back");
      const currentSources = await readArchitectureSources(root);
      if (!sameArchitectureSources(currentSources, rollback.appliedSources)) {
        throw new Error(
          "Architecture sources changed after the update; automatic rollback was stopped"
        );
      }
      try {
        await replaceArchitectureSources(root, rollback.previousSources);
        this.systemCache.delete(root);
        const snapshot = await this.loadSystemSerialized(root, true);
        if (rollback.previousSources.length > 0 && snapshot.status !== "ready") {
          throw new Error("The previous architecture sources are no longer valid");
        }
        await removeArchitectureRollback(root);
        return snapshot;
      } catch (error) {
        await replaceArchitectureSources(root, rollback.appliedSources)
          .catch(() => undefined);
        this.systemCache.delete(root);
        throw error;
      }
    });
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

  private async loadSystemUpdateSerialized(
    root: string
  ): Promise<ArchitectureUpdateState> {
    let [candidate, rollback] = await Promise.all([
      readArchitectureCandidate(root),
      readArchitectureRollback(root)
    ]);
    if (rollback) {
      const currentSources = await readArchitectureSources(root);
      if (sameArchitectureSources(currentSources, rollback.appliedSources)) {
        const memory = await loadArchitectureMemory(root);
        const appliedRemembered = memory?.record.sourceFingerprint
          === architectureStoredSourceFingerprint(rollback.appliedSources);
        if (appliedRemembered) {
          if (candidate) {
            await removeArchitectureCandidate(root).catch(() => undefined);
            candidate = null;
          }
          rollback = {
            ...rollback,
            state: "ready",
            toRevision: memory?.record.revision ?? rollback.toRevision
          };
          await writeArchitectureRollback(root, rollback).catch(() => undefined);
        }
      } else {
        await removeArchitectureRollback(root).catch(() => undefined);
        rollback = null;
      }
    }
    return {
      candidate: candidate ? await architectureCandidateSnapshot(root, candidate) : null,
      rollback: rollback ? architectureRollbackSummary(rollback) : null
    };
  }

  private async serializeSystemOperation<T>(
    root: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const previous = this.systemOperations.get(root);
    const current = (previous ? previous.catch(() => undefined) : Promise.resolve())
      .then(operation);
    this.systemOperations.set(root, current);
    try {
      return await current;
    } finally {
      if (this.systemOperations.get(root) === current) {
        this.systemOperations.delete(root);
      }
    }
  }
}

const MAX_CANDIDATE_CHANGE_PATHS = 100;

async function architectureCandidateSnapshot(
  root: string,
  candidate: StoredArchitectureCandidate
): Promise<ArchitectureCandidateSnapshot> {
  const proposedSources = candidate.proposedSources ?? candidate.baselineSources;
  const sourceChanges = architectureSourceChanges(
    candidate.baselineSources,
    proposedSources
  );
  if (candidate.state === "generating") {
    return {
      version: 1,
      id: candidate.id,
      createdAt: candidate.createdAt,
      state: "generating",
      ...(candidate.submissionRoundId
        ? { submissionRoundId: candidate.submissionRoundId }
        : {}),
      baseRevision: candidate.baseRevision,
      sourceChanges,
      snapshot: null,
      ...(candidate.provenance ? { provenance: candidate.provenance } : {})
    };
  }
  const snapshot = await architectureSnapshotFromSources(root, proposedSources);
  return {
    version: 1,
    id: candidate.id,
    createdAt: candidate.createdAt,
    state: snapshot.status === "ready" ? "ready" : "invalid",
    ...(candidate.submissionRoundId
      ? { submissionRoundId: candidate.submissionRoundId }
      : {}),
    baseRevision: candidate.baseRevision,
    sourceChanges,
    snapshot,
    ...(candidate.provenance ? { provenance: candidate.provenance } : {})
  };
}

function architectureRollbackSummary(
  rollback: StoredArchitectureRollback
): ArchitectureRollbackSummary {
  return {
    version: 1,
    candidateId: rollback.candidateId,
    appliedAt: rollback.appliedAt,
    fromRevision: rollback.fromRevision,
    toRevision: rollback.toRevision
  };
}

async function architectureSnapshotFromSources(
  root: string,
  sources: StoredArchitectureSource[]
): Promise<ArchitectureModelSnapshot> {
  const sourceFiles = sources.map((source) => resolve(root, source.path));
  if (sources.length === 0) {
    return {
      ...emptySnapshot("system", "invalid", sourceFiles),
      diagnostics: [{
        severity: "error",
        message: "Architecture candidate must contain at least one .c4 source file"
      }]
    };
  }
  try {
    const likec4 = await LikeC4.fromSource(
      sources.map((source) => source.content).join("\n\n"),
      likec4Options
    );
    const diagnostics = diagnosticsFromLikeC4(likec4.getErrors());
    if (diagnostics.length > 0) {
      return {
        ...emptySnapshot("system", "invalid", sourceFiles),
        diagnostics
      };
    }
    return readySnapshot(
      "system",
      await likec4.layoutedModel(),
      sourceFiles,
      undefined,
      root
    );
  } catch (error) {
    return {
      ...emptySnapshot("system", "error", sourceFiles),
      diagnostics: [diagnosticFromError(error)]
    };
  }
}

function architectureSourceChanges(
  baselineSources: StoredArchitectureSource[],
  proposedSources: StoredArchitectureSource[]
): ArchitectureSourceChangeSummary {
  const baseline = new Map(baselineSources.map((source) => [source.path, source.content]));
  const proposed = new Map(proposedSources.map((source) => [source.path, source.content]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [path, content] of proposed) {
    const previous = baseline.get(path);
    if (previous === undefined) {
      added.push(path);
    } else if (previous !== content) {
      changed.push(path);
    }
  }
  for (const path of baseline.keys()) {
    if (!proposed.has(path)) removed.push(path);
  }
  added.sort();
  removed.sort();
  changed.sort();
  return {
    total: added.length + removed.length + changed.length,
    addedCount: added.length,
    removedCount: removed.length,
    changedCount: changed.length,
    added: added.slice(0, MAX_CANDIDATE_CHANGE_PATHS),
    removed: removed.slice(0, MAX_CANDIDATE_CHANGE_PATHS),
    changed: changed.slice(0, MAX_CANDIDATE_CHANGE_PATHS),
    truncated: added.length > MAX_CANDIDATE_CHANGE_PATHS
      || removed.length > MAX_CANDIDATE_CHANGE_PATHS
      || changed.length > MAX_CANDIDATE_CHANGE_PATHS
  };
}

async function readArchitectureSources(
  root: string
): Promise<StoredArchitectureSource[]> {
  const sourceFiles = await discoverLikeC4Sources(root);
  return Promise.all(sourceFiles.map(async (path) => ({
    path: relative(root, path),
    content: await readFile(path, "utf8")
  })));
}

function sameArchitectureSources(
  left: StoredArchitectureSource[],
  right: StoredArchitectureSource[]
): boolean {
  return left.length === right.length
    && left.every((source, index) => (
      source.path === right[index]?.path
      && source.content === right[index]?.content
    ));
}

function architectureStoredSourceFingerprint(
  sources: StoredArchitectureSource[]
): string {
  const hash = createHash("sha256");
  for (const source of sources) {
    hash.update(source.path);
    hash.update("\0");
    hash.update(source.content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function replaceArchitectureSources(
  root: string,
  desired: StoredArchitectureSource[]
): Promise<void> {
  const previous = await readArchitectureSources(root);
  try {
    await writeArchitectureSourceSet(root, desired);
  } catch (error) {
    try {
      await writeArchitectureSourceSet(root, previous);
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        "Architecture source update failed and its filesystem rollback was incomplete"
      );
    }
    throw error;
  }
}

async function writeArchitectureSourceSet(
  root: string,
  desired: StoredArchitectureSource[]
): Promise<void> {
  const currentPaths = new Set(
    (await discoverLikeC4Sources(root)).map((path) => relative(root, path))
  );
  for (const source of desired) {
    const path = architectureSourcePath(root, source.path);
    await ensureArchitectureSourceParent(root, dirname(path));
    await atomicWriteArchitectureSource(path, source.content);
    currentPaths.delete(source.path);
  }
  for (const path of currentPaths) {
    await rm(architectureSourcePath(root, path), { force: true });
  }
}

function architectureSourcePath(root: string, sourcePath: string): string {
  const path = resolve(root, sourcePath);
  const workspacePath = relative(root, path);
  if (
    !workspacePath
    || workspacePath !== sourcePath
    || workspacePath === ".."
    || workspacePath.startsWith(`..${sep}`)
    || isAbsolute(workspacePath)
    || extname(workspacePath).toLowerCase() !== ".c4"
  ) {
    throw new Error(`Architecture source escapes the Workspace: ${sourcePath}`);
  }
  return path;
}

async function ensureArchitectureSourceParent(
  root: string,
  parent: string
): Promise<void> {
  const parentPath = relative(root, parent);
  if (!parentPath || parentPath === ".") return;
  let cursor = root;
  for (const segment of parentPath.split(sep)) {
    cursor = join(cursor, segment);
    try {
      const metadata = await lstat(cursor);
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
        throw new Error(`Architecture source parent is not a safe directory: ${cursor}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await mkdir(cursor);
    }
  }
}

async function atomicWriteArchitectureSource(
  path: string,
  content: string
): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { encoding: "utf8", mode: 0o644 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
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
  suppliedNodes?: Record<string, ArchitectureNodeContext>,
  workspace?: string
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
    nodes: suppliedNodes ?? nodesFromModel(model, workspace),
    diagnostics: [],
    sourceFiles,
    memory: null
  };
}

function nodesFromModel(
  model: LikeC4Model,
  workspace?: string
): Record<string, ArchitectureNodeContext> {
  const nodes: Record<string, ArchitectureNodeContext> = {};
  for (const element of model.elements()) {
    const relationships = new Set<string>();
    const connections = new Map<string, {
      nodeId: string;
      direction: "incoming" | "outgoing";
      label: string;
    }>();
    for (const relation of element.outgoing()) {
      const label = relation.title ?? relation.kind ?? "connects to";
      relationships.add(relationshipSummary(
        relation.source.title,
        label,
        relation.target.title
      ));
      connections.set(
        architectureConnectionKey("outgoing", relation.target.id, label),
        {
          nodeId: relation.target.id,
          direction: "outgoing",
          label
        }
      );
    }
    for (const relation of element.incoming()) {
      const label = relation.title ?? relation.kind ?? "connects to";
      relationships.add(relationshipSummary(
        relation.source.title,
        label,
        relation.target.title
      ));
      connections.set(
        architectureConnectionKey("incoming", relation.source.id, label),
        {
          nodeId: relation.source.id,
          direction: "incoming",
          label
        }
      );
    }
    const sourcePath = workspace
      ? sourcePathFromLinks(workspace, element.links)
      : undefined;
    nodes[element.id] = {
      id: element.id,
      label: element.title,
      kind: element.kind,
      description: element.description.text ?? undefined,
      ...(sourcePath ? { sourcePath } : {}),
      relationships: [...relationships],
      connections: [...connections.values()]
    };
  }
  return nodes;
}

function architectureConnectionKey(
  direction: "incoming" | "outgoing",
  nodeId: string,
  label: string
): string {
  return `${direction}:${nodeId}:${label}`;
}

function sourcePathFromLinks(
  workspace: string,
  links: ReadonlyArray<{ title?: string; relative?: string }>
): string | undefined {
  const relativeLinks = links.filter((link) => Boolean(link.relative));
  const selected = relativeLinks.find((link) => (
    /source|code|源码/i.test(link.title ?? "")
  )) ?? relativeLinks[0];
  if (!selected?.relative) return undefined;
  const absolutePath = resolve(workspace, selected.relative);
  const workspacePath = relative(workspace, absolutePath);
  if (
    !workspacePath
    || workspacePath === ".."
    || workspacePath.startsWith(`..${sep}`)
    || isAbsolute(workspacePath)
  ) {
    return undefined;
  }
  return workspacePath;
}

function relationshipSummary(source: string, label: string, target: string): string {
  return bilingualArchitectureSummary([source, label, target]);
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

async function workspaceFingerprint(workspace: string): Promise<{
  fingerprint: string;
  files: ArchitectureWorkspaceFile[];
}> {
  const files: string[] = [];
  await visitWorkspaceFilePaths(workspace, files);
  const entries: ArchitectureWorkspaceFile[] = [];
  for (let offset = 0; offset < files.length; offset += FINGERPRINT_STAT_CONCURRENCY) {
    const chunk = files.slice(offset, offset + FINGERPRINT_STAT_CONCURRENCY);
    entries.push(...(await Promise.all(chunk.map(async (path) => {
      try {
        const metadata = await stat(path);
        return {
          path: relative(workspace, path),
          size: metadata.size,
          mtimeMs: Math.trunc(metadata.mtimeMs)
        };
      } catch {
        // A concurrently replaced file will be reflected by the next refresh.
        return null;
      }
    }))).filter((entry): entry is ArchitectureWorkspaceFile => entry !== null));
  }
  entries.sort((left, right) => left.path.localeCompare(right.path));
  return {
    fingerprint: createHash("sha256")
      .update(entries
        .map((entry) => `${entry.path}:${entry.size}:${entry.mtimeMs}`)
        .join("\n"))
      .digest("hex"),
    files: entries
  };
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
    const normalizedName = child.name.toLowerCase();
    if (
      ignoredFingerprintFiles.has(normalizedName)
      || ignoredFingerprintSuffixes.some((suffix) => normalizedName.endsWith(suffix))
    ) {
      continue;
    }
    const path = join(directory, child.name);
    if (child.isDirectory()) {
      if (!ignoredFingerprintDirectories.has(normalizedName)) {
        await visitWorkspaceFilePaths(path, files);
      }
      continue;
    }
    if (!child.isFile() || extname(child.name).toLowerCase() === ".c4") continue;
    files.push(path);
  }
}
