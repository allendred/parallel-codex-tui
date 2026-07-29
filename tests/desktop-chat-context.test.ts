import { describe, expect, it } from "vitest";
import {
  addContextReference,
  chatContextStorageKey,
  contextReferenceKey,
  contextReferenceLabel,
  loadChatContextDraft,
  normalizeContextReferences,
  saveChatContextDraft,
  type StorageLike
} from "../apps/desktop/src/renderer/src/chat-context.js";
import { createTranslator } from "../apps/desktop/src/renderer/src/i18n.js";

describe("desktop chat context", () => {
  it("normalizes, deduplicates and bounds context references", () => {
    expect(normalizeContextReferences([
      { kind: "turn", turnId: "0001" },
      { kind: "turn", turnId: "0001" },
      { kind: "file", path: " src/app.ts " },
      { kind: "turn", turnId: "1" },
      { kind: "unknown", value: "ignored" }
    ])).toEqual([
      { kind: "turn", turnId: "0001" },
      { kind: "file", path: "src/app.ts" }
    ]);

    let references = [] as ReturnType<typeof normalizeContextReferences>;
    for (let index = 0; index < 20; index += 1) {
      references = addContextReference(references, { kind: "file", path: `src/${index}.ts` });
    }
    expect(references).toHaveLength(12);
  });

  it("persists drafts independently for Main and each Task", () => {
    const storage = memoryStorage();
    saveChatContextDraft(storage, "/tmp/project", null, [{ kind: "file", path: "README.md" }]);
    saveChatContextDraft(storage, "/tmp/project", "task-1", [{ kind: "turn", turnId: "0001" }]);

    expect(loadChatContextDraft(storage, "/tmp/project", null)).toEqual([
      { kind: "file", path: "README.md" }
    ]);
    expect(loadChatContextDraft(storage, "/tmp/project", "task-1")).toEqual([
      { kind: "turn", turnId: "0001" }
    ]);
    expect(chatContextStorageKey("/tmp/project", null))
      .not.toBe(chatContextStorageKey("/tmp/project", "task-1"));
  });

  it("normalizes and labels architecture references by scope and node", () => {
    const references = normalizeContextReferences([
      {
        kind: "architecture",
        scope: "execution",
        nodeId: "worker_actor_1",
        label: "Actor · Renderer",
        description: "Implements the diagram",
        relationships: ["Actor writes Renderer", "Critic reviews Renderer"],
        memoryRevision: 4,
        memoryState: "historical",
        memoryCapturedAt: "2026-07-26T05:00:00.000Z"
      },
      {
        kind: "architecture",
        scope: "execution",
        nodeId: "worker_actor_1",
        label: "Current Actor",
        memoryRevision: 5,
        memoryState: "current",
        memoryCapturedAt: "2026-07-27T05:00:00.000Z"
      },
      {
        kind: "architecture",
        scope: "system",
        nodeId: "worker_actor_1",
        label: "Desktop shell"
      }
    ]);

    expect(references).toHaveLength(3);
    expect(references[0]).toMatchObject({
      relationships: ["Actor writes Renderer", "Critic reviews Renderer"],
      memoryRevision: 4,
      memoryState: "historical",
      memoryCapturedAt: "2026-07-26T05:00:00.000Z"
    });
    expect(contextReferenceLabel(references[0]!, null))
      .toBe("执行 · Actor · Renderer · v4 · 历史版本");
    expect(contextReferenceLabel(references[1]!, null))
      .toBe("执行 · Current Actor · v5");
    expect(contextReferenceLabel(references[2]!, null)).toBe("工程 · Desktop shell");
    expect(contextReferenceLabel(references[0]!, null, createTranslator("en-US")))
      .toBe("Execution · Actor · Renderer · v4 · Historical");
    expect(contextReferenceLabel(references[2]!, null, createTranslator("en-US")))
      .toBe("Project · Desktop shell");
  });

  it("persists architecture evidence and keeps memory revisions distinct", () => {
    const storage = memoryStorage();
    const references = [
      {
        kind: "architecture" as const,
        scope: "system" as const,
        nodeId: "desktop.renderer",
        label: "Renderer",
        description: "Desktop presentation layer",
        sourcePath: "apps/desktop/src/renderer",
        relationships: ["Renderer calls daemon"],
        memoryRevision: 3,
        memoryState: "historical" as const,
        memoryCapturedAt: "2026-07-25T05:00:00.000Z"
      },
      {
        kind: "architecture" as const,
        scope: "system" as const,
        nodeId: "desktop.renderer",
        label: "Renderer",
        description: "Current desktop presentation layer",
        sourcePath: "apps/desktop/src/renderer",
        relationships: ["Renderer calls daemon", "Renderer renders LikeC4"],
        memoryRevision: 4,
        memoryState: "current" as const,
        memoryCapturedAt: "2026-07-26T05:00:00.000Z"
      }
    ];

    saveChatContextDraft(storage, "/tmp/project", "task-1", references);

    expect(loadChatContextDraft(storage, "/tmp/project", "task-1")).toEqual(references);
    expect(contextReferenceKey(references[0]!))
      .toBe("architecture:system:desktop.renderer:3:historical");
    expect(contextReferenceKey(references[1]!))
      .toBe("architecture:system:desktop.renderer:4:current");
  });

  it("rejects malformed optional architecture evidence instead of partially restoring it", () => {
    expect(normalizeContextReferences([
      {
        kind: "architecture",
        scope: "system",
        nodeId: "desktop.renderer",
        label: "Renderer",
        relationships: ["valid", ""],
        memoryRevision: 0,
        memoryCapturedAt: "yesterday"
      }
    ])).toEqual([]);
  });
});

function memoryStorage(): StorageLike {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); }
  };
}
