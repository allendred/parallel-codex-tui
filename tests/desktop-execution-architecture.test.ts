import { describe, expect, it } from "vitest";
import { buildExecutionArchitectureSource } from "../apps/desktop/src/main/execution-architecture.js";
import type { ArchitectureExecutionTask } from "../apps/desktop/src/shared/architecture.js";

const task: ArchitectureExecutionTask = {
  id: "task-20260724-likec4",
  title: "Render 'live' architecture\nwithout losing sessions",
  status: "critic_running",
  features: [
    {
      id: "0001-system-model",
      title: "System model",
      description: "Read the Workspace model",
      dependsOn: [],
      turnId: "0001",
      state: "approved"
    },
    {
      id: "0002-execution-model",
      title: "Execution model",
      description: "Render Actor and Critic",
      dependsOn: ["0001-system-model"],
      turnId: "0001",
      state: "critic_running"
    }
  ],
  workers: [
    {
      id: "judge-codex-0001",
      turnId: "0001",
      role: "judge",
      engine: "codex",
      model: "gpt-5.6",
      state: "done",
      phase: "requirements",
      summary: "Two features planned"
    },
    {
      id: "actor-codex-0002",
      turnId: "0001",
      featureId: "0002-execution-model",
      featureTitle: "Execution model",
      role: "actor",
      engine: "codex",
      model: "gpt-5.6",
      state: "done",
      phase: "implementation",
      summary: "Implementation complete"
    },
    {
      id: "critic-claude-0002",
      turnId: "0001",
      featureId: "0002-execution-model",
      featureTitle: "Execution model",
      role: "critic",
      engine: "claude",
      model: "opus",
      state: "running",
      phase: "review",
      summary: "Reviewing interactions"
    }
  ]
};

describe("buildExecutionArchitectureSource", () => {
  it("builds deterministic LikeC4 source and navigation metadata", () => {
    const result = buildExecutionArchitectureSource(task);

    expect(result.source).toContain("view execution");
    expect(result.source).toContain("task_root = task 'Render \\'live\\' architecture without losing sessions'");
    expect(result.source).toContain("feature_0001_system_model = feature 'System model'");
    expect(result.source).toContain("feature_0001_system_model -> feature_0002_execution_model 'unblocks'");
    expect(result.source).toContain("worker_actor_codex_0002 -> worker_critic_claude_0002 'hands off'");
    expect(result.source).toContain("color green");
    expect(result.source).toContain("color amber");

    expect(result.nodes.worker_actor_codex_0002).toMatchObject({
      label: "Actor · Execution model",
      kind: "actor",
      navigation: { kind: "worker", workerId: "actor-codex-0002" }
    });
    expect(result.nodes.feature_0002_execution_model).toMatchObject({
      label: "Execution model",
      kind: "feature",
      navigation: { kind: "plan", featureId: "0002-execution-model" }
    });
    expect(result.nodes.task_root.relationships).toContain("Judge plans Task");
    expect(result.nodes.worker_actor_codex_0002.connections).toContainEqual({
      nodeId: "worker_critic_claude_0002",
      direction: "outgoing",
      label: "hands off"
    });
    expect(result.nodes.worker_critic_claude_0002.connections).toContainEqual({
      nodeId: "worker_actor_codex_0002",
      direction: "incoming",
      label: "hands off"
    });
  });

  it("keeps node identifiers unique when sanitized ids collide", () => {
    const result = buildExecutionArchitectureSource({
      ...task,
      features: [
        { ...task.features[0]!, id: "a-b" },
        { ...task.features[1]!, id: "a_b", dependsOn: ["a-b"] }
      ],
      workers: []
    });

    expect(Object.keys(result.nodes)).toContain("feature_a_b");
    expect(Object.keys(result.nodes)).toContain("feature_a_b_2");
    expect(result.source).toContain("feature_a_b -> feature_a_b_2 'unblocks'");
  });

  it("produces source that LikeC4 can parse and layout", async () => {
    const { LikeC4 } = await import("../apps/desktop/node_modules/likec4/dist/index.mjs");
    const result = buildExecutionArchitectureSource(task);

    const likec4 = await LikeC4.fromSource(result.source);

    expect(likec4.getErrors()).toEqual([]);
    const diagrams = await likec4.diagrams();
    expect(diagrams.map((diagram) => diagram.id)).toContain("execution");
  });
});
