export interface UnifiedDiffRow {
  kind: "context" | "add" | "remove" | "meta";
  oldLine: number | null;
  newLine: number | null;
  marker: string;
  text: string;
}

export interface UnifiedDiffHunk {
  header: string;
  rows: UnifiedDiffRow[];
}

export interface UnifiedDiffFile {
  id: string;
  oldPath: string;
  newPath: string;
  metadata: string[];
  hunks: UnifiedDiffHunk[];
  additions: number;
  deletions: number;
}

export function parseUnifiedDiff(text: string): UnifiedDiffFile[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const files: UnifiedDiffFile[] = [];
  let file: UnifiedDiffFile | null = null;
  let hunk: UnifiedDiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const ensureFile = () => {
    if (!file) {
      file = {
        id: `patch:${files.length}`,
        oldPath: "patch",
        newPath: "patch",
        metadata: [],
        hunks: [],
        additions: 0,
        deletions: 0
      };
      files.push(file);
    }
    return file;
  };

  for (const line of lines) {
    const header = parseGitDiffHeader(line);
    if (header) {
      file = {
        id: `${files.length}:${header.newPath}`,
        oldPath: header.oldPath,
        newPath: header.newPath,
        metadata: [],
        hunks: [],
        additions: 0,
        deletions: 0
      };
      files.push(file);
      hunk = null;
      continue;
    }

    const current = ensureFile();
    if (line.startsWith("--- ")) {
      current.oldPath = decodeGitPath(
        line.slice(4).split("\t", 1)[0] ?? current.oldPath
      );
      continue;
    }
    if (line.startsWith("+++ ")) {
      current.newPath = decodeGitPath(
        line.slice(4).split("\t", 1)[0] ?? current.newPath
      );
      continue;
    }

    const hunkHeader = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunkHeader) {
      oldLine = Number(hunkHeader[1]);
      newLine = Number(hunkHeader[2]);
      hunk = { header: line, rows: [] };
      current.hunks.push(hunk);
      continue;
    }

    if (!hunk) {
      if (line && !line.startsWith("index ")) current.metadata.push(line);
      continue;
    }
    if (line.startsWith("+")) {
      hunk.rows.push({ kind: "add", oldLine: null, newLine, marker: "+", text: line.slice(1) });
      newLine += 1;
      current.additions += 1;
    } else if (line.startsWith("-")) {
      hunk.rows.push({ kind: "remove", oldLine, newLine: null, marker: "-", text: line.slice(1) });
      oldLine += 1;
      current.deletions += 1;
    } else if (line.startsWith(" ")) {
      hunk.rows.push({ kind: "context", oldLine, newLine, marker: "", text: line.slice(1) });
      oldLine += 1;
      newLine += 1;
    } else if (line.startsWith("\\")) {
      hunk.rows.push({ kind: "meta", oldLine: null, newLine: null, marker: "", text: line });
    } else if (line) {
      hunk.rows.push({ kind: "meta", oldLine: null, newLine: null, marker: "", text: line });
    }
  }

  return files.filter((candidate) => candidate.hunks.length > 0 || candidate.metadata.length > 0);
}

export function unifiedDiffFilePath(file: UnifiedDiffFile): string {
  const path = file.newPath !== "/dev/null" ? file.newPath : file.oldPath;
  return normalizeDiffPath(path);
}

export function normalizeDiffPath(path: string): string {
  return decodeGitPath(path)
    .replace(/\\/g, "/")
    .replace(/^[ab]\//, "")
    .replace(/^\.\/+/, "")
    .replace(/\/+/g, "/");
}

function parseGitDiffHeader(line: string): {
  oldPath: string;
  newPath: string;
} | null {
  const plain = line.match(/^diff --git a\/(.+) b\/(.+)$/);
  if (plain) {
    return {
      oldPath: plain[1] ?? "",
      newPath: plain[2] ?? ""
    };
  }
  const quoted = line.match(
    /^diff --git ("(?:\\.|[^"\\])*") ("(?:\\.|[^"\\])*")$/
  );
  if (!quoted) return null;
  return {
    oldPath: normalizeDiffPath(decodeGitPath(quoted[1] ?? "")),
    newPath: normalizeDiffPath(decodeGitPath(quoted[2] ?? ""))
  };
}

function decodeGitPath(path: string): string {
  if (path.length < 2 || path[0] !== "\"" || path.at(-1) !== "\"") return path;
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  const escaped = path.slice(1, -1);
  for (let index = 0; index < escaped.length; index += 1) {
    const character = escaped[index]!;
    if (character !== "\\") {
      const codePoint = escaped.codePointAt(index)!;
      const literal = String.fromCodePoint(codePoint);
      bytes.push(...encoder.encode(literal));
      if (literal.length === 2) index += 1;
      continue;
    }
    const next = escaped[index + 1];
    if (next === undefined) {
      bytes.push("\\".charCodeAt(0));
      continue;
    }
    const octal = escaped.slice(index + 1).match(/^[0-7]{1,3}/)?.[0];
    if (octal) {
      bytes.push(Number.parseInt(octal, 8));
      index += octal.length;
      continue;
    }
    const decoded = {
      a: "\u0007",
      b: "\b",
      f: "\f",
      n: "\n",
      r: "\r",
      t: "\t",
      v: "\u000b"
    }[next] ?? next;
    bytes.push(...encoder.encode(decoded));
    index += 1;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
