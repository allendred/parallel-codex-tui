import { AlertCircle, FileCode2, GitCompareArrows, LoaderCircle, Paperclip, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { loadTaskDiff } from "./api";
import { diffEmptyPresentation, diffSourceOptionLabel } from "./diff-source-presentation";
import type { DiffSource, MessageContextReference, TaskSnapshot, WorkerDetail } from "./types";
import { useI18n } from "./i18n";

interface DiffRow {
  kind: "context" | "add" | "remove" | "meta";
  oldLine: number | null;
  newLine: number | null;
  marker: string;
  text: string;
}

interface DiffHunk {
  header: string;
  rows: DiffRow[];
}

interface DiffFile {
  id: string;
  oldPath: string;
  newPath: string;
  metadata: string[];
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
}

export function DiffViewer({
  workspace,
  task,
  selectedWorker,
  onReference
}: {
  workspace: string;
  task: TaskSnapshot;
  selectedWorker: WorkerDetail | null;
  onReference: (reference: MessageContextReference) => void;
}) {
  const { t } = useI18n();
  const [sources, setSources] = useState<DiffSource[]>([]);
  const [sourceId, setSourceId] = useState("workspace");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const taskId = task.details.task.id;

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await loadTaskDiff(workspace, taskId);
      setSources(result.sources);
      setSourceId((current) => {
        const workerSource = selectedWorker
          ? result.sources.find((source) => source.workerId === selectedWorker.id)
          : null;
        if (workerSource) return workerSource.id;
        return result.sources.some((source) => source.id === current) ? current : "workspace";
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, [taskId, workspace]);

  useEffect(() => {
    if (!selectedWorker) return;
    const match = sources.find((source) => source.workerId === selectedWorker.id);
    if (match) setSourceId(match.id);
  }, [selectedWorker?.id, sources]);

  const source = sources.find((candidate) => candidate.id === sourceId) ?? sources[0] ?? null;
  const files = useMemo(() => parseUnifiedDiff(source?.text ?? ""), [source?.text]);
  const additions = files.reduce((total, file) => total + file.additions, 0);
  const deletions = files.reduce((total, file) => total + file.deletions, 0);
  const emptyPresentation = diffEmptyPresentation(source, t);

  return (
    <section className="diff-view">
      <div className="diff-toolbar">
        <div className="diff-source-control">
          <GitCompareArrows size={16} aria-hidden="true" />
          <select
            aria-label={t("Diff 来源")}
            value={source?.id ?? ""}
            onChange={(event) => setSourceId(event.target.value)}
            disabled={sources.length === 0}
          >
            {sources.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {diffSourceOptionLabel(candidate, t)}
              </option>
            ))}
          </select>
          {source?.truncated ? <span className="diff-truncated">{t("仅显示前 2 MiB")}</span> : null}
          {source ? (
            <button
              className="icon-button"
              title={t("将 Diff 附加到对话")}
              aria-label={t("将 Diff 附加到对话")}
              onClick={() => onReference({ kind: "diff", sourceId: source.id })}
            >
              <Paperclip size={15} />
            </button>
          ) : null}
        </div>
        <div className="diff-summary">
          {files.length > 0 ? (
            <>
              <span>{t("{count} 个文件", { count: files.length })}</span>
              <span className="diff-addition">+{additions}</span>
              <span className="diff-deletion">-{deletions}</span>
            </>
          ) : null}
          <button className="icon-button" title={t("刷新 Diff")} aria-label={t("刷新 Diff")} onClick={() => void refresh()}>
            {loading ? <LoaderCircle size={16} className="spin" /> : <RefreshCw size={16} />}
          </button>
        </div>
      </div>
      {error ? (
        <div className="diff-empty danger">
          <AlertCircle size={24} />
          <strong>{t("无法加载变更")}</strong>
          <span>{error}</span>
          <button className="command-button" onClick={() => void refresh()}>
            <RefreshCw size={14} /> {t("重试")}
          </button>
        </div>
      ) : loading && sources.length === 0 ? (
        <div className="diff-empty">
          <LoaderCircle size={24} className="spin" />
          <strong>{t("正在加载变更")}</strong>
        </div>
      ) : files.length === 0 ? (
        <div className="diff-empty">
          <FileCode2 size={24} />
          <strong>{emptyPresentation.title}</strong>
          <span>{emptyPresentation.detail}</span>
        </div>
      ) : (
        <div className="diff-scroll">
          {files.map((file) => <DiffFileView key={file.id} file={file} onReference={onReference} />)}
        </div>
      )}
    </section>
  );
}

function DiffFileView({
  file,
  onReference
}: {
  file: DiffFile;
  onReference: (reference: MessageContextReference) => void;
}) {
  const { t } = useI18n();
  const path = displayPath(file.newPath !== "/dev/null" ? file.newPath : file.oldPath);
  return (
    <section className="diff-file">
      <header className="diff-file-header">
        <FileCode2 size={15} aria-hidden="true" />
        <strong title={path}>{path}</strong>
        <span className="diff-addition">+{file.additions}</span>
        <span className="diff-deletion">-{file.deletions}</span>
        <button
          className="icon-button diff-file-context"
          title={t("将文件附加到对话")}
          aria-label={t("将 {path} 附加到对话", { path })}
          onClick={() => onReference({ kind: "file", path })}
        >
          <Paperclip size={13} />
        </button>
      </header>
      {file.metadata.length > 0 ? (
        <div className="diff-file-metadata">
          {file.metadata.map((line, index) => <div key={`${index}:${line}`}>{line}</div>)}
        </div>
      ) : null}
      {file.hunks.map((hunk, hunkIndex) => (
        <div className="diff-hunk" key={`${hunk.header}:${hunkIndex}`}>
          <div className="diff-hunk-header">{hunk.header}</div>
          {hunk.rows.map((row, rowIndex) => (
            <div className={`diff-row ${row.kind}`} key={`${hunkIndex}:${rowIndex}`}>
              <span className="diff-line-number">{row.oldLine ?? ""}</span>
              <span className="diff-line-number">{row.newLine ?? ""}</span>
              <span className="diff-marker">{row.marker}</span>
              <span className="diff-code">{row.text || " "}</span>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

export function parseUnifiedDiff(text: string): DiffFile[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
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
    const header = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (header) {
      file = {
        id: `${files.length}:${header[2]}`,
        oldPath: header[1] ?? "",
        newPath: header[2] ?? "",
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
      current.oldPath = line.slice(4).split("\t", 1)[0] ?? current.oldPath;
      continue;
    }
    if (line.startsWith("+++ ")) {
      current.newPath = line.slice(4).split("\t", 1)[0] ?? current.newPath;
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

function displayPath(path: string): string {
  return path.replace(/^[ab]\//, "");
}
