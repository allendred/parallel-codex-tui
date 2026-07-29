import type { Locale } from "./i18n.js";
import {
  ARCHITECTURE_TEXT_SEPARATOR,
  localizedArchitectureText
} from "../../shared/architecture-localization.js";
import type {
  ArchitectureMemoryDriftSummary,
  ArchitectureModelSnapshot,
  ArchitectureNodeContext
} from "../../shared/architecture.js";
import type { ArchitectureNodeImpact } from "./architecture-view-model.js";

export type ProjectArchitectureRequestMode = "create" | "update";

export function projectArchitectureDraftRequest(
  locale: Locale = "zh-CN",
  mode: ProjectArchitectureRequestMode = "create"
): string {
  if (locale === "zh-CN") {
    return [
      mode === "create"
        ? "分析当前工作区，并创建初始的 LikeC4 工程架构模型。"
        : "重新分析当前工作区，并根据现有源码更新 LikeC4 工程架构模型。",
      "",
      "要求：",
      "- 先检查当前工作区，所有架构结论都必须有仓库源码或配置文件作为依据，不能凭空推测。",
      ...(mode === "update" ? [
        "- 先读取现有 architecture/**/*.c4 和架构记忆，再与当前源码、配置和目录边界逐项核对。",
        "- 保留仍然正确的元素 ID、视图 ID、布局意图和架构说明，只修改已有证据表明已经变化的部分。",
        "- 删除已不存在的边界和关系，补充新增的重要边界和关系，不能仅更新时间或改写文案制造变化。"
      ] : []),
      "- 识别真实的入口、包或模块、运行时边界、接口、存储以及外部依赖。",
      mode === "create"
        ? "- 在源码仓库中创建 architecture/system.c4，作为可持续维护的工程文件。"
        : "- 更新源码仓库中的 architecture/system.c4；如工程使用多个 .c4 文件，则保持现有拆分方式。",
      "- 建模重要的系统与组件，并用有名称的关系表达真实实现、调用方向和代码归属边界。",
      "- 每个可以映射到仓库源码的重要节点都应添加一个 LikeC4 link，指向工作区根目录下的主要源码文件或归属目录，例如 link ./src/main.ts；外部系统不添加本地源码链接。",
      "- 至少创建一个名为 index 的视图，用于清晰展示工程全貌。",
      `- 所有用户可见的节点名称、节点描述、关系名称、视图标题和视图描述都必须写成“简体中文${ARCHITECTURE_TEXT_SEPARATOR}English”的双语格式，例如“用户界面${ARCHITECTURE_TEXT_SEPARATOR}User interface”。`,
      `- 每一项双语文案只能使用一个“${ARCHITECTURE_TEXT_SEPARATOR.trim()}”分隔符，中文在前、英文在后，两侧含义必须一致且都能独立阅读。`,
      "- LikeC4 元素 ID 和视图 ID 使用简短、稳定的 ASCII 标识符；技术专名、框架名、协议名和文件路径保留原文。",
      "- 架构模型应简洁，避免把普通函数、工具方法或实现细节全部画成节点。",
      "- 使用 LikeC4 验证最终源码，并修复全部解析或布局错误。",
      "- 除非 Parallel Codex、Judge、Actor、Critic 或任务编排本身就是该工作区实现的一部分，否则不要把它们画入工程架构。",
      "- 本次任务生成的是待用户审阅的架构候选，只能创建、修改或删除 architecture/**/*.c4；不要修改应用源码、配置、测试或文档。",
      "",
      "不要声称候选已经正式应用。完成后用中文报告模型路径、可用视图、验证命令、源码依据和仍需确认的架构假设。"
    ].join("\n");
  }

  return [
    mode === "create"
      ? "Analyze this Workspace and create its initial LikeC4 Project architecture model."
      : "Re-analyze this Workspace and update its LikeC4 Project architecture model from the current source.",
    "",
    "Requirements:",
    "- First inspect the current Workspace. Base every architecture claim on source evidence from the repository.",
    ...(mode === "update" ? [
      "- Read the existing architecture/**/*.c4 sources and architecture memory first, then verify them against the current source, configuration, and directory boundaries.",
      "- Preserve correct element ids, view ids, layout intent, and architecture descriptions. Change only what current evidence shows has changed.",
      "- Remove boundaries and relationships that no longer exist and add important new ones. Do not manufacture a revision by changing timestamps or merely rewording labels."
    ] : []),
    "- Identify the real entry points, packages or modules, runtime boundaries, interfaces, storage, and external dependencies.",
    mode === "create"
      ? "- Create architecture/system.c4 as a source-controlled project file."
      : "- Update architecture/system.c4 in the source repository. Preserve an existing multi-file .c4 structure when the project uses one.",
    "- Model the important systems and components, with named relationships that reflect the implementation and code ownership boundaries.",
    "- Add one LikeC4 link to every important node that maps to repository code. Point it at the primary source file or ownership directory relative to the Workspace root, for example link ./src/main.ts. Do not add local source links to external systems.",
    "- Include at least one view index that gives a useful project landscape.",
    `- Write every user-visible element title, description, relationship label, view title, and view description as a bilingual “Simplified Chinese${ARCHITECTURE_TEXT_SEPARATOR}English” pair, for example “用户界面${ARCHITECTURE_TEXT_SEPARATOR}User interface”.`,
    `- Use exactly one “${ARCHITECTURE_TEXT_SEPARATOR.trim()}” separator per bilingual value, with Chinese first and English second. Both sides must carry the same meaning and read naturally on their own.`,
    "- Keep LikeC4 element and view ids as short, stable ASCII identifiers.",
    "- Keep the model concise enough to maintain alongside the code.",
    "- Run LikeC4 to validate the finished source and fix every parsing or layout error.",
    "- Do not model Parallel Codex, Judge, Actor, Critic, or task orchestration unless they are implemented by this Workspace itself.",
    "- This task produces a reviewable architecture candidate. Only create, change, or remove architecture/**/*.c4; do not modify application source, configuration, tests, or documentation.",
    "",
    "Do not claim that the candidate has been accepted. Report the model path, views, validation command, source evidence, and any architecture assumptions."
  ].join("\n");
}

