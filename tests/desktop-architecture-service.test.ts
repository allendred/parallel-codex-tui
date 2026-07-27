import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ArchitectureService } from "../apps/desktop/src/main/architecture-service.js";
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
        app = system 'Parallel Codex' { description 'Desktop supervisor' }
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
      description: "Desktop supervisor"
    });
    expect(snapshot.nodes.app.relationships).toContain("Parallel Codex persists sessions Session store");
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
      state: "workspace-changed"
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

  it("creates a new memory revision only when architecture source changes", async () => {
    const workspace = await createWorkspace(validSystemSource("First boundary"));
    const service = new ArchitectureService();
    await service.loadSystem(workspace);
    await writeFile(
      join(workspace, "architecture", "system.c4"),
      validSystemSource("Second boundary"),
      "utf8"
    );

    const revised = await service.loadSystem(workspace);

    expect(revised.nodes.app.label).toBe("Second boundary");
    expect(revised.memory).toMatchObject({
      revision: 2,
      historyCount: 2,
      state: "current"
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
        { revision: 2, nodeCount: 1, viewCount: 1 },
        { revision: 1, nodeCount: 1, viewCount: 1 }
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
