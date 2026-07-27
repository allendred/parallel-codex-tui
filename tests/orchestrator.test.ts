import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/core/config.js";
import { appendJsonLine, appendText, pathExists, readJson, readTextIfExists, writeJson, writeText } from "../src/core/file-store.js";
import { SessionIndex } from "../src/core/session-index.js";
import { SessionManager, type TaskSession } from "../src/core/session-manager.js";
import { claimTaskRunLease, taskRunOwnerPath } from "../src/core/process-ownership.js";
import { NativeSessionSchema, RouteDecisionSchema, TaskMetaSchema, WorkerStatusSchema, type EngineName, type RouteDecision, type TaskState } from "../src/domain/schemas.js";
import { Orchestrator, type FeatureRunProgress } from "../src/orchestrator/orchestrator.js";
import { MockWorkerAdapter } from "../src/workers/mock-adapter.js";
import { ProcessWorkerAdapter } from "../src/workers/process-adapter.js";
import { parseTaskResultSummary } from "../src/tui/task-result.js";
import type { WorkerAdapter, WorkerResult, WorkerRunSpec } from "../src/workers/types.js";

function mockConfig(root: string) {
  const config = defaultConfig(root);
  config.pairing.judge = "mock";
  config.pairing.actor = "mock";
  config.pairing.critic = "mock";
  config.pairing.main = "mock";
  config.router.defaultMode = "complex";
  config.router.codex.maxAttempts = 1;
  config.router.codex.retryDelayMs = 0;
  config.workers.mock.command = "mock";
  return config;
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolvePromise: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: resolvePromise
  };
}

async function featureStates(taskDir: string, count: number): Promise<string[]> {
  const states: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    const status = JSON.parse(await readTextIfExists(join(
      taskDir,
      "features",
      `0001-module-${index}`,
      "status.json"
    ))) as { state?: unknown };
    states.push(typeof status.state === "string" ? status.state : "missing");
  }
  return states;
}