export function projectArchitectureCoverageDraftRequest(
  locale: Locale,
  unmappedPaths: string[]
): string {
  const uniquePaths = [...new Set(unmappedPaths
    .map((path) => path.trim())
    .filter((path) => path.length > 0 && path.length <= 1024))];
  const paths = uniquePaths.slice(0, 20);
  const omitted = uniquePaths.length - paths.length;
  const base = projectArchitectureDraftRequest(locale, "update");
  if (paths.length === 0) return base;
  const pathList = paths.map((path) => `- ${JSON.stringify(path)}`);
  if (locale === "zh-CN") {
    return [
      base,
      "",
      "本次变更中以下文件尚未映射到工程架构节点：",
      ...pathList,
      ...(omitted > 0
        ? [`- 另有 ${omitted} 个未映射文件，请继续检查已附加 Diff 中的剩余文件。`]
        : []),
      "",
      "补全要求：",
      "- 逐个检查这些文件及其调用关系，判断它们是否代表需要建模的入口、组件、接口、存储或外部依赖边界。",
      "- 对有架构意义的文件，更新对应节点或新增必要节点，并添加准确的本地源码 link。",
      "- 测试、生成物、普通工具文件或纯实现细节可以不建模，但必须在结果中说明未建模原因。",
      "- 不要为了提高覆盖数字而创建低价值节点；以源码证据和可维护性为准。"
    ].join("\n");
  }
  return [
    base,
    "",
    "These changed files are not yet mapped to Project architecture nodes:",
    ...pathList,
    ...(omitted > 0
      ? [`- ${omitted} additional unmapped files remain; inspect them in the attached Diff.`]
      : []),
    "",
    "Coverage requirements:",
    "- Inspect each file and its call relationships to decide whether it represents an entry point, component, interface, store, or external dependency boundary worth modeling.",
    "- For architecturally meaningful files, update the matching node or add the minimum necessary node and an accurate local source link.",
    "- Tests, generated output, ordinary utilities, and implementation details may remain unmodeled, but report why.",
    "- Do not create low-value nodes merely to increase the coverage number; prefer source evidence and maintainability."
  ].join("\n");
}

