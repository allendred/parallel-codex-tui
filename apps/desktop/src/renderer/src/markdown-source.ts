const ANSI_OSC = /\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g;
const ANSI_CSI = /\u001B\[[0-?]*[ -/]*[@-~]/g;

export function normalizeMarkdownSource(source: string): string {
  return source
    .replace(ANSI_OSC, "")
    .replace(ANSI_CSI, "")
    .replace(/\r\n?/g, "\n")
    .replace(/^-{6,}[ \t]*$/gm, "\n---\n");
}

export function renderedWorkerMarkdownSource(source: string): string {
  const normalized = normalizeMarkdownSource(source);
  const usageMarker = /^tokens used[ \t]*\n[\d,]+[ \t]*\n/gm;
  let finalAnswerStart = -1;
  for (const match of normalized.matchAll(usageMarker)) {
    finalAnswerStart = (match.index ?? 0) + match[0].length;
  }
  if (finalAnswerStart >= 0) {
    const finalAnswer = normalized.slice(finalAnswerStart).trim();
    if (finalAnswer) {
      return finalAnswer;
    }
  }
  return normalized.replace(/^\$ [^\n]*(?:\n|$)/, "").trimStart();
}