describe("Orchestrator", () => {
  it("does not create Judge Actor Critic sessions for simple requests", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-simple-"));
    const config = mockConfig(root);
    config.router.defaultMode = "simple";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]));

    const result = await orchestrator.handleRequest({
      request: "解释一下 actor critic",
      cwd: root
    });

    expect(result.mode).toBe("simple");
    expect(result.taskId).toBeNull();
    expect(result.summary).toBe("Mock simple response for: 解释一下 actor critic");
    expect(result.workers.map((worker) => worker.id)).toEqual(["main-mock"]);
    expect(await pathExists(join(root, ".parallel-codex", "sessions"))).toBe(true);
    expect(await pathExists(join(root, ".parallel-codex", "sessions", "main"))).toBe(true);
    expect(await pathExists(join(root, ".parallel-codex", "sessions", "main", "judge-mock"))).toBe(false);
  });

  it("does not expose router debug text when a simple main worker returns no visible output", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-simple-empty-"));
    const config = mockConfig(root);
    config.router.defaultMode = "simple";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new EmptyMainWorkerAdapter()]]));

    const result = await orchestrator.handleRequest({
      request: "你好",
      cwd: root
    });

    expect(result.mode).toBe("simple");
    expect(result.summary).toContain("简单对话通道没有收到可显示回复");
    expect(result.summary).not.toContain("main worker");
    expect(result.summary).not.toContain("Simple route selected");
    expect(result.summary).not.toContain("Forced simple mode");
  });

  it("passes configured main role instructions into simple chat prompts", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-main-role-"));
    const config = mockConfig(root);
    config.router.defaultMode = "simple";
    config.roles.main = {
      title: "Guide",
      instructions: ["Answer in concise Chinese.", "Keep prior context."]
    };
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir
    });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    const result = await orchestrator.handleRequest({
      request: "解释 actor critic",
      cwd: root
    });

    expect(adapter.runs[0]?.prompt).toContain("# Role: Guide");
    expect(adapter.runs[0]?.prompt).toContain("- Answer in concise Chinese.");
    expect(adapter.runs[0]?.prompt).toContain("- Keep prior context.");
    expect(adapter.runs[0]?.prompt).toContain("User request:\n解释 actor critic");
    expect(result.summary).toBe("Mock simple response for: 解释 actor critic");
  });

  it("restores scoped file-backed chat context without duplicating the current request", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-main-file-memory-"));
    const config = mockConfig(root);
    config.router.defaultMode = "simple";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir
    });
    await manager.appendChatMessage({ from: "user", text: "我叫小林" });
    await manager.appendChatMessage({ from: "system", text: "记住了，你叫小林" });
    await manager.appendChatMessage({ from: "user", text: "另一个任务里的秘密", taskId: "task-other" });
    await manager.appendChatMessage({ from: "user", text: "我刚才叫什么名字？" });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await orchestrator.handleRequest({
      request: "我刚才叫什么名字？",
      cwd: root
    });

    const prompt = adapter.runs[0]?.prompt ?? "";
    const archivePath = join(
      root,
      ".parallel-codex",
      "sessions",
      "main",
      "main-mock",
      "conversation.jsonl"
    );
    const archive = await readTextIfExists(archivePath);
    expect(prompt).toContain("# Recent conversation");
    expect(prompt).toContain("# Extended conversation memory");
    expect(prompt).toContain(`Scoped JSONL snapshot: ${JSON.stringify(archivePath)}`);
    expect(prompt).toContain("Scope: legacy ordinary chat records without task_id or conversation_id.");
    expect(prompt).toContain("User: 我叫小林");
    expect(prompt).toContain("Assistant: 记住了，你叫小林");
    expect(prompt).not.toContain("另一个任务里的秘密");
    expect(prompt.split("我刚才叫什么名字？")).toHaveLength(2);
    expect(archive).toContain("我叫小林");
    expect(archive).toContain("记住了，你叫小林");
    expect(archive).not.toContain("另一个任务里的秘密");
    expect(archive).not.toContain("我刚才叫什么名字？");
  });

  it("keeps an explicitly new Main conversation out of legacy prompt memory", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-main-conversation-boundary-"));
    const config = mockConfig(root);
    config.router.defaultMode = "simple";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-07-19T09:00:00.000Z"),
      randomId: () => "fresh"
    });
    await manager.appendChatMessage({ from: "user", text: "旧会话暗号是紫色" });
    await manager.appendChatMessage({ from: "system", text: "旧暗号已记住" });
    const conversation = await manager.startNewMainConversation();
    await manager.appendChatMessage({ from: "user", text: "这是新会话" });
    await manager.appendChatMessage({ from: "system", text: "新会话已开始" });
    await manager.appendChatMessage({ from: "user", text: "当前上下文是什么" });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await orchestrator.handleRequest({ request: "当前上下文是什么", cwd: root });

    const prompt = adapter.runs[0]?.prompt ?? "";
    expect(prompt).toContain("User: 这是新会话");
    expect(prompt).toContain("Assistant: 新会话已开始");
    expect(prompt).toContain(`Scope: ordinary chat records whose conversation_id exactly equals "${conversation.id}".`);
    expect(prompt).not.toContain("旧会话暗号是紫色");
    expect(prompt).not.toContain("旧暗号已记住");
    const archive = await readTextIfExists(join(
      root,
      ".parallel-codex",
      "sessions",
      "main",
      "main-mock",
      "conversation.jsonl"
    ));
    expect(archive).toContain(`"conversation_id":"${conversation.id}"`);
    expect(archive).toContain("这是新会话");
    expect(archive).not.toContain("旧会话暗号是紫色");
    expect(archive).not.toContain("当前上下文是什么");
  });

  it("bounds file-backed Main memory while retaining the newest conversation", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-main-bounded-memory-"));
    const config = mockConfig(root);
    config.router.defaultMode = "simple";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir
    });
    for (let index = 1; index <= 20; index += 1) {
      await manager.appendChatMessage({
        from: "user",
        text: `MEMORY_${String(index).padStart(2, "0")}_${"x".repeat(1000)}`
      });
    }
    await manager.appendChatMessage({ from: "user", text: "继续对话" });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await orchestrator.handleRequest({ request: "继续对话", cwd: root });

    const prompt = adapter.runs[0]?.prompt ?? "";
    const conversationStart = prompt.indexOf("# Recent conversation");
    const archiveStart = prompt.indexOf("\n# Extended conversation memory", conversationStart);
    const conversationEnd = archiveStart >= 0
      ? archiveStart
      : prompt.indexOf("\nUser request:", conversationStart);
    expect(conversationStart).toBeGreaterThanOrEqual(0);
    expect(conversationEnd).toBeGreaterThan(conversationStart);
    const conversation = prompt.slice(conversationStart, conversationEnd);
    expect(conversation).toContain("MEMORY_20_");
    expect(conversation).not.toContain("MEMORY_01_");
    expect(conversation.length).toBeLessThan(6400);
    const archive = await readTextIfExists(join(
      root,
      ".parallel-codex",
      "sessions",
      "main",
      "main-mock",
      "conversation.jsonl"
    ));
    expect(archive).toContain("MEMORY_01_");
    expect(archive).toContain("MEMORY_20_");
    expect(archive).not.toContain("继续对话");
  });

  it("bounds extended Main memory while preserving its opening record and newest tail", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-main-extended-memory-"));
    const config = mockConfig(root);
    config.router.defaultMode = "simple";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir
    });
    for (let index = 1; index <= 205; index += 1) {
      await manager.appendChatMessage({
        from: "user",
        text: `ARCHIVE_${String(index).padStart(3, "0")}_${index === 1 ? "x".repeat(2000) : index === 205 ? "saved\nsecond line" : "saved"}`
      });
    }
    await manager.appendChatMessage({ from: "user", text: "读取深层记忆" });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await orchestrator.handleRequest({ request: "读取深层记忆", cwd: root });

    const archive = (await readTextIfExists(join(
      root,
      ".parallel-codex",
      "sessions",
      "main",
      "main-mock",
      "conversation.jsonl"
    )))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { text: string });
    expect(archive).toHaveLength(200);
    expect(archive[0]?.text).toContain("ARCHIVE_001_");
    expect(Array.from(archive[0]?.text ?? "")).toHaveLength(1200);
    expect(archive.some((record) => record.text.includes("ARCHIVE_002_"))).toBe(false);
    expect(archive.some((record) => record.text.includes("ARCHIVE_006_"))).toBe(false);
    expect(archive.some((record) => record.text.includes("ARCHIVE_007_"))).toBe(true);
    expect(archive.at(-1)?.text).toBe("ARCHIVE_205_saved\nsecond line");
    expect(archive.some((record) => record.text.includes("读取深层记忆"))).toBe(false);
    expect(adapter.runs[0]?.prompt).toContain("Records: 200");
  });

  it("reuses the main native session across simple chat turns and restarts", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-main-session-"));
    const config = mockConfig(root);
    config.router.defaultMode = "simple";
    const firstIndex = await SessionIndex.open(root, config.dataDir);
    const firstAdapter = new CapturingAdapter();

    try {
      const firstManager = new SessionManager({
        projectRoot: root,
        dataDir: config.dataDir,
        index: firstIndex
      });
      const firstOrchestrator = new Orchestrator(config, firstManager, new Map([["mock", firstAdapter]]));
      await firstOrchestrator.handleRequest({ request: "记住暗号蓝色", cwd: root });
    } finally {
      firstIndex.close();
    }

    const secondIndex = await SessionIndex.open(root, config.dataDir);

    try {
      await secondIndex.rebuildFromFiles();
      await expect(secondIndex.countRows("native_sessions")).resolves.toBe(1);
      const secondAdapter = new CapturingAdapter();
      const secondManager = new SessionManager({
        projectRoot: root,
        dataDir: config.dataDir,
        index: secondIndex
      });
      const secondOrchestrator = new Orchestrator(config, secondManager, new Map([["mock", secondAdapter]]));
      await secondOrchestrator.handleRequest({ request: "暗号是什么", cwd: root });

      expect(firstAdapter.runs[0]?.nativeSession?.session_id).toBeUndefined();
      expect(secondAdapter.runs[0]?.nativeSession?.session_id).toBe("mock-main-mock");
      const mainSessionPath = join(
        root,
        config.dataDir,
        "sessions",
        "main",
        "main-mock",
        "native-session.json"
      );
      const mainSession = await readJson(mainSessionPath, NativeSessionSchema);
      expect(mainSession.scope).toBe("main");
      await expect(secondIndex.countRows("native_sessions")).resolves.toBe(1);
    } finally {
      secondIndex.close();
    }
  });

  it("runs Judge Actor Critic for complex requests", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-complex-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]));
    const statuses: string[] = [];
    const workerLabels: string[] = [];

    const result = await orchestrator.handleRequest({
      request: "实现 parallel coding worker 状态栏",
      cwd: root,
      onStatus: (status) => statuses.push([status.judge, status.actor, status.critic].join("/")),
      onWorker: (worker) => workerLabels.push(worker.label)
    });

    expect(result.mode).toBe("complex");
    expect(result.taskId).toBe("task-20260630-033000-a1b2");
    expect(result.summary).toContain("APPROVED");
    expect(result.workers.map((worker) => worker.id)).toEqual([
      "judge-mock",
      "actor-mock",
      "critic-mock",
      "judge-mock-final-0001"
    ]);
    expect(workerLabels).toEqual([
      "Judge (mock)",
      "Actor (mock)",
      "Critic (mock)",
      "Judge (mock) · Final acceptance"
    ]);
    expect(statuses).toContain("running/waiting/waiting");
    expect(statuses).toContain("done/done/done");

    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033000-a1b2");
    expect(await readTextIfExists(join(taskDir, "judge-mock", "requirements.md"))).toContain("Mock requirements");
    expect(await readTextIfExists(join(taskDir, "actor-mock", "worklog.md"))).toContain("Mock actor");
    expect(await readTextIfExists(join(taskDir, "critic-mock", "review.md"))).toContain("APPROVED");

    const actorStatus = await readJson(join(taskDir, "actor-mock", "status.json"), WorkerStatusSchema);
    expect(actorStatus.state).toBe("done");
    expect(await readTextIfExists(join(taskDir, "turns", "0001", "user.md"))).toContain(
      "实现 parallel coding worker 状态栏"
    );
    expect(JSON.parse(await readTextIfExists(join(taskDir, "turns", "0001", "judge-validation.json")))).toMatchObject({
      version: 1,
      state: "valid",
      artifacts: {
        "requirements.md": { state: "valid", item_count: 1 },
        "plan.md": { state: "valid", item_count: 2 },
        "acceptance.md": { state: "valid", item_count: 1 }
      }
    });
    expect(JSON.parse(await readTextIfExists(join(taskDir, "turns", "0001", "final-acceptance.json")))).toMatchObject({
      decision: "approved",
      acceptance: [{ criterion_id: "A-001", status: "passed" }]
    });
    expect(JSON.parse(await readTextIfExists(join(taskDir, "turns", "0001", "final-acceptance-validation.json")))).toEqual({
      version: 1,
      state: "valid",
      decision: "approved",
      issues: []
    });
    expect(await readTextIfExists(join(taskDir, "events.jsonl"))).toContain("judge.final_approved");
    expect(await readTextIfExists(join(taskDir, "actor-mock", "prompt.md"))).toContain("Current turn: 0001");

    const featureDir = join(taskDir, "features", "0001-parallel-coding-worker");
    expect(await readTextIfExists(join(featureDir, "spec.md"))).toContain("实现 parallel coding worker 状态栏");
    expect(await readTextIfExists(join(featureDir, "actor-worklog.md"))).toContain("Mock actor");
    expect(await readTextIfExists(join(featureDir, "critic-findings.jsonl"))).toBe("");
    expect(JSON.parse(await readTextIfExists(join(featureDir, "finding-resolution.json")))).toMatchObject({
      decision: "approved",
      finding_ids: [],
      unresolved_ids: []
    });
    expect(await readTextIfExists(join(featureDir, "decisions.md"))).toContain("APPROVED");
    expect(await readTextIfExists(join(taskDir, "actor-mock", "prompt.md"))).toContain(`Feature directory: ${featureDir}`);
    expect(await readTextIfExists(join(taskDir, "critic-mock", "prompt.md"))).toContain("critic-findings.jsonl");
    expect(await readTextIfExists(join(taskDir, "dialogue", "actor-critic.jsonl"))).toContain('"type":"critic.completed"');
    const taskEvents = await readTextIfExists(join(taskDir, "events.jsonl"));
    const lifecycle = [
      "task.routed",
      "task.judging",
      "task.ready_for_pair",
      "task.actor_running",
      "task.critic_running",
      "task.integrating",
      "task.done"
    ];
    for (let index = 1; index < lifecycle.length; index += 1) {
      expect(taskEvents.indexOf(`"type":"${lifecycle[index - 1]}"`)).toBeLessThan(
        taskEvents.indexOf(`"type":"${lifecycle[index]}"`)
      );
    }
  });

  it("fails the task when Final Judge rejects integration without mutating the live workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-final-rejected-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "final-rejected"
    });
    const adapter = new RejectingFinalJudgeAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await expect(orchestrator.handleRequest({
      request: "build a feature that requires final integration acceptance",
      cwd: root
    })).rejects.toThrow("Final Judge rejected integration: integration verification failed");

    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033000-final-rejected");
    const turnDir = join(taskDir, "turns", "0001");
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("failed");
    expect(adapter.finalCwd).toBe(join(taskDir, "workspaces", "turn-0001", "final-verification"));
    expect(await pathExists(join(adapter.finalCwd, "final-judge-probe.txt"))).toBe(true);
    expect(await pathExists(join(root, "final-judge-probe.txt"))).toBe(false);
    expect(JSON.parse(await readTextIfExists(join(turnDir, "final-acceptance-validation.json")))).toEqual({
      version: 1,
      state: "valid",
      decision: "rejected",
      issues: []
    });
    const events = await readTextIfExists(join(taskDir, "events.jsonl"));
    expect(events).toContain("judge.final_rejected");
    expect(events).not.toContain('"type":"task.done"');
  });

  it("stops before Actor when Judge artifacts are not executable", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-judge-contract-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:01.000Z"),
      randomId: () => "judge-contract"
    });
    const adapter = new InvalidJudgeContractAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await expect(orchestrator.handleRequest({
      request: "实现一项需要明确需求的功能",
      cwd: root
    })).rejects.toThrow("Judge artifacts failed validation");

    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033001-judge-contract");
    const report = JSON.parse(await readTextIfExists(join(taskDir, "turns", "0001", "judge-validation.json"))) as {
      state: string;
      issues: Array<{ file: string; code: string }>;
    };
    expect(report.state).toBe("invalid");
    expect(report.issues).toContainEqual({
      file: "requirements.md",
      code: "missing_list_items",
      message: "requirements.md must contain at least one Markdown list requirement."
    });
    expect(adapter.roles).toEqual(["judge"]);
    expect(await pathExists(join(taskDir, "actor-mock"))).toBe(false);
  });

  it("publishes completion evidence before exposing the terminal done state", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-completion-order-"));
    const config = mockConfig(root);
    const manager = new CompletionOrderingSessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "completion-order"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]])
    );

    await orchestrator.handleRequest({
      request: "build completion ordering",
      cwd: root
    });

    expect(manager.doneEvidence).toEqual([{
      summary: true,
      decision: true,
      featureApproved: true,
      finalAcceptance: true
    }]);
  });

  it("requires an explicit decision from a Feature Critic", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-no-decision-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:01.000Z"),
      randomId: () => "feature-decision"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MissingFeatureDecisionAdapter()]])
    );

    await expect(orchestrator.handleRequest({
      request: "实现一个必须审查的功能",
      cwd: root
    })).rejects.toThrow("must include APPROVED or REVISION_REQUIRED");

    expect(await pathExists(join(root, "rejected.txt"))).toBe(false);
    expect((await readJson(join(
      root,
      ".parallel-codex",
      "sessions",
      "task-20260630-033001-feature-decision",
      "meta.json"
    ), TaskMetaSchema)).status).toBe("failed");
  });

  it("recovers a Critic decision written in the disposable review workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-review-workspace-artifact-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:01.250Z"),
      randomId: () => "workspace-review"
    });
    const adapter = new ReviewWorkspaceDecisionAdapter();
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", adapter]])
    );

    await expect(orchestrator.handleRequest({
      request: "实现并审查一个隔离功能",
      cwd: root
    })).resolves.toMatchObject({ mode: "complex" });

    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033001-workspace-review");
    expect(adapter.reviewWorkspace).toContain(join("reviews", "0001"));
    expect(await readTextIfExists(join(taskDir, "critic-mock", "review.md"))).toContain("APPROVED");
  });

  it("accepts decorated Critic decisions formatted as Markdown headings", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-markdown-decision-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:01.500Z"),
      randomId: () => "markdown-decision"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MarkdownApprovalAdapter()]])
    );

    await expect(orchestrator.handleRequest({
      request: "实现并审查 Markdown 决策",
      cwd: root
    })).resolves.toMatchObject({ mode: "complex" });
  });

  it("accepts a Critic revision decision labeled as Markdown status", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-markdown-status-decision-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:01.750Z"),
      randomId: () => "markdown-status-decision"
    });
    const adapter = new MarkdownStatusRevisionAdapter();
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", adapter]])
    );

    await expect(orchestrator.handleRequest({
      request: "实现并根据 Markdown 状态结论修订功能",
      cwd: root
    })).resolves.toMatchObject({ mode: "complex" });
    expect(adapter.actorRevisionRuns).toBe(1);
  });

  it("commits a single Feature workspace only after Critic approval", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-single-isolation-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:02.000Z"),
      randomId: () => "single-safe"
    });
    const adapter = new SingleIsolationAdapter(root);
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const progress: FeatureRunProgress[] = [];

    const result = await orchestrator.handleRequest({
      request: "实现单个安全功能",
      cwd: root,
      onStatus: (status) => {
        if (status.featureProgress) progress.push(status.featureProgress);
      }
    });

    expect(adapter.actorCwd).not.toBe(root);
    expect(adapter.criticCwd).not.toBe(adapter.actorCwd);
    expect(adapter.criticCwd).toContain(join("reviews", "0001"));
    expect(adapter.actorIsolation).toBe(true);
    expect(adapter.criticIsolation).toBe(true);
    expect(adapter.criticSawActorChange).toBe(true);
    expect(adapter.liveWasUntouchedDuringCritic).toBe(true);
    expect(await readTextIfExists(join(root, "approved.txt"))).toBe("approved\n");
    expect(await pathExists(join(root, "critic-only.txt"))).toBe(false);
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "integration", completed: 0, total: 1 });
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "integration", completed: 1, total: 1 });
    const taskDir = join(root, ".parallel-codex", "sessions", result.taskId ?? "");
    expect(JSON.parse(await readTextIfExists(join(taskDir, "actor-mock", "native-session.json"))).cwd).toBe(adapter.actorCwd);
    expect(JSON.parse(await readTextIfExists(join(taskDir, "critic-mock", "native-session.json"))).cwd).toBe(adapter.criticCwd);
  });

  it("runs independent feature pairs concurrently and waits for dependency waves", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-parallel-features-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "wave"
    });
    const adapter = new MultiFeatureAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    const result = await orchestrator.handleRequest({
      request: "实现游戏界面、规则引擎并完成集成",
      cwd: root
    });

    const taskDir = join(root, ".parallel-codex", "sessions", result.taskId ?? "");
    expect(adapter.maxConcurrentActors).toBe(2);
    expect(adapter.actorCwds.get("0001-ui")).not.toBe(root);
    expect(adapter.actorCwds.get("0001-engine")).not.toBe(root);
    expect(adapter.actorCwds.get("0001-ui")).not.toBe(adapter.actorCwds.get("0001-engine"));
    expect(adapter.criticCwds.get("0001-ui")).not.toBe(adapter.actorCwds.get("0001-ui"));
    expect(adapter.criticCwds.get("0001-engine")).not.toBe(adapter.actorCwds.get("0001-engine"));
    expect(adapter.criticCwds.get("0001-ui")).toContain(join("reviews", "0001-ui"));
    expect(adapter.criticCwds.get("0001-engine")).toContain(join("reviews", "0001-engine"));
    expect(adapter.criticSawActorChanges.get("0001-ui")).toBe(true);
    expect(adapter.criticSawActorChanges.get("0001-engine")).toBe(true);
    expect(adapter.integrationSawDependencies).toBe(true);
    expect(await readTextIfExists(join(root, "src", "0001-ui.txt"))).toContain("0001-ui");
    expect(await readTextIfExists(join(root, "src", "0001-engine.txt"))).toContain("0001-engine");
    expect(await readTextIfExists(join(root, "src", "0001-integration.txt"))).toContain("0001-integration");
    expect(await pathExists(join(root, "src", "critic-only-0001-ui.txt"))).toBe(false);
    expect(await pathExists(join(root, "src", "critic-only-0001-engine.txt"))).toBe(false);
    expect(await pathExists(join(root, "src", "critic-only-0001-integration.txt"))).toBe(false);
    expect(adapter.events.indexOf("actor:start:0001-integration")).toBeGreaterThan(
      adapter.events.indexOf("critic:end:0001-ui")
    );
    expect(adapter.events.indexOf("actor:start:0001-integration")).toBeGreaterThan(
      adapter.events.indexOf("critic:end:0001-engine")
    );
    expect(result.workers.map((worker) => worker.id)).toEqual(expect.arrayContaining([
      "judge-mock",
      "actor-mock-0001-ui",
      "actor-mock-0001-engine",
      "critic-mock-0001-ui",
      "critic-mock-0001-engine",
      "actor-mock-0001-integration",
      "critic-mock-0001-integration"
    ]));
    expect(result.summary).toContain("Game UI");
    expect(result.summary).toContain("Game engine");
    expect(result.summary).toContain("Integration");
    const restoredWorkers = await orchestrator.listTaskWorkers(result.taskId ?? "");
    expect(restoredWorkers.map((worker) => worker.label)).toEqual(expect.arrayContaining([
      "Actor (mock) · Game UI",
      "Critic (mock) · Game UI",
      "Actor (mock) · Integration",
      "Critic (mock) · Integration"
    ]));
    expect(await readTextIfExists(join(taskDir, "turns", "0001", "feature-plan.json"))).toContain('"depends_on"');
    expect(JSON.parse(await readTextIfExists(join(taskDir, "actor-mock-0001-ui", "status.json")))).toMatchObject({
      feature_id: "0001-ui",
      feature_title: "Game UI",
      state: "done"
    });
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-ui", "status.json")))).toMatchObject({ state: "approved" });
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-engine", "status.json")))).toMatchObject({ state: "approved" });
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-integration", "status.json")))).toMatchObject({ state: "approved" });
  });

  it("limits concurrent feature workers and reports phase progress", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-parallel-limit-"));
    const config = mockConfig(root);
    config.orchestration.maxParallelFeatures = 2;
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:10.000Z"),
      randomId: () => "limit"
    });
    const adapter = new LimitedParallelAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const progress: FeatureRunProgress[] = [];

    const result = await orchestrator.handleRequest({
      request: "并行实现五个独立模块",
      cwd: root,
      onStatus: (status) => {
        const featureProgress = status.featureProgress;
        if (featureProgress) {
          progress.push(featureProgress);
        }
      }
    });

    expect(adapter.maxConcurrent).toBe(2);
    expect(result.workers).toHaveLength(13);
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "actor", completed: 0, total: 5 });
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "actor", completed: 5, total: 5 });
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "critic", completed: 5, total: 5 });
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "integration", completed: 0, total: 1 });
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "integration", completed: 1, total: 1 });
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "verification", completed: 0, total: 1 });
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "verification", completed: 1, total: 1 });
  });

  it("exposes queued and actor-complete states at the real parallel scheduling boundary", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-parallel-state-"));
    const config = mockConfig(root);
    config.orchestration.maxParallelFeatures = 2;
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:11.000Z"),
      randomId: () => "queue-state"
    });
    const adapter = new QueuedFeatureStateAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033011-queue-state";
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);
    const run = orchestrator.handleRequest({ request: "并行实现三个独立模块", cwd: root });
    let assertionError: unknown;

    try {
      await adapter.firstActorBatchStarted;
      await expect(featureStates(taskDir, 3)).resolves.toEqual([
        "actor_running",
        "actor_running",
        "queued"
      ]);
      await expect(orchestrator.cancelFeature(taskId, "0001-module-3")).resolves.toEqual({
        requested: false,
        featureId: "0001-module-3"
      });

      adapter.releaseActors();
      await adapter.firstCriticBatchStarted;
      await expect(featureStates(taskDir, 3)).resolves.toEqual([
        "critic_running",
        "critic_running",
        "actor_done"
      ]);
    } catch (error) {
      assertionError = error;
    } finally {
      adapter.releaseAll();
      await run;
    }

    if (assertionError) {
      throw assertionError;
    }
  });

  it("runs a combined Wave Critic before committing approved features to the live workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-wave-critic-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:12.000Z"),
      randomId: () => "verify"
    });
    const adapter = new CombinedVerificationAdapter(root);
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const progress: FeatureRunProgress[] = [];

    const result = await orchestrator.handleRequest({
      request: "并行创建 alpha 和 beta，并联合验收",
      cwd: root,
      onStatus: (status) => {
        if (status.featureProgress) {
          progress.push(status.featureProgress);
        }
      }
    });

    const taskDir = join(root, ".parallel-codex", "sessions", result.taskId ?? "");
    expect(adapter.waveCriticRuns).toBe(1);
    expect(adapter.waveCriticSawCombinedWorkspace).toBe(true);
    expect(adapter.liveWasUntouchedDuringVerification).toBe(true);
    expect(adapter.waveCriticWritableDirs).toContain(join(taskDir, "critic-mock-wave-0001-0001"));
    expect(adapter.waveCriticWritableDirs).not.toContain(taskDir);
    expect(adapter.waveCriticWritableDirs).not.toContain(join(
      taskDir,
      "workspaces",
      "turn-0001",
      "wave-0001",
      "integration"
    ));
    expect(result.workers.map((worker) => worker.id)).toContain("critic-mock-wave-0001-0001");
    expect(await readTextIfExists(join(taskDir, "critic-mock-wave-0001-0001", "review.md"))).toContain("APPROVED");
    expect(JSON.parse(await readTextIfExists(join(
      taskDir,
      "critic-mock-wave-0001-0001",
      "native-session.json"
    ))).writable_dirs).toEqual(adapter.waveCriticWritableDirs);
    expect(result.summary).toContain("# Combined verification");
    expect(result.summary).toContain("## Wave 1");
    expect(result.summary.startsWith("Complex task completed.")).toBe(true);
    const structured = parseTaskResultSummary(result.summary);
    expect(structured?.sections.changes).toContain("alpha.txt");
    expect(structured?.sections.changes).toContain("beta.txt");
    expect(structured?.sections.verification).toContain("Wave 1");
    await expect(readTextIfExists(join(
      taskDir,
      "features",
      "0001-alpha",
      "finding-resolution.json"
    ))).resolves.toContain('"decision": "approved"');
    await expect(readTextIfExists(join(
      taskDir,
      "features",
      "0001-beta",
      "finding-resolution.json"
    ))).resolves.toContain('"decision": "approved"');
    expect(JSON.parse(await readTextIfExists(join(
      taskDir,
      "workspaces",
      "turn-0001",
      "wave-0001",
      "verification.json"
    )))).toMatchObject({ state: "approved", revised: false });
    expect((await orchestrator.listTaskWorkers(result.taskId ?? "")).map((worker) => worker.label)).toContain(
      "Critic (mock) · Wave 1/1"
    );
    expect(await readTextIfExists(join(root, "alpha.txt"))).toBe("alpha\n");
    expect(await readTextIfExists(join(root, "beta.txt"))).toBe("beta\n");
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "verification", completed: 0, total: 1 });
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "verification", completed: 1, total: 1 });
  });

  it("runs a Wave Actor revision and reuses the Wave Critic session before live commit", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-wave-revision-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:13.000Z"),
      randomId: () => "wave-revision"
    });
    const adapter = new WaveRevisionAdapter(root);
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const progress: FeatureRunProgress[] = [];

    const result = await orchestrator.handleRequest({
      request: "并行创建 alpha 和 beta，并修复组合问题",
      cwd: root,
      onStatus: (status) => {
        if (status.featureProgress) {
          progress.push(status.featureProgress);
        }
      }
    });

    const taskDir = join(root, ".parallel-codex", "sessions", result.taskId ?? "");
    expect(adapter.liveWasUntouchedBeforeRevision).toBe(true);
    expect(adapter.waveActorRuns).toBe(1);
    expect(adapter.waveCriticRuns).toBe(2);
    expect(adapter.secondCriticSawRevision).toBe(true);
    expect(adapter.waveCriticNativeSessions).toEqual([null, "mock-critic-mock-wave-0001-0001"]);
    expect(result.workers.map((worker) => worker.id)).toEqual(expect.arrayContaining([
      "actor-mock-wave-0001-0001",
      "critic-mock-wave-0001-0001"
    ]));
    expect(await readTextIfExists(join(root, "combined.txt"))).toBe("fixed\n");
    const verification = JSON.parse(await readTextIfExists(join(
      taskDir,
      "workspaces",
      "turn-0001",
      "wave-0001",
      "verification.json"
    )));
    expect(verification).toMatchObject({ state: "approved", revised: true });
    expect(verification.review_paths).toHaveLength(2);
    expect(await readTextIfExists(join(
      taskDir,
      "workspaces",
      "turn-0001",
      "wave-0001",
      "verification-review-01.md"
    ))).toContain("REVISION_REQUIRED");
    expect(await readTextIfExists(join(
      taskDir,
      "workspaces",
      "turn-0001",
      "wave-0001",
      "verification-review-02.md"
    ))).toContain("APPROVED");
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "revision", completed: 0, total: 1 });
    expect(progress).toContainEqual({ wave: 1, waves: 1, phase: "revision", completed: 1, total: 1 });
  });

  it("rejects an ambiguous Wave Critic response without changing the live workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-wave-no-decision-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:14.000Z"),
      randomId: () => "no-decision"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MissingWaveDecisionAdapter(root)]])
    );

    await expect(orchestrator.handleRequest({
      request: "并行创建 alpha 和 beta",
      cwd: root
    })).rejects.toThrow("did not include APPROVED or REVISION_REQUIRED");

    expect(await pathExists(join(root, "alpha.txt"))).toBe(false);
    expect(await pathExists(join(root, "beta.txt"))).toBe(false);
    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033014-no-decision");
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("failed");
  });

  it("fails overlapping feature integration atomically and preserves conflict evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-parallel-conflict-"));
    await writeText(join(root, "src", "shared.ts"), "export const owner = 'base';\n");
    const config = mockConfig(root);
    config.orchestration.maxConflictReplans = 0;
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:15.000Z"),
      randomId: () => "conflict"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new ConflictingFeatureAdapter()]])
    );

    await expect(orchestrator.handleRequest({
      request: "并行实现两个会修改共享配置的功能",
      cwd: root
    })).rejects.toThrow("Workspace integration conflict in 1 path: src/shared.ts");

    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033015-conflict");
    expect(await readTextIfExists(join(root, "src", "shared.ts"))).toBe("export const owner = 'base';\n");
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("failed");
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-ui", "status.json")))).toMatchObject({ state: "failed" });
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-engine", "status.json")))).toMatchObject({ state: "failed" });
    const conflict = await readTextIfExists(join(
      taskDir,
      "workspaces",
      "turn-0001",
      "wave-0001",
      "conflicts",
      "0001-engine",
      "src",
      "shared.ts"
    ));
    expect(conflict).toContain("<<<<<<< current");
    expect(conflict).toContain("owner = 'ui'");
    expect(conflict).toContain("owner = 'engine'");
  });

  it("asks Judge to serialize a conflicting Feature wave and resumes from clean workspaces", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-parallel-replan-"));
    await writeText(join(root, "src", "shared.ts"), "export const owner = 'base';\n");
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:16.000Z"),
      randomId: () => "replan"
    });
    const adapter = new ConflictingFeatureAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    const result = await orchestrator.handleRequest({
      request: "并行实现两个会修改共享配置的功能",
      cwd: root
    });

    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033016-replan");
    expect(result.mode).toBe("complex");
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("done");
    expect(adapter.replanPrompts).toBe(1);
    expect(await readTextIfExists(join(root, "src", "shared.ts"))).toBe(
      "export const owners = ['ui', 'engine'];\n"
    );
    expect(JSON.parse(await readTextIfExists(join(taskDir, "turns", "0001", "feature-plan.json"))))
      .toMatchObject({
        features: [
          { id: "ui", depends_on: [] },
          { id: "engine", depends_on: ["ui"] }
        ]
      });
    const report = JSON.parse(await readTextIfExists(join(
      taskDir,
      "turns",
      "0001",
      "feature-replan-01.json"
    )));
    expect(report).toMatchObject({
      state: "applied",
      source: "judge",
      conflict_paths: ["src/shared.ts"],
      definition_ids: ["ui", "engine"]
    });
    const archivedConflict = await readTextIfExists(join(
      taskDir,
      "turns",
      "0001",
      "conflicts",
      "replan-01",
      "src",
      "shared.ts"
    ));
    expect(archivedConflict).toContain("<<<<<<< current");
    expect(archivedConflict).toContain("owner = 'ui'");
    expect(archivedConflict).toContain("owner = 'engine'");
    expect(await readTextIfExists(join(taskDir, "events.jsonl"))).toContain("feature.conflict_replan_applied");
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-ui", "status.json"))))
      .toMatchObject({ state: "approved", depends_on: [] });
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-engine", "status.json"))))
      .toMatchObject({ state: "approved", depends_on: ["ui"] });
  });

  it("stops scheduling queued feature workers after a parallel failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-parallel-stop-"));
    const config = mockConfig(root);
    config.orchestration.maxParallelFeatures = 2;
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:20.000Z"),
      randomId: () => "stop-queue"
    });
    const adapter = new StopQueuedFeaturesAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await expect(orchestrator.handleRequest({
      request: "并行实现五个独立模块",
      cwd: root
    })).rejects.toThrow("actor-mock-0001-module-1 failed with exit code 2");

    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033020-stop-queue");
    expect(adapter.startedActors.sort()).toEqual(["0001-module-1", "0001-module-2"]);
    expect(await pathExists(join(taskDir, "actor-mock-0001-module-3"))).toBe(false);
    expect(await pathExists(join(taskDir, "critic-mock-0001-module-1"))).toBe(false);
  });

  it("lists workers from an existing task session after TUI restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-list-workers-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const firstOrchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]));
    const result = await firstOrchestrator.handleRequest({
      request: "实现 worker attach",
      cwd: root
    });
    const restartedOrchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]));

    const workers = await restartedOrchestrator.listTaskWorkers(result.taskId ?? "");

    expect(workers.map((worker) => worker.id)).toEqual([
      "judge-mock",
      "actor-mock",
      "critic-mock",
      "judge-mock-final-0001"
    ]);
    expect(workers.map((worker) => worker.label)).toEqual([
      "Judge (mock)",
      "Actor (mock)",
      "Critic (mock)",
      "Judge (mock) · Final acceptance"
    ]);
    expect(workers.map((worker) => worker.runtimeStatus?.state)).toEqual(["done", "done", "done", "done"]);
    expect(workers[1].statusPath).toBe(join(root, ".parallel-codex", "sessions", result.taskId ?? "", "actor-mock", "status.json"));
  });

  it("skips corrupt worker status files when restoring an existing task", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-list-corrupt-workers-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]));
    const result = await orchestrator.handleRequest({
      request: "实现 worker attach",
      cwd: root
    });

    await writeText(join(root, ".parallel-codex", "sessions", result.taskId ?? "", "actor-mock", "status.json"), "{");

    const workers = await orchestrator.listTaskWorkers(result.taskId ?? "");

    expect(workers.map((worker) => worker.id)).toEqual([
      "judge-mock",
      "critic-mock",
      "judge-mock-final-0001"
    ]);
  });

  it("uses Codex router decisions before starting workers", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-codex-router-"));
    const config = mockConfig(root);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]), async () =>
      JSON.stringify({
        mode: "complex",
        reason: "Codex routed optimization as project work."
      })
    );

    const result = await orchestrator.handleRequest({
      request: "优化得分",
      cwd: root
    });

    expect(result.mode).toBe("complex");
    expect(result.taskId).toBe("task-20260630-033000-a1b2");
    expect(await readTextIfExists(join(root, ".parallel-codex", "sessions", result.taskId ?? "", "route.json"))).toContain(
      "Codex routed optimization as project work."
    );
  });

  it("keeps selected context out of Router input and restores the snapshot on retry", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-selected-context-"));
    const config = mockConfig(root);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "context"
    });
    const adapter = new FailFirstJudgeCapturingAdapter();
    let routerPrompt = "";
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", adapter]]),
      async (prompt) => {
        routerPrompt = prompt;
        return JSON.stringify({ mode: "complex", reason: "Requires implementation." });
      }
    );
    const snapshotPath = join(root, ".parallel-codex", "context", "round-1.md");
    await writeText(snapshotPath, "selected secret evidence\n");

    await expect(orchestrator.handleRequest({
      request: "修复输入问题",
      cwd: root,
      contextReferences: [{ kind: "file", path: "src/input.ts" }],
      contextSnapshotPath: snapshotPath
    })).rejects.toThrow("failed");

    expect(routerPrompt).toContain("修复输入问题");
    expect(routerPrompt).not.toContain(snapshotPath);
    expect(routerPrompt).not.toContain("selected secret evidence");
    const taskId = "task-20260630-033000-context";
    const selectedContext = JSON.parse(await readTextIfExists(join(
      root,
      ".parallel-codex",
      "sessions",
      taskId,
      "turns",
      "0001",
      "selected-context.json"
    ))) as { path: string; references: unknown[] };
    expect(selectedContext).toEqual(expect.objectContaining({
      path: snapshotPath,
      references: [{ kind: "file", path: "src/input.ts" }]
    }));

    await orchestrator.retryTask({ taskId, cwd: root });
    const judgePrompts = adapter.runs
      .filter((run) => run.role === "judge" && run.workerId === "judge-mock")
      .map((run) => run.prompt);
    expect(judgePrompts).toHaveLength(2);
    expect(judgePrompts.every((prompt) => prompt.includes(`Snapshot: ${JSON.stringify(snapshotPath)}`)))
      .toBe(true);
  });

  it("routes from a dedicated router directory while workers run inside the selected workspace", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-app-root-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: workspaceRoot,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    let routerCwd = "";
    const workerCwds: string[] = [];
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new CwdRecordingWorkerAdapter(workerCwds)]]),
      async (prompt, _config, cwd) => {
        expect(prompt).toContain("做个俄罗斯方块的游戏");
        expect(prompt).not.toContain(appRoot);
        expect(prompt).not.toContain(workspaceRoot);
        routerCwd = cwd;
        return JSON.stringify({
          mode: "complex",
          reason: "Codex routed project work."
        });
      },
      routerCwdRoot
    );

    const result = await orchestrator.handleRequest({
      request: "做个俄罗斯方块的游戏",
      cwd: workspaceRoot
    });

    expect(result.mode).toBe("complex");
    expect(routerCwd).toBe(routerCwdRoot);
    expect(workerCwds[0]).toBe(join(
      workspaceRoot,
      ".parallel-codex",
      "sessions",
      "task-20260630-033000-a1b2",
      "judge-mock"
    ));
    expect(workerCwds[1]).not.toBe(workspaceRoot);
    expect(workerCwds[2]).not.toBe(workerCwds[1]);
    expect(workerCwds[1]).toContain(join("workspaces", "turn-0001", "wave-0001", "features", "0001"));
    expect(workerCwds[2]).toContain(join("workspaces", "turn-0001", "wave-0001", "reviews", "0001"));
  });

  it("records simple decisions in one shared router audit across workspaces", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-audit-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-audit-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: workspaceRoot,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => JSON.stringify({ mode: "simple", reason: "Greeting needs Main only." }),
      routerCwdRoot
    );

    const result = await orchestrator.handleRequest({
      request: "你好",
      cwd: workspaceRoot
    });
    const records = (await readTextIfExists(join(routerCwdRoot, "routes.jsonl")))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(result.mode).toBe("simple");
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      request: "你好",
      workspace: workspaceRoot,
      mode: "simple",
      reason: "Greeting needs Main only.",
      source: "codex",
      router_command: "codex",
      router_timeout_ms: 60000,
      router_first_output_timeout_ms: 30000,
      router_idle_timeout_ms: 30000,
      proxy_configured: expect.any(Boolean),
      router_dispatch_ms: expect.any(Number),
      router_parse_ms: expect.any(Number)
    });
    expect(records[0]?.time).toEqual(expect.any(String));
    expect(records[0]?.duration_ms).toEqual(expect.any(Number));
  });

  it("sanitizes requests and reasons before writing the shared Router audit", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-redaction-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-redaction-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: workspaceRoot,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const request = "检查 https://user:secret@proxy.test/private?token=hidden OPENAI_API_KEY=sk-proj-routersecret npm_abcdefghijklmnopqrstuvwxyz";
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async (prompt) => {
        expect(prompt).toContain(request);
        return JSON.stringify({
          mode: "simple",
          reason: "Proxy https://user:secret@proxy.test/private?token=hidden is configured."
        });
      },
      routerCwdRoot
    );

    await orchestrator.handleRequest({ request, cwd: workspaceRoot });
    const audit = await readTextIfExists(join(routerCwdRoot, "routes.jsonl"));
    const record = JSON.parse(audit.trim()) as Record<string, unknown>;

    expect(record.request).toContain("https://***@proxy.test");
    expect(record.reason).toContain("https://***@proxy.test");
    for (const secret of [
      "user:secret",
      "/private",
      "hidden",
      "sk-proj-routersecret",
      "npm_abcdefghijklmnopqrstuvwxyz"
    ]) {
      expect(audit).not.toContain(secret);
    }
  });

  it("records structured timeout and proxy evidence for Router fallbacks", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-evidence-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-evidence-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    config.router.codex.timeoutMs = 30000;
    config.router.codex.env = { HTTPS_PROXY: "http://127.0.0.1:7890" };
    const manager = new SessionManager({
      projectRoot: workspaceRoot,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => {
        throw new Error("Codex router timed out after 30000ms with proxy configured");
      },
      routerCwdRoot
    );

    await orchestrator.handleRequest({ request: "你好", cwd: workspaceRoot });
    const record = JSON.parse(
      (await readTextIfExists(join(routerCwdRoot, "routes.jsonl"))).trim()
    ) as Record<string, unknown>;

    expect(record).toMatchObject({
      source: "fallback",
      router_timeout_ms: 30000,
      router_first_output_timeout_ms: 30000,
      router_idle_timeout_ms: 30000,
      router_max_output_bytes: 1024 * 1024,
      proxy_configured: true,
      failure_kind: "timeout",
      router_attempt: 1,
      router_fallback_resolution: "configured",
      router_dispatch_ms: expect.any(Number)
    });
    expect(record.router_parse_ms).toBeUndefined();
  });

  it("lets an interactive fallback choose Parallel without keyword rules", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-choice-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-choice-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    config.router.codex.fallback = "simple";
    const manager = new SessionManager({
      projectRoot: workspaceRoot,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "choice"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => {
        throw new Error("Codex router timed out after 30000ms");
      },
      routerCwdRoot
    );
    const prompts: Array<{ attempt: number; scope: string; route: { mode: string } }> = [];

    const result = await orchestrator.handleRequest({
      request: "你好",
      cwd: workspaceRoot,
      onRouteFallback: async (fallback: { attempt: number; scope: string; route: { mode: string } }) => {
        prompts.push(fallback);
        return "parallel" as const;
      }
    });
    const record = JSON.parse(
      (await readTextIfExists(join(routerCwdRoot, "routes.jsonl"))).trim()
    ) as Record<string, unknown>;

    expect(result.mode).toBe("complex");
    expect(result.taskId).toBe("task-20260630-033000-choice");
    expect(prompts).toEqual([expect.objectContaining({
      attempt: 1,
      scope: "initial",
      route: expect.objectContaining({ mode: "simple" })
    })]);
    expect(record).toMatchObject({
      mode: "complex",
      source: "fallback",
      router_attempt: 1,
      router_fallback_resolution: "parallel"
    });
    expect(record.reason).toContain("User selected Parallel after Router fallback");
  });

  it("records an interactive Router retry before accepting the next Codex decision", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-retry-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-retry-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    let routeCalls = 0;
    const manager = new SessionManager({
      projectRoot: workspaceRoot,
      dataDir: config.dataDir
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => {
        routeCalls += 1;
        if (routeCalls === 1) {
          throw new Error("Codex router timed out after 30000ms");
        }
        return JSON.stringify({ mode: "simple", reason: "Second Router attempt succeeded." });
      },
      routerCwdRoot
    );

    const result = await orchestrator.handleRequest({
      request: "你好",
      cwd: workspaceRoot,
      onRouteFallback: async () => "retry"
    });
    const records = (await readTextIfExists(join(routerCwdRoot, "routes.jsonl")))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(result).toMatchObject({ mode: "simple", taskId: null });
    expect(routeCalls).toBe(2);
    expect(records).toEqual([
      expect.objectContaining({
        source: "fallback",
        router_attempt: 1,
        router_fallback_resolution: "retry"
      }),
      expect.objectContaining({
        source: "codex",
        router_attempt: 2
      })
    ]);
  });

  it("automatically retries a transient Router stall before prompting the user", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-auto-retry-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-auto-retry-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    config.router.codex.maxAttempts = 2;
    config.router.codex.retryDelayMs = 25;
    let routeCalls = 0;
    let prompts = 0;
    let finalRoute: RouteDecision | null = null;
    const starts: Array<{ phase: string; attempt?: number; maxAttempts?: number }> = [];
    const manager = new SessionManager({ projectRoot: workspaceRoot, dataDir: config.dataDir });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => {
        routeCalls += 1;
        if (routeCalls === 1) {
          throw Object.assign(new Error("Codex router idle timed out after 500ms"), {
            routerTimeoutKind: "idle",
            routerFailureStage: "streaming"
          });
        }
        return JSON.stringify({ mode: "simple", reason: "Recovered Router response." });
      },
      routerCwdRoot
    );

    const result = await orchestrator.handleRequest({
      request: "你好",
      cwd: workspaceRoot,
      onRouteStart: (state) => starts.push(state),
      onRoute: (route) => {
        finalRoute = route;
      },
      onRouteFallback: async () => {
        prompts += 1;
        return "parallel";
      }
    });
    const records = (await readTextIfExists(join(routerCwdRoot, "routes.jsonl")))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(result).toMatchObject({ mode: "simple", taskId: null });
    expect(routeCalls).toBe(2);
    expect(prompts).toBe(0);
    expect(finalRoute).toMatchObject({
      source: "codex",
      router_attempt: 2,
      router_recovered_from: "timeout",
      router_recovered_via: "auto-retry",
      router_recovered_timeout_kind: "idle",
      router_recovered_failure_stage: "streaming",
      router_total_duration_ms: expect.any(Number)
    });
    expect((finalRoute as RouteDecision | null)?.router_total_duration_ms).toBeGreaterThanOrEqual(20);
    expect(starts).toEqual([
      expect.objectContaining({ phase: "starting", attempt: 1, maxAttempts: 2 }),
      expect.objectContaining({ phase: "retrying", attempt: 2, maxAttempts: 2 }),
      expect.objectContaining({ phase: "starting", attempt: 2, maxAttempts: 2 })
    ]);
    expect(records).toEqual([
      expect.objectContaining({
        source: "fallback",
        router_attempt: 1,
        router_fallback_resolution: "auto-retry",
        router_timeout_kind: "idle"
      }),
      expect.objectContaining({
        source: "codex",
        router_attempt: 2,
        router_recovered_from: "timeout",
        router_recovered_via: "auto-retry",
        router_recovered_timeout_kind: "idle",
        router_total_duration_ms: expect.any(Number)
      })
    ]);
  });

  it("prompts after the transient retry budget is exhausted", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-auto-limit-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-auto-limit-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    config.router.codex.maxAttempts = 2;
    config.router.codex.retryDelayMs = 0;
    let routeCalls = 0;
    const promptAttempts: number[] = [];
    let finalRoute: RouteDecision | null = null;
    const manager = new SessionManager({ projectRoot: workspaceRoot, dataDir: config.dataDir });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => {
        routeCalls += 1;
        throw Object.assign(new Error("Codex router first output timed out after 500ms"), {
          routerTimeoutKind: "first-output",
          routerFailureStage: "waiting-output"
        });
      },
      routerCwdRoot
    );

    const result = await orchestrator.handleRequest({
      request: "实现功能",
      cwd: workspaceRoot,
      onRoute: (route) => {
        finalRoute = route;
      },
      onRouteFallback: async ({ attempt }) => {
        promptAttempts.push(attempt);
        return "parallel";
      }
    });
    const records = (await readTextIfExists(join(routerCwdRoot, "routes.jsonl")))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(result.mode).toBe("complex");
    expect(routeCalls).toBe(2);
    expect(promptAttempts).toEqual([2]);
    expect(finalRoute).toMatchObject({
      source: "fallback",
      router_attempt: 2,
      router_total_duration_ms: expect.any(Number),
      router_fallback_resolution: "parallel"
    });
    expect((finalRoute as RouteDecision | null)?.router_recovered_from).toBeUndefined();
    expect(records).toEqual([
      expect.objectContaining({ router_attempt: 1, router_fallback_resolution: "auto-retry" }),
      expect.objectContaining({
        router_attempt: 2,
        router_total_duration_ms: expect.any(Number),
        router_fallback_resolution: "parallel"
      })
    ]);
  });

  it("does not automatically retry authentication failures", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-no-auth-retry-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-no-auth-retry-workspace-"));
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    config.router.codex.maxAttempts = 2;
    config.router.codex.retryDelayMs = 0;
    let routeCalls = 0;
    const promptAttempts: number[] = [];
    const manager = new SessionManager({ projectRoot: workspaceRoot, dataDir: config.dataDir });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => {
        routeCalls += 1;
        throw new Error("HTTP 401 Unauthorized; run codex login");
      }
    );

    await orchestrator.handleRequest({
      request: "你好",
      cwd: workspaceRoot,
      onRouteFallback: async ({ attempt }) => {
        promptAttempts.push(attempt);
        return "main";
      }
    });

    expect(routeCalls).toBe(1);
    expect(promptAttempts).toEqual([1]);
  });

  it("cancels an automatic Router retry during backoff without spawning another attempt", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-auto-cancel-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-auto-cancel-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    config.router.codex.maxAttempts = 2;
    config.router.codex.retryDelayMs = 5000;
    const controller = new AbortController();
    let routeCalls = 0;
    const manager = new SessionManager({ projectRoot: workspaceRoot, dataDir: config.dataDir });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => {
        routeCalls += 1;
        throw Object.assign(new Error("Codex router idle timed out after 500ms"), {
          routerTimeoutKind: "idle",
          routerFailureStage: "streaming"
        });
      },
      routerCwdRoot
    );

    await expect(orchestrator.handleRequest({
      request: "你好",
      cwd: workspaceRoot,
      signal: controller.signal,
      onRouteStart: (state) => {
        if (state.phase === "retrying") {
          controller.abort();
        }
      }
    })).rejects.toMatchObject({ name: "AbortError" });
    const records = (await readTextIfExists(join(routerCwdRoot, "routes.jsonl")))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(routeCalls).toBe(1);
    expect(records).toEqual([
      expect.objectContaining({ router_attempt: 1, router_fallback_resolution: "auto-retry" })
    ]);
  });

  it("records an interactive fallback cancellation without starting Main or task workers", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-cancel-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-router-cancel-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: workspaceRoot,
      dataDir: config.dataDir
    });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", adapter]]),
      async () => {
        throw new Error("Codex router timed out after 30000ms");
      },
      routerCwdRoot
    );

    await expect(orchestrator.handleRequest({
      request: "你好",
      cwd: workspaceRoot,
      onRouteFallback: async () => "cancel"
    })).rejects.toMatchObject({ name: "AbortError" });
    const record = JSON.parse(
      (await readTextIfExists(join(routerCwdRoot, "routes.jsonl"))).trim()
    ) as Record<string, unknown>;

    expect(adapter.runs).toHaveLength(0);
    expect(record).toMatchObject({
      source: "fallback",
      router_attempt: 1,
      router_fallback_resolution: "cancelled"
    });
  });

  it("passes configured role prompts into worker prompts", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-role-prompts-"));
    const config = mockConfig(root);
    config.roles.actor = {
      title: "Builder",
      instructions: ["Prefer small patches.", "Always update worklog.md."]
    };
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]));

    const result = await orchestrator.handleRequest({
      request: "实现角色配置",
      cwd: root
    });

    const actorPrompt = await readTextIfExists(
      join(root, ".parallel-codex", "sessions", result.taskId ?? "", "actor-mock", "prompt.md")
    );
    expect(actorPrompt).toContain("# Role: Builder");
    expect(actorPrompt).toContain("- Prefer small patches.");
    expect(actorPrompt).toContain("- Always update worklog.md.");
  });

  it("passes same-task native sessions into worker runs", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-native-session-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const capturing = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", capturing]]));
    const task = await manager.createTask({
      request: "Build it.",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    const actorDir = join(task.dir, "actor-mock");
    await writeJson(
      join(actorDir, "native-session.json"),
      NativeSessionSchema.parse({
        engine: "mock",
        role: "actor",
        worker_id: "actor-mock",
        session_id: "native-actor-1",
        scope: "task",
        cwd: root,
        created_at: "2026-06-30T03:30:00.000Z",
        last_used_at: "2026-06-30T03:30:00.000Z",
        source: "manual"
      })
    );

    await orchestrator.handleTaskTurn({
      taskId: task.id,
      request: "继续改",
      cwd: root
    });

    const actorRun = capturing.runs.find((run) => run.role === "actor");
    expect(actorRun?.nativeSession?.session_id).toBe("native-actor-1");
    const original = await readJson(join(actorDir, "native-session.json"), NativeSessionSchema);
    const updated = await readJson(join(task.dir, "actor-mock-0002", "native-session.json"), NativeSessionSchema);
    expect(original.last_used_at).toBe("2026-06-30T03:30:00.000Z");
    expect(updated.last_used_at).not.toBe("2026-06-30T03:30:00.000Z");
    expect(updated.worker_id).toBe("actor-mock-0002");
    expect(updated.source).toBe("manual");
  });

  it("reruns Judge in the same native session before a complex follow-up pair", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-follow-up-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const capturing = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", capturing]]));
    const first = await orchestrator.handleRequest({
      request: "实现 parallel coding worker 状态栏",
      cwd: root
    });
    const taskDir = join(root, ".parallel-codex", "sessions", first.taskId ?? "");
    await writeText(join(taskDir, "judge-mock", "output.log"), "FIRST_TURN_JUDGE_LOG\n");
    await writeText(join(taskDir, "actor-mock", "output.log"), "FIRST_TURN_ACTOR_LOG\n");
    await writeText(join(taskDir, "critic-mock", "output.log"), "FIRST_TURN_CRITIC_LOG\n");
    await writeText(
      join(taskDir, "turns", "0001", "supervisor-summary.md"),
      "FIRST_TURN_MEMORY\nstatus rail completed\n"
    );

    capturing.runs.length = 0;
    const followUp = await orchestrator.handleTaskTurn({
      taskId: first.taskId ?? "",
      request: "继续改状态栏",
      cwd: root
    });

    expect(followUp.mode).toBe("complex");
    expect(capturing.runs.map((run) => run.role)).toEqual(["judge", "actor", "critic", "judge"]);
    const judgeRun = capturing.runs.find((run) => run.role === "judge");
    const actorRun = capturing.runs.find((run) => run.role === "actor");
    const criticRun = capturing.runs.find((run) => run.role === "critic");
    expect(followUp.workers.map((worker) => worker.id)).toEqual([
      "judge-mock-0002",
      "actor-mock-0002",
      "critic-mock-0002",
      "judge-mock-final-0002"
    ]);
    expect(followUp.workers.map((worker) => worker.label)).toEqual([
      "Judge (mock) · Turn 2",
      "Actor (mock) · Turn 2",
      "Critic (mock) · Turn 2",
      "Judge (mock) · Turn 2 final"
    ]);
    expect(judgeRun?.nativeSession?.session_id).toBe("mock-judge-mock");
    expect(actorRun?.nativeSession?.session_id).toBe("mock-actor-mock");
    expect(criticRun?.nativeSession?.session_id).toBe("mock-critic-mock");
    expect(judgeRun?.prompt).toContain("继续改状态栏");
    expect(judgeRun?.cwd).toBe(join(taskDir, "judge-mock-0002"));
    expect(judgeRun?.enforceWorkspaceIsolation).toBe(true);
    expect(actorRun?.cwd).not.toBe(root);
    expect(criticRun?.cwd).not.toBe(actorRun?.cwd);
    expect(criticRun?.cwd).toContain(join("reviews", "0002"));
    expect(actorRun?.prompt).toContain("- 0001: FIRST_TURN_MEMORY status rail completed");
    expect(criticRun?.prompt).toContain("- 0001: FIRST_TURN_MEMORY status rail completed");
    expect(actorRun?.prompt).not.toContain("Previous turn summaries:\n- (none)");
    expect(actorRun?.prompt).toContain(`Judge directory: ${join(taskDir, "turns", "0002")}`);
    expect(await readTextIfExists(join(taskDir, "turns", "0001", "requirements.md"))).toContain("Mock requirements");
    expect(await readTextIfExists(join(taskDir, "turns", "0002", "requirements.md"))).toContain("Mock requirements");
    expect(await readTextIfExists(join(taskDir, "turns", "0002", "user.md"))).toContain("继续改状态栏");
    expect(await readTextIfExists(join(taskDir, "actor-mock-0002", "prompt.md"))).toContain("Current turn: 0002");
    expect(await readTextIfExists(join(taskDir, "actor-mock-0002", "prompt.md"))).toContain(
      `Feature directory: ${join(taskDir, "features", "0002")}`
    );
    expect(await readTextIfExists(join(taskDir, "features", "0002", "spec.md"))).toContain("继续改状态栏");
    expect(await readTextIfExists(join(taskDir, "dialogue", "actor-critic.jsonl"))).toContain('"feature_id":"0002"');
    expect(await readTextIfExists(join(taskDir, "turns", "0002", "supervisor-summary.md"))).toContain(
      "Complex task completed."
    );
    expect(await readTextIfExists(join(taskDir, "judge-mock", "output.log"))).toBe("FIRST_TURN_JUDGE_LOG\n");
    expect(await readTextIfExists(join(taskDir, "actor-mock", "output.log"))).toBe("FIRST_TURN_ACTOR_LOG\n");
    expect(await readTextIfExists(join(taskDir, "critic-mock", "output.log"))).toBe("FIRST_TURN_CRITIC_LOG\n");
    expect((await orchestrator.listTaskWorkers(first.taskId ?? "")).map((worker) => worker.label)).toEqual([
      "Judge (mock)",
      "Actor (mock)",
      "Critic (mock)",
      "Judge (mock) · Final acceptance",
      "Judge (mock) · Turn 2",
      "Actor (mock) · Turn 2",
      "Critic (mock) · Turn 2",
      "Judge (mock) · Turn 2 final"
    ]);
    expect(JSON.parse(await readTextIfExists(join(taskDir, "judge-mock-0002", "native-session.json"))).cwd).toBe(
      join(taskDir, "judge-mock-0002")
    );
    expect(JSON.parse(await readTextIfExists(join(taskDir, "actor-mock-0002", "native-session.json"))).cwd).toBe(actorRun?.cwd);
  });

  it("does not resurrect a previous-turn native session after the current worker retired it", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-follow-up-retired-session-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "retired-follow-up"
    });
    const capturing = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", capturing]]));
    const first = await orchestrator.handleRequest({ request: "实现基础功能", cwd: root });
    const taskDir = join(root, ".parallel-codex", "sessions", first.taskId ?? "");
    const previous = await readJson(join(taskDir, "actor-mock", "native-session.json"), NativeSessionSchema);
    const nextActorDir = join(taskDir, "actor-mock-0002");
    await mkdir(nextActorDir, { recursive: true });
    await writeJson(join(nextActorDir, "native-session.retired.json"), {
      ...previous,
      worker_id: "actor-mock-0002",
      retired_at: "2026-06-30T03:31:00.000Z",
      retired_reason: "context window full"
    });

    capturing.runs.length = 0;
    await orchestrator.handleTaskTurn({
      taskId: first.taskId ?? "",
      request: "继续实现但不要复活已退役会话",
      cwd: root
    });

    const judgeRun = capturing.runs.find((run) => run.role === "judge");
    const actorRun = capturing.runs.find((run) => run.role === "actor");
    const criticRun = capturing.runs.find((run) => run.role === "critic");
    expect(judgeRun?.nativeSession?.session_id).toBe("mock-judge-mock");
    expect(actorRun?.nativeSession).toBeNull();
    expect(criticRun?.nativeSession?.session_id).toBe("mock-critic-mock");
    expect((await manager.readNativeSession({ dir: nextActorDir }))?.session_id).toBe("mock-actor-mock-0002");
  });

  it("does not search past an intervening turn that retired its inherited native session", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-retired-session-barrier-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "retired-barrier"
    });
    const capturing = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", capturing]]));
    const first = await orchestrator.handleRequest({ request: "实现第一轮", cwd: root });
    await orchestrator.handleTaskTurn({
      taskId: first.taskId ?? "",
      request: "实现第二轮",
      cwd: root
    });
    const taskDir = join(root, ".parallel-codex", "sessions", first.taskId ?? "");
    const secondActorDir = join(taskDir, "actor-mock-0002");
    await manager.retireNativeSession({ dir: secondActorDir }, "context window full");

    capturing.runs.length = 0;
    await orchestrator.handleTaskTurn({
      taskId: first.taskId ?? "",
      request: "实现第三轮且从新会话开始",
      cwd: root
    });

    const actorRun = capturing.runs.find((run) => run.role === "actor");
    expect(actorRun?.workerId).toBe("actor-mock-0003");
    expect(actorRun?.nativeSession).toBeNull();
    expect((await manager.readNativeSession({ dir: join(taskDir, "actor-mock-0003") }))?.session_id).toBe(
      "mock-actor-mock-0003"
    );
  });

  it("starts fresh when previous-turn native metadata belongs to another engine", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-incompatible-native-session-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "incompatible-session"
    });
    const capturing = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", capturing]]));
    const first = await orchestrator.handleRequest({ request: "实现基础功能", cwd: root });
    const actorSessionPath = join(
      root,
      ".parallel-codex",
      "sessions",
      first.taskId ?? "",
      "actor-mock",
      "native-session.json"
    );
    const actorSession = await readJson(actorSessionPath, NativeSessionSchema);
    await writeJson(actorSessionPath, { ...actorSession, engine: "codex" });

    capturing.runs.length = 0;
    await orchestrator.handleTaskTurn({
      taskId: first.taskId ?? "",
      request: "继续实现且忽略不兼容会话",
      cwd: root
    });

    const actorRun = capturing.runs.find((run) => run.role === "actor");
    expect(actorRun?.workerId).toBe("actor-mock-0002");
    expect(actorRun?.nativeSession).toBeNull();
  });

  it("runs a multi-Feature plan produced by the Judge for a complex follow-up", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-follow-up-features-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "follow-features"
    });
    const adapter = new FollowUpFeaturePlanAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const initial = await orchestrator.handleRequest({ request: "实现基础功能", cwd: root });
    const statuses: Array<{ judge?: string; featureProgress?: FeatureRunProgress }> = [];

    adapter.runs.length = 0;
    const followUp = await orchestrator.handleTaskTurn({
      taskId: initial.taskId ?? "",
      request: "改方向：并行增加 alpha 与 beta",
      cwd: root,
      onStatus: (status) => statuses.push(status)
    });

    expect(followUp.mode).toBe("complex");
    expect(adapter.runs.filter((run) => run.role === "judge" && !isFinalJudgeRun(run))).toHaveLength(1);
    expect(adapter.judgeNativeSessions).toEqual([null, "mock-judge-mock"]);
    expect(adapter.runs.filter((run) => run.role === "actor").map((run) => run.workerId).sort()).toEqual([
      "actor-mock-0002-alpha",
      "actor-mock-0002-beta"
    ]);
    expect(await readTextIfExists(join(root, "alpha.txt"))).toBe("alpha\n");
    expect(await readTextIfExists(join(root, "beta.txt"))).toBe("beta\n");
    expect(statuses[0]?.judge).toBe("running");
    expect(statuses.some(({ featureProgress }) => featureProgress?.phase === "actor")).toBe(true);
    expect(statuses.some(({ featureProgress }) => featureProgress?.phase === "critic")).toBe(true);
    expect(statuses.some(({ featureProgress }) => featureProgress?.phase === "verification")).toBe(true);
    expect(statuses.some(({ featureProgress }) => featureProgress?.phase === "integration")).toBe(true);
    const taskDir = join(root, ".parallel-codex", "sessions", initial.taskId ?? "");
    expect(JSON.parse(await readTextIfExists(join(taskDir, "turns", "0002", "feature-plan.json")))).toMatchObject({
      features: [{ id: "alpha" }, { id: "beta" }]
    });
  });

  it("reuses planned Feature native sessions across task turns", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-session-follow-up-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "feature-session-follow-up"
    });
    const adapter = new StableFeatureFollowUpAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    const initial = await orchestrator.handleRequest({
      request: "实现 alpha 功能",
      cwd: root
    });
    adapter.runs.length = 0;

    await orchestrator.handleTaskTurn({
      taskId: initial.taskId ?? "",
      request: "继续完善 alpha，并新增 beta",
      cwd: root
    });

    const featureRuns = adapter.runs
      .filter((run) => (
        (run.role === "actor" || run.role === "critic")
        && Boolean(run.featureId)
      ))
      .sort((left, right) => left.workerId.localeCompare(right.workerId));
    expect(featureRuns.map((run) => ({
      workerId: run.workerId,
      nativeSessionId: run.nativeSession?.session_id ?? null
    }))).toEqual([
      {
        workerId: "actor-mock-0002-alpha",
        nativeSessionId: "mock-actor-mock-0001-alpha"
      },
      {
        workerId: "actor-mock-0002-beta",
        nativeSessionId: null
      },
      {
        workerId: "critic-mock-0002-alpha",
        nativeSessionId: "mock-critic-mock-0001-alpha"
      },
      {
        workerId: "critic-mock-0002-beta",
        nativeSessionId: null
      }
    ]);
  });

  it("continues a single planned Feature when a follow-up expands the plan", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-single-feature-session-follow-up-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "single-feature-session-follow-up"
    });
    const adapter = new SingleToMultiFeatureFollowUpAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    const initial = await orchestrator.handleRequest({
      request: "实现 alpha 功能",
      cwd: root
    });
    adapter.runs.length = 0;

    await orchestrator.handleTaskTurn({
      taskId: initial.taskId ?? "",
      request: "继续完善 alpha，并新增 beta",
      cwd: root
    });

    const featureRuns = adapter.runs
      .filter((run) => (
        (run.role === "actor" || run.role === "critic")
        && Boolean(run.featureId)
      ))
      .sort((left, right) => left.workerId.localeCompare(right.workerId));
    expect(featureRuns.map((run) => ({
      workerId: run.workerId,
      nativeSessionId: run.nativeSession?.session_id ?? null
    }))).toEqual([
      {
        workerId: "actor-mock-0002-alpha",
        nativeSessionId: "mock-actor-mock"
      },
      {
        workerId: "actor-mock-0002-beta",
        nativeSessionId: null
      },
      {
        workerId: "critic-mock-0002-alpha",
        nativeSessionId: "mock-critic-mock"
      },
      {
        workerId: "critic-mock-0002-beta",
        nativeSessionId: null
      }
    ]);
  });

  it("passes critic findings through the feature mailbox for actor revision", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-revision-"));
    const config = mockConfig(root);
    const adapter = new RevisionFindingAdapter();
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    const result = await orchestrator.handleRequest({
      request: "实现 keyboard feature",
      cwd: root
    });

    expect(adapter.runs.map((run) => run.role)).toEqual(["judge", "actor", "critic", "actor", "critic", "judge"]);
    const taskDir = join(root, ".parallel-codex", "sessions", result.taskId ?? "");
    const featureDir = join(taskDir, "features", "0001-keyboard-feature");
    const actorPrompts = adapter.runs.filter((run) => run.role === "actor").map((run) => run.prompt);
    expect(actorPrompts[1]).toContain("Revision request:");
    expect(actorPrompts[1]).toContain(join(featureDir, "critic-findings.jsonl"));
    expect(await readTextIfExists(join(featureDir, "critic-findings.jsonl"))).toContain('"id":"C-001"');
    expect(await readTextIfExists(join(featureDir, "actor-replies.jsonl"))).toContain('"finding_id":"C-001"');
    expect(await readTextIfExists(join(featureDir, "status.json"))).toContain('"state": "approved"');
    expect(adapter.criticCwds).toHaveLength(2);
    expect(adapter.criticCwds[1]).toBe(adapter.criticCwds[0]);
    expect(adapter.criticNativeSessions).toEqual([null, "mock-critic-mock"]);
    expect(adapter.secondCriticSawActorFix).toBe(true);
    expect(adapter.secondCriticSawCleanReviewClone).toBe(true);
    expect(await readTextIfExists(join(root, "fixed.txt"))).toBe("fixed\n");
    expect(await pathExists(join(root, "critic-only.txt"))).toBe(false);
    expect(JSON.parse(await readTextIfExists(join(featureDir, "finding-resolution.json")))).toMatchObject({
      version: 1,
      decision: "approved",
      finding_ids: ["C-001"],
      fixed_ids: ["C-001"],
      unresolved_ids: []
    });
    expect(parseTaskResultSummary(result.summary)?.sections.findings).toBe("");
  });

  it("keeps Actor and Critic in the same native sessions across multiple revision rounds", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-multi-revision-"));
    const config = mockConfig(root);
    config.orchestration.maxRevisionRounds = 3;
    const adapter = new MultiRoundRevisionAdapter();
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "multi-revision"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    const result = await orchestrator.handleRequest({
      request: "实现 multi revision feature",
      cwd: root
    });

    expect(adapter.actorPrompts).toHaveLength(3);
    expect(adapter.criticNativeSessions).toEqual([
      null,
      "mock-critic-mock",
      "mock-critic-mock"
    ]);
    expect(adapter.actorPrompts[1]).toContain("Revision round: 1/3");
    expect(adapter.actorPrompts[2]).toContain("Revision round: 2/3");
    expect(await readTextIfExists(join(root, "round-2.txt"))).toBe("fixed C-002\n");
    const taskDir = join(root, ".parallel-codex", "sessions", result.taskId ?? "");
    const featureDir = join(taskDir, "features", "0001-multi-revision-feature");
    expect(JSON.parse(await readTextIfExists(join(featureDir, "finding-resolution.json")))).toMatchObject({
      decision: "approved",
      finding_ids: ["C-001", "C-002"],
      fixed_ids: ["C-001", "C-002"],
      unresolved_ids: []
    });
    const dialogue = await readTextIfExists(join(taskDir, "dialogue", "actor-critic.jsonl"));
    expect(dialogue).toContain("Actor revision 1/3");
    expect(dialogue).toContain("Actor revision 2/3");
  });

  it("stops after the configured revision limit without integrating unfinished work", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-revision-limit-"));
    const config = mockConfig(root);
    config.orchestration.maxRevisionRounds = 2;
    const adapter = new AlwaysRevisionAdapter();
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "revision-limit"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await expect(orchestrator.handleRequest({
      request: "实现 bounded revision feature",
      cwd: root
    })).rejects.toThrow(
      "Critic still requires revision for 0001-bounded-revision-feature after 2 revision rounds."
    );

    expect(adapter.actorRuns).toBe(3);
    expect(adapter.criticRuns).toBe(3);
    expect(await pathExists(join(root, "unfinished.txt"))).toBe(false);
    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033000-revision-limit");
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("failed");
    expect(await pathExists(join(taskDir, "turns", "0001", "final-acceptance.json"))).toBe(false);
  });

  it("rejects a revision request without structured Critic findings", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-missing-findings-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "missing-findings"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new RevisionWithoutFindingsAdapter()]])
    );

    await expect(orchestrator.handleRequest({
      request: "实现必须按 finding 修订的功能",
      cwd: root
    })).rejects.toThrow("requested revision without valid critic findings");

    expect(await pathExists(join(root, "revision-without-finding.txt"))).toBe(false);
  });

  it("rejects Actor revisions that do not acknowledge every Critic finding", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-missing-reply-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "missing-reply"
    });
    const adapter = new RevisionWithoutReplyAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await expect(orchestrator.handleRequest({
      request: "实现必须确认修复结果的功能",
      cwd: root
    })).rejects.toThrow("Actor revision did not mark every Critic finding fixed: C-001");

    expect(adapter.criticRuns).toBe(1);
    expect(await pathExists(join(root, "unacknowledged-fix.txt"))).toBe(false);
  });

  it("rejects APPROVED reviews that leave unresolved blocking findings", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-inconsistent-approval-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "inconsistent-approval"
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new ApprovedWithFindingAdapter()]])
    );

    await expect(orchestrator.handleRequest({
      request: "实现必须一致审查的功能",
      cwd: root
    })).rejects.toThrow("Critic approved with unresolved blocking findings: C-001");

    expect(await pathExists(join(root, "inconsistent-approval.txt"))).toBe(false);
  });

  it("reruns an incoherent Critic checkpoint on task retry", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-protocol-retry-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "protocol-retry"
    });
    const adapter = new RepairingProtocolOnRetryAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033000-protocol-retry";

    await expect(orchestrator.handleRequest({
      request: "实现可恢复的审查协议",
      cwd: root
    })).rejects.toThrow("Critic approved with unresolved blocking findings: C-001");

    const result = await orchestrator.retryTask({ taskId, cwd: root });

    expect(result.taskId).toBe(taskId);
    expect(adapter.criticRuns).toBe(2);
    expect(await readTextIfExists(join(root, "protocol-retry.txt"))).toBe("ready\n");
  });

  it("uses current feature worklog in supervisor summaries instead of stale actor worker artifacts", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-feature-summary-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const task = await manager.createTask({
      request: "Build it.",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    await writeText(join(task.dir, "judge-mock", "requirements.md"), "# Requirements\n\n- Current requirements.\n");
    await writeText(join(task.dir, "actor-mock", "worklog.md"), "STALE_ACTOR_WORKLOG");
    await writeText(join(task.dir, "critic-mock", "review.md"), "STALE_CRITIC_REVIEW");
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new FeatureOnlyWorklogAdapter()]]));

    await orchestrator.handleTaskTurn({
      taskId: task.id,
      request: "继续优化",
      cwd: root
    });

    const summary = await readTextIfExists(join(task.dir, "turns", "0002", "supervisor-summary.md"));
    const decisions = await readTextIfExists(join(task.dir, "features", "0002", "decisions.md"));
    expect(summary).toContain("CURRENT_FEATURE_WORKLOG");
    expect(summary).toContain("CURRENT_CRITIC_REVIEW");
    expect(summary).not.toContain("STALE_ACTOR_WORKLOG");
    expect(summary).not.toContain("STALE_CRITIC_REVIEW");
    expect(decisions).toContain("CURRENT_FEATURE_WORKLOG");
    expect(decisions).not.toContain("STALE_ACTOR_WORKLOG");
  });

  it("uses current turn requirements in supervisor summaries when Judge writes there", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-turn-requirements-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new TurnRequirementsJudgeAdapter()]]));

    const result = await orchestrator.handleRequest({
      request: "做个俄罗斯方块的游戏",
      cwd: root
    });

    const taskDir = join(root, ".parallel-codex", "sessions", result.taskId ?? "");
    const summary = await readTextIfExists(join(taskDir, "turns", "0001", "supervisor-summary.md"));
    expect(summary).toContain("TURN_ONLY_REQUIREMENTS");
    expect(summary).not.toContain("Requirements:\n(empty)");
  });

  it("keeps historical worker artifacts immutable and excludes them from a fresh turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-clear-artifacts-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const task = await manager.createTask({
      request: "Build it.",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    await writeText(join(task.dir, "judge-mock", "requirements.md"), "# Requirements\n\n- Current requirements.\n");
    await writeText(join(task.dir, "actor-mock", "worklog.md"), "STALE_ACTOR_WORKLOG");
    await writeText(join(task.dir, "actor-mock", "patch.diff"), "STALE_PATCH");
    await writeText(join(task.dir, "critic-mock", "review.md"), "STALE_CRITIC_REVIEW");
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new NoArtifactAdapter()]]));

    await orchestrator.handleTaskTurn({
      taskId: task.id,
      request: "继续优化",
      cwd: root
    });

    const summary = await readTextIfExists(join(task.dir, "turns", "0002", "supervisor-summary.md"));
    expect(await readTextIfExists(join(task.dir, "actor-mock", "worklog.md"))).toBe("STALE_ACTOR_WORKLOG");
    expect(await readTextIfExists(join(task.dir, "actor-mock", "patch.diff"))).toBe("STALE_PATCH");
    expect(await readTextIfExists(join(task.dir, "critic-mock", "review.md"))).toBe("STALE_CRITIC_REVIEW");
    expect(await readTextIfExists(join(task.dir, "actor-mock-0002", "worklog.md"))).toBe("");
    expect(await readTextIfExists(join(task.dir, "actor-mock-0002", "patch.diff"))).toBe("");
    expect(await readTextIfExists(join(task.dir, "critic-mock-0002", "review.md"))).toContain("APPROVED");
    expect(summary).not.toContain("STALE_ACTOR_WORKLOG");
    expect(summary).not.toContain("STALE_PATCH");
    expect(summary).not.toContain("STALE_CRITIC_REVIEW");
  });

  it("continues task turns under the workspace session root when app root differs", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-app-root-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-workspace-root-"));
    const config = mockConfig(appRoot);
    const manager = new SessionManager({
      projectRoot: workspaceRoot,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]));
    const task = await manager.createTask({
      request: "做个俄罗斯方块的游戏",
      cwd: workspaceRoot,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });

    await orchestrator.handleTaskTurn({
      taskId: task.id,
      request: "键盘能改不",
      cwd: workspaceRoot
    });

    expect(await pathExists(join(workspaceRoot, ".parallel-codex", "sessions", task.id, "turns", "0002", "user.md"))).toBe(true);
    expect(await pathExists(join(appRoot, ".parallel-codex", "sessions", task.id, "turns", "0001", "user.md"))).toBe(false);
  });

  it("answers active task questions through the persistent Main session without starting a worker turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-task-question-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const task = await manager.createTask({
      request: "优化得分",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    await manager.updateTaskStatus(task, "failed");
    await writeJson(join(task.dir, "critic-mock", "status.json"), {
      worker_id: "critic-mock",
      role: "critic",
      engine: "mock",
      state: "failed",
      phase: "process-idle-timeout",
      last_event_at: "2026-06-30T03:35:00.000Z",
      summary: "mock produced no output for 300000ms"
    });
    await writeText(
      join(task.dir, "critic-mock", "output.log"),
      "$ mock critic\n\nProcess idle timed out after 300000ms\n"
    );
    await writeText(
      join(task.dir, "turns", "0001", "supervisor-summary.md"),
      "# Summary\n\nThe critic timed out while reviewing the scoring change.\n"
    );
    await manager.appendChatMessage({ from: "user", text: "这个任务关注得分", taskId: task.id });
    await manager.appendChatMessage({ from: "system", text: "已记录得分任务上下文", taskId: task.id });
    await manager.appendChatMessage({ from: "user", text: "普通聊天不应进入任务" });
    await manager.appendChatMessage({ from: "user", text: "原因呢超时", taskId: task.id });

    const first = await orchestrator.answerTaskQuestion({
      taskId: task.id,
      request: "原因呢超时",
      cwd: root
    });
    const second = await orchestrator.answerTaskQuestion({
      taskId: task.id,
      request: "怎么修复",
      cwd: root
    });

    expect(first.mode).toBe("simple");
    expect(first.taskId).toBe(task.id);
    expect(first.summary).toBe("Mock simple response for: 原因呢超时");
    expect(first.workers.map((worker) => worker.id)).toEqual(["main-mock"]);
    expect(second.summary).toBe("Mock simple response for: 怎么修复");
    expect(adapter.runs.map((run) => run.role)).toEqual(["main", "main"]);
    expect(adapter.runs[0]?.prompt).toContain("# Active task context");
    expect(adapter.runs[0]?.prompt).toContain(`Active task: ${task.id}`);
    expect(adapter.runs[0]?.prompt).toContain("Task status: failed");
    expect(adapter.runs[0]?.prompt).toContain("Critic (mock): failed/process-idle-timeout");
    expect(adapter.runs[0]?.prompt).toContain("Process idle timed out after 300000ms");
    expect(adapter.runs[0]?.prompt).toContain("0001: # Summary The critic timed out while reviewing the scoring change.");
    expect(adapter.runs[0]?.prompt).toContain("User: 这个任务关注得分");
    expect(adapter.runs[0]?.prompt).toContain("Assistant: 已记录得分任务上下文");
    expect(adapter.runs[0]?.prompt).not.toContain("普通聊天不应进入任务");
    expect(adapter.runs[0]?.prompt).toContain("# Extended conversation memory");
    expect(adapter.runs[0]?.prompt).toContain(`Scope: records whose task_id exactly equals ${JSON.stringify(task.id)}.`);
    expect(adapter.runs[0]?.prompt).toContain("User request:\n原因呢超时");
    expect(adapter.runs[0]?.nativeSession).toBeNull();
    expect(adapter.runs[1]?.nativeSession?.session_id).toBe("mock-main-mock");
    expect(await pathExists(join(task.dir, "turns", "0002", "user.md"))).toBe(false);
    const archive = await readTextIfExists(join(
      root,
      ".parallel-codex",
      "sessions",
      "main",
      "main-mock",
      "conversation.jsonl"
    ));
    expect(archive).toContain("这个任务关注得分");
    expect(archive).toContain("已记录得分任务上下文");
    expect(archive).not.toContain("普通聊天不应进入任务");
  });

  it("keeps the root turn and recent twenty-turn task memory after native session rollover", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-long-task-memory-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir
    });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const task = await manager.createTask({
      request: "建立长期任务根需求",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    for (let turn = 1; turn <= 25; turn += 1) {
      const turnId = String(turn).padStart(4, "0");
      await writeText(
        join(task.dir, "turns", turnId, "supervisor-summary.md"),
        `MEMORY_TURN_${turnId} completed decision ${turn}`
      );
    }

    await orchestrator.answerTaskQuestion({
      taskId: task.id,
      request: "恢复长期任务记忆",
      cwd: root
    });

    const prompt = adapter.runs[0]?.prompt ?? "";
    expect(prompt).toContain("0001: MEMORY_TURN_0001");
    expect(prompt).toContain("0007: MEMORY_TURN_0007");
    expect(prompt).toContain("0025: MEMORY_TURN_0025");
    expect(prompt).not.toContain("0006: MEMORY_TURN_0006");
    expect(prompt).toContain("history: 5 intermediate turn summaries omitted inline");
    expect(prompt).toContain(join(task.dir, "turns"));
  });

  it("answers task questions from the latest turn worker evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-task-question-latest-worker-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "latest-worker"
    });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const task = await manager.createTask({
      request: "优化得分",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    await writeJson(join(task.dir, "actor-mock", "status.json"), {
      worker_id: "actor-mock",
      role: "actor",
      engine: "mock",
      state: "done",
      phase: "process-exited",
      last_event_at: "2026-06-30T03:31:00.000Z",
      summary: "first turn actor completed"
    });
    await writeText(join(task.dir, "actor-mock", "output.log"), "FIRST_TURN_ONLY\n");
    await writeJson(join(task.dir, "actor-mock-0002", "status.json"), {
      worker_id: "actor-mock-0002",
      role: "actor",
      engine: "mock",
      state: "failed",
      phase: "process-idle-timeout",
      last_event_at: "2026-06-30T03:35:00.000Z",
      summary: "second turn actor timed out"
    });
    await writeText(join(task.dir, "actor-mock-0002", "output.log"), "SECOND_TURN_TIMEOUT\n");

    await orchestrator.answerTaskQuestion({
      taskId: task.id,
      request: "现在为什么失败",
      cwd: root
    });

    expect(adapter.runs[0]?.prompt).toContain("Actor (mock): failed/process-idle-timeout");
    expect(adapter.runs[0]?.prompt).toContain("SECOND_TURN_TIMEOUT");
    expect(adapter.runs[0]?.prompt).not.toContain("FIRST_TURN_ONLY");
  });

  it("skips corrupt worker status files when answering active task questions", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-task-question-corrupt-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const task = await manager.createTask({
      request: "优化得分",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    await manager.updateTaskStatus(task, "failed");
    await writeText(join(task.dir, "actor-mock", "status.json"), "{");
    await writeJson(join(task.dir, "critic-mock", "status.json"), {
      worker_id: "critic-mock",
      role: "critic",
      engine: "mock",
      state: "failed",
      phase: "process-idle-timeout",
      last_event_at: "2026-06-30T03:35:00.000Z",
      summary: "mock produced no output for 300000ms"
    });

    const result = await orchestrator.answerTaskQuestion({
      taskId: task.id,
      request: "原因呢超时",
      cwd: root
    });

    expect(result.summary).toBe("Mock simple response for: 原因呢超时");
    expect(adapter.runs[0]?.prompt).toContain("Critic (mock): failed/process-idle-timeout");
    expect(adapter.runs[0]?.prompt).toContain("mock produced no output for 300000ms");
    expect(adapter.runs[0]?.prompt).not.toContain("Actor (mock)");
  });

  it("skips corrupt task metadata when answering active task questions", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-task-question-corrupt-meta-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const task = await manager.createTask({
      request: "优化得分",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    await manager.updateTaskStatus(task, "failed");
    await writeJson(join(task.dir, "critic-mock", "status.json"), {
      worker_id: "critic-mock",
      role: "critic",
      engine: "mock",
      state: "failed",
      phase: "process-idle-timeout",
      last_event_at: "2026-06-30T03:35:00.000Z",
      summary: "mock produced no output for 300000ms"
    });
    await writeText(join(task.dir, "meta.json"), "{");

    const result = await orchestrator.answerTaskQuestion({
      taskId: task.id,
      request: "原因呢超时",
      cwd: root
    });

    expect(result.summary).toBe("Mock simple response for: 原因呢超时");
    expect(adapter.runs[0]?.prompt).toContain(`Active task: ${task.id}`);
    expect(adapter.runs[0]?.prompt).toContain("Task status: unavailable");
    expect(adapter.runs[0]?.prompt).toContain("Critic (mock): failed/process-idle-timeout");
    expect(adapter.runs[0]?.prompt).toContain("mock produced no output for 300000ms");
  });

  it("routes active task follow-ups through the Codex semantic router", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-follow-up-router-"));
    const config = mockConfig(root);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const task = await manager.createTask({
      request: "优化得分",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]), async (prompt) =>
      JSON.stringify({
        mode: prompt.includes("改成不用 Docker") ? "complex" : "simple",
        reason: "mock semantic follow-up route"
      })
    );

    const simple = await orchestrator.routeTaskFollowUp({
      taskId: task.id,
      request: "原因呢超时",
      cwd: root
    });
    expect(simple).toMatchObject({
      mode: "simple",
      taskId: null
    });
    expect(await pathExists(join(task.dir, "latest-route.json"))).toBe(false);
    await orchestrator.answerTaskQuestion({
      taskId: task.id,
      request: "原因呢超时",
      cwd: root,
      route: simple.route
    });
    await expect(readJson(join(task.dir, "latest-route.json"), RouteDecisionSchema)).resolves.toMatchObject({
      mode: "simple",
      source: "codex"
    });
    const complex = await orchestrator.routeTaskFollowUp({
      taskId: task.id,
      request: "那改成不用 Docker 评测呢",
      cwd: root
    });
    expect(complex).toMatchObject({
      mode: "complex",
      taskId: task.id
    });
    await expect(readJson(join(task.dir, "latest-route.json"), RouteDecisionSchema)).resolves.toMatchObject({
      mode: "simple"
    });
    await orchestrator.handleTaskTurn({
      taskId: task.id,
      request: "那改成不用 Docker 评测呢",
      cwd: root,
      route: complex.route
    });
    await expect(readJson(join(task.dir, "latest-route.json"), RouteDecisionSchema)).resolves.toMatchObject({
      mode: "complex",
      source: "codex"
    });
  });

  it("uses a short safe fallback for active task follow-ups when Codex routing fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-follow-up-fallback-"));
    const config = mockConfig(root);
    config.router.defaultMode = "auto";
    config.router.codex.timeoutMs = 120000;
    config.router.codex.followUpTimeoutMs = 20000;
    config.router.codex.env = {
      HTTPS_PROXY: "http://user:secret@127.0.0.1:7890"
    };
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const task = await manager.createTask({
      request: "实现俄罗斯方块",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    let seenTimeout = 0;
    let seenFallback = "";
    let routeStart: unknown;
    const routeProgress: string[] = [];
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async (_prompt, routeConfig) => {
        seenTimeout = routeConfig.router.codex.timeoutMs;
        seenFallback = routeConfig.router.codex.fallback;
        throw new Error("router transport unavailable");
      }
    );

    const result = await orchestrator.routeTaskFollowUp({
      taskId: task.id,
      request: "你好",
      cwd: root,
      onRouteStart: (state: unknown) => {
        routeStart = state;
      },
      onRouteProgress: (state: { phase: string }) => {
        routeProgress.push(state.phase);
      }
    });

    expect(seenTimeout).toBe(20000);
    expect(seenFallback).toBe("simple");
    expect(routeStart).toEqual({
      scope: "follow-up",
      mode: "auto",
      command: "codex",
      timeoutMs: 20000,
      firstOutputTimeoutMs: 30000,
      idleTimeoutMs: 30000,
      phase: "starting",
      attempt: 1,
      maxAttempts: 1,
      proxyConfigured: true,
      proxySource: "router-config",
      proxyVariable: "HTTPS_PROXY",
      proxyEndpoint: "127.0.0.1:7890"
    });
    expect(routeProgress).toEqual(["dispatching"]);
    expect(result).toMatchObject({
      mode: "simple",
      taskId: null,
      route: {
        mode: "simple",
        source: "fallback",
        suggested_roles: [],
        proxy_configured: true,
        proxy_source: "router-config",
        proxy_variable: "HTTPS_PROXY",
        proxy_endpoint: "127.0.0.1:7890"
      }
    });
    expect(result.reason).toContain("fallback forced simple");
  });

  it("lets an active-task fallback choose a new Parallel turn instead of silently using Main", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-follow-up-fallback-choice-"));
    const config = mockConfig(root);
    config.router.defaultMode = "auto";
    config.router.codex.followUpTimeoutMs = 20000;
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "follow-choice"
    });
    const task = await manager.createTask({
      request: "实现俄罗斯方块",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => {
        throw new Error("router transport unavailable");
      }
    );

    const result = await orchestrator.routeTaskFollowUp({
      taskId: task.id,
      request: "改成不用 Docker",
      cwd: root,
      onRouteFallback: async () => "parallel"
    });

    expect(result).toMatchObject({
      mode: "complex",
      taskId: task.id,
      route: {
        mode: "complex",
        source: "fallback",
        router_fallback_resolution: "parallel"
      }
    });
    expect(await pathExists(join(task.dir, "latest-route.json"))).toBe(false);
    await orchestrator.handleTaskTurn({
      taskId: task.id,
      request: "改成不用 Docker",
      cwd: root,
      route: result.route
    });
    await expect(readJson(join(task.dir, "latest-route.json"), RouteDecisionSchema)).resolves.toMatchObject({
      mode: "complex",
      router_fallback_resolution: "parallel"
    });
  });

  it("answers a directly handled simple task turn through Main without appending a worker turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-direct-simple-turn-"));
    const config = mockConfig(root);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const task = await manager.createTask({
      request: "实现俄罗斯方块",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    const adapter = new CapturingAdapter();
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", adapter]]),
      async () => JSON.stringify({ mode: "simple", reason: "Conversational follow-up." })
    );

    const result = await orchestrator.handleTaskTurn({
      taskId: task.id,
      request: "你好",
      cwd: root
    });

    expect(result.mode).toBe("simple");
    expect(adapter.runs.map((run) => run.role)).toEqual(["main"]);
    expect(await pathExists(join(task.dir, "turns", "0002"))).toBe(false);
    expect(await pathExists(join(task.dir, "actor-mock"))).toBe(false);
  });

  it("reuses the precomputed complex follow-up decision when starting the task turn", async () => {
    const appRoot = await mkdtemp(join(tmpdir(), "pct-orch-follow-up-once-app-"));
    const workspaceRoot = await mkdtemp(join(tmpdir(), "pct-orch-follow-up-once-workspace-"));
    const routerCwdRoot = join(appRoot, ".parallel-codex", "router");
    const config = mockConfig(appRoot);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: workspaceRoot,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    let routeCalls = 0;
    const orchestrator = new Orchestrator(
      config,
      manager,
      new Map([["mock", new MockWorkerAdapter()]]),
      async () => {
        routeCalls += 1;
        return JSON.stringify({ mode: "complex", reason: "Project work needs the pair." });
      },
      routerCwdRoot
    );
    const initial = await orchestrator.handleRequest({
      request: "实现计分功能",
      cwd: workspaceRoot
    });
    const followUp = await orchestrator.routeTaskFollowUp({
      taskId: initial.taskId ?? "",
      request: "再增加等级速度",
      cwd: workspaceRoot
    });
    const precomputedRoute = (
      followUp as typeof followUp & { route?: unknown }
    ).route;

    await orchestrator.handleTaskTurn({
      taskId: initial.taskId ?? "",
      request: "再增加等级速度",
      cwd: workspaceRoot,
      route: precomputedRoute
    } as Parameters<Orchestrator["handleTaskTurn"]>[0]);

    expect(routeCalls).toBe(2);
    const auditLines = (await readTextIfExists(join(routerCwdRoot, "routes.jsonl")))
      .trim()
      .split("\n")
      .filter(Boolean);
    expect(auditLines).toHaveLength(2);
  });

  it("routes active task follow-ups using only the current user request", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-follow-up-request-only-"));
    const config = mockConfig(root);
    config.router.defaultMode = "auto";
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "a1b2"
    });
    const task = await manager.createTask({
      request: "优化得分",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Requires workers.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    let seenPrompt = "";
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]), async (prompt) => {
      seenPrompt = prompt;
      return JSON.stringify({
        mode: "simple",
        reason: "mock request-only follow-up route"
      });
    });

    await orchestrator.routeTaskFollowUp({
      taskId: task.id,
      request: "原因呢超时",
      cwd: root
    });

    expect(seenPrompt).toContain("原因呢超时");
    expect(seenPrompt).not.toContain(task.id);
    expect(seenPrompt).not.toContain("Task status");
    expect(seenPrompt).not.toContain(root);
  });

  it("stops complex flow when a worker fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-failure-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "fail"
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new FailingJudgeAdapter()]]));

    await expect(
      orchestrator.handleRequest({
        request: "做个俄罗斯方块的游戏",
        cwd: root
      })
    ).rejects.toThrow("judge-mock failed with exit code 2");

    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033000-fail");
    expect(await pathExists(join(taskDir, "critic-mock"))).toBe(false);
    const meta = await readJson(join(taskDir, "meta.json"), TaskMetaSchema);
    expect(meta.status).toBe("failed");
  });

  it("stops before Critic when a timed-out worker handles SIGTERM with exit code zero", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-logical-worker-failure-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:00.000Z"),
      randomId: () => "logical-failure"
    });
    const script = [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const role = process.env.PARALLEL_CODEX_ROLE;",
      "const dir = process.env.PARALLEL_CODEX_FILES_DIR;",
      "process.stdin.resume();",
      "process.stdin.on('end', () => {",
      "  if (role === 'judge') {",
      "    fs.writeFileSync(path.join(dir, 'requirements.md'), '# Requirements\\n\\n- [R-001] Preserve watchdog failures.\\n');",
      "    fs.writeFileSync(path.join(dir, 'plan.md'), '# Plan\\n\\n1. [P-001] Run the Actor.\\n');",
      "    fs.writeFileSync(path.join(dir, 'acceptance.md'), '# Acceptance\\n\\n- [A-001] [R-001] A timed-out Actor blocks Critic.\\n');",
      "    fs.writeFileSync(path.join(dir, 'actor-brief.md'), '# Actor Brief\\n\\nImplement the requested behavior.\\n');",
      "    fs.writeFileSync(path.join(dir, 'critic-brief.md'), '# Critic Brief\\n\\nReview only successful Actor work.\\n');",
      "    return;",
      "  }",
      "  if (role === 'actor') {",
      "    fs.writeFileSync(path.join(dir, 'worklog.md'), '# Worklog\\n\\nActor reached the deadline.\\n');",
      "    process.on('SIGTERM', () => process.exit(0));",
      "    setInterval(() => {}, 1000);",
      "    return;",
      "  }",
      "  fs.writeFileSync(path.join(dir, 'review.md'), 'APPROVED\\n');",
      "});"
    ].join("");
    const adapter = new ProcessWorkerAdapter(process.execPath, ["-e", script], "mock", {
      timeoutMs: 800
    });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));

    await expect(orchestrator.handleRequest({
      request: "实现一个不能忽略超时的功能",
      cwd: root
    })).rejects.toThrow("actor-mock failed during process-timeout");

    const taskDir = join(root, ".parallel-codex", "sessions", "task-20260630-033000-logical-failure");
    expect(await pathExists(join(taskDir, "critic-mock"))).toBe(false);
    await expect(readJson(join(taskDir, "actor-mock", "status.json"), WorkerStatusSchema)).resolves.toMatchObject({
      state: "failed",
      phase: "process-timeout"
    });
    await expect(readJson(join(taskDir, "meta.json"), TaskMetaSchema)).resolves.toMatchObject({
      status: "failed"
    });
    await expect(orchestrator.canRetryTask("task-20260630-033000-logical-failure")).resolves.toBe(true);
  }, 5000);

  it("converges the task and releases its lease when feature failure persistence also fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-failure-convergence-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:30:30.000Z"),
      randomId: () => "failure-convergence"
    });
    const adapter = new RejectingParallelActorWithBrokenFeatureStatusAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033030-failure-convergence";
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);

    const failure = await orchestrator.handleRequest({
      request: "实现故障后仍可恢复的功能",
      cwd: root
    }).then(() => null, (error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("actor adapter finalization failed");
    expect((failure as Error).message).toContain("state convergence failed");
    expect((failure as Error).message).toContain("EISDIR");
    expect((failure as Error).cause).toBeInstanceOf(AggregateError);
    expect(((failure as Error).cause as AggregateError).errors).toHaveLength(2);

    await expect(readJson(join(taskDir, "meta.json"), TaskMetaSchema)).resolves.toMatchObject({
      status: "failed"
    });
    await expect(orchestrator.canRetryTask(taskId)).resolves.toBe(true);
    await expect(orchestrator.taskState(taskId)).resolves.toBe("failed");
    expect(JSON.parse(await readTextIfExists(
      join(taskDir, "features", "0001-healthy", "status.json")
    ))).toMatchObject({ state: "failed" });
    expect(await pathExists(taskRunOwnerPath(taskDir))).toBe(false);

    await rm(join(taskDir, "features", "0001-broken", "status.json"), { recursive: true });
    const retried = await orchestrator.retryTask({ taskId, cwd: root });

    expect(retried.mode).toBe("complex");
    expect(adapter.sawFirstAttemptEvidenceOnRetry).toBe(true);
    expect(adapter.retriedNativeSessionId).toBe("failure-convergence-actor-session");
    expect(adapter.actorRuns).toEqual({ broken: 2, healthy: 1 });
    await expect(readJson(join(taskDir, "meta.json"), TaskMetaSchema)).resolves.toMatchObject({
      status: "done"
    });
    await expect(orchestrator.taskState(taskId)).resolves.toBe("done");
  });

  it("retries a failed task in the same task and turn with its native worker session", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-retry-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:00.000Z"),
      randomId: () => "retry"
    });
    const adapter = new RetryOnceActorAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033100-retry";

    await expect(
      orchestrator.handleRequest({
        request: "实现一个可玩的俄罗斯方块",
        cwd: root
      })
    ).rejects.toThrow("actor-mock failed with exit code 2");

    const taskDir = join(root, ".parallel-codex", "sessions", taskId);
    const turnDir = join(taskDir, "turns", "0001");
    await writeText(join(turnDir, "requirements.md"), "# Requirements\n\n- Build the game.\n");
    await writeText(join(turnDir, "plan.md"), "# Plan\n\n1. Implement the game.\n");
    await writeText(join(turnDir, "acceptance.md"), "# Acceptance\n\n- The smoke test passes.\n");
    await writeText(join(turnDir, "judge-validation.json"), "");
    await writeJson(join(taskDir, "latest-route.json"), RouteDecisionSchema.parse({
      mode: "simple",
      reason: "A later task question.",
      source: "codex",
      duration_ms: 9000,
      suggested_roles: []
    }));

    const resumedManager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:10.000Z")
    });
    const resumedOrchestrator = new Orchestrator(config, resumedManager, new Map([["mock", adapter]]));
    const result = await resumedOrchestrator.retryTask({ taskId, cwd: root });
    const meta = await readJson(join(taskDir, "meta.json"), TaskMetaSchema);
    const latestRoute = await readJson(join(taskDir, "latest-route.json"), RouteDecisionSchema);

    expect(result.taskId).toBe(taskId);
    expect(meta.status).toBe("done");
    expect(latestRoute).toMatchObject({ mode: "complex", source: "forced" });
    expect(adapter.actorRuns).toBe(2);
    expect(adapter.judgeRuns).toBe(1);
    expect(adapter.actorNativeSessions).toEqual([null, "retry-actor-session"]);
    expect(JSON.parse(await readTextIfExists(join(turnDir, "judge-validation.json")))).toMatchObject({
      state: "valid",
      contract: {
        requirements: [{ id: "R-001", text: "Build the game." }],
        plan: [{ id: "P-001", text: "Implement the game." }],
        acceptance: [{ id: "A-001", text: "The smoke test passes." }]
      }
    });
    expect(await pathExists(join(taskDir, "turns", "0002"))).toBe(false);
    expect(await readTextIfExists(join(taskDir, "actor-mock", "output.log"))).toContain("FIRST_ACTOR_FAILURE");
    expect(await readTextIfExists(join(taskDir, "events.jsonl"))).toContain("task.retrying");
  });

  it("rebuilds an incomplete legacy done task from its integrated checkpoint", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-recover-incomplete-done-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:05.000Z"),
      randomId: () => "incomplete-done"
    });
    const firstAdapter = new CapturingAdapter();
    const firstOrchestrator = new Orchestrator(config, manager, new Map([["mock", firstAdapter]]));
    const first = await firstOrchestrator.handleRequest({
      request: "build recoverable completion",
      cwd: root
    });
    const taskId = first.taskId ?? "";
    const taskDir = join(root, config.dataDir, "sessions", taskId);
    const featureDir = join(taskDir, "features", "0001-build-recoverable-completion");
    await writeText(join(taskDir, "turns", "0001", "supervisor-summary.md"), "");
    await writeText(join(featureDir, "decisions.md"), "");
    const featureStatus = JSON.parse(await readTextIfExists(join(featureDir, "status.json")));
    await writeJson(join(featureDir, "status.json"), { ...featureStatus, state: "integrating" });

    const resumedManager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:15.000Z")
    });
    await expect(resumedManager.reconcileInterruptedTasks()).resolves.toEqual([
      expect.objectContaining({ taskId, previousState: "done", featuresRecovered: 1 })
    ]);
    const resumedAdapter = new CapturingAdapter();
    const resumedOrchestrator = new Orchestrator(
      config,
      resumedManager,
      new Map([["mock", resumedAdapter]])
    );

    const recovered = await resumedOrchestrator.retryTask({ taskId, cwd: root });

    expect(recovered.summary).toContain("Complex task completed.");
    expect(resumedAdapter.runs).toHaveLength(0);
    expect(await readTextIfExists(join(taskDir, "turns", "0001", "supervisor-summary.md"))).toContain(
      "Complex task completed."
    );
    expect(await readTextIfExists(join(featureDir, "decisions.md"))).toContain("APPROVED");
    expect(JSON.parse(await readTextIfExists(join(featureDir, "status.json"))).state).toBe("approved");
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("done");
  });

  it("rejects a concurrent retry while another TUI owns the task", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-live-owner-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:11.000Z"),
      randomId: () => "owned"
    });
    const task = await manager.createTask({
      request: "实现并行功能",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Project work.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    await manager.updateTaskStatus(task, "failed");
    const lease = await claimTaskRunLease(task.dir, { ownerId: "other-live-tui" });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]));

    try {
      await expect(orchestrator.retryTask({ taskId: task.id, cwd: root }))
        .rejects.toThrow("Task is already running in another parallel-codex-tui process");
      expect(await pathExists(join(task.dir, "turns", "0002"))).toBe(false);
    } finally {
      await lease.release();
    }
  });

  it("retries a failed single-feature Critic without rerunning its completed Actor", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-retry-single-critic-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:12.000Z"),
      randomId: () => "single-critic"
    });
    const adapter = new RetryOnceCriticAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033112-single-critic";

    await expect(orchestrator.handleRequest({
      request: "实现并审查单个功能",
      cwd: root
    })).rejects.toThrow("critic-mock failed with exit code 2");

    const resumedManager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:28.000Z")
    });
    const resumedOrchestrator = new Orchestrator(config, resumedManager, new Map([["mock", adapter]]));
    const result = await resumedOrchestrator.retryTask({ taskId, cwd: root });
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);
    const events = await readTextIfExists(join(taskDir, "events.jsonl"));

    expect(adapter.judgeRuns).toBe(1);
    expect(adapter.actorRuns).toBe(1);
    expect(adapter.criticRuns).toBe(2);
    expect(adapter.criticNativeSessions).toEqual([null, "retry-critic-session"]);
    expect(result.workers.map((worker) => worker.id)).not.toContain("actor-mock");
    expect(events).toContain("feature.wave_actor_checkpoints_reused");
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("done");
  });

  it("reassigns one failed Feature role to another engine without losing prior workers", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-reassign-feature-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:13.000Z"),
      randomId: () => "reassign"
    });
    const adapter = new ReassignedCriticAdapter();
    const registry = new Map<EngineName, WorkerAdapter>([
      ["mock", adapter],
      ["claude", adapter]
    ]);
    const orchestrator = new Orchestrator(config, manager, registry);
    const taskId = "task-20260630-033113-reassign";
    const featureId = "0001-build-reassignment-feature";

    await expect(orchestrator.handleRequest({
      request: "build reassignment feature",
      cwd: root
    })).rejects.toThrow("critic-mock failed with exit code 2");

    const reassigned = await orchestrator.reassignFeature({
      taskId,
      featureId,
      role: "critic",
      engine: "claude",
      model: "claude-review-v2"
    });
    expect(reassigned.assignment).toMatchObject({
      actor_engine: "mock",
      critic_engine: "claude",
      critic_model: "claude-review-v2",
      critic_override: true
    });

    const taskRoles = (await orchestrator.roleConfigurationSnapshot(taskId)).future;
    taskRoles.critic = { engine: "mock", model: "mock-task-default" };
    await orchestrator.updateRoleConfiguration({ scope: "task", taskId, roles: taskRoles });

    const result = await orchestrator.retryTask({ taskId, cwd: root });
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);
    expect(result.mode).toBe("complex");
    expect(adapter.actorRuns).toBe(1);
    expect(adapter.criticEngines).toEqual(["mock", "claude"]);
    expect(adapter.criticModels).toEqual([config.workers.mock.model.name, "claude-review-v2"]);
    expect(await readTextIfExists(join(root, "reassigned.txt"))).toBe("actor checkpoint\n");
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", featureId, "assignment.json")))).toMatchObject({
      actor_engine: "mock",
      critic_engine: "claude",
      critic_model: "claude-review-v2",
      critic_override: true
    });
    const workerIds = (await orchestrator.listTaskWorkers(taskId)).map((worker) => worker.id);
    expect(workerIds).toEqual(expect.arrayContaining([
      "actor-mock",
      "critic-mock",
      "judge-mock-final-0001"
    ]));
    expect(workerIds.some((id) => /^critic-claude-model-[a-f0-9]{8}$/.test(id))).toBe(true);
    const events = await readTextIfExists(join(taskDir, "events.jsonl"));
    expect(events).toContain("feature.assignment_changed");
    await expect(orchestrator.reassignFeature({
      taskId,
      featureId,
      role: "actor",
      engine: "claude"
    })).rejects.toThrow("only while its task is failed, cancelled, or paused");
  });

  it("rejects Feature reassignment while another TUI owns the task lease", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-reassign-owned-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:14.000Z"),
      randomId: () => "reassign-owned"
    });
    const task = await manager.createTask({
      request: "reassign a failed feature",
      cwd: root,
      route: {
        mode: "complex",
        reason: "Project work.",
        suggested_roles: ["judge", "actor", "critic"],
        judge_engine: "mock",
        actor_engine: "mock",
        critic_engine: "mock"
      }
    });
    const featureId = "0001-owned-feature";
    const featureDir = join(task.dir, "features", featureId);
    await mkdir(featureDir, { recursive: true });
    await writeJson(join(featureDir, "status.json"), {
      feature_id: featureId,
      task_id: task.id,
      turn_id: "0001",
      title: "Owned feature",
      description: "Must not change while another process owns the task",
      depends_on: [],
      state: "failed",
      updated_at: "2026-06-30T03:31:14.000Z"
    });
    await manager.updateTaskStatus(task, "failed");
    const lease = await claimTaskRunLease(task.dir, { ownerId: "other-reassign-tui" });
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", new MockWorkerAdapter()]]));

    try {
      await expect(orchestrator.reassignFeature({
        taskId: task.id,
        featureId,
        role: "critic",
        engine: "claude"
      })).rejects.toThrow("Task is already running in another parallel-codex-tui process");
      expect(await pathExists(join(featureDir, "assignment.json"))).toBe(false);
    } finally {
      await lease.release();
    }
  });

  it("retries a failed feature worker with the persisted plan and native session", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-retry-feature-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:15.000Z"),
      randomId: () => "feature"
    });
    const adapter = new RetryMultiFeatureAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033115-feature";

    await expect(orchestrator.handleRequest({
      request: "实现游戏界面、规则引擎并完成集成",
      cwd: root
    })).rejects.toThrow("actor-mock-0001-ui failed with exit code 2");

    const result = await orchestrator.retryTask({ taskId, cwd: root });
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);

    expect(result.taskId).toBe(taskId);
    expect(adapter.uiNativeSessions).toEqual([null, "retry-ui-session"]);
    expect(adapter.events.filter((event) => event === "actor:start:0001-engine")).toHaveLength(1);
    expect(result.workers.map((worker) => worker.id)).toContain("actor-mock-0001-integration");
    expect(await pathExists(join(taskDir, "turns", "0002"))).toBe(false);
    expect(await readTextIfExists(join(taskDir, "actor-mock-0001-ui", "output.log"))).toContain("FIRST_UI_FAILURE");
    expect(await readTextIfExists(join(taskDir, "turns", "0001", "feature-plan.json"))).toContain('"id": "integration"');
  });

  it("resumes a failed feature plan from its last integrated wave", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-resume-checkpoint-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:18.000Z"),
      randomId: () => "checkpoint"
    });
    const adapter = new RetryCheckpointFeatureAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033118-checkpoint";

    await expect(orchestrator.handleRequest({
      request: "依次完成基础层、界面层和最终集成",
      cwd: root
    })).rejects.toThrow("actor-mock-0001-ui failed with exit code 2");

    const taskDir = join(root, ".parallel-codex", "sessions", taskId);
    expect(await readTextIfExists(join(root, "src", "0001-foundation.txt"))).toBe("implemented 0001-foundation\n");
    expect(JSON.parse(await readTextIfExists(join(
      taskDir,
      "features",
      "0001-foundation",
      "status.json"
    )))).toMatchObject({ state: "approved" });

    const resumedManager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:29.000Z")
    });
    const resumedOrchestrator = new Orchestrator(config, resumedManager, new Map([["mock", adapter]]));
    const result = await resumedOrchestrator.retryTask({ taskId, cwd: root });
    const events = await readTextIfExists(join(taskDir, "events.jsonl"));

    expect(adapter.judgeRuns).toBe(1);
    expect(adapter.actorRuns.get("0001-foundation")).toBe(1);
    expect(adapter.actorRuns.get("0001-ui")).toBe(2);
    expect(adapter.actorRuns.get("0001-integration")).toBe(1);
    expect(adapter.uiNativeSessions).toEqual([null, "checkpoint-ui-session"]);
    expect(adapter.waveCriticRuns.get("critic-mock-wave-0001-0001")).toBe(1);
    expect(adapter.integrationSawDependencies).toBe(true);
    expect(result.workers.map((worker) => worker.id)).not.toContain("judge-mock");
    expect(result.workers.map((worker) => worker.id)).not.toContain("actor-mock-0001-foundation");
    expect(result.summary).toContain("Foundation");
    expect(result.summary).toContain("Game UI");
    expect(result.summary).toContain("Integration");
    expect(events).toContain("feature.wave_checkpoint_reused");
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("done");
    for (const featureId of ["0001-foundation", "0001-ui", "0001-integration"]) {
      expect(JSON.parse(await readTextIfExists(join(taskDir, "features", featureId, "status.json"))))
        .toMatchObject({ state: "approved" });
    }
  });

  it("recovers an integrated wave when a crash left feature states unfinished", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-recover-integrated-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:19.000Z"),
      randomId: () => "recover"
    });
    const adapter = new IntegratedCheckpointRecoveryAdapter(root);
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const initial = await orchestrator.handleRequest({ request: "并行创建 alpha 和 beta", cwd: root });
    const taskId = initial.taskId ?? "";
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);

    const meta = await readJson(join(taskDir, "meta.json"), TaskMetaSchema);
    await writeJson(join(taskDir, "meta.json"), { ...meta, status: "failed" });
    for (const featureId of ["0001-alpha", "0001-beta"]) {
      const statusPath = join(taskDir, "features", featureId, "status.json");
      const status = JSON.parse(await readTextIfExists(statusPath)) as Record<string, unknown>;
      await writeJson(statusPath, { ...status, state: "failed" });
    }

    const result = await orchestrator.retryTask({ taskId, cwd: root });
    const events = await readTextIfExists(join(taskDir, "events.jsonl"));

    expect(adapter.judgeRuns).toBe(1);
    expect(adapter.actorRuns).toBe(2);
    expect(adapter.waveCriticRuns).toBe(1);
    expect(result.workers).toEqual([]);
    expect(result.summary).toContain("Alpha");
    expect(result.summary).toContain("Beta");
    expect(events).toContain("feature.wave_checkpoint_recovered");
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("done");
    for (const featureId of ["0001-alpha", "0001-beta"]) {
      expect(JSON.parse(await readTextIfExists(join(taskDir, "features", featureId, "status.json"))))
        .toMatchObject({ state: "approved" });
    }
  });

  it("recovers an integrated single feature without applying it twice", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-recover-single-integrated-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:19.500Z"),
      randomId: () => "single-recover"
    });
    const adapter = new SingleIsolationAdapter(root);
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const initial = await orchestrator.handleRequest({ request: "实现单个安全功能", cwd: root });
    const taskId = initial.taskId ?? "";
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);
    const featureStatusPath = join(taskDir, "features", "0001", "status.json");

    const meta = await readJson(join(taskDir, "meta.json"), TaskMetaSchema);
    const featureStatus = JSON.parse(await readTextIfExists(featureStatusPath)) as Record<string, unknown>;
    await writeJson(join(taskDir, "meta.json"), { ...meta, status: "failed" });
    await writeJson(featureStatusPath, { ...featureStatus, state: "failed" });

    const result = await orchestrator.retryTask({ taskId, cwd: root });
    const events = await readTextIfExists(join(taskDir, "events.jsonl"));

    expect(adapter.judgeRuns).toBe(1);
    expect(adapter.actorRuns).toBe(1);
    expect(adapter.criticRuns).toBe(1);
    expect(result.workers).toEqual([]);
    expect(await readTextIfExists(join(root, "approved.txt"))).toBe("approved\n");
    expect(events).toContain("feature.wave_checkpoint_recovered");
    expect(JSON.parse(await readTextIfExists(featureStatusPath))).toMatchObject({ state: "approved" });
    expect((await readJson(join(taskDir, "meta.json"), TaskMetaSchema)).status).toBe("done");
  });

  it("retries failed Wave verification with the same Critic native session", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-retry-wave-verify-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:20.000Z"),
      randomId: () => "wave-verify"
    });
    const adapter = new RetryWaveVerificationAdapter(root);
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033120-wave-verify";

    await expect(orchestrator.handleRequest({
      request: "并行创建 alpha 和 beta",
      cwd: root
    })).rejects.toThrow("did not include APPROVED or REVISION_REQUIRED");
    expect(await pathExists(join(root, "alpha.txt"))).toBe(false);

    const result = await orchestrator.retryTask({ taskId, cwd: root });

    expect(result.taskId).toBe(taskId);
    expect(adapter.waveCriticNativeSessions).toEqual([null, "mock-critic-mock-wave-0001-0001"]);
    expect(adapter.featureActorRuns).toBe(2);
    expect(adapter.featureCriticRuns).toBe(2);
    expect(await readTextIfExists(join(root, "alpha.txt"))).toBe("alpha\n");
    expect(await readTextIfExists(join(root, "beta.txt"))).toBe("beta\n");
    expect((await readJson(join(root, ".parallel-codex", "sessions", taskId, "meta.json"), TaskMetaSchema)).status).toBe("done");
  });

  it("retries a failed follow-up turn without adding another turn or rerunning Judge", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-retry-follow-up-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:30.000Z"),
      randomId: () => "follow"
    });
    const adapter = new RetryFollowUpActorAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const initial = await orchestrator.handleRequest({ request: "实现基础游戏", cwd: root });
    const taskId = initial.taskId ?? "";

    await expect(
      orchestrator.handleTaskTurn({ taskId, request: "增加关卡速度", cwd: root })
    ).rejects.toThrow("actor-mock-0002 failed with exit code 2");

    await orchestrator.retryTask({ taskId, cwd: root });
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);

    expect(adapter.runs.filter((run) => run.role === "judge" && !isFinalJudgeRun(run))).toHaveLength(2);
    expect(adapter.runs.filter((run) => run.role === "actor")).toHaveLength(3);
    expect(adapter.runs.filter((run) => run.role === "actor").at(-1)?.nativeSession?.session_id).toBe("mock-actor-mock");
    expect(await pathExists(join(taskDir, "turns", "0002"))).toBe(true);
    expect(await pathExists(join(taskDir, "turns", "0003"))).toBe(false);
    expect(await readTextIfExists(join(taskDir, "actor-mock-0002", "output.log"))).toContain("FOLLOWUP_ACTOR_FAILURE");
  });

  it("reruns a failed follow-up Judge when no turn snapshot was produced", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-retry-follow-up-judge-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:31:31.000Z"),
      randomId: () => "follow-judge"
    });
    const adapter = new RetryFollowUpJudgeAdapter();
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const initial = await orchestrator.handleRequest({ request: "实现基础游戏", cwd: root });
    const taskId = initial.taskId ?? "";

    await expect(
      orchestrator.handleTaskTurn({ taskId, request: "改成另一个方向", cwd: root })
    ).rejects.toThrow("judge-mock-0002 failed with exit code 2");

    const result = await orchestrator.retryTask({ taskId, cwd: root });
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);

    expect(result.mode).toBe("complex");
    expect(adapter.judgeNativeSessions).toEqual([null, "mock-judge-mock", "mock-judge-mock"]);
    expect(await readTextIfExists(join(taskDir, "turns", "0002", "requirements.md"))).toContain("Mock requirements");
    expect(await pathExists(join(taskDir, "turns", "0003"))).toBe(false);
  });

  it("cancels only the selected active feature worker and leaves the live workspace untouched", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-cancel-feature-"));
    const config = mockConfig(root);
    config.orchestration.maxParallelFeatures = 2;
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:32:05.000Z"),
      randomId: () => "feature-cancel"
    });
    const script = [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const role = process.env.PARALLEL_CODEX_ROLE;",
      "const workerId = process.env.PARALLEL_CODEX_WORKER_ID;",
      "const filesDir = process.env.PARALLEL_CODEX_FILES_DIR;",
      "if (role === 'judge' && workerId.includes('-final-')) {",
      "  fs.writeFileSync(path.join(filesDir, 'final-acceptance.json'), JSON.stringify({version:1,decision:'approved',summary:'all passed',acceptance:[{criterion_id:'A-001',status:'passed',evidence:'verified'}],changed_paths:[]}));",
      "  process.exit(0);",
      "}",
      "if (role === 'judge') {",
      "  fs.writeFileSync(path.join(filesDir, 'requirements.md'), '# Requirements\\n\\n- [R-001] Implement alpha and beta.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'plan.md'), '# Plan\\n\\n1. [P-001] Implement both features.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'acceptance.md'), '# Acceptance\\n\\n- [A-001] [R-001] Both features are verified.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'actor-brief.md'), '# Actor Brief\\n\\nImplement the assigned feature.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'critic-brief.md'), '# Critic Brief\\n\\nVerify the assigned feature.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'features.json'), JSON.stringify({version:1,features:[",
      "    {id:'alpha',title:'Alpha',description:'Implement alpha',depends_on:[]},",
      "    {id:'beta',title:'Beta',description:'Implement beta',depends_on:[]}",
      "  ]}));",
      "  process.exit(0);",
      "}",
      "if (role === 'actor') {",
      "  console.log(workerId + ' started');",
      "  if (workerId.endsWith('-alpha')) setInterval(() => {}, 1000);",
      "  else setTimeout(() => { fs.writeFileSync(path.join(filesDir, 'worklog.md'), 'beta complete\\n'); process.exit(0); }, 180);",
      "}",
      "if (role === 'critic') { fs.writeFileSync(path.join(filesDir, 'review.md'), 'APPROVED\\n'); process.exit(0); }"
    ].join("");
    const adapter = new ProcessWorkerAdapter(process.execPath, ["-e", script]);
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const controllable = orchestrator as Orchestrator & {
      cancelFeature?: (taskId: string, featureId: string) => Promise<{
        requested: boolean;
        featureId: string;
        role?: string;
      }>;
    };
    const taskId = "task-20260630-033205-feature-cancel";
    let cancellation: Promise<{ requested: boolean; featureId: string; role?: string }> | null = null;

    expect(controllable.cancelFeature).toBeTypeOf("function");
    const run = orchestrator.handleRequest({
      request: "并行实现 alpha 与 beta",
      cwd: root,
      onWorker: (worker) => {
        if (worker.id === "actor-mock-0001-alpha" && !cancellation) {
          cancellation = new Promise((resolve, reject) => {
            setTimeout(() => {
              controllable.cancelFeature?.(taskId, "0001-alpha").then(resolve, reject);
            }, 80);
          });
        }
      }
    });

    await expect(run).rejects.toThrow("Feature 0001-alpha was cancelled before integration");
    await expect(cancellation).resolves.toEqual({
      requested: true,
      featureId: "0001-alpha",
      role: "actor"
    });

    const taskDir = join(root, ".parallel-codex", "sessions", taskId);
    const meta = await readJson(join(taskDir, "meta.json"), TaskMetaSchema);
    const alphaWorker = await readJson(join(taskDir, "actor-mock-0001-alpha", "status.json"), WorkerStatusSchema);
    const betaWorker = await readJson(join(taskDir, "actor-mock-0001-beta", "status.json"), WorkerStatusSchema);
    const alphaFeature = JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-alpha", "status.json"))) as { state: string };
    const betaFeature = JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-beta", "status.json"))) as { state: string };
    const events = await readTextIfExists(join(taskDir, "events.jsonl"));

    expect(meta.status).toBe("cancelled");
    expect(alphaWorker.state).toBe("cancelled");
    expect(betaWorker.state).toBe("done");
    expect(alphaFeature.state).toBe("cancelled");
    expect(betaFeature.state).toBe("failed");
    expect(events).toContain("feature.cancel_requested");
    expect(events).toContain("feature.cancelled");
    expect(await pathExists(join(taskDir, "critic-mock-0001-alpha"))).toBe(false);
    expect(await pathExists(join(taskDir, "critic-mock-0001-beta"))).toBe(false);
    expect(await pathExists(join(root, "alpha.txt"))).toBe(false);
    expect(await pathExists(join(root, "beta.txt"))).toBe(false);
    await expect(orchestrator.canRetryTask(taskId)).resolves.toBe(true);
    await expect(orchestrator.cancelFeature(taskId, "0001-alpha")).resolves.toEqual({
      requested: false,
      featureId: "0001-alpha"
    });
  });

  it("pauses one active feature and resumes only unfinished work from the same task", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-pause-feature-"));
    const config = mockConfig(root);
    config.orchestration.maxParallelFeatures = 2;
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:32:06.000Z"),
      randomId: () => "feature-pause"
    });
    const script = [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const role = process.env.PARALLEL_CODEX_ROLE;",
      "const workerId = process.env.PARALLEL_CODEX_WORKER_ID;",
      "const filesDir = process.env.PARALLEL_CODEX_FILES_DIR;",
      "if (role === 'judge' && workerId.includes('-final-')) {",
      "  fs.writeFileSync(path.join(filesDir, 'final-acceptance.json'), JSON.stringify({version:1,decision:'approved',summary:'all passed',acceptance:[{criterion_id:'A-001',status:'passed',evidence:'verified'}],changed_paths:[]}));",
      "  process.exit(0);",
      "}",
      "if (role === 'judge') {",
      "  fs.writeFileSync(path.join(filesDir, 'requirements.md'), '# Requirements\\n\\n- [R-001] Implement alpha and beta.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'plan.md'), '# Plan\\n\\n1. [P-001] Implement both features.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'acceptance.md'), '# Acceptance\\n\\n- [A-001] [R-001] Both features are verified.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'actor-brief.md'), '# Actor Brief\\n\\nImplement the assigned feature.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'critic-brief.md'), '# Critic Brief\\n\\nVerify the assigned feature.\\n');",
      "  fs.writeFileSync(path.join(filesDir, 'features.json'), JSON.stringify({version:1,features:[",
      "    {id:'alpha',title:'Alpha',description:'Implement alpha',depends_on:[]},",
      "    {id:'beta',title:'Beta',description:'Implement beta',depends_on:[]}",
      "  ]}));",
      "  process.exit(0);",
      "}",
      "if (role === 'actor') {",
      "  const countPath = path.join(filesDir, 'run-count.txt');",
      "  const count = (fs.existsSync(countPath) ? Number(fs.readFileSync(countPath, 'utf8')) : 0) + 1;",
      "  fs.writeFileSync(countPath, String(count));",
      "  console.log(workerId + ' run ' + count);",
      "  if (workerId.endsWith('-alpha') && count === 1) setInterval(() => {}, 1000);",
      "  else setTimeout(() => { fs.writeFileSync(path.join(filesDir, 'worklog.md'), workerId + ' complete\\n'); process.exit(0); }, 180);",
      "}",
      "if (role === 'critic') { fs.writeFileSync(path.join(filesDir, 'review.md'), 'APPROVED\\n'); process.exit(0); }"
    ].join("");
    const adapter = new ProcessWorkerAdapter(process.execPath, ["-e", script]);
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033206-feature-pause";
    const taskDir = join(root, ".parallel-codex", "sessions", taskId);
    let pause: Promise<{ requested: boolean; featureId: string; role?: string }> | null = null;

    const run = orchestrator.handleRequest({
      request: "并行实现 alpha 与 beta，暂停后继续",
      cwd: root,
      onWorker: (worker) => {
        if (worker.id === "actor-mock-0001-alpha" && !pause) {
          pause = (async () => {
            const countPath = join(taskDir, "actor-mock-0001-alpha", "run-count.txt");
            for (let attempt = 0; attempt < 100; attempt += 1) {
              if (await pathExists(countPath)) {
                return orchestrator.pauseFeature(taskId, "0001-alpha");
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            throw new Error("Timed out waiting for the alpha Actor to start");
          })();
        }
      }
    });

    await expect(run).rejects.toThrow("Feature 0001-alpha was paused before integration");
    await expect(pause).resolves.toEqual({
      requested: true,
      featureId: "0001-alpha",
      role: "actor"
    });

    await expect(readJson(join(taskDir, "meta.json"), TaskMetaSchema)).resolves.toMatchObject({ status: "paused" });
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-alpha", "status.json")))).toMatchObject({ state: "paused" });
    expect(JSON.parse(await readTextIfExists(join(taskDir, "features", "0001-beta", "status.json")))).toMatchObject({ state: "actor_done" });
    expect(await readTextIfExists(join(taskDir, "actor-mock-0001-alpha", "run-count.txt"))).toBe("1");
    expect(await readTextIfExists(join(taskDir, "actor-mock-0001-beta", "run-count.txt"))).toBe("1");
    await expect(orchestrator.canRetryTask(taskId)).resolves.toBe(true);

    const resumed = await orchestrator.resumeFeature({ taskId, featureId: "0001-alpha", cwd: root });
    expect(resumed.mode).toBe("complex");
    await expect(readJson(join(taskDir, "meta.json"), TaskMetaSchema)).resolves.toMatchObject({ status: "done" });
    expect(await readTextIfExists(join(taskDir, "actor-mock-0001-alpha", "run-count.txt"))).toBe("2");
    expect(await readTextIfExists(join(taskDir, "actor-mock-0001-beta", "run-count.txt"))).toBe("1");
    const events = await readTextIfExists(join(taskDir, "events.jsonl"));
    expect(events).toContain("feature.pause_requested");
    expect(events).toContain("feature.paused");
    expect(events).toContain("feature.resume_requested");
    expect(events).toContain("feature.wave_actor_checkpoints_reused");
  });

  it("marks an interrupted task cancelled and does not start the next worker", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-orch-cancel-"));
    const config = mockConfig(root);
    const manager = new SessionManager({
      projectRoot: root,
      dataDir: config.dataDir,
      now: () => new Date("2026-06-30T03:32:00.000Z"),
      randomId: () => "stop"
    });
    const controller = new AbortController();
    const script = [
      "const role = process.env.PARALLEL_CODEX_ROLE;",
      "console.log(role + ' ready');",
      "if (role === 'judge') {",
      "  const fs = require('node:fs');",
      "  const path = require('node:path');",
      "  const dir = process.env.PARALLEL_CODEX_FILES_DIR;",
      "  fs.writeFileSync(path.join(dir, 'requirements.md'), '# Requirements\\n\\n- [R-001] Run a cancellable Actor.\\n');",
      "  fs.writeFileSync(path.join(dir, 'plan.md'), '# Plan\\n\\n1. [P-001] Start the Actor.\\n');",
      "  fs.writeFileSync(path.join(dir, 'acceptance.md'), '# Acceptance\\n\\n- [A-001] [R-001] Cancellation stops the Actor.\\n');",
      "  fs.writeFileSync(path.join(dir, 'actor-brief.md'), '# Actor Brief\\n\\nImplement the requested behavior.\\n');",
      "  fs.writeFileSync(path.join(dir, 'critic-brief.md'), '# Critic Brief\\n\\nVerify cancellation behavior.\\n');",
      "}",
      "if (role === 'actor') setInterval(() => {}, 1000);"
    ].join("");
    const adapter = new ProcessWorkerAdapter(process.execPath, ["-e", script]);
    const orchestrator = new Orchestrator(config, manager, new Map([["mock", adapter]]));
    const taskId = "task-20260630-033200-stop";

    await expect(
      orchestrator.handleRequest({
        request: "实现一个可取消的俄罗斯方块任务",
        cwd: root,
        signal: controller.signal,
        onWorker: (worker) => {
          if (worker.role === "actor") {
            setTimeout(() => controller.abort(), 80);
          }
        }
      })
    ).rejects.toMatchObject({ name: "AbortError", message: "Request cancelled." });

    const taskDir = join(root, ".parallel-codex", "sessions", taskId);
    const meta = await readJson(join(taskDir, "meta.json"), TaskMetaSchema);
    const actorStatus = await readJson(join(taskDir, "actor-mock", "status.json"), WorkerStatusSchema);
    expect(meta.status).toBe("cancelled");
    expect(actorStatus.state).toBe("cancelled");
    expect(actorStatus.phase).toBe("process-cancelled");
    expect(await pathExists(join(taskDir, "critic-mock"))).toBe(false);
  });
});