export function projectArchitectureImpactDraftRequest(
  locale: Locale,
  node: ArchitectureNodeContext,
  impact: ArchitectureNodeImpact,
  nodes: ArchitectureModelSnapshot["nodes"],
  selectedChangedPaths: string[] = []
): string {
  const nodeLabel = localizedArchitectureText(node.label, locale);
  const connections = [...impact.incoming, ...impact.outgoing]
    .flatMap((connection) => {
      const relatedNode = nodes[connection.nodeId];
      if (!relatedNode) return [];
      return [{
        nodeId: connection.nodeId,
        direction: connection.direction,
        label: localizedArchitectureText(relatedNode.label, locale),
        relationshipLabels: connection.relationshipLabels
          .slice(0, 4)
          .map((label) => localizedArchitectureText(label, locale)),
        sourcePath: relatedNode.sourcePath,
        changedPaths: boundedArchitecturePaths(connection.changedPaths, 3),
        changedPathCount: connection.changedPaths.length
      }];
    })
    .slice(0, 12);
  const omittedConnections = Math.max(
    0,
    impact.connectedNodeCount - new Set(connections.map((connection) => connection.nodeId)).size
  );
  const changedPaths = [...new Set([
    ...(node.sourcePath ? [node.sourcePath] : []),
    ...boundedArchitecturePaths(selectedChangedPaths, 20),
    ...connections.flatMap((connection) => connection.changedPaths)
  ])].slice(0, 20);
  const connectionLines = connections.map((connection) => {
    const direction = locale === "zh-CN"
      ? connection.direction === "incoming" ? "连接到此节点" : "此节点连接到"
      : connection.direction === "incoming" ? "connects to this node" : "this node connects to";
    const relation = connection.relationshipLabels.length
      ? connection.relationshipLabels.join(" / ")
      : locale === "zh-CN" ? "未命名关系" : "unnamed relationship";
    const source = connection.sourcePath
      ? ` · ${locale === "zh-CN" ? "源码" : "source"} ${JSON.stringify(connection.sourcePath)}`
      : "";
    const changed = connection.changedPaths.length
      ? ` · ${locale === "zh-CN" ? "本次变更" : "changed"} ${connection.changedPaths
        .map((path) => JSON.stringify(path))
        .join(", ")}${connection.changedPathCount > connection.changedPaths.length
        ? ` (+${connection.changedPathCount - connection.changedPaths.length})`
        : ""}`
      : "";
    return `- ${direction}: ${JSON.stringify(connection.label)} · ${relation}${source}${changed}`;
  });

  if (locale === "zh-CN") {
    return [
      `评估工程架构节点 ${JSON.stringify(nodeLabel)} 的本次变更影响。`,
      "",
      "分析要求：",
      "- 先核对已附加的架构上下文、相关 Diff 和当前源码；架构记忆只作为可能过期的线索。",
      "- 仅做影响分析，不修改代码。",
      "- 区分已经由源码或 Diff 证实的影响、需要进一步验证的风险，以及明确不受影响的边界。",
      "- 检查接口契约、数据流、状态持久化、启动与部署、错误处理、权限、安全性和兼容性，但只报告与该节点实际相关的项目。",
      "- 给出需要补充或回归的测试，并按阻断、高、中、低排序风险。",
      "- 如果没有实质影响，也必须说明核对过的证据，不能只回答“没有影响”。",
      "",
      `选中节点：${JSON.stringify(nodeLabel)}${node.sourcePath
        ? ` · 源码 ${JSON.stringify(node.sourcePath)}`
        : ""}`,
      ...(connectionLines.length ? ["直接关系：", ...connectionLines] : ["直接关系：未记录"]),
      ...(omittedConnections > 0
        ? [`- 另有 ${omittedConnections} 个直接关联节点未列出，请结合架构上下文检查。`]
        : []),
      ...(changedPaths.length ? [
        "优先核对的源码或变更路径：",
        ...changedPaths.map((path) => `- ${JSON.stringify(path)}`)
      ] : []),
      "",
      "输出一份简洁的中文影响报告，包含结论、证据、受影响边界、风险、测试建议和待确认问题。"
    ].join("\n");
  }

  return [
    `Assess the current change impact of Project architecture node ${JSON.stringify(nodeLabel)}.`,
    "",
    "Analysis requirements:",
    "- Verify the attached architecture context, relevant Diff, and current source first. Treat architecture memory as potentially stale evidence.",
    "- Perform impact analysis only; do not modify code.",
    "- Separate impacts confirmed by source or Diff, risks that require verification, and boundaries shown to be unaffected.",
    "- Check API contracts, data flow, persisted state, startup and deployment, error handling, permissions, security, and compatibility, but report only items relevant to this node.",
    "- Recommend regression or missing tests and rank risks as blocking, high, medium, or low.",
    "- If there is no material impact, identify the evidence checked instead of only saying there is no impact.",
    "",
    `Selected node: ${JSON.stringify(nodeLabel)}${node.sourcePath
      ? ` · source ${JSON.stringify(node.sourcePath)}`
      : ""}`,
    ...(connectionLines.length ? ["Direct relationships:", ...connectionLines] : ["Direct relationships: none recorded"]),
    ...(omittedConnections > 0
      ? [`- ${omittedConnections} additional directly connected nodes are omitted; verify them from the architecture context.`]
      : []),
    ...(changedPaths.length ? [
      "Source or changed paths to prioritize:",
      ...changedPaths.map((path) => `- ${JSON.stringify(path)}`)
    ] : []),
    "",
    "Return a concise impact report with conclusion, evidence, affected boundaries, risks, test recommendations, and open questions."
  ].join("\n");
}

