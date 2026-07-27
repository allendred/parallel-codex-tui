import { execFile, spawn, type ChildProcess } from "node:child_process";
import {
  CODEX_DEVICE_AUTH_URL,
  type CodexAuthSnapshot
} from "../shared/codex-auth.js";

const STATUS_TIMEOUT_MS = 5000;
const INSTRUCTIONS_TIMEOUT_MS = 15_000;
const MAX_AUTH_OUTPUT_CHARS = 64 * 1024;

export interface CodexAuthManagerOptions {
  command?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  statusTimeoutMs?: number;
  instructionsTimeoutMs?: number;
}

export interface ParsedCodexDeviceAuth {
  verificationUrl: typeof CODEX_DEVICE_AUTH_URL;
  userCode: string;
  expiresInMinutes: number;
}

export class CodexAuthManager {
  private readonly command: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly statusTimeoutMs: number;
  private readonly instructionsTimeoutMs: number;
  private child: ChildProcess | null = null;
  private starting: Promise<CodexAuthSnapshot> | null = null;
  private cancelled = false;
  private snapshot: CodexAuthSnapshot = authSnapshot("signed-out");

  constructor(options: CodexAuthManagerOptions = {}) {
    this.command = options.command ?? "codex";
    this.env = { ...process.env, ...options.env };
    this.now = options.now ?? (() => new Date());
    this.statusTimeoutMs = options.statusTimeoutMs ?? STATUS_TIMEOUT_MS;
    this.instructionsTimeoutMs = options.instructionsTimeoutMs ?? INSTRUCTIONS_TIMEOUT_MS;
  }

  async status(): Promise<CodexAuthSnapshot> {
    if (this.child) {
      return { ...this.snapshot };
    }
    const result = await runStatusCommand(
      this.command,
      this.env,
      this.statusTimeoutMs
    );
    const output = stripTerminalControl(`${result.stdout}\n${result.stderr}`).trim();
    if (result.exitCode === 0) {
      const method = output.match(/logged in using\s+([^\r\n]+)/i)?.[1]?.trim() ?? null;
      this.snapshot = {
        ...authSnapshot("signed-in"),
        method,
        message: method ? `Logged in using ${method}` : "Codex is signed in"
      };
    } else if (/\bnot logged in\b/i.test(output)) {
      this.snapshot = {
        ...authSnapshot("signed-out"),
        message: "Not logged in"
      };
    } else {
      this.snapshot = {
        ...authSnapshot("unavailable"),
        message: conciseAuthMessage(output, "Codex is unavailable")
      };
    }
    return { ...this.snapshot };
  }

  async start(): Promise<CodexAuthSnapshot> {
    if (this.child) {
      return { ...this.snapshot };
    }
    if (this.starting) {
      return this.starting;
    }
    this.starting = this.startLogin().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  cancel(): CodexAuthSnapshot {
    this.cancelled = true;
    this.child?.kill("SIGTERM");
    this.snapshot = {
      ...authSnapshot("signed-out"),
      message: "Sign-in cancelled"
    };
    return { ...this.snapshot };
  }

  private async startLogin(): Promise<CodexAuthSnapshot> {
    const current = await this.status();
    if (current.state === "signed-in" || current.state === "unavailable") {
      return current;
    }

    this.cancelled = false;
    this.snapshot = {
      ...authSnapshot("starting"),
      message: "Starting secure Codex sign-in"
    };

    return new Promise<CodexAuthSnapshot>((resolveStart) => {
      let output = "";
      let initialResolved = false;
      const resolveInitial = () => {
        if (initialResolved) return;
        initialResolved = true;
        resolveStart({ ...this.snapshot });
      };
      const child = spawn(this.command, ["login", "--device-auth"], {
        env: this.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      this.child = child;

      const instructionsTimer = setTimeout(() => {
        if (this.snapshot.state !== "starting") return;
        this.snapshot = {
          ...authSnapshot("failed"),
          message: "Codex did not provide a sign-in code in time"
        };
        child.kill("SIGTERM");
        resolveInitial();
      }, this.instructionsTimeoutMs);
      instructionsTimer.unref();

      const consume = (chunk: Buffer) => {
        output = `${output}${chunk.toString("utf8")}`.slice(-MAX_AUTH_OUTPUT_CHARS);
        const parsed = parseCodexDeviceAuthOutput(output);
        if (!parsed || this.snapshot.state === "waiting") return;
        clearTimeout(instructionsTimer);
        this.snapshot = {
          state: "waiting",
          method: null,
          verificationUrl: parsed.verificationUrl,
          userCode: parsed.userCode,
          expiresAt: new Date(
            this.now().getTime() + parsed.expiresInMinutes * 60_000
          ).toISOString(),
          message: "Finish signing in in your browser"
        };
        resolveInitial();
      };
      child.stdout?.on("data", consume);
      child.stderr?.on("data", consume);

      child.once("error", (error) => {
        clearTimeout(instructionsTimer);
        this.child = null;
        this.snapshot = {
          ...authSnapshot("unavailable"),
          message: conciseAuthMessage(error.message, "Codex is unavailable")
        };
        resolveInitial();
      });
      child.once("exit", (code, signal) => {
        clearTimeout(instructionsTimer);
        if (this.child === child) {
          this.child = null;
        }
        if (this.cancelled) {
          this.snapshot = {
            ...authSnapshot("signed-out"),
            message: "Sign-in cancelled"
          };
        } else if (code === 0) {
          this.snapshot = {
            ...authSnapshot("signed-in"),
            method: "ChatGPT",
            message: "Logged in using ChatGPT"
          };
        } else if (this.snapshot.state !== "failed" && this.snapshot.state !== "unavailable") {
          const reason = conciseAuthMessage(
            stripTerminalControl(output),
            signal ? `Codex sign-in stopped (${signal})` : `Codex sign-in failed (${code ?? "unknown"})`
          );
          this.snapshot = {
            ...authSnapshot("failed"),
            message: reason
          };
        }
        resolveInitial();
      });
    });
  }
}

export function parseCodexDeviceAuthOutput(output: string): ParsedCodexDeviceAuth | null {
  const plain = stripTerminalControl(output);
  if (!plain.includes(CODEX_DEVICE_AUTH_URL)) {
    return null;
  }
  const userCode = plain.match(/\b[A-Z0-9]{4,8}-[A-Z0-9]{4,8}\b/)?.[0];
  if (!userCode) {
    return null;
  }
  const minutes = Number.parseInt(
    plain.match(/expires in\s+(\d+)\s+minutes?/i)?.[1] ?? "15",
    10
  );
  return {
    verificationUrl: CODEX_DEVICE_AUTH_URL,
    userCode,
    expiresInMinutes: Number.isFinite(minutes) && minutes > 0 ? minutes : 15
  };
}

export function stripTerminalControl(value: string): string {
  return value
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "");
}

function authSnapshot(state: CodexAuthSnapshot["state"]): CodexAuthSnapshot {
  return {
    state,
    method: null,
    verificationUrl: null,
    userCode: null,
    expiresAt: null,
    message: null
  };
}

function conciseAuthMessage(value: string, fallback: string): string {
  return stripTerminalControl(value)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1)
    ?.slice(0, 240) || fallback;
}

function runStatusCommand(
  command: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolveResult) => {
    execFile(command, ["login", "status"], {
      env,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      windowsHide: true
    }, (error, stdout, stderr) => {
      resolveResult({
        exitCode: error ? 1 : 0,
        stdout,
        stderr
      });
    });
  });
}
