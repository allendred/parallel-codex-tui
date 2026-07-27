import type { AppConfig } from "../core/config.js";
import type { SessionManager, WorkerFiles } from "../core/session-manager.js";
import type { EngineName, NativeSession, WorkerRole } from "../domain/schemas.js";
import { workerProvider } from "../workers/provider.js";
import { getAdapter, type WorkerRegistry } from "../workers/registry.js";
import type { WorkerResult, WorkerRunSpec } from "../workers/types.js";

export class WorkerSessionRunner {
  constructor(
    private readonly config: AppConfig,
    private readonly sessions: SessionManager,
    private readonly workers: WorkerRegistry
  ) {}

  async run(
    engine: EngineName,
    spec: WorkerRunSpec,
    scope: NativeSession["scope"] = "task",
    resumeFrom?: WorkerFiles
  ): Promise<WorkerResult> {
    const adapter = getAdapter(this.workers, engine);
    const provider = workerProvider(this.config, engine).config;
    const workerFiles: WorkerFiles = {
      workerId: spec.workerId,
      dir: spec.filesDir,
      promptPath: spec.promptPath,
      outputLogPath: spec.outputLogPath,
      statusPath: spec.statusPath
    };
    const currentSession = await this.sessions.readNativeSession(workerFiles);
    const inheritedSession = !currentSession
      && resumeFrom
      && !(await this.sessions.hasRetiredNativeSession(workerFiles))
      ? await this.sessions.readNativeSession(resumeFrom)
      : null;
    const candidateSession = currentSession ?? inheritedSession;
    const storedSession = candidateSession
      && nativeSessionMatchesWorker(candidateSession, engine, spec.role, scope)
      ? candidateSession
      : null;
    const writableDirs = spec.writableDirs?.length ? uniquePaths(spec.writableDirs) : undefined;
    const existing: NativeSession | null = storedSession ? {
      ...storedSession,
      worker_id: spec.workerId,
      role: spec.role,
      engine,
      scope,
      cwd: spec.cwd,
      ...(writableDirs ? { writable_dirs: writableDirs } : {})
    } : null;

    if (existing) {
      await this.sessions.writeNativeSession(workerFiles, {
        ...existing,
        last_used_at: new Date().toISOString()
      });
    }

    return adapter.run({
      ...spec,
      modelConfig: spec.modelConfig ?? provider.model,
      nativeSession: existing,
      nativeSessionConfig: provider.nativeSession,
      onNativeSession: async (sessionId) => {
        const now = new Date().toISOString();
        const previous = await this.sessions.readNativeSession(workerFiles);
        const compatiblePrevious = previous
          && nativeSessionMatchesWorker(previous, engine, spec.role, scope)
          ? previous
          : null;
        const record: NativeSession = {
          engine,
          role: spec.role,
          worker_id: spec.workerId,
          session_id: sessionId,
          scope,
          cwd: spec.cwd,
          ...(writableDirs ? { writable_dirs: writableDirs } : {}),
          created_at: compatiblePrevious?.created_at ?? now,
          last_used_at: now,
          source: compatiblePrevious?.source ?? "output-detected"
        };
        await this.sessions.writeNativeSession(workerFiles, record);
      },
      onNativeSessionRetired: async (_sessionId, reason) => {
        await this.sessions.retireNativeSession(workerFiles, summarizeRetirementReason(reason));
      }
    });
  }
}

function nativeSessionMatchesWorker(
  session: NativeSession,
  engine: EngineName,
  role: WorkerRole,
  scope: NativeSession["scope"]
): boolean {
  return session.engine === engine && session.role === role && session.scope === scope;
}

function summarizeRetirementReason(reason: string): string {
  const lines = reason
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const contextLine = lines.find((line) => (
    /context window|ran out of room|clear earlier history|start a new thread/i.test(line)
  ));
  const summary = contextLine ?? lines.at(-1) ?? "Native session retired";
  return summary.length > 240 ? `${summary.slice(0, 237)}...` : summary;
}

function uniquePaths(paths: string[]): string[] {
  return [...new Set(paths)];
}
