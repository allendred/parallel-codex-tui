import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  readArchitectureCandidate,
  readArchitectureRollback,
  writeArchitectureCandidate,
  writeArchitectureRollback
} from "../apps/desktop/src/main/architecture-update-store.js";

describe("desktop architecture update storage", () => {
  it("persists bounded candidate and rollback transactions", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-update-"));
    await writeArchitectureCandidate(workspace, {
      version: 1,
      id: "candidate-1",
      createdAt: "2026-07-28T08:00:00.000Z",
      state: "ready",
      submissionRoundId: "round-architecture:candidate-1",
      baseRevision: 3,
      baselineSources: [{
        path: "architecture/system.c4",
        content: "model {}\n"
      }],
      proposedSources: [{
        path: "architecture/system.c4",
        content: "model { app = system 'App' }\n"
      }],
      provenance: {
        origin: "run",
        runId: "run-1",
        runStatus: "completed",
        workerIds: ["actor-1", "actor-1"]
      }
    });
    await writeArchitectureRollback(workspace, {
      version: 1,
      candidateId: "candidate-1",
      appliedAt: "2026-07-28T08:01:00.000Z",
      state: "ready",
      fromRevision: 3,
      toRevision: 4,
      previousSources: [{
        path: "architecture/system.c4",
        content: "model {}\n"
      }],
      appliedSources: [{
        path: "architecture/system.c4",
        content: "model { app = system 'App' }\n"
      }]
    });

    expect(await readArchitectureCandidate(workspace)).toMatchObject({
      id: "candidate-1",
      state: "ready",
      submissionRoundId: "round-architecture:candidate-1",
      provenance: { workerIds: ["actor-1"] }
    });
    expect(await readArchitectureRollback(workspace)).toMatchObject({
      candidateId: "candidate-1",
      state: "ready",
      fromRevision: 3,
      toRevision: 4
    });
  });

  it("rejects candidate sources that escape the Workspace", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-update-"));

    await expect(writeArchitectureCandidate(workspace, {
      version: 1,
      id: "candidate-unsafe",
      createdAt: "2026-07-28T08:00:00.000Z",
      state: "ready",
      baseRevision: null,
      baselineSources: [],
      proposedSources: [{
        path: "../outside.c4",
        content: "model {}\n"
      }]
    })).rejects.toThrow("malformed");
  });

  it("keeps legacy generating candidates without a submission round readable", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-update-"));
    await writeArchitectureCandidate(workspace, {
      version: 1,
      id: "candidate-legacy",
      createdAt: "2026-07-28T08:00:00.000Z",
      state: "generating",
      baseRevision: null,
      baselineSources: []
    });

    expect(await readArchitectureCandidate(workspace)).toMatchObject({
      id: "candidate-legacy",
      state: "generating"
    });
    expect((await readArchitectureCandidate(workspace))?.submissionRoundId).toBeUndefined();
  });

  it("ignores malformed persisted candidate records", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-update-"));
    const directory = join(workspace, ".parallel-codex", "architecture");
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "update-candidate.json"),
      JSON.stringify({
        version: 1,
        id: "candidate-corrupt",
        createdAt: "not-a-date",
        state: "ready",
        baseRevision: null,
        baselineSources: [],
        proposedSources: []
      }),
      "utf8"
    );

    expect(await readArchitectureCandidate(workspace)).toBeNull();
  });

  it("rejects malformed candidate submission round ids", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-architecture-update-"));

    await expect(writeArchitectureCandidate(workspace, {
      version: 1,
      id: "candidate-round",
      createdAt: "2026-07-28T08:00:00.000Z",
      state: "generating",
      submissionRoundId: "",
      baseRevision: null,
      baselineSources: []
    })).rejects.toThrow("malformed");
  });
});
