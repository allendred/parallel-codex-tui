import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ArchitectureService } from "../apps/desktop/src/main/architecture-service.js";
import { architectureCandidateSubmissionRoundId } from "../apps/desktop/src/shared/architecture.js";
import type { ArchitectureExecutionTask } from "../apps/desktop/src/shared/architecture.js";

const executionTask: ArchitectureExecutionTask = {
  id: "task-likec4",
  title: "LikeC4 integration",
  status: "actor_running",
  features: [
    {
      id: "feature-system",
      title: "System architecture",
      description: "Render Workspace architecture",
      dependsOn: [],
      turnId: "turn-1",
      state: "done"
    }
  ],
  workers: [
    {
      id: "actor-1",
      turnId: "turn-1",
      featureId: "feature-system",
      featureTitle: "System architecture",
      role: "actor",
      engine: "codex",
      model: "gpt-5.6",
      state: "running",
      phase: "implementation",
      summary: "Rendering the architecture"
    }
  ]
};

describe("ArchitectureService", () => {
  it("returns a missing snapshot when the Workspace has no .c4 files", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-missing-"));
    const service = new ArchitectureService();

    const snapshot = await service.loadSystem(workspace);

    expect(snapshot).toMatchObject({
      version: 1,
      scope: "system",
      status: "missing",
      model: null,
      stale: false,
      defaultViewId: null,
      views: [],
      nodes: {},
      diagnostics: [],
      sourceFiles: [],
      memory: null
    });
  });

  it("loads and caches a valid Workspace model", async () => {
    const workspace = await createWorkspace(`
      specification {
        element system
      }
      model {
        app = system 'Parallel Codex' {
          description 'Desktop supervisor'
          link ./src/app.ts
        }
        database = system 'Session store'
        app -> database 'persists sessions'
      }
      views {
        view index {
          title 'System landscape'
          include *
        }
      }
    `);
    const service = new ArchitectureService();

    const snapshot = await service.loadSystem(workspace);

    expect(snapshot.status).toBe("ready");
    expect(snapshot.stale).toBe(false);
    expect(snapshot.model).not.toBeNull();
    expect(snapshot.defaultViewId).toBe("index");
    expect(snapshot.views).toContainEqual({ id: "index", title: "System landscape" });
    expect(snapshot.nodes.app).toMatchObject({
      id: "app",
      label: "Parallel Codex",
      kind: "system",
      description: "Desktop supervisor",
      sourcePath: "src/app.ts"
    });
    expect(snapshot.nodes.app.relationships).toContain("Parallel Codex persists sessions Session store");
    expect(snapshot.nodes.app.connections).toContainEqual({
      nodeId: "database",
      direction: "outgoing",
      label: "persists sessions"
    });
    expect(snapshot.nodes.database?.connections).toContainEqual({
      nodeId: "app",
      direction: "incoming",
      label: "persists sessions"
    });
    expect(snapshot.sourceFiles).toEqual([join(workspace, "architecture", "system.c4")]);
    expect(snapshot.memory).toMatchObject({
      revision: 1,
      historyCount: 1,
      state: "current"
    });
    expect(JSON.parse(await readFile(
      join(workspace, ".parallel-codex", "architecture", "memory.json"),
      "utf8"
    ))).toMatchObject({
      version: 1,
      revision: 1
    });
    expect(await readFile(
      join(workspace, ".parallel-codex", "architecture", "memory.md"),
      "utf8"
    )).toContain("### Parallel Codex (system)");
    expect(await readFile(
      join(
        workspace,
        ".parallel-codex",
        "architecture",
        "history",
        "revision-000001.json"
      ),
      "utf8"
    )).toContain('"revision": 1');
    expect(await service.loadSystem(workspace)).toBe(snapshot);
    expect(await service.loadSystem(workspace, true)).not.toBe(snapshot);

    const restored = await new ArchitectureService().loadSystem(workspace);
    expect(restored.model).toEqual(snapshot.model);
    expect(restored.memory).toMatchObject({ revision: 1, state: "current" });
  });

  it("stores bilingual relationship summaries as complete language pairs", async () => {
    const workspace = await createWorkspace(`
      specification {
        element system
      }
      model {
        app = system '用户界面 || User interface' {
          description '处理请求 || Handles requests'
        }
        database = system '会话库 || Session store'
        app -> database '读取 || Reads'
      }
      views {
        view index {
          title '工程全貌 || Project landscape'
          include *
        }
      }
    `);

    const snapshot = await new ArchitectureService().loadSystem(workspace);

    expect(snapshot.views).toContainEqual({
      id: "index",
      title: "工程全貌 || Project landscape"
    });
    expect(snapshot.nodes.app).toMatchObject({
      label: "用户界面 || User interface",
      description: "处理请求 || Handles requests"
    });
    expect(snapshot.nodes.app.relationships).toContain(
      "用户界面 读取 会话库 || User interface Reads Session store"
    );
    expect(snapshot.nodes.app.connections).toContainEqual({
      nodeId: "database",
      direction: "outgoing",
      label: "读取 || Reads"
    });
  });

  it("marks changed projects stale until an explicit refresh confirms the memory", async () => {
    const workspace = await createWorkspace(validSystemSource("Stable boundary"));
    const service = new ArchitectureService();
    await service.loadSystem(workspace);
    await writeFile(join(workspace, "new-module.ts"), "export const ready = true;\n", "utf8");

    const stale = await new ArchitectureService().loadSystem(workspace);

    expect(stale.status).toBe("ready");
    expect(stale.stale).toBe(true);
    expect(stale.memory).toMatchObject({
      revision: 1,
      historyCount: 1,
      state: "workspace-changed",
      drift: {
        total: 1,
        addedCount: 1,
        removedCount: 0,
        changedCount: 0,
        added: ["new-module.ts"],
        removed: [],
        changed: [],
        truncated: false
      }
    });
    expect(stale.diagnostics[0]?.message).toContain("Project files changed");

    const refreshed = await service.loadSystem(workspace, true);
    expect(refreshed.stale).toBe(false);
    expect(refreshed.memory).toMatchObject({
      revision: 1,
      historyCount: 1,
      state: "current"
    });
    expect((await new ArchitectureService().loadSystem(workspace)).stale).toBe(false);
  });

  it("ignores generated, cache, lock, log, and editor files when detecting Project changes", async () => {
    const workspace = await createWorkspace(validSystemSource("Stable boundary"));
    await new ArchitectureService().loadSystem(workspace);
    await mkdir(join(workspace, "dist"), { recursive: true });
    await mkdir(join(workspace, ".cache"), { recursive: true });
    await Promise.all([
      writeFile(join(workspace, "dist", "bundle.js"), "generated\n", "utf8"),
      writeFile(join(workspace, ".cache", "state.json"), "{}\n", "utf8"),
      writeFile(join(workspace, "package-lock.json"), "{}\n", "utf8"),
      writeFile(join(workspace, "debug.log"), "noise\n", "utf8"),
      writeFile(join(workspace, ".DS_Store"), "noise\n", "utf8"),
      writeFile(join(workspace, "module.ts~"), "noise\n", "utf8")
    ]);

    const unchanged = await new ArchitectureService().loadSystem(workspace);

    expect(unchanged.stale).toBe(false);
    expect(unchanged.memory).toMatchObject({ revision: 1, state: "current" });
  });

  it("creates a new memory revision only when architecture source changes", async () => {
    const workspace = await createWorkspace(validSystemSource("First boundary"));
    const service = new ArchitectureService();
    await service.loadSystem(workspace);
    await writeFile(
      join(workspace, "architecture", "system.c4"),
      validSystemSource("Second boundary"),
      "utf8"
    );

    const revised = await service.loadSystem(workspace, false, {
      origin: "run",
      runId: "run-architecture",
      runStatus: "completed",
      taskId: "task-architecture",
      turnId: "0002",
      workerIds: ["actor-architecture", "critic-architecture"]
    });

    expect(revised.nodes.app.label).toBe("Second boundary");
    expect(revised.memory).toMatchObject({
      revision: 2,
      historyCount: 2,
      state: "current",
      provenance: {
        origin: "run",
        runId: "run-architecture",
        taskId: "task-architecture",
        workerIds: ["actor-architecture", "critic-architecture"]
      }
    });
    expect(await readFile(
      join(
        workspace,
        ".parallel-codex",
        "architecture",
        "history",
        "revision-000002.json"
      ),
      "utf8"
    )).toContain('"revision": 2');

    const history = await service.loadSystemHistory(workspace);
    const first = await service.loadSystemRevision(workspace, 1);
    expect(history).toMatchObject({
      version: 1,
      currentRevision: 2,
      revisions: [
        {
          revision: 2,
          nodeCount: 1,
          viewCount: 1,
          provenance: { origin: "run", runId: "run-architecture" }
        },
        {
          revision: 1,
          nodeCount: 1,
          viewCount: 1,
          provenance: { origin: "workspace" }
        }
      ]
    });
    expect(first.memory).toMatchObject({
      revision: 1,
      historyCount: 2,
      state: "historical"
    });
    expect(first.stale).toBe(true);
    expect(first.nodes.app.label).toBe("First boundary");
    await expect(service.loadSystemRevision(workspace, 404))
      .rejects.toThrow("revision 404 was not found");
  });

  it("stages a valid architecture candidate until confirmation and supports rollback", async () => {
    const workspace = await createWorkspace(validSystemSource("Accepted boundary"));
    const sourcePath = join(workspace, "architecture", "system.c4");
    const service = new ArchitectureService();
    await service.loadSystem(workspace);

    const started = await service.beginSystemUpdate(workspace);
    expect(started).toMatchObject({
      candidate: {
        state: "generating",
        baseRevision: 1,
        sourceChanges: { total: 0 },
        snapshot: null
      },
      rollback: null
    });
    expect(started.candidate?.submissionRoundId).toBe(
      architectureCandidateSubmissionRoundId(started.candidate?.id ?? "")
    );

    await writeFile(sourcePath, validSystemSource("Candidate boundary"), "utf8");
    const restarted = new ArchitectureService();
    const protectedSnapshot = await restarted.loadSystem(workspace, true);
    expect(protectedSnapshot.nodes.app.label).toBe("Accepted boundary");
    expect(protectedSnapshot.memory).toMatchObject({ revision: 1, state: "current" });

    const finalized = await restarted.finalizeSystemUpdate(workspace, {
      origin: "run",
      runId: "run-candidate",
      runStatus: "completed",
      taskId: "task-candidate",
      turnId: "0002",
      workerIds: ["actor-candidate"]
    });
    expect(finalized).toMatchObject({
      candidate: {
        state: "ready",
        baseRevision: 1,
        sourceChanges: {
          total: 1,
          addedCount: 0,
          removedCount: 0,
          changedCount: 1,
          changed: ["architecture/system.c4"]
        },
        snapshot: {
          status: "ready",
          nodes: { app: { label: "Candidate boundary" } }
        },
        provenance: {
          origin: "run",
          runId: "run-candidate"
        }
      },
      rollback: null
    });
    expect(await readFile(sourcePath, "utf8")).toContain("Accepted boundary");

    const applied = await service.applySystemUpdate(workspace);
    expect(applied.nodes.app.label).toBe("Candidate boundary");
    expect(applied.memory).toMatchObject({
      revision: 2,
      state: "current",
      provenance: { origin: "run", runId: "run-candidate" }
    });
    expect(await readFile(sourcePath, "utf8")).toContain("Candidate boundary");

    const persistedUpdate = await new ArchitectureService().loadSystemUpdate(workspace);
    expect(persistedUpdate).toMatchObject({
      candidate: null,
      rollback: {
        fromRevision: 1,
        toRevision: 2
      }
    });

    const rolledBack = await new ArchitectureService().rollbackSystemUpdate(workspace);
    expect(rolledBack.nodes.app.label).toBe("Accepted boundary");
    expect(rolledBack.memory).toMatchObject({ revision: 3, state: "current" });
    expect(await readFile(sourcePath, "utf8")).toContain("Accepted boundary");
    expect(await service.loadSystemUpdate(workspace)).toEqual({
      candidate: null,
      rollback: null
    });
  });

  it("restores accepted sources when a candidate is invalid", async () => {
    const workspace = await createWorkspace(validSystemSource("Accepted model"));
    const sourcePath = join(workspace, "architecture", "system.c4");
    const service = new ArchitectureService();
    await service.loadSystem(workspace);
    await service.beginSystemUpdate(workspace);
    await writeFile(sourcePath, "model { broken =", "utf8");

    const finalized = await service.finalizeSystemUpdate(workspace);

    expect(finalized.candidate).toMatchObject({
      state: "invalid",
      sourceChanges: { total: 1 },
      snapshot: { status: "invalid" }
    });
    expect(finalized.candidate?.snapshot?.diagnostics.length).toBeGreaterThan(0);
    expect(await readFile(sourcePath, "utf8")).toContain("Accepted model");
    await expect(service.applySystemUpdate(workspace)).rejects.toThrow(
      "No valid architecture candidate"
    );

    const discarded = await service.discardSystemUpdate(workspace);
    expect(discarded.nodes.app.label).toBe("Accepted model");
    expect(await service.loadSystemUpdate(workspace)).toEqual({
      candidate: null,
      rollback: null
    });
  });

  it("clears an architecture candidate when the Agent produced no source changes", async () => {
    const workspace = await createWorkspace(validSystemSource("Unchanged model"));
    const service = new ArchitectureService();
    await service.loadSystem(workspace);
    await service.beginSystemUpdate(workspace);

    const finalized = await new ArchitectureService().finalizeSystemUpdate(workspace);

    expect(finalized).toEqual({ candidate: null, rollback: null });
    const current = await service.loadSystem(workspace);
    expect(current.nodes.app.label).toBe("Unchanged model");
    expect(current.memory).toMatchObject({ revision: 1, state: "current" });
  });

  it("does not overwrite architecture sources changed after candidate review", async () => {
    const workspace = await createWorkspace(validSystemSource("Accepted model"));
    const sourcePath = join(workspace, "architecture", "system.c4");
    const service = new ArchitectureService();
    await service.loadSystem(workspace);
    await service.beginSystemUpdate(workspace);
    await writeFile(sourcePath, validSystemSource("Candidate model"), "utf8");
    await service.finalizeSystemUpdate(workspace);
    await writeFile(sourcePath, validSystemSource("External model"), "utf8");

    await expect(service.applySystemUpdate(workspace)).rejects.toThrow(
      "changed after the candidate was prepared"
    );
    expect(await readFile(sourcePath, "utf8")).toContain("External model");

    const discarded = await service.discardSystemUpdate(workspace);
    expect(discarded.nodes.app.label).toBe("External model");
    expect(await readFile(sourcePath, "utf8")).toContain("External model");
  });

  it("ignores orchestration copies of project models", async () => {
    const source = validSystemSource("Project model");
    const workspace = await createWorkspace(source);
    const runtimeArchitecture = join(
      workspace,
      ".parallel-codex",
      "sessions",
      "task-one",
      "workspaces",
      "turn-0001",
      "wave-0001",
      "features",
      "0001-architecture",
      "architecture"
    );
    await mkdir(runtimeArchitecture, { recursive: true });
    await writeFile(join(runtimeArchitecture, "system.c4"), source, "utf8");
    const service = new ArchitectureService();

    const snapshot = await service.loadSystem(workspace);

    expect(snapshot.status).toBe("ready");
    expect(snapshot.diagnostics).toEqual([]);
    expect(snapshot.sourceFiles).toEqual([join(workspace, "architecture", "system.c4")]);
  });

  it("includes descendant relationships on collapsed parent nodes", async () => {
    const workspace = await createWorkspace(`
      specification {
        element person
        element system
        element component
      }
      model {
        developer = person 'Developer'
        desktop = system 'Parallel Codex Desktop' {
          renderer = component 'React renderer'
          main = component 'Electron main'
        }
        daemon = system 'Local daemon'
        developer -> desktop.renderer 'uses'
        desktop.main -> daemon 'requests APIs'
      }
      views {
        view index {
          include *
        }
      }
    `);
    const service = new ArchitectureService();

    const snapshot = await service.loadSystem(workspace);

    expect(snapshot.nodes.desktop.relationships).toEqual(expect.arrayContaining([
      "Developer uses React renderer",
      "Electron main requests APIs Local daemon"
    ]));
  });

  it("keeps the last valid model when refreshed sources become invalid", async () => {
    const workspace = await createWorkspace(validSystemSource("Initial model"));
    const service = new ArchitectureService();
    const ready = await service.loadSystem(workspace);
    const sourcePath = join(workspace, "architecture", "system.c4");
    await writeFile(sourcePath, "model { broken =", "utf8");

    const invalid = await new ArchitectureService().loadSystem(workspace, true);

    expect(invalid.status).toBe("invalid");
    expect(invalid.stale).toBe(true);
    expect(invalid.model).toEqual(ready.model);
    expect(invalid.views).toEqual(ready.views);
    expect(invalid.nodes).toEqual(ready.nodes);
    expect(invalid.diagnostics.length).toBeGreaterThan(0);
    expect(invalid.sourceFiles).toEqual([sourcePath]);
    expect(invalid.memory).toMatchObject({ revision: 1, state: "source-invalid" });
  });

  it("restores remembered architecture when source files are deleted", async () => {
    const workspace = await createWorkspace(validSystemSource("Remembered model"));
    const ready = await new ArchitectureService().loadSystem(workspace);
    await rm(join(workspace, "architecture", "system.c4"));

    const missing = await new ArchitectureService().loadSystem(workspace);

    expect(missing.status).toBe("missing");
    expect(missing.stale).toBe(true);
    expect(missing.model).toEqual(ready.model);
    expect(missing.nodes.app.label).toBe("Remembered model");
    expect(missing.sourceFiles).toEqual([]);
    expect(missing.memory).toMatchObject({ revision: 1, state: "source-missing" });
  });

  it("falls back to immutable history when the latest memory file is corrupt", async () => {
    const workspace = await createWorkspace(validSystemSource("History fallback"));
    await new ArchitectureService().loadSystem(workspace);
    await writeFile(
      join(workspace, ".parallel-codex", "architecture", "memory.json"),
      "{not-json",
      "utf8"
    );

    const restored = await new ArchitectureService().loadSystem(workspace);

    expect(restored.status).toBe("ready");
    expect(restored.nodes.app.label).toBe("History fallback");
    expect(restored.memory).toMatchObject({
      revision: 1,
      historyCount: 1,
      state: "current"
    });
  });

  it("layouts the generated Execution model", async () => {
    const service = new ArchitectureService();

    const snapshot = await service.loadExecution(executionTask);

    expect(snapshot).toMatchObject({
      scope: "execution",
      status: "ready",
      stale: false,
      defaultViewId: "execution",
      sourceFiles: []
    });
    expect(snapshot.model).not.toBeNull();
    expect(snapshot.views).toContainEqual({ id: "execution", title: "Live execution" });
    expect(snapshot.nodes.worker_actor_1.navigation).toEqual({
      kind: "worker",
      workerId: "actor-1"
    });
  });
});

async function createWorkspace(source: string): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-"));
  const architecture = join(workspace, "architecture");
  await mkdir(architecture, { recursive: true });
  await writeFile(join(architecture, "system.c4"), source, "utf8");
  return workspace;
}

function validSystemSource(title: string): string {
  return `
    specification {
      element system
    }
    model {
      app = system '${title}'
    }
    views {
      view index {
        include *
      }
    }
  `;
}