class CompletionOrderingSessionManager extends SessionManager {
  readonly doneEvidence: Array<{
    summary: boolean;
    decision: boolean;
    featureApproved: boolean;
    finalAcceptance: boolean;
  }> = [];

  override async updateTaskStatus(task: TaskSession, status: TaskState): Promise<void> {
    if (status === "done") {
      const featureDir = join(task.dir, "features", "0001-build-completion-ordering");
      const featureStatusText = await readTextIfExists(join(featureDir, "status.json"));
      let featureApproved = false;
      try {
        featureApproved = JSON.parse(featureStatusText).state === "approved";
      } catch {
        featureApproved = false;
      }
      this.doneEvidence.push({
        summary: Boolean((await readTextIfExists(join(task.dir, "turns", "0001", "supervisor-summary.md"))).trim()),
        decision: Boolean((await readTextIfExists(join(featureDir, "decisions.md"))).trim()),
        featureApproved,
        finalAcceptance: JSON.parse(
          await readTextIfExists(join(task.dir, "turns", "0001", "final-acceptance-validation.json"))
        ).decision === "approved"
      });
    }
    await super.updateTaskStatus(task, status);
  }
}

class RejectingFinalJudgeAdapter extends MockWorkerAdapter {
  finalCwd = "";

  override async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (isFinalJudgeRun(spec)) {
      this.finalCwd = spec.cwd;
      await writeText(join(spec.cwd, "final-judge-probe.txt"), "snapshot only\n");
      await writeJson(join(spec.filesDir, "final-acceptance.json"), {
        version: 1,
        decision: "rejected",
        summary: "integration verification failed",
        acceptance: [{
          criterion_id: "A-001",
          status: "failed",
          evidence: "The integration probe failed."
        }],
        changed_paths: []
      });
    }
    return result;
  }
}

