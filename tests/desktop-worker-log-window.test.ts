import { describe, expect, it } from "vitest";
import {
  appendWorkerLogChunk,
  prependWorkerLogChunk,
  replaceWorkerLogSegments,
  trimWorkerLogSegments,
  workerLogHasEarlier,
  workerLogStartCursor,
  workerLogText
} from "../apps/desktop/src/renderer/src/worker-log-window.js";

describe("desktop Worker log window", () => {
  it("starts from a tail range without pretending earlier output was loaded", () => {
    const segments = replaceWorkerLogSegments({
      cursor: 700,
      nextCursor: 1_000,
      reset: false,
      text: "latest"
    });

    expect(workerLogText(segments)).toBe("latest");
    expect(workerLogStartCursor(segments)).toBe(700);
    expect(workerLogHasEarlier(segments)).toBe(true);
  });

  it("bounds automatically appended output by dropping complete old segments", () => {
    const first = replaceWorkerLogSegments(chunk(0, 256 * 1024, "first"));
    const next = appendWorkerLogChunk(
      first,
      chunk(256 * 1024, 512 * 1024, "second"),
      300 * 1024
    );

    expect(workerLogText(next)).toBe("second");
    expect(workerLogStartCursor(next)).toBe(256 * 1024);
    expect(workerLogHasEarlier(next)).toBe(true);
  });

  it("keeps explicitly loaded history until follow mode trims it again", () => {
    const first = replaceWorkerLogSegments(chunk(0, 256 * 1024, "first"));
    const expanded = appendWorkerLogChunk(
      first,
      chunk(256 * 1024, 512 * 1024, "second"),
      300 * 1024,
      true
    );

    expect(workerLogText(expanded)).toBe("firstsecond");
    expect(workerLogText(trimWorkerLogSegments(expanded, 300 * 1024))).toBe("second");
  });

  it("prepends only a page that is contiguous with the visible window", () => {
    const tail = replaceWorkerLogSegments(chunk(500, 800, "tail"));
    const expanded = prependWorkerLogChunk(tail, chunk(200, 500, "earlier"));
    const stale = prependWorkerLogChunk(expanded, chunk(0, 100, "stale"));

    expect(workerLogText(expanded)).toBe("earliertail");
    expect(workerLogStartCursor(expanded)).toBe(200);
    expect(stale).toBe(expanded);
  });

  it("replaces the visible window after log truncation or a cursor gap", () => {
    const current = replaceWorkerLogSegments(chunk(100, 200, "old"));

    expect(workerLogText(appendWorkerLogChunk(
      current,
      { ...chunk(0, 50, "reset"), reset: true },
      1_000
    ))).toBe("reset");
    expect(workerLogText(appendWorkerLogChunk(
      current,
      chunk(300, 350, "gap"),
      1_000
    ))).toBe("gap");
  });
});

function chunk(cursor: number, nextCursor: number, text: string) {
  return { cursor, nextCursor, reset: false, text };
}
