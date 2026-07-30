import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const rendererRoot = new URL("../apps/desktop/src/renderer/src/", import.meta.url);

async function rendererSource(file: string): Promise<string> {
  return readFile(new URL(file, rendererRoot), "utf8");
}

describe("desktop Chinese interface", () => {
  it("uses Chinese labels for the primary workbench navigation and composer", async () => {
    const source = await rendererSource("App.tsx");

    expect(source).toContain('{ id: "chat", label: t("对话")');
    expect(source).toContain('{ id: "plan", label: t("进度")');
    expect(source).toContain('{ id: "diff", label: t("变更")');
    expect(source).toContain('{ id: "architecture", label: t("架构")');
    expect(source).toContain('{ id: "workers", label: t("执行")');
    expect(source).toContain('{ id: "activity", label: t("记录")');
    expect(source).toContain('t("继续说明你希望调整的内容")');
    expect(source).toContain('t("描述你想实现或修改的内容")');
    expect(source).toContain('<span>{t("任务")}</span>');
    expect(source).toContain('placeholder={t("搜索任务")}');
    expect(source).toContain('label={t("帮我看懂这个工程")}');
    expect(source).toContain('label={t("帮我修复一个问题")}');
    expect(source).toContain('label={t("帮我实现一个功能")}');
    expect(source).toContain('label={t("从零创建一个小项目")}');
    expect(source).toContain('t("新建工程")');
    expect(source).toContain('t("打开已有工程")');
    expect(source).toContain('t("加载更早")');
    expect(source).toContain('mode: initialRequest ? "tail" : "forward"');
    expect(source).toContain('{ mode: "before", maxBytes: WORKER_LOG_PAGE_BYTES }');
    expect(source).toContain('t("描述你的需求")');
    expect(source).toContain("<TaskProgressSteps");
    expect(source).toContain('className="work-item-details"');
    expect(source).not.toContain("ExperienceModeControl");
    expect(source).not.toContain("experienceMode");
    expect(source).not.toContain('t("新建路由请求")');
    expect(source).toContain("onStarterRequestConsumed");
    expect(source).toContain("loadSetupStatus");
    expect(source).toContain('t("Agent 尚未准备好")');
    expect(source).toContain("codexOnlyRoleSelection");
    expect(source).toContain('t("仅使用 Codex（推荐）")');
    expect(source).toContain('t("复制后打开系统的“终端”应用，粘贴并按回车。")');
    expect(source).toContain('taskHeaderTitle(task?.title, 44, t)');
    expect(source).toContain('roleBadgeLabel(role, t)');
    expect(source).toContain('key={snapshot.workspace.path}');
    expect(source.match(/roleBadgeLabel\(role, t\)/g)).toHaveLength(1);
    expect(source).toContain('<span>{t("提供方")}</span>');
    expect(source).not.toContain('<span>Provider</span>');
    expect(source).toMatch(/provider\?\.modelProvider\s*\?/);
    expect(source).not.toContain('provider?.modelProvider ?? "自定义"');
  });

  it("uses Chinese labels in supporting desktop views", async () => {
    const [
      architecture,
      recoveryController,
      controlCenter,
      sessions,
      diff,
      terminal
    ] = await Promise.all([
      rendererSource("ArchitectureView.tsx"),
      rendererSource("architecture-recovery-controller.ts"),
      rendererSource("ControlCenterDialog.tsx"),
      rendererSource("SessionManagerDialog.tsx"),
      rendererSource("DiffViewer.tsx"),
      rendererSource("NativeTerminal.tsx")
    ]);

    expect(architecture).toContain("选择节点以查看详情");
    expect(architecture).toContain('t("架构记忆 v{revision}"');
    expect(architecture).toContain('t("架构记忆版本")');
    expect(architecture).toContain('t("这是已保存的历史快照，使用前请与当前工程核对。")');
    expect(architecture).toContain('t("返回当前架构")');
    expect(architecture).toContain("loadSystemArchitectureRevision");
    expect(architecture).toContain("beginSystemArchitectureUpdate");
    expect(architecture).not.toContain("finalizeSystemArchitectureUpdate");
    expect(recoveryController).toContain("api.finalizeSystemArchitectureUpdate");
    expect(architecture).toContain('t("架构候选恢复失败")');
    expect(architecture).toContain('t("重新检查")');
    expect(architecture).toContain('t("确认应用")');
    expect(architecture).toContain('t("放弃候选")');
    expect(architecture).toContain('t("撤销更新")');
    expect(architecture).toContain('snapshot?.status === "missing" && !snapshot.model');
    expect(controlCenter).toContain("控制中心");
    expect(sessions).toContain("会话管理");
    expect(diff).toContain("无法加载变更");
    expect(terminal).toContain("返回 Worker 日志");
  });
});

describe("desktop locale switching", () => {
  it("connects the workbench to the shared locale and exposes an immediate language switch", async () => {
    const source = await rendererSource("App.tsx");

    expect(source).toContain("Languages");
    expect(source).toContain("useI18n()");
    expect(source).toContain("toggleLocale");
    expect(source).toContain('t("对话")');
    expect(source).toContain('t("打开工作区")');
    expect(source).toContain("localizedToken(t,");
    expect(source).not.toContain('toLocaleTimeString("zh-CN"');
    expect(source).not.toContain('toLocaleDateString("zh-CN"');
    expect(source).not.toContain('toLocaleString("zh-CN"');
  });

  it("connects every supporting desktop surface to the shared locale", async () => {
    const files = [
      "ArchitectureView.tsx",
      "ControlCenterDialog.tsx",
      "SessionManagerDialog.tsx",
      "DiffViewer.tsx",
      "NativeTerminal.tsx"
    ];
    const sources = await Promise.all(files.map(rendererSource));

    for (const source of sources) expect(source).toContain("useI18n()");
    expect(sources[0]).toContain('t("选择节点以查看详情")');
    expect(sources[1]).toContain('t("控制中心")');
    expect(sources[1]).toContain("roleBadgeLabel(role, t)");
    expect(sources[1]).not.toContain("role.slice(0, 1).toUpperCase()");
    expect(sources[2]).toContain('t("会话管理")');
    expect(sources[3]).toContain('t("无法加载变更")');
    expect(sources[4]).toContain('t("返回 Worker 日志")');
  });

  it("keeps the native terminal session mounted when the locale changes", async () => {
    const source = await rendererSource("NativeTerminal.tsx");

    expect(source).toContain("const translatorRef = useRef(t);");
    expect(source).toContain("translatorRef.current = t;");
    expect(source).toContain('translatorRef.current("正在连接原生会话...")');
    expect(source).toContain("}, [taskId, worker.id, workspace]);");
    expect(source).not.toContain("}, [t, taskId, worker.id, workspace]);");
  });
});

describe("desktop Worker history presentation", () => {
  it("separates current logical Workers from collapsible execution history", async () => {
    const source = await rendererSource("App.tsx");

    expect(source).toContain("workerTurnExecutionSummary");
    expect(source).toContain("workerRunContinuityById");
    expect(source).toContain('className="worker-list-mode"');
    expect(source).toContain('<details className="worker-turn-group"');
    expect(source).toContain("defaultOpen={group.kind === \"feature\"");
  });
});