class FailingJudgeAdapter implements WorkerAdapter {
  readonly name = "mock" as const;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge") {
      return {
        workerId: spec.workerId,
        exitCode: 2,
        signal: null
      };
    }
    return new MockWorkerAdapter().run(spec);
  }
}

class RejectingParallelActorWithBrokenFeatureStatusAdapter extends MockWorkerAdapter {
  readonly actorRuns = { broken: 0, healthy: 0 };
  sawFirstAttemptEvidenceOnRetry = false;
  retriedNativeSessionId: string | null = null;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge") {
      const result = await super.run(spec);
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: [
          { id: "broken", title: "Broken persistence", description: "Trigger persistence failure", depends_on: [] },
          { id: "healthy", title: "Healthy peer", description: "Finish alongside the failed Actor", depends_on: [] }
        ]
      });
      return result;
    }
    if (spec.role !== "actor") {
      return super.run(spec);
    }

    const featureName = spec.featureId === "0001-broken" ? "broken" : "healthy";
    this.actorRuns[featureName] += 1;
    if (featureName === "healthy" || this.actorRuns.broken > 1) {
      if (featureName === "broken") {
        this.retriedNativeSessionId = spec.nativeSession?.session_id ?? null;
        this.sawFirstAttemptEvidenceOnRetry = (await readTextIfExists(
          join(spec.filesDir, "..", "features", spec.featureId ?? "", "actor-worklog.md")
        )).includes("FIRST_ATTEMPT_EVIDENCE");
      }
      return super.run(spec);
    }

    const featureDir = join(spec.filesDir, "..", "features", spec.featureId ?? "");
    await spec.onNativeSession?.("failure-convergence-actor-session");
    await writeText(join(featureDir, "actor-worklog.md"), "FIRST_ATTEMPT_EVIDENCE\n");
    const featureStatusPath = join(featureDir, "status.json");
    await rm(featureStatusPath, { force: true });
    await mkdir(featureStatusPath);
    throw new Error("actor adapter finalization failed");
  }
}

