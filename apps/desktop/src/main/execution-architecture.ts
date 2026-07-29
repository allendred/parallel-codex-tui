import type {
  ArchitectureExecutionFeature,
  ArchitectureExecutionTask,
  ArchitectureExecutionWorker,
  ArchitectureNodeContext
} from "../shared/architecture.js";

interface ExecutionArchitectureSource {
  source: string;
  nodes: Record<string, ArchitectureNodeContext>;
}

export function buildExecutionArchitectureSource(
  task: ArchitectureExecutionTask
): ExecutionArchitectureSource {
  const usedIds = new Set<string>();
  const nodes: Record<string, ArchitectureNodeContext> = {};
  const model: string[] = [];
  const relations: string[] = [];
  const featureIds = new Map<string, string>();
  const workerIds = new Map<string, string>();

  const taskId = uniqueNodeId("task", "root", usedIds);
  nodes[taskId] = {
    id: taskId,
    label: task.title,
    kind: "task",
    description: `Task state: ${task.status}`,
    relationships: [],
    connections: [],
    navigation: { kind: "plan" }
  };
  model.push(elementSource(taskId, "task", task.title, `State: ${task.status}`, stateColor(task.status)));

  for (const feature of task.features) {
    const id = uniqueNodeId("feature", feature.id, usedIds);
    featureIds.set(feature.id, id);
    nodes[id] = featureNode(id, feature);
    model.push(elementSource(id, "feature", feature.title, feature.description, stateColor(feature.state)));
    addRelation(taskId, id, "contains", nodes, relations);
  }

  for (const feature of task.features) {
    const target = featureIds.get(feature.id);
    if (!target) continue;
    for (const dependency of feature.dependsOn) {
      const source = featureIds.get(dependency);
      if (source) addRelation(source, target, "unblocks", nodes, relations);
    }
  }

  for (const worker of task.workers) {
    const id = uniqueNodeId("worker", worker.id, usedIds);
    workerIds.set(worker.id, id);
    nodes[id] = workerNode(id, worker);
    model.push(elementSource(
      id,
      "worker",
      workerLabel(worker),
      workerDescription(worker),
      stateColor(worker.state)
    ));

    const featureId = worker.featureId ? featureIds.get(worker.featureId) : undefined;
    if (featureId) {
      if (worker.role === "actor") addRelation(featureId, id, "assigns", nodes, relations);
      if (worker.role === "critic") addRelation(id, featureId, "reviews", nodes, relations);
    } else if (worker.role === "judge") {
      const relation = /accept|verif|final/i.test(worker.phase) ? "accepts" : "plans";
      addRelation(id, taskId, relation, nodes, relations);
    } else {
      addRelation(taskId, id, "runs", nodes, relations);
    }
  }

  for (const feature of task.features) {
    const featureWorkers = task.workers.filter((worker) => worker.featureId === feature.id);
    const actors = featureWorkers.filter((worker) => worker.role === "actor");
    const critics = featureWorkers.filter((worker) => worker.role === "critic");
    for (const actor of actors) {
      const actorId = workerIds.get(actor.id);
      if (!actorId) continue;
      for (const critic of critics) {
        const criticId = workerIds.get(critic.id);
        if (criticId) addRelation(actorId, criticId, "hands off", nodes, relations);
      }
    }
  }

  return {
    source: [
      "specification {",
      "  element task { style { shape rectangle; color blue } }",
      "  element feature { style { shape rectangle; color muted } }",
      "  element worker { style { shape person; color muted } }",
      "}",
      "",
      "model {",
      ...model.map((line) => `  ${line}`),
      ...relations.map((line) => `  ${line}`),
      "}",
      "",
      "views {",
      "  view execution {",
      "    title 'Live execution'",
      "    include *",
      "  }",
      "}",
      ""
    ].join("\n"),
    nodes
  };
}

function featureNode(id: string, feature: ArchitectureExecutionFeature): ArchitectureNodeContext {
  return {
    id,
    label: feature.title,
    kind: "feature",
    description: feature.description,
    relationships: [],
    connections: [],
    navigation: { kind: "plan", featureId: feature.id }
  };
}

function workerNode(id: string, worker: ArchitectureExecutionWorker): ArchitectureNodeContext {
  return {
    id,
    label: workerLabel(worker),
    kind: worker.role,
    description: workerDescription(worker),
    relationships: [],
    connections: [],
    navigation: { kind: "worker", workerId: worker.id }
  };
}

function workerLabel(worker: ArchitectureExecutionWorker): string {
  const role = worker.role.charAt(0).toUpperCase() + worker.role.slice(1);
  return `${role} · ${worker.featureTitle || humanPhase(worker.phase)}`;
}

function workerDescription(worker: ArchitectureExecutionWorker): string {
  return [
    `${worker.engine}${worker.model ? ` · ${worker.model}` : ""}`,
    `${worker.state} / ${worker.phase}`,
    worker.summary
  ].filter(Boolean).join("\n");
}

function humanPhase(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function elementSource(
  id: string,
  kind: "task" | "feature" | "worker",
  title: string,
  description: string,
  color: string
): string {
  const body = [
    description ? `description '${escapeLikeC4(description)}'` : "",
    `style { color ${color} }`
  ].filter(Boolean).join("; ");
  return `${id} = ${kind} '${escapeLikeC4(title)}' { ${body} }`;
}

function addRelation(
  source: string,
  target: string,
  label: string,
  nodes: Record<string, ArchitectureNodeContext>,
  relations: string[]
): void {
  relations.push(`${source} -> ${target} '${escapeLikeC4(label)}'`);
  const summary = `${relationshipNodeLabel(nodes[source])} ${label} ${relationshipNodeLabel(nodes[target])}`;
  nodes[source]?.relationships.push(summary);
  nodes[target]?.relationships.push(summary);
  nodes[source]?.connections?.push({
    nodeId: target,
    direction: "outgoing",
    label
  });
  nodes[target]?.connections?.push({
    nodeId: source,
    direction: "incoming",
    label
  });
}

function relationshipNodeLabel(node: ArchitectureNodeContext | undefined): string {
  if (!node) return "Unknown";
  if (node.kind === "task") return "Task";
  if (["main", "judge", "actor", "critic"].includes(node.kind)) {
    return node.kind.charAt(0).toUpperCase() + node.kind.slice(1);
  }
  return node.label;
}

function uniqueNodeId(prefix: string, value: string, used: Set<string>): string {
  const base = `${prefix}_${sanitizeId(value)}`;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) candidate = `${base}_${suffix++}`;
  used.add(candidate);
  return candidate;
}

function sanitizeId(value: string): string {
  const normalized = value
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return normalized || "node";
}

function escapeLikeC4(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\s+/g, " ")
    .trim();
}

function stateColor(state: string): string {
  if (/done|approved|complete|integrated/i.test(state)) return "green";
  if (/running|starting|review|verifying|judging/i.test(state)) return "amber";
  if (/failed|cancelled|rejected|revision/i.test(state)) return "red";
  if (/waiting|queued|paused|ready/i.test(state)) return "blue";
  return "muted";
}
