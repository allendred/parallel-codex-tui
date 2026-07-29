import { describe, expect, it } from "vitest";
import {
  projectArchitectureCoverageDraftRequest,
  projectArchitectureDraftRequest,
  projectArchitectureDriftDraftRequest,
  projectArchitectureImpactDraftRequest
} from "../apps/desktop/src/renderer/src/architecture-draft.js";

describe("Project architecture analysis request", () => {
  it("requests a Chinese, source-controlled, evidence-backed LikeC4 model", () => {
    const request = projectArchitectureDraftRequest("zh-CN");

    expect(request).toContain("检查当前工作区");
    expect(request).toContain("architecture/system.c4");
    expect(request).toContain("入口、包或模块");
    expect(request).toContain("运行时边界");
    expect(request).toContain("存储以及外部依赖");
    expect(request).toContain("仓库源码或配置文件作为依据");
    expect(request).toContain("关系名称");
    expect(request).toContain("link ./src/main.ts");
    expect(request).toContain("名为 index 的视图");
    expect(request).toContain("简体中文 || English");
    expect(request).toContain("用户界面 || User interface");
    expect(request).toContain("中文在前、英文在后");
    expect(request).toContain("ASCII 标识符");
    expect(request).toContain("LikeC4");
    expect(request).toContain("不要把它们画入工程架构");
    expect(request).toContain("待用户审阅的架构候选");
    expect(request).toContain("只能创建、修改或删除 architecture/**/*.c4");
    expect(request).toContain("不要声称候选已经正式应用");
    expect(request).toContain("用中文报告");
  });

  it("keeps the English architecture request available for the English UI", () => {
    const request = projectArchitectureDraftRequest("en-US");

    expect(request).toContain("inspect the current Workspace");
    expect(request).toContain("architecture/system.c4");
    expect(request).toContain("source-controlled");
    expect(request).toContain("entry points");
    expect(request).toContain("packages or modules");
    expect(request).toContain("runtime boundaries");
    expect(request).toContain("storage");
    expect(request).toContain("external dependencies");
    expect(request).toContain("source evidence");
    expect(request).toContain("relationships");
    expect(request).toContain("link ./src/main.ts");
    expect(request).toContain("view index");
    expect(request).toContain("user-visible element title");
    expect(request).toContain("Simplified Chinese || English");
    expect(request).toContain("Chinese first and English second");
    expect(request).toContain("stable ASCII identifiers");
    expect(request).toContain("validate");
    expect(request).toContain("LikeC4");
    expect(request).toContain("Do not model Parallel Codex");
    expect(request).toContain("reviewable architecture candidate");
    expect(request).toContain("Only create, change, or remove architecture/**/*.c4");
    expect(request).toContain("Do not claim that the candidate has been accepted");
  });

  it("updates an existing model without rebuilding stable architecture ids", () => {
    const chinese = projectArchitectureDraftRequest("zh-CN", "update");
    const english = projectArchitectureDraftRequest("en-US", "update");

    expect(chinese).toContain("根据现有源码更新");
    expect(chinese).toContain("先读取现有 architecture/**/*.c4");
    expect(chinese).toContain("保留仍然正确的元素 ID、视图 ID");
    expect(chinese).toContain("删除已不存在的边界和关系");
    expect(chinese).toContain("更新源码仓库中的 architecture/system.c4");
    expect(english).toContain("update its LikeC4 Project architecture model");
    expect(english).toContain("Read the existing architecture/**/*.c4");
    expect(english).toContain("Preserve correct element ids, view ids");
    expect(english).toContain("Remove boundaries and relationships");
  });

  it("focuses a reviewable architecture update draft on unmapped changed files", () => {
    const chinese = projectArchitectureCoverageDraftRequest("zh-CN", [
      "src/new-api.ts",
      "src/new-api.ts",
      "tests/new-api.test.ts"
    ]);
    const english = projectArchitectureCoverageDraftRequest("en-US", ["src/new-api.ts"]);

    expect(chinese).toContain("根据现有源码更新");
    expect(chinese).toContain("\"src/new-api.ts\"");
    expect(chinese.match(/\"src\/new-api\.ts\"/g)).toHaveLength(1);
    expect(chinese).toContain("可以不建模，但必须在结果中说明未建模原因");
    expect(chinese).toContain("不要为了提高覆盖数字");
    expect(english).toContain("not yet mapped to Project architecture nodes");
    expect(english).toContain("Do not create low-value nodes");

    const bounded = projectArchitectureCoverageDraftRequest(
      "zh-CN",
      Array.from({ length: 23 }, (_, index) => `src/file-${index}.ts`)
    );
    expect(bounded).toContain("另有 3 个未映射文件");
  });

  it("prepares a bounded bilingual impact analysis without changing code", () => {
    const node = {
      id: "desktop",
      label: "桌面端 || Desktop",
      kind: "application",
      sourcePath: "apps/desktop",
      relationships: ["桌面端 调用 守护进程 || Desktop Calls Daemon"]
    };
    const nodes = {
      desktop: node,
      daemon: {
        id: "daemon",
        label: "守护进程 || Daemon",
        kind: "service",
        sourcePath: "src/daemon",
        relationships: []
      }
    };
    const impact = {
      incoming: [],
      outgoing: [{
        nodeId: "daemon",
        direction: "outgoing" as const,
        relationshipLabels: ["调用 || Calls"],
        changedPaths: ["src/daemon/service.ts"]
      }],
      connectedNodeCount: 1,
      changedNodeCount: 1
    };

    const chinese = projectArchitectureImpactDraftRequest(
      "zh-CN",
      node,
      impact,
      nodes,
      ["apps/desktop/src/renderer/src/ArchitectureView.tsx"]
    );
    const english = projectArchitectureImpactDraftRequest(
      "en-US",
      node,
      impact,
      nodes
    );

    expect(chinese).toContain("评估工程架构节点 \"桌面端\"");
    expect(chinese).toContain("仅做影响分析，不修改代码");
    expect(chinese).toContain("此节点连接到: \"守护进程\" · 调用");
    expect(chinese).toContain("\"src/daemon/service.ts\"");
    expect(chinese).toContain("\"apps/desktop/src/renderer/src/ArchitectureView.tsx\"");
    expect(chinese).toContain("证据、受影响边界、风险、测试建议");
    expect(english).toContain("Project architecture node \"Desktop\"");
    expect(english).toContain("impact analysis only; do not modify code");
    expect(english).toContain("this node connects to: \"Daemon\" · Calls");

    const connectedNodes = Object.fromEntries(Array.from({ length: 14 }, (_, index) => [
      `node-${index}`,
      {
        id: `node-${index}`,
        label: `节点 ${index} || Node ${index}`,
        kind: "component",
        relationships: []
      }
    ]));
    const bounded = projectArchitectureImpactDraftRequest(
      "zh-CN",
      node,
      {
        incoming: [],
        outgoing: Array.from({ length: 14 }, (_, index) => ({
          nodeId: `node-${index}`,
          direction: "outgoing" as const,
          relationshipLabels: ["调用 || Calls"],
          changedPaths: []
        })),
        connectedNodeCount: 14,
        changedNodeCount: 0
      },
      { desktop: node, ...connectedNodes }
    );
    expect(bounded).toContain("另有 2 个直接关联节点未列出");
    expect(bounded).not.toContain("\"节点 13\"");
  });

  it("prepares a reviewable architecture update from persisted Project drift", () => {
    const drift = {
      total: 4,
      addedCount: 1,
      removedCount: 1,
      changedCount: 2,
      added: ["src/new-api.ts"],
      removed: ["src/legacy-api.ts"],
      changed: ["src/app.ts", "tests/app.test.ts"],
      truncated: false
    };
    const chinese = projectArchitectureDriftDraftRequest("zh-CN", drift);
    const english = projectArchitectureDriftDraftRequest("en-US", drift);

    expect(chinese).toContain("检测到 4 个文件变化");
    expect(chinese).toContain("新增: \"src/new-api.ts\"");
    expect(chinese).toContain("删除: \"src/legacy-api.ts\"");
    expect(chinese).toContain("修改: \"src/app.ts\"");
    expect(chinese).toContain("识别由一增一删形成的重命名或移动");
    expect(chinese).toContain("不要还原、覆盖或重写这些工程变更");
    expect(english).toContain("differs from its architecture memory by 4 files");
    expect(english).toContain("added: \"src/new-api.ts\"");
    expect(english).toContain("Do not revert, overwrite, or rewrite");

    const bounded = projectArchitectureDriftDraftRequest("zh-CN", {
      total: 45,
      addedCount: 45,
      removedCount: 0,
      changedCount: 0,
      added: Array.from({ length: 40 }, (_, index) => `src/file-${index}.ts`),
      removed: [],
      changed: [],
      truncated: true
    });
    expect(bounded).toContain("另有 15 个变化路径未列出");
    expect(bounded).not.toContain("\"src/file-31.ts\"");
  });
});
