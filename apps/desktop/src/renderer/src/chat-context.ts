import type { MessageContextReference, TaskSnapshot } from "./types.js";
import { architectureScopeLabel } from "./architecture-view-model.js";
import { defaultTranslator, type Translator } from "./i18n.js";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const MAX_CONTEXT_REFERENCES = 12;

export function loadChatContextDraft(
  storage: StorageLike | null,
  workspace: string,
  taskId: string | null
): MessageContextReference[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(chatContextStorageKey(workspace, taskId));
    return raw ? normalizeContextReferences(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveChatContextDraft(
  storage: StorageLike | null,
  workspace: string,
  taskId: string | null,
  references: MessageContextReference[]
): void {
  if (!storage) return;
  try {
    storage.setItem(
      chatContextStorageKey(workspace, taskId),
      JSON.stringify(normalizeContextReferences(references))
    );
  } catch {
    // Draft persistence must never block the composer.
  }
}

export function addContextReference(
  references: MessageContextReference[],
  reference: MessageContextReference
): MessageContextReference[] {
  const normalized = normalizeContextReferences([...references, reference]);
  return normalized.slice(0, MAX_CONTEXT_REFERENCES);
}

export function removeContextReference(
  references: MessageContextReference[],
  reference: MessageContextReference
): MessageContextReference[] {
  const key = contextReferenceKey(reference);
  return references.filter((candidate) => contextReferenceKey(candidate) !== key);
}

export function contextReferenceKey(reference: MessageContextReference): string {
  switch (reference.kind) {
    case "file": return `file:${reference.path}`;
    case "turn": return `turn:${reference.turnId}`;
    case "worker": return `worker:${reference.workerId}`;
    case "diff": return `diff:${reference.sourceId}`;
    case "architecture": return [
      "architecture",
      reference.scope,
      reference.nodeId,
      reference.memoryRevision ?? "live",
      reference.memoryState ?? "unversioned"
    ].join(":");
  }
}

export function contextReferenceLabel(
  reference: MessageContextReference,
  task: TaskSnapshot | null,
  t: Translator = defaultTranslator
): string {
  switch (reference.kind) {
    case "file": return reference.path;
    case "turn": return t("第 {turn} 轮", { turn: Number(reference.turnId) });
    case "worker": {
      const worker = task?.details.workers.find((candidate) => candidate.id === reference.workerId);
      return worker?.featureTitle || worker?.id || reference.workerId;
    }
    case "diff": {
      if (reference.sourceId === "workspace") return t("工作区 Diff");
      const workerId = reference.sourceId.startsWith("worker:")
        ? reference.sourceId.slice("worker:".length)
        : "";
      const worker = task?.details.workers.find((candidate) => candidate.id === workerId);
      return `Diff · ${worker?.featureTitle || worker?.id || reference.sourceId}`;
    }
    case "architecture": {
      return [
        architectureScopeLabel(reference.scope, t),
        reference.label,
        reference.memoryRevision ? `v${reference.memoryRevision}` : "",
        reference.memoryState === "historical" ? t("历史版本") : ""
      ].filter(Boolean).join(" · ");
    }
  }
}

export function chatContextStorageKey(workspace: string, taskId: string | null): string {
  return `parallel-codex:chat-context:${encodeURIComponent(workspace)}:${encodeURIComponent(taskId ?? "main")}`;
}

export function normalizeContextReferences(value: unknown): MessageContextReference[] {
  if (!Array.isArray(value)) return [];
  const references: MessageContextReference[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    const reference = normalizeReference(candidate);
    if (!reference) continue;
    const key = contextReferenceKey(reference);
    if (seen.has(key)) continue;
    seen.add(key);
    references.push(reference);
    if (references.length >= MAX_CONTEXT_REFERENCES) break;
  }
  return references;
}

function normalizeReference(value: unknown): MessageContextReference | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === "file" && validString(candidate.path, 1024)) {
    return { kind: "file", path: candidate.path.trim() };
  }
  if (candidate.kind === "turn" && typeof candidate.turnId === "string" && /^\d{4}$/.test(candidate.turnId)) {
    return { kind: "turn", turnId: candidate.turnId };
  }
  if (candidate.kind === "worker" && validString(candidate.workerId, 256)) {
    return { kind: "worker", workerId: candidate.workerId.trim() };
  }
  if (candidate.kind === "diff" && validString(candidate.sourceId, 320)) {
    return { kind: "diff", sourceId: candidate.sourceId.trim() };
  }
  if (
    candidate.kind === "architecture"
    && (candidate.scope === "system" || candidate.scope === "execution")
    && validString(candidate.nodeId, 512)
    && validString(candidate.label, 256)
    && optionalString(candidate.description, 4096)
    && optionalString(candidate.sourcePath, 1024, false)
  ) {
    const relationships = normalizeRelationships(candidate.relationships);
    if (relationships === null) return null;
    if (!optionalMemoryRevision(candidate.memoryRevision)) return null;
    if (!optionalMemoryState(candidate.memoryState)) return null;
    if (!optionalIsoDateTime(candidate.memoryCapturedAt)) return null;
    return {
      kind: "architecture",
      scope: candidate.scope,
      nodeId: candidate.nodeId.trim(),
      label: candidate.label.trim(),
      ...(typeof candidate.description === "string" && candidate.description.trim()
        ? { description: candidate.description.trim() }
        : {}),
      ...(typeof candidate.sourcePath === "string" && candidate.sourcePath.trim()
        ? { sourcePath: candidate.sourcePath.trim() }
        : {}),
      ...(relationships?.length ? { relationships } : {}),
      ...(typeof candidate.memoryRevision === "number"
        ? { memoryRevision: candidate.memoryRevision }
        : {}),
      ...(typeof candidate.memoryState === "string"
        ? { memoryState: candidate.memoryState as NonNullable<
          Extract<MessageContextReference, { kind: "architecture" }>["memoryState"]
        > }
        : {}),
      ...(typeof candidate.memoryCapturedAt === "string"
        ? { memoryCapturedAt: candidate.memoryCapturedAt }
        : {})
    };
  }
  return null;
}

function validString(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maximum;
}

function optionalString(value: unknown, maximum: number, allowEmpty = true): boolean {
  if (value === undefined) return true;
  if (typeof value !== "string" || value.trim().length > maximum) return false;
  return allowEmpty || value.trim().length > 0;
}

function normalizeRelationships(value: unknown): string[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 50) return null;
  const relationships: string[] = [];
  for (const relationship of value) {
    if (!validString(relationship, 1024)) return null;
    relationships.push(relationship.trim());
  }
  return relationships;
}

function optionalMemoryRevision(value: unknown): boolean {
  return value === undefined
    || (typeof value === "number"
      && Number.isInteger(value)
      && value >= 1
      && value <= 999_999);
}

function optionalMemoryState(value: unknown): boolean {
  return value === undefined
    || value === "current"
    || value === "workspace-changed"
    || value === "source-invalid"
    || value === "source-missing"
    || value === "historical";
}

function optionalIsoDateTime(value: unknown): boolean {
  if (value === undefined) return true;
  if (
    typeof value !== "string"
    || value.length > 64
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  ) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}
