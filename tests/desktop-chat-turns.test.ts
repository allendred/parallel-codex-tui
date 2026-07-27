import { describe, expect, it } from "vitest";
import { buildChatTurns } from "../apps/desktop/src/renderer/src/chat-turns.js";
import type { ChatRecord, RunView } from "../apps/desktop/src/renderer/src/types.js";

describe("desktop chat turns", () => {
  it("groups request and response by a durable round id", () => {
    const turns = buildChatTurns([
      message("user", "First question", "10:00:00", "round-one"),
      message("system", "First answer", "10:00:02", "round-one"),
      message("user", "Follow-up", "10:01:00", "round-two"),
      message("system", "Follow-up answer", "10:01:02", "round-two")
    ]);

    expect(turns).toHaveLength(2);
    expect(turns.map((turn) => [turn.request?.text, turn.responses[0]?.text])).toEqual([
      ["First question", "First answer"],
      ["Follow-up", "Follow-up answer"]
    ]);
    expect(turns.map((turn) => turn.status)).toEqual(["answered", "answered"]);
  });

  it("deduplicates an idempotently replayed message without dropping later rounds", () => {
    const repeated = message("system", "Stable answer", "10:00:02", "round-one");
    const turns = buildChatTurns([
      message("user", "Question", "10:00:00", "round-one"),
      repeated,
      { ...repeated, time: timestamp("10:00:03") },
      message("user", "Next", "10:01:00", "round-two")
    ]);

    expect(turns).toHaveLength(2);
    expect(turns[0]?.responses).toHaveLength(1);
    expect(turns[1]?.request?.text).toBe("Next");
  });

  it("keeps legacy sequential conversations readable", () => {
    const turns = buildChatTurns([
      message("user", "One", "10:00:00"),
      message("system", "Answer one", "10:00:01"),
      message("user", "Two", "10:01:00"),
      message("system", "Answer two", "10:01:01")
    ]);

    expect(turns.map((turn) => turn.request?.text)).toEqual(["One", "Two"]);
    expect(turns.map((turn) => turn.responses[0]?.text)).toEqual(["Answer one", "Answer two"]);
  });

  it("uses the matching Supervisor run as the round status", () => {
    const turns = buildChatTurns(
      [message("user", "Working", "10:00:00", "round-active")],
      [run("round-active", "running")]
    );

    expect(turns[0]?.status).toBe("running");
    expect(turns[0]?.run?.run_id).toBe("run-one");
  });

  it("marks legacy operational failures as failed instead of answered", () => {
    const turns = buildChatTurns([
      message("user", "Try it", "10:00:00"),
      message("system", "main-claude failed during process-first-output-timeout", "10:00:01")
    ]);

    expect(turns[0]?.status).toBe("failed");
  });

  it("recognizes legacy Chinese failure and cancellation summaries", () => {
    expect(buildChatTurns([
      message("user", "Try", "10:00:00"),
      message("system", "路由超时，任务失败", "10:00:01")
    ])[0]?.status).toBe("failed");
    expect(buildChatTurns([
      message("user", "Stop", "10:01:00"),
      message("system", "已取消请求", "10:01:01")
    ])[0]?.status).toBe("cancelled");
  });
});

function message(
  from: ChatRecord["from"],
  text: string,
  time: string,
  roundId?: string
): ChatRecord {
  return {
    time: timestamp(time),
    from,
    text,
    ...(roundId ? { round_id: roundId } : {})
  };
}

function run(roundId: string, status: RunView["status"]): RunView {
  return {
    run_id: "run-one",
    kind: "handle-request",
    status,
    control: "controlled",
    task_id: null,
    chat_round_id: roundId,
    created_at: timestamp("10:00:00"),
    updated_at: timestamp("10:00:01"),
    finished_at: null,
    process_active: true
  };
}

function timestamp(time: string): string {
  return `2026-07-01T${time}.000Z`;
}
