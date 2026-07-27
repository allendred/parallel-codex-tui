import type { ConfigurableRole, RunView, TaskState, TaskSummary } from "./types.js";
import { defaultTranslator, localizedToken, type Translator } from "./i18n.js";

export function relativeTaskTime(
  value: string,
  now = new Date(),
  t: Translator = defaultTranslator
): string {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return "";

  const minutes = Math.max(0, Math.floor((now.getTime() - time) / 60_000));
  if (minutes < 1) return t("刚刚");
  if (minutes < 60) return minutes === 1 ? t("1 分钟前") : t("{count} 分钟前", { count: minutes });

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? t("1 小时前") : t("{count} 小时前", { count: hours });

  const days = Math.floor(hours / 24);
  if (days < 7) return days === 1 ? t("1 天前") : t("{count} 天前", { count: days });

  return new Date(time).toLocaleDateString(t.locale, { month: "short", day: "numeric" });
}

export function taskNavigatorMeta(
  task: Pick<TaskSummary, "status" | "workerCount" | "created_at">,
  now = new Date(),
  t: Translator = defaultTranslator
) {
  return {
    state: humanState(task.status, t),
    runs: task.workerCount === 1 ? t("1 次执行") : t("{count} 次执行", { count: task.workerCount }),
    time: relativeTaskTime(task.created_at, now, t)
  };
}

export function taskStageIndex(state: string): number {
  if (["done", "approved", "completed"].includes(state)) return 3;
  if ([
    "critic_running",
    "critic_done",
    "revision_needed",
    "integrating",
    "verifying"
  ].includes(state)) return 2;
  if (["actor_running", "actor_done"].includes(state)) return 1;
  return 0;
}

export function taskStateLabel(
  state: string,
  t: Translator = defaultTranslator
): string {
  if (["done", "approved", "completed"].includes(state)) return t("已完成");
  if (["failed", "cancelled", "revision_needed"].includes(state)) return t("需要处理");
  if (state === "paused") return t("已暂停");
  if (["actor_running", "actor_done"].includes(state)) return t("正在编写代码");
  if (["critic_running", "critic_done", "integrating", "verifying"].includes(state)) {
    return t("正在检查结果");
  }
  if ([
    "created",
    "queued",
    "starting",
    "running",
    "routed",
    "judging",
    "ready_for_pair"
  ].includes(state)) {
    return t("正在理解需求");
  }
  return t("准备开始");
}

export function taskFeatureState(
  state: string,
  t: Translator = defaultTranslator
): string {
  if (["done", "approved", "completed"].includes(state)) return t("已完成");
  if (["failed", "cancelled", "revision_needed"].includes(state)) return t("需要处理");
  if (state === "paused") return t("已暂停");
  if (["actor_running", "actor_done"].includes(state)) return t("正在编写");
  if (["critic_running", "critic_done", "integrating", "verifying"].includes(state)) {
    return t("正在检查");
  }
  return t("等待开始");
}

export function filterTasksForNavigator(
  tasks: TaskSummary[],
  query: string,
  t: Translator = defaultTranslator
): TaskSummary[] {
  const visible = tasks.filter((task) => !task.archived_at);
  const needle = query.trim().toLowerCase();
  if (!needle) return visible;

  return visible.filter((task) => [
    task.id,
    task.title,
    task.cwd,
    task.mode,
    task.status,
    humanState(task.status, t)
  ].some((value) => value.toLowerCase().includes(needle)));
}

export function taskHeaderTitle(
  title: string | null | undefined,
  maxLength = 44,
  t: Translator = defaultTranslator
): string {
  const normalized = title?.replace(/\s+/g, " ").trim() || t("主对话");
  const characters = Array.from(normalized);
  if (characters.length <= maxLength) return normalized;
  if (maxLength <= 1) return "…";
  return `${characters.slice(0, maxLength - 1).join("").trimEnd()}…`;
}

export function roleBadgeLabel(
  role: ConfigurableRole,
  translatorOrIndex: Translator | number = defaultTranslator
): string {
  const t = typeof translatorOrIndex === "function" ? translatorOrIndex : defaultTranslator;
  const labels: Record<ConfigurableRole, "主" | "法" | "实" | "审"> = {
    main: "主",
    judge: "法",
    actor: "实",
    critic: "审"
  };
  return t(labels[role]);
}

export function roleTargetAccessibleLabel(
  role: ConfigurableRole,
  target: { engine: string; model: string },
  t: Translator = defaultTranslator
): string {
  const roleName = localizedToken(t, role);
  const selection = [target.engine.trim(), target.model.trim()].filter(Boolean).join(" · ");
  return t("{role}：{selection}；打开角色配置", { role: roleName, selection });
}

export type ComposerDensity = "full" | "compact" | "expanded";

export function composerDensity(
  compact: boolean,
  focused: boolean,
  value: string,
  referenceCount: number,
  forceExpanded = false
): ComposerDensity {
  if (!compact) return "full";
  return focused || value.includes("\n") || value.length > 90 || referenceCount > 0 || forceExpanded
    ? "expanded"
    : "compact";
}

export function statusBarPresentation(input: {
  error: string | null;
  notice: string | null;
  run: Pick<RunView, "status" | "kind"> | null;
  taskStatus: TaskState | null;
  setupAttention?: boolean;
}, t: Translator = defaultTranslator) {
  if (input.error) {
    return { label: t("需要处理"), tone: "danger", showStop: Boolean(input.run) } as const;
  }
  if (input.notice) {
    return { label: input.notice, tone: "success", showStop: Boolean(input.run) } as const;
  }
  if (input.run) {
    const label = input.run.status === "queued"
      ? t("请求已排队")
      : input.run.status === "cancelling"
        ? t("正在停止请求")
        : input.run.kind === "handle-request"
          ? t("正在理解你的请求")
          : taskStateLabel(input.taskStatus ?? "running", t);
    return { label, tone: "active", showStop: true } as const;
  }
  if (input.setupAttention) {
    return { label: t("需要完成设置"), tone: "warning", showStop: false } as const;
  }
  if (input.taskStatus === "done") {
    return { label: t("任务已完成"), tone: "success", showStop: false } as const;
  }
  if (input.taskStatus === "paused") {
    return { label: t("任务已暂停"), tone: "warning", showStop: false } as const;
  }
  if (input.taskStatus && ["failed", "cancelled", "revision_needed"].includes(input.taskStatus)) {
    return { label: t("需要处理"), tone: "danger", showStop: false } as const;
  }
  if (input.taskStatus && [
    "routed",
    "judging",
    "ready_for_pair",
    "actor_running",
    "critic_running",
    "integrating",
    "verifying"
  ].includes(input.taskStatus)) {
    return {
      label: taskStateLabel(input.taskStatus, t),
      tone: "active",
      showStop: false
    } as const;
  }
  return { label: t("就绪"), tone: "success", showStop: false } as const;
}

function humanState(state: string, t: Translator): string {
  return localizedToken(t, state);
}