export function projectArchitectureDriftDraftRequest(
  locale: Locale,
  drift: ArchitectureMemoryDriftSummary
): string {
  const base = projectArchitectureDraftRequest(locale, "update");
  const entries = [
    ...drift.changed.map((path) => ({ kind: "changed" as const, path })),
    ...drift.added.map((path) => ({ kind: "added" as const, path })),
    ...drift.removed.map((path) => ({ kind: "removed" as const, path }))
  ].slice(0, 30);
  const omitted = Math.max(0, drift.total - entries.length);
  const lines = entries.map((entry) => {
    const label = locale === "zh-CN"
      ? entry.kind === "added" ? "新增" : entry.kind === "removed" ? "删除" : "修改"
      : entry.kind === "added" ? "added" : entry.kind === "removed" ? "removed" : "changed";
    return `- ${label}: ${JSON.stringify(entry.path)}`;
  });

  if (locale === "zh-CN") {
    return [
      base,
      "",
      `当前工程相对架构记忆检测到 ${drift.total} 个文件变化：新增 ${drift.addedCount}、删除 ${drift.removedCount}、修改 ${drift.changedCount}。`,
      ...lines,
      ...(omitted > 0
        ? [`- 另有 ${omitted} 个变化路径未列出，请继续检查当前工程和已附加 Diff。`]
        : []),
      "",
      "漂移核对要求：",
      "- 逐项检查这些路径是否改变组件职责、源码归属、接口、数据流、运行时边界或重要依赖。",
      "- 删除路径需要核对失效的 LikeC4 link、节点和关系；新增路径只在具有架构意义时建模。",
      "- 尝试识别由一增一删形成的重命名或移动，保留仍代表同一职责的稳定元素 ID。",
      "- 普通测试、文档、工具和实现细节可以不改架构，但必须说明判断依据。",
      "- 不要还原、覆盖或重写这些工程变更；本任务只维护 architecture/**/*.c4。",
      "",
      "完成后用中文列出已更新的架构项、无需更新的漂移文件及理由、验证结果和仍待确认的问题。"
    ].join("\n");
  }

  return [
    base,
    "",
    `The current Project differs from its architecture memory by ${drift.total} files: ${drift.addedCount} added, ${drift.removedCount} removed, and ${drift.changedCount} changed.`,
    ...lines,
    ...(omitted > 0
      ? [`- ${omitted} additional changed paths are omitted; inspect the current Project and attached Diff.`]
      : []),
    "",
    "Drift review requirements:",
    "- Check whether each path changes component responsibility, source ownership, interfaces, data flow, runtime boundaries, or important dependencies.",
    "- For removed paths, verify stale LikeC4 links, nodes, and relationships. Model added paths only when they are architecturally meaningful.",
    "- Detect rename or move pairs represented as one addition and one removal, preserving stable element ids when responsibility is unchanged.",
    "- Ordinary tests, documentation, utilities, and implementation details may leave architecture unchanged, but explain the evidence.",
    "- Do not revert, overwrite, or rewrite these Project changes. This task only maintains architecture/**/*.c4.",
    "",
    "Report updated architecture items, drift files that required no architecture change and why, validation results, and remaining questions."
  ].join("\n");
}

function boundedArchitecturePaths(paths: string[], limit: number): string[] {
  return [...new Set(paths
    .map((path) => path.trim())
    .filter((path) => path.length > 0 && path.length <= 1024))]
    .slice(0, limit);
}
