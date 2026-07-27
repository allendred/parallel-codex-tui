export interface WorkerLogSearchMatch {
  start: number;
  end: number;
}

export interface WorkerLogSearchResult {
  matches: WorkerLogSearchMatch[];
  truncated: boolean;
}

export function findWorkerLogSearchMatches(
  text: string,
  query: string,
  maxMatches = 500
): WorkerLogSearchResult {
  const needle = query.trim();
  if (!needle || maxMatches <= 0) {
    return { matches: [], truncated: false };
  }

  const pattern = new RegExp(escapeRegExp(needle), "giu");
  const matches: WorkerLogSearchMatch[] = [];
  let match = pattern.exec(text);
  while (match) {
    if (matches.length >= maxMatches) {
      return { matches, truncated: true };
    }
    matches.push({ start: match.index, end: match.index + match[0].length });
    match = pattern.exec(text);
  }

  return { matches, truncated: false };
}

export function adjacentWorkerLogSearchIndex(
  current: number,
  count: number,
  direction: -1 | 1
): number {
  if (count <= 0) return 0;
  return (current + direction + count) % count;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
