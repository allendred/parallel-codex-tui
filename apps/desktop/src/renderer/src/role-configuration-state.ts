import type { RoleConfigurationScope } from "./types.js";
import { defaultTranslator, type Translator } from "./i18n.js";

interface RoleConfigurationStateInput {
  scope: RoleConfigurationScope;
  taskId: string | null;
  activeRun: { task_id: string | null } | null;
}

export function roleConfigurationBlockReason(
  input: RoleConfigurationStateInput,
  t: Translator = defaultTranslator
): string | null {
  if (
    input.scope === "task"
    && input.taskId
    && input.activeRun?.task_id === input.taskId
  ) {
    return t("当前任务仍在运行。请先停止任务或等待结束，再修改其角色配置。");
  }
  return null;
}
