import { describe, expect, it } from "vitest";
import { roleConfigurationBlockReason } from "../apps/desktop/src/renderer/src/role-configuration-state.js";
import { createTranslator } from "../apps/desktop/src/renderer/src/i18n.js";

describe("desktop role configuration state", () => {
  it("blocks saved role changes for the task that owns the active Run", () => {
    expect(roleConfigurationBlockReason({
      scope: "task",
      taskId: "task-active",
      activeRun: { task_id: "task-active" }
    })).toBe("当前任务仍在运行。请先停止任务或等待结束，再修改其角色配置。");
  });

  it("does not block one-shot or future role changes while a task runs", () => {
    const activeRun = { task_id: "task-active" };

    expect(roleConfigurationBlockReason({ scope: "next", taskId: "task-active", activeRun })).toBeNull();
    expect(roleConfigurationBlockReason({ scope: "future", taskId: "task-active", activeRun })).toBeNull();
  });

  it("does not block another task or an inactive task", () => {
    expect(roleConfigurationBlockReason({
      scope: "task",
      taskId: "task-selected",
      activeRun: { task_id: "task-other" }
    })).toBeNull();
    expect(roleConfigurationBlockReason({
      scope: "task",
      taskId: "task-selected",
      activeRun: null
    })).toBeNull();
    expect(roleConfigurationBlockReason({
      scope: "task",
      taskId: null,
      activeRun: { task_id: null }
    })).toBeNull();
  });

  it("explains a blocked task-scoped change in English", () => {
    expect(roleConfigurationBlockReason({
      scope: "task",
      taskId: "task-active",
      activeRun: { task_id: "task-active" }
    }, createTranslator("en-US"))).toBe(
      "This task is still running. Stop it or wait for it to finish before changing its role configuration."
    );
  });
});
