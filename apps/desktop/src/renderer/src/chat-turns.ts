import type { ChatRecord, RunView } from "./types.js";

export type ChatTurnStatus = RunView["status"] | "answered" | "unanswered";

export interface ChatTurn {
  id: string;
  request: ChatRecord | null;
  responses: ChatRecord[];
  startedAt: string;
  status: ChatTurnStatus;
  run: RunView | null;
}

interface MutableChatTurn {
  id: string;
  request: ChatRecord | null;
  responses: ChatRecord[];
  startedAt: string;
  firstIndex: number;
}

export function buildChatTurns(messages: ChatRecord[], runs: RunView[] = []): ChatTurn[] {
  const turns: MutableChatTurn[] = [];
  const byRoundId = new Map<string, MutableChatTurn>();
  let currentLegacy: MutableChatTurn | null = null;

  messages.forEach((message, index) => {
    let turn: MutableChatTurn;
    if (message.round_id) {
      turn = byRoundId.get(message.round_id) ?? createTurn(message.round_id, message, index);
      if (!byRoundId.has(message.round_id)) {
        byRoundId.set(message.round_id, turn);
        turns.push(turn);
      }
    } else if (message.from === "user") {
      turn = createTurn(`legacy:${message.time}:${index}`, message, index);
      turns.push(turn);
      currentLegacy = turn;
    } else {
      turn = currentLegacy ?? turns.at(-1) ?? createTurn(`system:${message.time}:${index}`, message, index);
      if (!turns.includes(turn)) turns.push(turn);
    }

    turn.startedAt = earlierTimestamp(turn.startedAt, message.time);
    if (message.from === "user") {
      if (!turn.request) {
        turn.request = message;
        currentLegacy = turn;
      } else if (!sameMessage(turn.request, message)) {
        const overflow = createTurn(`${turn.id}:user:${index}`, message, index);
        overflow.request = message;
        turns.push(overflow);
        if (!message.round_id) currentLegacy = overflow;
      }
      return;
    }
    if (!turn.responses.some((response) => sameMessage(response, message))) {
      turn.responses.push(message);
    }
  });

  const runByRound = newestRunByRound(runs);
  return turns
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt) || left.firstIndex - right.firstIndex)
    .map((turn) => {
      const roundId = turn.request?.round_id ?? turn.responses.find((response) => response.round_id)?.round_id;
      const run = roundId ? runByRound.get(roundId) ?? null : null;
      return {
        id: turn.id,
        request: turn.request,
        responses: turn.responses,
        startedAt: turn.startedAt,
        status: run?.status ?? inferredStatus(turn.responses),
        run
      };
    });
}

function createTurn(id: string, message: ChatRecord, firstIndex: number): MutableChatTurn {
  return {
    id,
    request: null,
    responses: [],
    startedAt: message.time,
    firstIndex
  };
}

function newestRunByRound(runs: RunView[]): Map<string, RunView> {
  const byRound = new Map<string, RunView>();
  for (const run of runs) {
    if (!run.chat_round_id) continue;
    const current = byRound.get(run.chat_round_id);
    if (!current || current.created_at.localeCompare(run.created_at) < 0) {
      byRound.set(run.chat_round_id, run);
    }
  }
  return byRound;
}

function inferredStatus(responses: ChatRecord[]): ChatTurnStatus {
  const finalText = responses.at(-1)?.text.trim().toLowerCase() ?? "";
  if (!finalText) return "unanswered";
  if (
    finalText.startsWith("cancelled ")
    || finalText.startsWith("canceled ")
    || /^(已)?取消/.test(finalText)
  ) return "cancelled";
  if (
    /(^|\s)(failed|error)(\s|:|$)/.test(finalText)
    || /\b(time(?:d)? out|timeout|exited unexpectedly|not integrated)\b/.test(finalText)
    || /(失败|超时|异常退出|未集成|错误)/.test(finalText)
  ) return "failed";
  return "answered";
}

function sameMessage(left: ChatRecord, right: ChatRecord): boolean {
  return left.from === right.from
    && left.text === right.text
    && left.task_id === right.task_id
    && left.conversation_id === right.conversation_id;
}

function earlierTimestamp(left: string, right: string): string {
  return right.localeCompare(left) < 0 ? right : left;
}
