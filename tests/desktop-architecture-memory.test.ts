import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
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