class InvalidJudgeContractAdapter extends MockWorkerAdapter {
  readonly roles: string[] = [];

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.roles.push(spec.role);
    const result = await super.run(spec);
    if (spec.role === "judge") {
      await writeText(join(spec.filesDir, "requirements.md"), "# Requirements\n\nRequirements will be decided later.\n");
    }
    return result;
  }
}

class MissingFeatureDecisionAdapter extends MockWorkerAdapter {
  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "actor") {
      await writeText(join(spec.cwd, "rejected.txt"), "must not reach live\n");
    }
    const result = await super.run(spec);
    if (spec.role === "critic") {
      await writeText(join(spec.filesDir, "review.md"), "Review completed without a decision marker.\n");
    }
    return result;
  }
}

class ReviewWorkspaceDecisionAdapter extends MockWorkerAdapter {
  reviewWorkspace = "";

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "critic" && spec.cwd.split(/[\\/]/).includes("reviews")) {
      this.reviewWorkspace = spec.cwd;
      const review = await readTextIfExists(join(spec.filesDir, "review.md"));
      await writeText(join(spec.cwd, "review.md"), review);
      await writeText(join(spec.filesDir, "review.md"), "");
    }
    return result;
  }
}

class MarkdownApprovalAdapter extends MockWorkerAdapter {
  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "critic") {
      await writeText(
        join(spec.filesDir, "review.md"),
        "## Verdict: ✅ **APPROVED** — no blocking findings\n"
      );
    }
    return result;
  }
}

