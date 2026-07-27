import { describe, expect, it } from "vitest";
import {
  composerDensity,
  filterTasksForNavigator,
  relativeTaskTime,
  roleBadgeLabel,
  roleTargetAccessibleLabel,
  statusBarPresentation,
  taskFeatureState,
  taskHeaderTitle,
  taskStageIndex,
  taskStateLabel,
  taskNavigatorMeta
} from "../apps/desktop/src/renderer/src/workbench-presentation.js";
import type { ConfigurableRole, TaskSummary } from "../apps/desktop/src/renderer/src/types.js";
import { createTranslator } from "../apps/desktop/src/renderer/src/i18n.js";

describe("desktop workbench presentation", () => {
  it("keeps task titles ahead of compact neutral metadata", () => {
    expect(taskNavigatorMeta({
      status: "done",
      workerCount: 3,
      created_at: "2026-07-24T10:00:00.000Z"
    }, new Date("2026-07-24T12:00:00.000Z"))).toEqual({
      state: "已完成",
      runs: "3 次执行",
      time: "2 小时前"
    });
  });

  it("maps internal orchestration states to four human-facing stages", () => {
    expect(taskStageIndex("judging")).toBe(0);
    expect(taskStageIndex("actor_running")).toBe(1);
    expect(taskStageIndex("critic_running")).toBe(2);
    expect(taskStageIndex("verifying")).toBe(2);
    expect(taskStageIndex("done")).toBe(3);

    expect(taskStateLabel("judging")).toBe("正在理解需求");
    expect(taskStateLabel("actor_running")).toBe("正在编写代码");
    expect(taskStateLabel("verifying")).toBe("正在检查结果");
    expect(taskStateLabel("revision_needed")).toBe("需要处理");
    expect(taskStateLabel("done")).toBe("已完成");

    expect(taskFeatureState("ready_for_pair")).toBe("等待开始");
    expect(taskFeatureState("actor_running")).toBe("正在编写");
    expect(taskFeatureState("critic_running")).toBe("正在检查");
    expect(taskFeatureState("approved")).toBe("已完成");
  });

  it("filters visible tasks by title, path, id, and localized status", () => {
    const tasks = [
      task({
        id: "task-tetris",
        title: "做个俄罗斯方块的游戏",
        cwd: "/tmp/Falling-Blocks",
        status: "done"
      }),
      task({
        id: "task-release",
        title: "Publish desktop release",
        cwd: "/tmp/parallel-codex",
        status: "failed"
      }),
      task({
        id: "task-routed",
        title: "路由结果",
        cwd: "/tmp/router",
        status: "routed"
      }),
      task({
        id: "task-pair",
        title: "准备执行",
        cwd: "/tmp/pair",
        status: "ready_for_pair"
      }),
      task({
        id: "task-archived",
        title: "旧任务",
        cwd: "/tmp/archive",
        status: "done",
        archived_at: "2026-07-24T11:00:00.000Z"
      })
    ];

    expect(filterTasksForNavigator(tasks, "俄罗斯").map((item) => item.id)).toEqual(["task-tetris"]);
    expect(filterTasksForNavigator(tasks, "falling-blocks").map((item) => item.id)).toEqual(["task-tetris"]);
    expect(filterTasksForNavigator(tasks, "TASK-RELEASE").map((item) => item.id)).toEqual(["task-release"]);
    expect(filterTasksForNavigator(tasks, "失败").map((item) => item.id)).toEqual(["task-release"]);
    expect(filterTasksForNavigator(tasks, "已路由").map((item) => item.id)).toEqual(["task-routed"]);
    expect(filterTasksForNavigator(tasks, "等待结对").map((item) => item.id)).toEqual(["task-pair"]);
    expect(filterTasksForNavigator(tasks, "").map((item) => item.id)).toEqual([
      "task-tetris",
      "task-release",
      "task-routed",
      "task-pair"
    ]);
  });

  it("normalizes and truncates the task title used by the application header", () => {
    expect(taskHeaderTitle(null)).toBe("主对话");
    expect(taskHeaderTitle("  第一行\n第二行  ")).toBe("第一行 第二行");
    expect(taskHeaderTitle("这是一个非常长的任务标题", 8)).toBe("这是一个非常长…");
    expect(taskHeaderTitle("1234567😀abc", 9)).toBe("1234567😀…");
  });

  it("uses readable Chinese role badges", () => {
    const roles: ConfigurableRole[] = ["main", "judge", "actor", "critic"];
    expect(roles.map(roleBadgeLabel)).toEqual(["主", "法", "实", "审"]);
    expect(roleTargetAccessibleLabel("critic", { engine: "claude", model: "sonnet" }))
      .toBe("审查者：claude · sonnet；打开角色配置");
    expect(roleTargetAccessibleLabel("actor", { engine: "codex", model: "" }))
      .toBe("实现者：codex；打开角色配置");
  });

  it("uses stable relative task times", () => {
    const now = new Date("2026-07-24T12:00:00.000Z");
    expect(relativeTaskTime("2026-07-24T11:59:40.000Z", now)).toBe("刚刚");
    expect(relativeTaskTime("2026-07-24T11:42:00.000Z", now)).toBe("18 分钟前");
    expect(relativeTaskTime("2026-07-22T12:00:00.000Z", now)).toBe("2 天前");
  });

  it("expands the compact composer only when its content needs room", () => {
    expect(composerDensity(false, false, "", 0)).toBe("full");
    expect(composerDensity(true, false, "", 0)).toBe("compact");
    expect(composerDensity(true, true, "", 0)).toBe("expanded");
    expect(composerDensity(true, false, "line one\nline two", 0)).toBe("expanded");
    expect(composerDensity(true, false, "", 1)).toBe("expanded");
    expect(composerDensity(true, false, "", 0, true)).toBe("expanded");
  });

  it("keeps global status concise and does not repeat task title", () => {
    expect(statusBarPresentation({ error: null, notice: null, run: null, taskStatus: "done" })).toEqual({
      label: "任务已完成",
      tone: "success",
      showStop: false
    });
    expect(statusBarPresentation({
      error: null,
      notice: null,
      run: { status: "running", kind: "handle-request" },
      taskStatus: "actor_running"
    })).toEqual({ label: "正在理解你的请求", tone: "active", showStop: true });
    expect(statusBarPresentation({
      error: null,
      notice: null,
      run: { status: "running", kind: "resume-task" },
      taskStatus: "actor_running"
    })).toEqual({ label: "正在编写代码", tone: "active", showStop: true });
    expect(statusBarPresentation({
      error: null,
      notice: null,
      run: { status: "running", kind: "handle-request" },
      taskStatus: "judging"
    })).toEqual({ label: "正在理解你的请求", tone: "active", showStop: true });
    expect(statusBarPresentation({
      error: null,
      notice: null,
      run: null,
      taskStatus: null,
      setupAttention: true
    })).toEqual({ label: "需要完成设置", tone: "warning", showStop: false });
  });

  it("presents and searches workbench metadata in English", () => {
    const en = createTranslator("en-US");
    const paired = task({ id: "task-pair", status: "ready_for_pair" });

    expect(taskNavigatorMeta(paired, new Date("2026-07-24T12:00:00.000Z"), en)).toEqual({
      state: "Waiting for pair",
      runs: "2 runs",
      time: "2 hours ago"
    });
    expect(filterTasksForNavigator([paired], "waiting for pair", en)).toEqual([paired]);
    expect(taskHeaderTitle(null, 44, en)).toBe("Main chat");
    expect((["main", "judge", "actor", "critic"] as ConfigurableRole[])
      .map((role) => roleBadgeLabel(role, en))).toEqual(["M", "J", "A", "C"]);
    expect(roleTargetAccessibleLabel("critic", { engine: "claude", model: "sonnet" }, en))
      .toBe("Critic: claude · sonnet; open role configuration");
    expect(statusBarPresentation({ error: null, notice: null, run: null, taskStatus: "done" }, en))
      .toEqual({ label: "Task completed", tone: "success", showStop: false });
  });
});

function task(overrides: Partial<TaskSummary>): TaskSummary {
  return {
    id: "task-1",
    title: "任务",
    created_at: "2026-07-24T10:00:00.000Z",
    cwd: "/tmp/project",
    mode: "complex",
    status: "done",
    turnCount: 1,
    workerCount: 2,
    nativeSessionCount: 2,
    ...overrides
  };
}
