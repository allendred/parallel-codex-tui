import { describe, expect, it } from "vitest";
import {
  addContextReference,
  chatContextStorageKey,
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
        description: "Implements the diagram"
      },
      {
        kind: "architecture",
        scope: "execution",
        nodeId: "worker_actor_1",
        label: "Duplicate"
      },
      {
        kind: "architecture",
        scope: "system",
        nodeId: "worker_actor_1",
        label: "Desktop shell"
      }
    ]);

    expect(references).toHaveLength(2);
    expect(contextReferenceLabel(references[0]!, null)).toBe("执行 · Actor · Renderer");
    expect(contextReferenceLabel(references[1]!, null)).toBe("工程 · Desktop shell");
    expect(contextReferenceLabel(references[0]!, null, createTranslator("en-US")))
      .toBe("Execution · Actor · Renderer");
    expect(contextReferenceLabel(references[1]!, null, createTranslator("en-US")))
      .toBe("Project · Desktop shell");
  });
});

function memoryStorage(): StorageLike {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); }
  };
}