class MarkdownStatusRevisionAdapter extends MockWorkerAdapter {
  actorRevisionRuns = 0;
  private criticRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "critic") {
      this.criticRuns += 1;
      if (this.criticRuns === 1) {
        const featureDir = featureDirFromPrompt(spec.prompt);
        await appendJsonLine(join(featureDir, "critic-findings.jsonl"), {
          id: "C-001",
          severity: "blocker",
          summary: "The implementation needs one revision"
        });
        await writeText(
          join(spec.filesDir, "review.md"),
          "# Review\n\n## Status: REVISION_REQUIRED\n\nSee critic-findings.jsonl.\n"
        );
      }
    }
    if (spec.role === "actor" && spec.prompt.includes("Revision request:")) {
      this.actorRevisionRuns += 1;
      const featureDir = featureDirFromPrompt(spec.prompt);
      await appendJsonLine(join(featureDir, "actor-replies.jsonl"), {
        finding_id: "C-001",
        status: "fixed",
        notes: "Applied the requested revision."
      });
    }
    return result;
  }
}

class SingleIsolationAdapter extends MockWorkerAdapter {
  judgeRuns = 0;
  actorRuns = 0;
  criticRuns = 0;
  actorCwd = "";
  criticCwd = "";
  actorIsolation = false;
  criticIsolation = false;
  criticSawActorChange = false;
  liveWasUntouchedDuringCritic = false;

