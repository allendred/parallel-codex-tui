import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { AlertCircle, LoaderCircle, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  closeNativeTerminal,
  createNativeTerminal,
  loadNativeTerminalOutput,
  resizeNativeTerminal,
  writeNativeTerminal
} from "./api";
import { shouldSuppressNativeMouseMode } from "./terminal-input";
import type { NativeTerminalSession, WorkerDetail } from "./types";
import { useI18n, type Translator } from "./i18n";

export function NativeTerminalView({
  workspace,
  taskId,
  worker,
  onClose
}: {
  workspace: string;
  taskId: string;
  worker: WorkerDetail;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const translatorRef = useRef(t);
  translatorRef.current = t;
  const hostRef = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<NativeTerminalSession | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let active = true;
    let pollTimer: number | null = null;
    let resizeTimer: number | null = null;
    let cursor = 0;
    let remote: NativeTerminalSession | null = null;
    let inputQueue = Promise.resolve();
    const terminal = new Terminal({
      allowProposedApi: false,
      convertEol: true,
      cursorBlink: true,
      cursorStyle: "block",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 12,
      lineHeight: 1.2,
      scrollback: 10_000,
      theme: {
        background: "#101315",
        foreground: "#d5dbd8",
        cursor: "#6dd8ef",
        cursorAccent: "#101315",
        selectionBackground: "#315a64aa",
        black: "#111416",
        red: "#ff7d7d",
        green: "#72d597",
        yellow: "#edc46d",
        blue: "#83bfff",
        magenta: "#c99be8",
        cyan: "#5fd3ed",
        white: "#e8ece9",
        brightBlack: "#6f797d",
        brightRed: "#ff9a9a",
        brightGreen: "#91e3ad",
        brightYellow: "#f5d78f",
        brightBlue: "#a3d0ff",
        brightMagenta: "#ddb8f2",
        brightCyan: "#8de4f5",
        brightWhite: "#ffffff"
      }
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    const mouseModeHandlers = (["h", "l"] as const).map((final) => (
      terminal.parser.registerCsiHandler({ prefix: "?", final }, shouldSuppressNativeMouseMode)
    ));
    terminal.open(host);
    fit.fit();
    terminal.focus();
    terminal.write(`\x1b[90m${translatorRef.current("正在连接原生会话...")}\x1b[0m\r\n`);

    terminal.attachCustomKeyEventHandler((event) => {
      const copy = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c";
      if (copy && terminal.hasSelection()) {
        void window.parallelCodex.writeClipboard(terminal.getSelection()).catch((cause) => {
          if (active) setError(errorMessage(cause));
        });
        return false;
      }
      return true;
    });
    const dataDisposable = terminal.onData((data) => {
      if (!remote || remote.status !== "running") return;
      const id = remote.id;
      inputQueue = inputQueue
        .then(() => writeNativeTerminal(id, data))
        .catch((cause) => {
          if (active) setError(errorMessage(cause));
        });
    });

    const poll = async () => {
      if (!active || !remote) return;
      try {
        const output = await loadNativeTerminalOutput(remote.id, cursor);
        if (!active) return;
        if (output.reset) terminal.reset();
        if (output.text) terminal.write(output.text);
        cursor = output.nextCursor;
        remote = output.session;
        terminal.options.disableStdin = output.session.status !== "running";
        setSession(output.session);
        setError(output.session.error);
        if (!output.eof) pollTimer = window.setTimeout(poll, 55);
      } catch (cause) {
        if (!active) return;
        setError(errorMessage(cause));
        pollTimer = window.setTimeout(poll, 500);
      }
    };

    const resize = () => {
      if (!active) return;
      fit.fit();
      if (!remote || remote.status !== "running") return;
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (remote) {
          void resizeNativeTerminal(remote.id, terminal.cols, terminal.rows).catch((cause) => {
            if (active) setError(errorMessage(cause));
          });
        }
      }, 80);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    void createNativeTerminal({
      workspace,
      taskId,
      workerId: worker.id,
      cols: terminal.cols,
      rows: terminal.rows
    }).then((created) => {
      if (!active) {
        void closeNativeTerminal(created.id).catch(() => undefined);
        return;
      }
      remote = created;
      cursor = 0;
      terminal.reset();
      terminal.options.disableStdin = false;
      setSession(created);
      void poll();
    }).catch((cause) => {
      if (!active) return;
      terminal.reset();
      terminal.write(`\x1b[31m${errorMessage(cause)}\x1b[0m\r\n`);
      terminal.options.disableStdin = true;
      setError(errorMessage(cause));
    });

    return () => {
      active = false;
      observer.disconnect();
      dataDisposable.dispose();
      for (const handler of mouseModeHandlers) handler.dispose();
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      const sessionId = remote?.id;
      terminal.dispose();
      if (sessionId) void closeNativeTerminal(sessionId).catch(() => undefined);
    };
  }, [taskId, worker.id, workspace]);

  return (
    <section className="native-terminal-pane">
      <header className="native-terminal-header">
        <div>
          <SquareTerminal size={15} aria-hidden="true" />
          <span>
            <strong>{worker.featureTitle || worker.id}</strong>
            <small>{session ? `${session.engine} · ${compactSessionId(session.nativeSessionId)}` : `${worker.engine} · ${t("连接中")}`}</small>
          </span>
        </div>
        <div>
          {session ? <span className={`terminal-state ${terminalStateTone(session.status)}`}>{terminalStateLabel(session.status, t)}</span> : <LoaderCircle size={14} className="spin" />}
          <button className="icon-button" title={t("返回 Worker 日志")} aria-label={t("返回 Worker 日志")} onClick={onClose}>
            <X size={16} />
          </button>
        </div>
      </header>
      <div className="native-terminal-host" ref={hostRef} />
      <footer className={error ? "terminal-footer danger" : "terminal-footer"}>
        {error ? <><AlertCircle size={12} /><span>{error}</span></> : (
          <span>{session?.cwd ?? worker.nativeSession?.cwd ?? t("正在启动终端")}</span>
        )}
        {session?.exitCode !== null && session?.exitCode !== undefined
          ? <span>{t("退出码 {code}", { code: session.exitCode })}</span>
          : null}
      </footer>
    </section>
  );
}

function compactSessionId(value: string): string {
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-5)}` : value;
}

function terminalStateTone(status: NativeTerminalSession["status"]): string {
  if (status === "running") return "success";
  if (status === "failed") return "danger";
  if (status === "starting") return "active";
  return "muted";
}

function terminalStateLabel(status: NativeTerminalSession["status"], t: Translator): string {
  if (status === "running") return t("运行中");
  if (status === "failed") return t("失败");
  if (status === "starting") return t("启动中");
  return t("已退出");
}

function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
