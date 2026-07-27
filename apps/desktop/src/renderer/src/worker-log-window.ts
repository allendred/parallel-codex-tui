export interface WorkerLogChunkRange {
  cursor: number;
  nextCursor: number;
  reset: boolean;
  text: string;
}

export interface WorkerLogSegment {
  start: number;
  end: number;
  text: string;
}

const COALESCE_SEGMENT_BYTES = 64 * 1024;

export function replaceWorkerLogSegments(
  chunk: WorkerLogChunkRange
): WorkerLogSegment[] {
  const segment = segmentFromChunk(chunk);
  return segment ? [segment] : [];
}

export function appendWorkerLogChunk(
  current: WorkerLogSegment[],
  chunk: WorkerLogChunkRange,
  maxVisibleBytes: number,
  preserveLoadedHistory = false
): WorkerLogSegment[] {
  if (chunk.reset) {
    return replaceWorkerLogSegments(chunk);
  }
  const segment = segmentFromChunk(chunk);
  if (!segment) {
    return current;
  }
  const previous = current.at(-1);
  if (!previous || previous.end !== segment.start) {
    return [segment];
  }

  const next = [...current];
  if (segment.end - previous.start <= COALESCE_SEGMENT_BYTES) {
    next[next.length - 1] = {
      start: previous.start,
      end: segment.end,
      text: previous.text + segment.text
    };
  } else {
    next.push(segment);
  }

  if (!preserveLoadedHistory) {
    return trimWorkerLogSegments(next, maxVisibleBytes);
  }
  return next;
}

export function prependWorkerLogChunk(
  current: WorkerLogSegment[],
  chunk: WorkerLogChunkRange
): WorkerLogSegment[] {
  const segment = segmentFromChunk(chunk);
  if (!segment) {
    return current;
  }
  const first = current[0];
  if (!first) {
    return [segment];
  }
  if (segment.end !== first.start) {
    return current;
  }
  return [segment, ...current];
}

export function workerLogText(segments: WorkerLogSegment[]): string {
  return segments.map((segment) => segment.text).join("");
}

export function workerLogStartCursor(segments: WorkerLogSegment[]): number {
  return segments[0]?.start ?? 0;
}

export function workerLogHasEarlier(segments: WorkerLogSegment[]): boolean {
  return workerLogStartCursor(segments) > 0;
}

export function trimWorkerLogSegments(
  segments: WorkerLogSegment[],
  maxVisibleBytes: number
): WorkerLogSegment[] {
  const next = [...segments];
  const boundedMax = Math.max(1, Math.trunc(maxVisibleBytes));
  while (
    next.length > 1
    && next[next.length - 1]!.end - next[0]!.start > boundedMax
  ) {
    next.shift();
  }
  return next;
}

function segmentFromChunk(chunk: WorkerLogChunkRange): WorkerLogSegment | null {
  if (!chunk.text || chunk.nextCursor <= chunk.cursor) {
    return null;
  }
  return {
    start: chunk.cursor,
    end: chunk.nextCursor,
    text: chunk.text
  };
}
