import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskSessionDetails } from "../src/core/task-session-details.js";
import {
  MessageContextReferenceSchema,
  type MessageContextReference
} from "../src/domain/schemas.js";
import {
  buildMessageContextSnapshot,
  uniqueMessageContextReferences
} from "../src/daemon/message-context.js";

describe("message context snapshots", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("materializes bounded File, Turn, Worker and Diff evidence", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-message-context-"));
    roots.push(workspace);
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src", "app.ts"), "export const answer = 42;\n", "utf8");
    const workerLog = join(workspace, "worker.log");
    await writeFile(workerLog, `${"old\n".repeat(8000)}latest worker evidence\n`, "utf8");

    const snapshot = await buildMessageContextSnapshot({
      workspaceRoot: workspace,
      references: [
        { kind: "file", path: "src/app.ts" },
        { kind: "turn", turnId: "0002" },
        { kind: "worker", workerId: "actor-codex-0002-ui" },
        { kind: "diff", sourceId: "workspace" },
        { kind: "diff", sourceId: "worker:actor-codex-0002-ui" }
      ],
      task: {
        details: details(workspace, workerLog),
        diffSources: [{
          id: "workspace",
          kind: "workspace",
          label: "Workspace changes",
          path: workspace,
          text: "diff --git a/src/app.ts b/src/app.ts\n+export const answer = 42;\n",
          truncated: false
        }]
      }
    });

    expect(snapshot).toContain("# User-selected context snapshot");
    expect(snapshot).toContain("## File · src/app.ts");
    expect(snapshot).toContain("export const answer = 42;");
    expect(snapshot).toContain("## Turn 2");
    expect(snapshot).toContain("Keep the current game state");
    expect(snapshot).toContain("## Worker · Input reliability");
    expect(snapshot).toContain("latest worker evidence");
    expect(snapshot).toMatch(/Output tail: last \d+ KiB \(truncated\)/);
    expect(snapshot).toContain("## Diff · Workspace changes");
    expect(snapshot).toContain("(no changes in this Worker patch)");
    expect(Buffer.byteLength(snapshot, "utf8")).toBeLessThanOrEqual(64 * 1024);
  });

  it("rejects file traversal and symlinks that resolve outside the Workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-message-context-escape-"));
    roots.push(root);
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await writeFile(join(root, "secret.txt"), "secret", "utf8");
    await symlink(join(root, "secret.txt"), join(workspace, "escape.txt"));

    await expect(buildMessageContextSnapshot({
      workspaceRoot: workspace,
      references: [{ kind: "file", path: "../secret.txt" }]
    })).rejects.toThrow("escapes the Workspace");
    await expect(buildMessageContextSnapshot({
      workspaceRoot: workspace,
      references: [{ kind: "file", path: "escape.txt" }]
    })).rejects.toThrow("resolves outside the Workspace");
  });

  it("deduplicates references without changing their order", () => {
    expect(uniqueMessageContextReferences([
      { kind: "turn", turnId: "0001" },
      { kind: "file", path: "README.md" },
      { kind: "turn", turnId: "0001" }
    ])).toEqual([
      { kind: "turn", turnId: "0001" },
      { kind: "file", path: "README.md" }
    ]);
  });

  it("keeps current and historical versions of the same architecture node distinct", () => {
    const base = {
      kind: "architecture" as const,
      scope: "system" as const,
      nodeId: "desktop.renderer",
      label: "Renderer",
      memoryRevision: 2,
      memoryCapturedAt: "2026-07-26T05:00:00.000Z"
    };

    expect(uniqueMessageContextReferences([
      { ...base, memoryState: "current" as const },
      {
        ...base,
        memoryRevision: 1,
        memoryState: "historical" as const
      },
      { ...base, memoryState: "current" as const }
    ])).toHaveLength(2);
  });

  it("validates, deduplicates and materializes architecture evidence", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-message-context-architecture-"));
    roots.push(workspace);
    const architecture = MessageContextReferenceSchema.parse({
      kind: "architecture",
      scope: "execution",
      nodeId: "worker_actor_1",
      label: "Actor · System architecture",
      description: "Implements the selected feature",
      sourcePath: "architecture/system.c4",
      relationships: [
        "Desktop calls Local daemon",
        "Local daemon persists Session store"
      ],
      memoryRevision: 4,
      memoryState: "historical",
      memoryCapturedAt: "2026-07-26T05:00:00.000Z"
    }) as Extract<MessageContextReference, { kind: "architecture" }>;
    const references = uniqueMessageContextReferences([
      architecture,
      { ...architecture, label: "Duplicate label" },
      { ...architecture, scope: "system" }
    ]);

    expect(references).toHaveLength(2);
    const snapshot = await buildMessageContextSnapshot({ workspaceRoot: workspace, references });
    expect(snapshot).toContain("## Architecture · Actor · System architecture");
    expect(snapshot).toContain("Scope: execution");
    expect(snapshot).toContain('Node id: "worker_actor_1"');
    expect(snapshot).toContain("Memory revision: 4; state: historical");
    expect(snapshot).toContain("Memory captured: 2026-07-26T05:00:00.000Z");
    expect(snapshot).toContain("this is historical architecture memory");
    expect(snapshot).toContain("Implements the selected feature");
    expect(snapshot).toContain('Source path: "architecture/system.c4"');
    expect(snapshot).toContain("Relationships:");
    expect(snapshot).toContain("- Desktop calls Local daemon");
    expect(snapshot).toContain("- Local daemon persists Session store");
  });

  it("keeps every heading when twelve large references share the snapshot budget", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pct-message-context-budget-"));
    roots.push(workspace);
    const references = [];
    for (let index = 0; index < 12; index += 1) {
      const path = `file-${index}.txt`;
      await writeFile(join(workspace, path), `${index}:${"x".repeat(12 * 1024)}`, "utf8");
      references.push({ kind: "file" as const, path });
    }

    const snapshot = await buildMessageContextSnapshot({ workspaceRoot: workspace, references });

    for (let index = 0; index < 12; index += 1) {
      expect(snapshot).toContain(`## File · file-${index}.txt`);
    }
    expect(Buffer.byteLength(snapshot, "utf8")).toBeLessThanOrEqual(64 * 1024);
  });
});

function details(workspace: string, workerLog: string): TaskSessionDetails {
  return {
    task: {
      id: "task-context",
      title: "Context task",
      created_at: "2026-07-22T00:00:00.000Z",
      cwd: workspace,
      mode: "complex",
      status: "done",
      turnCount: 2,
      workerCount: 1,
      nativeSessionCount: 0
    },
    projectName: "workspace",
    projectPath: workspace,
    turns: [{
      turnId: "0002",
      createdAt: "2026-07-22T01:00:00.000Z",
      request: "Keep the current game state",
      workers: []
    }],
    workers: [{
      id: "actor-codex-0002-ui",
      turnId: "0002",
      featureId: "ui",
      featureTitle: "Input reliability",
      role: "actor",
      engine: "codex",
      model: "gpt-5",
      state: "done",
      phase: "completed",
      summary: "Input tests pass",
      lastActivityAt: "2026-07-22T01:10:00.000Z",
      dir: workspace,
      statusPath: join(workspace, "status.json"),
      outputLogPath: workerLog,
      nativeSession: null
    }]
  };
}