  constructor(private readonly liveRoot: string) {
    super();
  }

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge" && !isFinalJudgeRun(spec)) {
      this.judgeRuns += 1;
    }
    if (spec.role === "actor") {
      this.actorRuns += 1;
      this.actorCwd = spec.cwd;
      this.actorIsolation = spec.enforceWorkspaceIsolation === true;
      await writeText(join(spec.cwd, "approved.txt"), "approved\n");
    }
    if (spec.role === "critic") {
      this.criticRuns += 1;
      this.criticCwd = spec.cwd;
      this.criticIsolation = spec.enforceWorkspaceIsolation === true;
      this.criticSawActorChange = await readTextIfExists(join(spec.cwd, "approved.txt")) === "approved\n";
      this.liveWasUntouchedDuringCritic = !(await pathExists(join(this.liveRoot, "approved.txt")));
      await writeText(join(spec.cwd, "critic-only.txt"), "must not be integrated\n");
    }
    return super.run(spec);
  }
}

class RetryOnceActorAdapter extends MockWorkerAdapter {
  judgeRuns = 0;
  actorRuns = 0;
  readonly actorNativeSessions: Array<string | null> = [];

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge" && !isFinalJudgeRun(spec)) {
      this.judgeRuns += 1;
    }
    if (spec.role !== "actor") {
      return super.run(spec);
    }

    this.actorRuns += 1;
    this.actorNativeSessions.push(spec.nativeSession?.session_id ?? null);
    if (this.actorRuns > 1) {
      return super.run(spec);
    }

    await spec.onNativeSession?.("retry-actor-session");
    await appendText(spec.outputLogPath, "FIRST_ACTOR_FAILURE\n");
    await writeJson(spec.statusPath, {
      worker_id: spec.workerId,
      role: spec.role,
      engine: spec.engine,
      state: "failed",
      phase: "test-failure",
      last_event_at: new Date().toISOString(),
      summary: "Actor failed once",
      native_session_id: "retry-actor-session"
    });
    return {
      workerId: spec.workerId,
      exitCode: 2,
      signal: null
    };
  }
}

class RetryOnceCriticAdapter extends MockWorkerAdapter {
  judgeRuns = 0;
  actorRuns = 0;
  criticRuns = 0;
  readonly criticNativeSessions: Array<string | null> = [];

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge" && !isFinalJudgeRun(spec)) {
      this.judgeRuns += 1;
      return super.run(spec);
    }
    if (spec.role === "actor") {
      this.actorRuns += 1;
      return super.run(spec);
    }
    if (spec.role !== "critic") {
      return super.run(spec);
    }

    this.criticRuns += 1;
    this.criticNativeSessions.push(spec.nativeSession?.session_id ?? null);
    if (this.criticRuns > 1) {
      return super.run(spec);
    }
    await spec.onNativeSession?.("retry-critic-session");
    await appendText(spec.outputLogPath, "FIRST_CRITIC_FAILURE\n");
    await writeJson(spec.statusPath, {
      worker_id: spec.workerId,
      role: spec.role,
      engine: spec.engine,
      state: "failed",
      phase: "test-critic-failure",
      last_event_at: new Date().toISOString(),
      summary: "Critic failed once",
      native_session_id: "retry-critic-session"
    });
    return { workerId: spec.workerId, exitCode: 2, signal: null };
  }
}

class ReassignedCriticAdapter extends MockWorkerAdapter {
  actorRuns = 0;
  readonly criticEngines: EngineName[] = [];
  readonly criticModels: string[] = [];

  override async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "actor") {
      this.actorRuns += 1;
      await writeText(join(spec.cwd, "reassigned.txt"), "actor checkpoint\n");
      return super.run(spec);
    }
    if (spec.role !== "critic") {
      return super.run(spec);
    }

    this.criticEngines.push(spec.engine);
    this.criticModels.push(spec.modelConfig?.name ?? "");
    if (spec.engine !== "mock") {
      return super.run(spec);
    }
    await appendText(spec.outputLogPath, "ORIGINAL_CRITIC_FAILURE\n");
    await writeJson(spec.statusPath, {
      worker_id: spec.workerId,
      role: spec.role,
      engine: spec.engine,
      state: "failed",
      phase: "test-engine-reassignment",
      last_event_at: new Date().toISOString(),
      summary: "Original Critic engine failed"
    });
    return { workerId: spec.workerId, exitCode: 2, signal: null };
  }
}

class MultiFeatureAdapter extends MockWorkerAdapter {
  readonly events: string[] = [];
  readonly actorCwds = new Map<string, string>();
  readonly criticCwds = new Map<string, string>();
  readonly criticSawActorChanges = new Map<string, boolean>();
  maxConcurrentActors = 0;
  integrationSawDependencies = false;
  private activeActors = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge") {
      const result = await super.run(spec);
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: [
          { id: "ui", title: "Game UI", description: "Render board and controls", depends_on: [] },
          { id: "engine", title: "Game engine", description: "Implement board rules", depends_on: [] },
          { id: "integration", title: "Integration", description: "Connect UI and engine", depends_on: ["ui", "engine"] }
        ]
      });
      return result;
    }

    const featureId = spec.featureId ?? "none";
    if (spec.role === "actor") {
      this.actorCwds.set(featureId, spec.cwd);
      if (featureId === "0001-integration") {
        this.integrationSawDependencies = (
          await pathExists(join(spec.cwd, "src", "0001-ui.txt"))
          && await pathExists(join(spec.cwd, "src", "0001-engine.txt"))
        );
      }
      await writeText(join(spec.cwd, "src", `${featureId}.txt`), `implemented ${featureId}\n`);
      this.activeActors += 1;
      this.maxConcurrentActors = Math.max(this.maxConcurrentActors, this.activeActors);
      this.events.push(`actor:start:${featureId}`);
      try {
        await new Promise((resolve) => setTimeout(resolve, featureId.includes("integration") ? 20 : 80));
        return await super.run(spec);
      } finally {
        this.events.push(`actor:end:${featureId}`);
        this.activeActors -= 1;
      }
    }

    if (spec.role === "critic") {
      this.criticCwds.set(featureId, spec.cwd);
      this.criticSawActorChanges.set(
        featureId,
        await pathExists(join(spec.cwd, "src", `${featureId}.txt`))
      );
      await writeText(join(spec.cwd, "src", `critic-only-${featureId}.txt`), "must not be integrated\n");
      this.events.push(`critic:start:${featureId}`);
      await new Promise((resolve) => setTimeout(resolve, 30));
      const result = await super.run(spec);
      this.events.push(`critic:end:${featureId}`);
      return result;
    }

    return super.run(spec);
  }
}

class RetryMultiFeatureAdapter extends MultiFeatureAdapter {
  readonly uiNativeSessions: Array<string | null> = [];
  private uiRuns = 0;
  private judgeRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge" && !isFinalJudgeRun(spec)) {
      this.judgeRuns += 1;
      const result = await super.run(spec);
      if (this.judgeRuns > 1) {
        await writeJson(join(spec.filesDir, "features.json"), {
          version: 1,
          features: [
            { id: "drifted", title: "Drifted plan", description: "Must not replace persisted plan", depends_on: [] }
          ]
        });
      }
      return result;
    }

    if (spec.role !== "actor" || spec.featureId !== "0001-ui") {
      return super.run(spec);
    }

    this.uiRuns += 1;
    this.uiNativeSessions.push(spec.nativeSession?.session_id ?? null);
    if (this.uiRuns > 1) {
      return super.run(spec);
    }

    await spec.onNativeSession?.("retry-ui-session");
    await appendText(spec.outputLogPath, "FIRST_UI_FAILURE\n");
    await writeJson(spec.statusPath, {
      worker_id: spec.workerId,
      feature_id: spec.featureId,
      feature_title: spec.featureTitle,
      role: spec.role,
      engine: spec.engine,
      state: "failed",
      phase: "test-feature-failure",
      last_event_at: new Date().toISOString(),
      summary: "UI actor failed once",
      native_session_id: "retry-ui-session"
    });
    return { workerId: spec.workerId, exitCode: 2, signal: null };
  }
}

class RetryCheckpointFeatureAdapter extends MockWorkerAdapter {
  judgeRuns = 0;
  readonly actorRuns = new Map<string, number>();
  readonly uiNativeSessions: Array<string | null> = [];
  readonly waveCriticRuns = new Map<string, number>();
  integrationSawDependencies = false;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge" && !isFinalJudgeRun(spec)) {
      this.judgeRuns += 1;
      const result = await super.run(spec);
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: [
          { id: "foundation", title: "Foundation", description: "Create the foundation", depends_on: [] },
          { id: "ui", title: "Game UI", description: "Build on the foundation", depends_on: ["foundation"] },
          { id: "integration", title: "Integration", description: "Connect all layers", depends_on: ["ui"] }
        ]
      });
      return result;
    }

    if (spec.role === "critic" && spec.workerId.includes("-wave-")) {
      this.waveCriticRuns.set(spec.workerId, (this.waveCriticRuns.get(spec.workerId) ?? 0) + 1);
      return super.run(spec);
    }

    if (spec.role !== "actor" || !spec.featureId) {
      return super.run(spec);
    }

    const runs = (this.actorRuns.get(spec.featureId) ?? 0) + 1;
    this.actorRuns.set(spec.featureId, runs);
    if (spec.featureId === "0001-ui") {
      this.uiNativeSessions.push(spec.nativeSession?.session_id ?? null);
      if (runs === 1) {
        await spec.onNativeSession?.("checkpoint-ui-session");
        await appendText(spec.outputLogPath, "FIRST_UI_FAILURE\n");
        await writeJson(spec.statusPath, {
          worker_id: spec.workerId,
          feature_id: spec.featureId,
          feature_title: spec.featureTitle,
          role: spec.role,
          engine: spec.engine,
          state: "failed",
          phase: "test-checkpoint-failure",
          last_event_at: new Date().toISOString(),
          summary: "UI actor failed once",
          native_session_id: "checkpoint-ui-session"
        });
        return { workerId: spec.workerId, exitCode: 2, signal: null };
      }
    }

    if (spec.featureId === "0001-integration") {
      this.integrationSawDependencies = (
        await pathExists(join(spec.cwd, "src", "0001-foundation.txt"))
        && await pathExists(join(spec.cwd, "src", "0001-ui.txt"))
      );
    }
    await writeText(join(spec.cwd, "src", `${spec.featureId}.txt`), `implemented ${spec.featureId}\n`);
    return super.run(spec);
  }
}

class LimitedParallelAdapter extends MockWorkerAdapter {
  maxConcurrent = 0;
  private active = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge") {
      const result = await super.run(spec);
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: Array.from({ length: 5 }, (_, index) => ({
          id: `module-${index + 1}`,
          title: `Module ${index + 1}`,
          description: `Implement module ${index + 1}`,
          depends_on: []
        }))
      });
      return result;
    }

    if (spec.role !== "actor" && spec.role !== "critic") {
      return super.run(spec);
    }

    this.active += 1;
    this.maxConcurrent = Math.max(this.maxConcurrent, this.active);
    try {
      await new Promise((resolve) => setTimeout(resolve, 35));
      return await super.run(spec);
    } finally {
      this.active -= 1;
    }
  }
}

