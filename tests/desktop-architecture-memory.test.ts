import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  architectureWorkspaceDrift,
  loadArchitectureMemory,
  loadArchitectureMemoryHistory,
  loadArchitectureMemoryRevision,
  rememberArchitecture
} from "../apps/desktop/src/main/architecture-memory.js";
import type { ArchitectureModelSnapshot } from "../apps/desktop/src/shared/architecture.js";

describe("desktop architecture memory", () => {
  it("keeps a bounded immutable history while advancing the current revision", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-memory-"));
    const snapshot = readySnapshot(join(workspace, "architecture", "system.c4"));

    for (let revision = 1; revision <= 22; revision += 1) {
      await rememberArchitecture(
        workspace,
        snapshot,
        `source-${revision}`,
        `workspace-${revision}`
      );
    }

    const memory = await loadArchitectureMemory(workspace);
    const files = (await readdir(
      join(workspace, ".parallel-codex", "architecture", "history")
    )).sort();

    expect(memory).toMatchObject({
      historyCount: 20,
      record: {
        version: 1,
        revision: 22,
        sourceFingerprint: "source-22",
        workspaceFingerprint: "workspace-22"
      }
    });
    expect(files).toHaveLength(20);
    expect(files[0]).toBe("revision-000003.json");
    expect(files.at(-1)).toBe("revision-000022.json");
    const index = JSON.parse(await readFile(
      join(workspace, ".parallel-codex", "architecture", "history-index.json"),
      "utf8"
    ));
    expect(index).toMatchObject({
      version: 1,
      currentRevision: 22
    });
    expect(index.revisions).toHaveLength(20);
    expect(index.revisions[0]).toMatchObject({
      revision: 22,
      sourceCount: 1,
      nodeCount: 1,
      viewCount: 1
    });
  });

  it("repairs a corrupt or stale history index and loads one exact revision", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-memory-repair-"));
    const snapshot = readySnapshot(join(workspace, "architecture", "system.c4"));
    await rememberArchitecture(workspace, snapshot, "source-1", "workspace-1");
    await rememberArchitecture(workspace, snapshot, "source-2", "workspace-2");
    const indexPath = join(
      workspace,
      ".parallel-codex",
      "architecture",
      "history-index.json"
    );
    await writeFile(indexPath, "{broken", "utf8");

    const repaired = await loadArchitectureMemoryHistory(workspace);
    const first = await loadArchitectureMemoryRevision(workspace, 1);

    expect(repaired.revisions.map((revision) => revision.revision)).toEqual([2, 1]);
    expect(first?.record).toMatchObject({ revision: 1, sourceFingerprint: "source-1" });
    expect(JSON.parse(await readFile(indexPath, "utf8"))).toMatchObject({
      currentRevision: 2,
      revisions: [{ revision: 2 }, { revision: 1 }]
    });

    await rm(join(
      workspace,
      ".parallel-codex",
      "architecture",
      "history",
      "revision-000001.json"
    ));
    const withoutDeletedRevision = await loadArchitectureMemoryHistory(workspace);
    expect(withoutDeletedRevision.revisions.map((revision) => revision.revision)).toEqual([2]);
    expect(await loadArchitectureMemoryRevision(workspace, 1)).toBeNull();
  });

  it("persists run attribution and upgrades legacy records without provenance", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-memory-origin-"));
    const snapshot = readySnapshot(join(workspace, "architecture", "system.c4"));
    await rememberArchitecture(
      workspace,
      snapshot,
      "source-1",
      "workspace-1",
      {
        origin: "run",
        runId: "run-1",
        runStatus: "completed",
        taskId: "task-1",
        turnId: "0001",
        workerIds: ["actor-1", "critic-1"]
      }
    );

    const attributed = await loadArchitectureMemory(workspace);
    expect(attributed?.record.provenance).toEqual({
      origin: "run",
      runId: "run-1",
      runStatus: "completed",
      taskId: "task-1",
      turnId: "0001",
      workerIds: ["actor-1", "critic-1"]
    });
    expect(await readFile(
      join(workspace, ".parallel-codex", "architecture", "memory.md"),
      "utf8"
    )).toContain("Run: run-1");

    const indexPath = join(
      workspace,
      ".parallel-codex",
      "architecture",
      "history-index.json"
    );
    const legacyIndex = JSON.parse(await readFile(indexPath, "utf8"));
    delete legacyIndex.revisions[0].provenance;
    await writeFile(indexPath, `${JSON.stringify(legacyIndex)}\n`, "utf8");

    expect((await loadArchitectureMemoryHistory(workspace)).revisions[0]?.provenance)
      .toMatchObject({ origin: "run", runId: "run-1" });
    expect(JSON.parse(await readFile(indexPath, "utf8")).revisions[0].provenance)
      .toMatchObject({ origin: "run", runId: "run-1" });

    const latestPath = join(
      workspace,
      ".parallel-codex",
      "architecture",
      "memory.json"
    );
    const legacy = JSON.parse(await readFile(latestPath, "utf8"));
    delete legacy.provenance;
    await writeFile(latestPath, `${JSON.stringify(legacy)}\n`, "utf8");

    expect((await loadArchitectureMemory(workspace))?.record.provenance).toEqual({
      origin: "workspace",
      workerIds: []
    });
  });

  it("summarizes bounded workspace drift while keeping legacy memory compatible", async () => {
    expect(architectureWorkspaceDrift(undefined, [])).toBeNull();
    expect(architectureWorkspaceDrift([
      { path: "src/app.ts", size: 10, mtimeMs: 100 },
      { path: "src/removed.ts", size: 4, mtimeMs: 100 }
    ], [
      { path: "src/app.ts", size: 12, mtimeMs: 200 },
      { path: "src/added.ts", size: 3, mtimeMs: 100 }
    ])).toEqual({
      total: 3,
      addedCount: 1,
      removedCount: 1,
      changedCount: 1,
      added: ["src/added.ts"],
      removed: ["src/removed.ts"],
      changed: ["src/app.ts"],
      truncated: false
    });

    const many = architectureWorkspaceDrift([], Array.from(
      { length: 45 },
      (_, index) => ({
        path: `src/file-${String(index).padStart(2, "0")}.ts`,
        size: index,
        mtimeMs: 100
      })
    ));
    expect(many).toMatchObject({
      total: 45,
      addedCount: 45,
      truncated: true
    });
    expect(many?.added).toHaveLength(40);
  });

  it("keeps the current drift manifest out of immutable history copies", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-memory-manifest-"));
    const snapshot = readySnapshot(join(workspace, "architecture", "system.c4"));
    await rememberArchitecture(
      workspace,
      snapshot,
      "source-1",
      "workspace-1",
      { origin: "workspace", workerIds: [] },
      [{ path: "src/app.ts", size: 12, mtimeMs: 100 }]
    );

    const latest = JSON.parse(await readFile(
      join(workspace, ".parallel-codex", "architecture", "memory.json"),
      "utf8"
    ));
    const history = JSON.parse(await readFile(
      join(
        workspace,
        ".parallel-codex",
        "architecture",
        "history",
        "revision-000001.json"
      ),
      "utf8"
    ));

    expect(latest.workspaceFiles).toEqual([
      { path: "src/app.ts", size: 12, mtimeMs: 100 }
    ]);
    expect(history).not.toHaveProperty("workspaceFiles");
  });
});

function readySnapshot(sourcePath: string): ArchitectureModelSnapshot {
  return {
    version: 1,
    scope: "system",
    generatedAt: new Date().toISOString(),
    status: "ready",
    model: { kind: "test-model" },
    stale: false,
    defaultViewId: "index",
    views: [{ id: "index", title: "System" }],
    nodes: {
      app: {
        id: "app",
        label: "Application",
        kind: "system",
        relationships: []
      }
    },
    diagnostics: [],
    sourceFiles: [sourcePath],
    memory: null
  };
}
