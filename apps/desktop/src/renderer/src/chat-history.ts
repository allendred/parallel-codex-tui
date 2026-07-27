import type { ChatRecord, TaskSnapshot, WorkspaceSnapshot } from "./types.js";

export function messagesForView(
  snapshot: WorkspaceSnapshot,
  task: TaskSnapshot | null
): ChatRecord[] {
  if (!snapshot.activeTaskId) {
    const taskRoundIds = taskScopedRoundIds(snapshot);
    return snapshot.chat.filter((message) => {
      if (message.task_id) return false;
      if (message.round_id && taskRoundIds.has(message.round_id)) return false;
      return snapshot.activeMainConversationId
        ? message.conversation_id === snapshot.activeMainConversationId
        : !message.conversation_id;
    });
  }

  const roundIds = new Set(snapshot.chat
    .filter((message) => message.task_id === snapshot.activeTaskId && message.round_id)
    .map((message) => message.round_id!));
  for (const run of snapshot.runs) {
    if (run.task_id === snapshot.activeTaskId && run.chat_round_id) {
      roundIds.add(run.chat_round_id);
    }
  }
  const messages = snapshot.chat.filter((message) => (
    message.task_id === snapshot.activeTaskId
    || (!message.task_id && Boolean(message.round_id && roundIds.has(message.round_id)))
  ));
  if (!task) return messages;
  const availableRequests = requestCounts(messages);
  const recovered: ChatRecord[] = [];
  for (const turn of task.details.turns) {
    if (!turn.request) continue;
    const normalized = normalizedRequest(turn.request);
    const available = availableRequests.get(normalized) ?? 0;
    if (available > 0) {
      availableRequests.set(normalized, available - 1);
      continue;
    }
    recovered.push({
      time: turn.createdAt,
      from: "user",
      text: turn.request,
      task_id: snapshot.activeTaskId ?? undefined,
      round_id: `recovered:${snapshot.activeTaskId}:${turn.turnId}`,
      turn_id: turn.turnId,
      recovered: true,
      ...(turn.contextReferences?.length
        ? { context_references: turn.contextReferences }
        : {})
    });
  }
  return [...messages, ...recovered]
    .map((message, index) => ({ message, index }))
    .sort((left, right) => (
      left.message.time.localeCompare(right.message.time)
      || Number(right.message.from === "user") - Number(left.message.from === "user")
      || left.index - right.index
    ))
    .map(({ message }) => message);
}

function taskScopedRoundIds(snapshot: WorkspaceSnapshot): Set<string> {
  const ids = new Set(snapshot.chat
    .filter((message) => message.task_id && message.round_id)
    .map((message) => message.round_id!));
  for (const run of snapshot.runs) {
    if (run.task_id && run.chat_round_id) ids.add(run.chat_round_id);
  }
  return ids;
}

function requestCounts(messages: ChatRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const message of messages) {
    if (message.from !== "user") continue;
    const normalized = normalizedRequest(message.text);
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
  }
  return counts;
}

function normalizedRequest(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