class QueuedFeatureStateAdapter extends MockWorkerAdapter {
  private readonly actorGate = deferred();
  private readonly criticGate = deferred();
  private readonly actorBatch = deferred();
  private readonly criticBatch = deferred();
  private actorStarts = 0;
  private criticStarts = 0;

  readonly firstActorBatchStarted = this.actorBatch.promise;
  readonly firstCriticBatchStarted = this.criticBatch.promise;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge") {
      const result = await super.run(spec);
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: Array.from({ length: 3 }, (_, index) => ({
          id: `module-${index + 1}`,
          title: `Module ${index + 1}`,
          description: `Implement module ${index + 1}`,
          depends_on: []
        }))
      });
      return result;
    }
    if (spec.role === "actor") {
      this.actorStarts += 1;
      if (this.actorStarts === 2) {
        this.actorBatch.resolve();
      }
      if (this.actorStarts <= 2) {
        await this.actorGate.promise;
      }
    }
    if (spec.role === "critic") {
      this.criticStarts += 1;
      if (this.criticStarts === 2) {
        this.criticBatch.resolve();
      }
      if (this.criticStarts <= 2) {
        await this.criticGate.promise;
      }
    }
    return super.run(spec);
  }

  releaseActors(): void {
    this.actorGate.resolve();
  }

  releaseAll(): void {
    this.actorGate.resolve();
    this.criticGate.resolve();
  }
}

class CombinedVerificationAdapter extends MockWorkerAdapter {
  waveCriticRuns = 0;
  featureActorRuns = 0;
  featureCriticRuns = 0;
  waveCriticSawCombinedWorkspace = false;
  liveWasUntouchedDuringVerification = false;
  waveCriticWritableDirs: string[] = [];

  constructor(private readonly liveRoot: string) {
    super();
  }

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge") {
      const result = await super.run(spec);
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: [
          { id: "alpha", title: "Alpha", description: "Create alpha.txt", depends_on: [] },
          { id: "beta", title: "Beta", description: "Create beta.txt", depends_on: [] }
        ]
      });
      return result;
    }
    if (spec.role === "actor" && spec.featureId) {
      this.featureActorRuns += 1;
      const name = spec.featureId.endsWith("alpha") ? "alpha" : "beta";
      await writeText(join(spec.cwd, `${name}.txt`), `${name}\n`);
    }
    if (spec.role === "critic" && spec.featureId) {
      this.featureCriticRuns += 1;
    }
    if (spec.role === "critic" && spec.workerId.includes("-wave-")) {
      this.waveCriticRuns += 1;
      this.waveCriticWritableDirs = spec.writableDirs ?? [];
      this.waveCriticSawCombinedWorkspace = (
        await readTextIfExists(join(spec.cwd, "alpha.txt")) === "alpha\n"
        && await readTextIfExists(join(spec.cwd, "beta.txt")) === "beta\n"
      );
      this.liveWasUntouchedDuringVerification = (
        !(await pathExists(join(this.liveRoot, "alpha.txt")))
        && !(await pathExists(join(this.liveRoot, "beta.txt")))
      );
    }
    return super.run(spec);
  }
}

class IntegratedCheckpointRecoveryAdapter extends CombinedVerificationAdapter {
  judgeRuns = 0;
  actorRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge" && !isFinalJudgeRun(spec)) {
      this.judgeRuns += 1;
    }
    if (spec.role === "actor" && spec.featureId) {
      this.actorRuns += 1;
    }
    return super.run(spec);
  }
}

class RetryWaveVerificationAdapter extends CombinedVerificationAdapter {
  readonly waveCriticNativeSessions: Array<string | null> = [];

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "critic" && spec.workerId.includes("-wave-")) {
      this.waveCriticNativeSessions.push(spec.nativeSession?.session_id ?? null);
      if (this.waveCriticNativeSessions.length === 1) {
        await writeText(join(spec.filesDir, "review.md"), "No decision on the first attempt.\n");
      }
    }
    return result;
  }
}

class WaveRevisionAdapter extends CombinedVerificationAdapter {
  readonly waveCriticNativeSessions: Array<string | null> = [];
  waveActorRuns = 0;
  secondCriticSawRevision = false;
  liveWasUntouchedBeforeRevision = false;

  constructor(private readonly root: string) {
    super(root);
  }

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "actor" && spec.workerId.includes("-wave-")) {
      this.waveActorRuns += 1;
      this.liveWasUntouchedBeforeRevision = (
        !(await pathExists(join(this.root, "alpha.txt")))
        && !(await pathExists(join(this.root, "beta.txt")))
      );
      await writeText(join(spec.cwd, "combined.txt"), "fixed\n");
    }

    const result = await super.run(spec);
    if (spec.role === "critic" && spec.workerId.includes("-wave-")) {
      this.waveCriticNativeSessions.push(spec.nativeSession?.session_id ?? null);
      if (this.waveCriticNativeSessions.length === 1) {
        await writeText(join(spec.filesDir, "review.md"), "REVISION_REQUIRED\nCreate combined.txt.\n");
      } else {
        this.secondCriticSawRevision = await readTextIfExists(join(spec.cwd, "combined.txt")) === "fixed\n";
      }
    }
    return result;
  }
}

class MissingWaveDecisionAdapter extends CombinedVerificationAdapter {
  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "critic" && spec.workerId.includes("-wave-")) {
      await writeText(join(spec.filesDir, "review.md"), "Review completed without a decision marker.\n");
    }
    return result;
  }
}

class ConflictingFeatureAdapter extends MockWorkerAdapter {
  replanPrompts = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge") {
      const result = await super.run(spec);
      const replanning = spec.prompt.includes("# Conflict replan");
      if (replanning) {
        this.replanPrompts += 1;
      }
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: [
          { id: "ui", title: "UI", description: "Update shared ownership for UI", depends_on: [] },
          {
            id: "engine",
            title: "Engine",
            description: "Update shared ownership for engine",
            depends_on: replanning ? ["ui"] : []
          }
        ]
      });
      return result;
    }
    if (spec.role === "actor") {
      const owner = spec.featureId === "0001-ui" ? "ui" : "engine";
      const current = await readTextIfExists(join(spec.cwd, "src", "shared.ts"));
      await writeText(
        join(spec.cwd, "src", "shared.ts"),
        owner === "engine" && current.includes("owner = 'ui'")
          ? "export const owners = ['ui', 'engine'];\n"
          : `export const owner = '${owner}';\n`
      );
    }
    return super.run(spec);
  }
}

class StopQueuedFeaturesAdapter extends MockWorkerAdapter {
  readonly startedActors: string[] = [];

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "judge") {
      const result = await super.run(spec);
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: Array.from({ length: 5 }, (_, index) => ({
          id: `module-${index + 1}`,
          title: `Module ${index + 1}`,
          description: `Implement module ${index + 1}`,
          depends_on: []
        }))
      });
      return result;
    }

    if (spec.role !== "actor") {
      return super.run(spec);
    }

    this.startedActors.push(spec.featureId ?? "unknown");
    if (spec.featureId === "0001-module-1") {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { workerId: spec.workerId, exitCode: 2, signal: null };
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
    return super.run(spec);
  }
}

class RetryFollowUpActorAdapter extends MockWorkerAdapter {
  readonly runs: WorkerRunSpec[] = [];
  private actorRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.runs.push(spec);
    if (spec.role !== "actor") {
      return super.run(spec);
    }

    this.actorRuns += 1;
    if (this.actorRuns !== 2) {
      return super.run(spec);
    }

    await appendText(spec.outputLogPath, "FOLLOWUP_ACTOR_FAILURE\n");
    await writeJson(spec.statusPath, {
      worker_id: spec.workerId,
      role: spec.role,
      engine: spec.engine,
      state: "failed",
      phase: "test-follow-up-failure",
      last_event_at: new Date().toISOString(),
      summary: "Follow-up actor failed once",
      native_session_id: spec.nativeSession?.session_id
    });
    return { workerId: spec.workerId, exitCode: 2, signal: null };
  }
}

class RetryFollowUpJudgeAdapter extends MockWorkerAdapter {
  readonly judgeNativeSessions: Array<string | null> = [];
  private judgeRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (isFinalJudgeRun(spec)) {
      return super.run(spec);
    }
    if (spec.role !== "judge") {
      return super.run(spec);
    }

    this.judgeRuns += 1;
    this.judgeNativeSessions.push(spec.nativeSession?.session_id ?? null);
    if (this.judgeRuns === 2) {
      return { workerId: spec.workerId, exitCode: 2, signal: null };
    }
    return super.run(spec);
  }
}

class FollowUpFeaturePlanAdapter extends MockWorkerAdapter {
  readonly runs: WorkerRunSpec[] = [];
  readonly judgeNativeSessions: Array<string | null> = [];
  private judgeRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.runs.push(spec);
    if (spec.role === "judge" && !isFinalJudgeRun(spec)) {
      this.judgeRuns += 1;
      this.judgeNativeSessions.push(spec.nativeSession?.session_id ?? null);
      const result = await super.run(spec);
      if (this.judgeRuns === 2) {
        await writeJson(join(spec.filesDir, "features.json"), {
          version: 1,
          features: [
            { id: "alpha", title: "Alpha", description: "Create alpha.txt", depends_on: [] },
            { id: "beta", title: "Beta", description: "Create beta.txt", depends_on: [] }
          ]
        });
      }
      return result;
    }

    if (spec.role === "actor" && spec.featureId?.endsWith("-alpha")) {
      await writeText(join(spec.cwd, "alpha.txt"), "alpha\n");
    }
    if (spec.role === "actor" && spec.featureId?.endsWith("-beta")) {
      await writeText(join(spec.cwd, "beta.txt"), "beta\n");
    }
    return super.run(spec);
  }
}

class StableFeatureFollowUpAdapter extends MockWorkerAdapter {
  readonly runs: WorkerRunSpec[] = [];
  private judgeRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.runs.push(spec);
    if (spec.role === "judge" && !isFinalJudgeRun(spec)) {
      this.judgeRuns += 1;
      const result = await super.run(spec);
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: [
          { id: "alpha", title: "Alpha", description: "Implement alpha", depends_on: [] },
          this.judgeRuns > 1
            ? { id: "beta", title: "Beta", description: "Implement beta", depends_on: [] }
            : { id: "gamma", title: "Gamma", description: "Implement gamma", depends_on: [] }
        ]
      });
      return result;
    }
    return super.run(spec);
  }
}

class SingleToMultiFeatureFollowUpAdapter extends MockWorkerAdapter {
  readonly runs: WorkerRunSpec[] = [];
  private judgeRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.runs.push(spec);
    if (spec.role === "judge" && !isFinalJudgeRun(spec)) {
      this.judgeRuns += 1;
      const result = await super.run(spec);
      await writeJson(join(spec.filesDir, "features.json"), {
        version: 1,
        features: [
          { id: "alpha", title: "Alpha", description: "Implement alpha", depends_on: [] },
          ...(this.judgeRuns > 1
            ? [{ id: "beta", title: "Beta", description: "Implement beta", depends_on: [] }]
            : [])
        ]
      });
      return result;
    }
    return super.run(spec);
  }
}

class CapturingAdapter extends MockWorkerAdapter {
  readonly runs: WorkerRunSpec[] = [];

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.runs.push(spec);
    return super.run(spec);
  }
}

class FailFirstJudgeCapturingAdapter extends MockWorkerAdapter {
  readonly runs: WorkerRunSpec[] = [];
  private failed = false;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.runs.push(spec);
    if (spec.role === "judge" && !this.failed) {
      this.failed = true;
      return { workerId: spec.workerId, exitCode: 2, signal: null };
    }
    return super.run(spec);
  }
}

class RevisionFindingAdapter extends MockWorkerAdapter {
  readonly runs: WorkerRunSpec[] = [];
  readonly criticCwds: string[] = [];
  readonly criticNativeSessions: Array<string | null> = [];
  secondCriticSawActorFix = false;
  secondCriticSawCleanReviewClone = false;
  private criticRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.runs.push(spec);
    const result = await super.run(spec);
    if (spec.role === "critic") {
      this.criticRuns += 1;
      this.criticCwds.push(spec.cwd);
      this.criticNativeSessions.push(spec.nativeSession?.session_id ?? null);
      if (this.criticRuns === 1) {
        await writeText(join(spec.cwd, "critic-only.txt"), "discard before recheck\n");
        const featureDir = featureDirFromPrompt(spec.prompt);
        await writeText(join(featureDir, "critic-findings.jsonl"), "");
        await appendJsonLine(join(featureDir, "critic-findings.jsonl"), {
          id: "C-001",
          severity: "blocker",
          summary: "Keyboard handling is incomplete"
        });
        await writeText(join(spec.filesDir, "review.md"), "# **REVISION_REQUIRED**\n\nSee critic-findings.jsonl.\n");
      } else {
        this.secondCriticSawActorFix = await readTextIfExists(join(spec.cwd, "fixed.txt")) === "fixed\n";
        this.secondCriticSawCleanReviewClone = !(await pathExists(join(spec.cwd, "critic-only.txt")));
      }
    }
    if (spec.role === "actor" && spec.prompt.includes("Revision request:")) {
      await writeText(join(spec.cwd, "fixed.txt"), "fixed\n");
      const featureDir = featureDirFromPrompt(spec.prompt);
      await appendJsonLine(join(featureDir, "actor-replies.jsonl"), {
        finding_id: "C-001",
        status: "fixed",
        notes: "Mock actor fixed the keyboard handling."
      });
    }
    return result;
  }
}

class MultiRoundRevisionAdapter extends MockWorkerAdapter {
  readonly actorPrompts: string[] = [];
  readonly criticNativeSessions: Array<string | null> = [];
  private criticRuns = 0;

  override async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "actor") {
      this.actorPrompts.push(spec.prompt);
      const round = spec.prompt.match(/Revision round: (\d+)\/3/)?.[1];
      if (round) {
        const findingId = `C-${round.padStart(3, "0")}`;
        const featureDir = featureDirFromPrompt(spec.prompt);
        await writeText(join(spec.cwd, `round-${round}.txt`), `fixed ${findingId}\n`);
        await appendJsonLine(join(featureDir, "actor-replies.jsonl"), {
          finding_id: findingId,
          status: "fixed",
          notes: `Fixed in revision round ${round}.`
        });
      }
    }
    if (spec.role === "critic") {
      this.criticRuns += 1;
      this.criticNativeSessions.push(spec.nativeSession?.session_id ?? null);
      if (this.criticRuns <= 2) {
        const featureDir = featureDirFromPrompt(spec.prompt);
        const findingId = `C-${String(this.criticRuns).padStart(3, "0")}`;
        await appendJsonLine(join(featureDir, "critic-findings.jsonl"), {
          id: findingId,
          severity: "blocker",
          summary: `Blocking issue from Critic round ${this.criticRuns}`
        });
        await writeText(join(spec.filesDir, "review.md"), "REVISION_REQUIRED\nSee critic-findings.jsonl.\n");
      }
    }
    return result;
  }
}

class AlwaysRevisionAdapter extends MockWorkerAdapter {
  actorRuns = 0;
  criticRuns = 0;

  override async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "actor") {
      this.actorRuns += 1;
      await writeText(join(spec.cwd, "unfinished.txt"), "not approved\n");
      if (spec.prompt.includes("Revision request:")) {
        const featureDir = featureDirFromPrompt(spec.prompt);
        const findingId = `C-${String(this.criticRuns).padStart(3, "0")}`;
        await appendJsonLine(join(featureDir, "actor-replies.jsonl"), {
          finding_id: findingId,
          status: "fixed",
          notes: "Attempted fix before the next review."
        });
      }
    }
    if (spec.role === "critic") {
      this.criticRuns += 1;
      const featureDir = featureDirFromPrompt(spec.prompt);
      await appendJsonLine(join(featureDir, "critic-findings.jsonl"), {
        id: `C-${String(this.criticRuns).padStart(3, "0")}`,
        severity: "blocker",
        summary: `Unresolved issue ${this.criticRuns}`
      });
      await writeText(join(spec.filesDir, "review.md"), "REVISION_REQUIRED\nSee critic-findings.jsonl.\n");
    }
    return result;
  }
}

class RevisionWithoutFindingsAdapter extends MockWorkerAdapter {
  private criticRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "critic") {
      this.criticRuns += 1;
      if (this.criticRuns === 1) {
        await writeText(join(spec.filesDir, "review.md"), "REVISION_REQUIRED\nWrite the missing file.\n");
      }
    }
    if (spec.role === "actor" && spec.prompt.includes("Revision request:")) {
      await writeText(join(spec.cwd, "revision-without-finding.txt"), "should not run\n");
    }
    return result;
  }
}

class RevisionWithoutReplyAdapter extends MockWorkerAdapter {
  criticRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "critic") {
      this.criticRuns += 1;
      if (this.criticRuns === 1) {
        const featureDir = featureDirFromPrompt(spec.prompt);
        await appendJsonLine(join(featureDir, "critic-findings.jsonl"), {
          id: "C-001",
          severity: "blocker",
          summary: "The required file is missing"
        });
        await writeText(join(spec.filesDir, "review.md"), "REVISION_REQUIRED\nSee critic-findings.jsonl.\n");
      }
    }
    if (spec.role === "actor" && spec.prompt.includes("Revision request:")) {
      await writeText(join(spec.cwd, "unacknowledged-fix.txt"), "fixed without reply\n");
    }
    return result;
  }
}

class ApprovedWithFindingAdapter extends MockWorkerAdapter {
  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "actor") {
      await writeText(join(spec.cwd, "inconsistent-approval.txt"), "must not integrate\n");
    }
    if (spec.role === "critic") {
      const featureDir = featureDirFromPrompt(spec.prompt);
      await appendJsonLine(join(featureDir, "critic-findings.jsonl"), {
        id: "C-001",
        severity: "blocker",
        summary: "Blocking issue still exists"
      });
      await writeText(join(spec.filesDir, "review.md"), "APPROVED\n");
    }
    return result;
  }
}

class RepairingProtocolOnRetryAdapter extends MockWorkerAdapter {
  criticRuns = 0;

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    const result = await super.run(spec);
    if (spec.role === "actor") {
      await writeText(join(spec.cwd, "protocol-retry.txt"), "ready\n");
    }
    if (spec.role === "critic") {
      this.criticRuns += 1;
      const featureDir = featureDirFromPrompt(spec.prompt);
      if (this.criticRuns === 1) {
        await appendJsonLine(join(featureDir, "critic-findings.jsonl"), {
          id: "C-001",
          severity: "blocker",
          summary: "Contradictory approved finding"
        });
      } else {
        await writeText(join(featureDir, "critic-findings.jsonl"), "");
      }
      await writeText(join(spec.filesDir, "review.md"), "APPROVED\n");
    }
    return result;
  }
}

class EmptyMainWorkerAdapter extends MockWorkerAdapter {
  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "main") {
      return {
        workerId: spec.workerId,
        exitCode: 0,
        signal: null
      };
    }

    return super.run(spec);
  }
}

class CwdRecordingWorkerAdapter extends MockWorkerAdapter {
  constructor(private readonly cwds: string[]) {
    super();
  }

  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    this.cwds.push(spec.cwd);
    return super.run(spec);
  }
}

class FeatureOnlyWorklogAdapter extends MockWorkerAdapter {
  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "actor") {
      const featureDir = featureDirFromPrompt(spec.prompt);
      await writeText(join(featureDir, "actor-worklog.md"), "# Actor Feature Worklog\n\nCURRENT_FEATURE_WORKLOG\n");
      return {
        workerId: spec.workerId,
        exitCode: 0,
        signal: null
      };
    }

    if (spec.role === "critic") {
      await writeText(join(spec.filesDir, "review.md"), "# Review\n\nCURRENT_CRITIC_REVIEW\n\nAPPROVED\n");
      return {
        workerId: spec.workerId,
        exitCode: 0,
        signal: null
      };
    }

    return super.run(spec);
  }
}

class NoArtifactAdapter extends MockWorkerAdapter {
  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (spec.role === "critic") {
      await writeText(join(spec.filesDir, "review.md"), "APPROVED\n");
      return {
        workerId: spec.workerId,
        exitCode: 0,
        signal: null
      };
    }
    if (spec.role === "actor") {
      return {
        workerId: spec.workerId,
        exitCode: 0,
        signal: null
      };
    }

    return super.run(spec);
  }
}

class TurnRequirementsJudgeAdapter extends MockWorkerAdapter {
  async run(spec: WorkerRunSpec): Promise<WorkerResult> {
    if (isFinalJudgeRun(spec)) {
      return super.run(spec);
    }
    if (spec.role === "judge") {
      await writeText(join(turnDirFromPrompt(spec.prompt), "requirements.md"), "# Requirements\n\n- [R-001] TURN_ONLY_REQUIREMENTS\n");
      await writeText(join(turnDirFromPrompt(spec.prompt), "plan.md"), "# Plan\n\n1. [P-001] Execute the turn-local plan.\n");
      await writeText(join(turnDirFromPrompt(spec.prompt), "acceptance.md"), "# Acceptance\n\n- [A-001] [R-001] Turn-local acceptance is verified.\n");
      await writeText(join(turnDirFromPrompt(spec.prompt), "actor-brief.md"), "# Actor Brief\n\nTurn-local actor brief.\n");
      await writeText(join(turnDirFromPrompt(spec.prompt), "critic-brief.md"), "# Critic Brief\n\nTurn-local critic brief.\n");
      return {
        workerId: spec.workerId,
        exitCode: 0,
        signal: null
      };
    }

    return super.run(spec);
  }
}

function featureDirFromPrompt(prompt: string): string {
  const line = prompt.split("\n").find((item) => item.startsWith("Feature directory: "));
  if (!line) {
    throw new Error("Feature directory missing from prompt");
  }
  return line.replace("Feature directory: ", "").trim();
}

function turnDirFromPrompt(prompt: string): string {
  const line = prompt.split("\n").find((item) => item.startsWith("Current turn directory: "));
  if (!line) {
    throw new Error("Current turn directory missing from prompt");
  }
  return line.replace("Current turn directory: ", "").trim();
}

function isFinalJudgeRun(spec: WorkerRunSpec): boolean {
  return spec.role === "judge" && spec.prompt.includes("· Final acceptance");
}
