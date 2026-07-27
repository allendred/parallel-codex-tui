import {
  Archive,
  ArchiveRestore,
  Check,
  Download,
  LoaderCircle,
  MessageSquareText,
  Pencil,
  Plus,
  RotateCcw,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  activateMainConversation,
  archiveMainConversation,
  archiveTask,
  exportMainConversation,
  exportTask,
  listMainConversations,
  renameMainConversation,
  renameTask,
  startMainConversation
} from "./api";
import type { MainConversationSummary, TaskSummary } from "./types";
import { localizedToken, useI18n, type Locale, type Translator } from "./i18n";

type SessionTab = "conversations" | "tasks";

export function SessionManagerDialog({
  workspace,
  tasks,
  activeTaskId,
  onClose,
  onSelectTask,
  onChanged,
  onError,
  onNotice
}: {
  workspace: string;
  tasks: TaskSummary[];
  activeTaskId: string | null;
  onClose: () => void;
  onSelectTask: (taskId: string) => Promise<void>;
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { locale, t } = useI18n();
  const [tab, setTab] = useState<SessionTab>("conversations");
  const [showArchived, setShowArchived] = useState(false);
  const [conversations, setConversations] = useState<MainConversationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const catalog = await listMainConversations(workspace, true);
      setConversations(catalog.conversations);
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [onError, workspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleConversations = useMemo(
    () => conversations.filter((item) => showArchived || !item.archivedAt || item.current),
    [conversations, showArchived]
  );
  const visibleTasks = useMemo(
    () => tasks.filter((item) => showArchived || !item.archived_at),
    [showArchived, tasks]
  );

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const startRename = (key: string, currentTitle: string) => {
    setEditing(key);
    setTitle(currentTitle);
  };

  const finishConversationRename = async (conversation: MainConversationSummary) => {
    const next = title.trim();
    if (!next || next === conversation.title) {
      setEditing(null);
      return;
    }
    await run(`rename:${conversationKey(conversation.id)}`, async () => {
      await renameMainConversation(workspace, conversation.id, next);
      setEditing(null);
      await Promise.all([load(), onChanged()]);
      onNotice(t("对话已重命名"));
    });
  };

  const finishTaskRename = async (task: TaskSummary) => {
    const next = title.trim();
    if (!next || next === task.title) {
      setEditing(null);
      return;
    }
    await run(`rename:${task.id}`, async () => {
      await renameTask(workspace, task.id, next);
      setEditing(null);
      await onChanged();
      onNotice(t("任务已重命名"));
    });
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="session-dialog" role="dialog" aria-modal="true" aria-labelledby="session-dialog-title">
        <header className="dialog-header">
          <div>
            <span className="section-kicker">{t("工作区历史")}</span>
            <h2 id="session-dialog-title">{t("会话管理")}</h2>
          </div>
          <button className="icon-button" title={t("关闭")} aria-label={t("关闭")} onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="session-toolbar">
          <div className="session-tabs" role="tablist" aria-label={t("会话类型")}>
            <button
              className={tab === "conversations" ? "active" : ""}
              role="tab"
              aria-selected={tab === "conversations"}
              onClick={() => setTab("conversations")}
            >
              {t("对话")} <span>{conversations.length}</span>
            </button>
            <button
              className={tab === "tasks" ? "active" : ""}
              role="tab"
              aria-selected={tab === "tasks"}
              onClick={() => setTab("tasks")}
            >
              {t("任务")} <span>{tasks.length}</span>
            </button>
          </div>
          <label className="archive-toggle">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(event) => setShowArchived(event.target.checked)}
            />
            <span>{t("已归档")}</span>
          </label>
          {tab === "conversations" ? (
            <button className="command-button primary" disabled={Boolean(busy)} onClick={() => void run("new", async () => {
              await startMainConversation(workspace);
              await Promise.all([load(), onChanged()]);
              onNotice(t("已开始新对话"));
              onClose();
            })}>
              {busy === "new" ? <LoaderCircle size={14} className="spin" /> : <Plus size={14} />}
              {t("新建对话")}
            </button>
          ) : null}
        </div>
        <div className="session-list">
          {loading ? (
            <div className="session-loading"><LoaderCircle size={17} className="spin" /> {t("正在加载会话")}</div>
          ) : null}
          {!loading && tab === "conversations" ? visibleConversations.map((conversation) => {
            const key = conversationKey(conversation.id);
            const editingKey = `conversation:${key}`;
            return (
              <div className={`session-row ${conversation.current ? "current" : ""}`} key={key}>
                <MessageSquareText size={16} aria-hidden="true" />
                <div className="session-copy">
                  {editing === editingKey ? (
                    <RenameField
                      value={title}
                      onChange={setTitle}
                      onCancel={() => setEditing(null)}
                      onSubmit={() => void finishConversationRename(conversation)}
                    />
                  ) : <strong>{conversation.title}</strong>}
                  <small>
                    {t("{requests} 次请求 · {sessions} 个原生会话 · {time}", {
                      requests: conversation.userMessageCount,
                      sessions: conversation.nativeSessionCount,
                      time: sessionTime(conversation.lastActivityAt, locale, t)
                    })}
                  </small>
                </div>
                <div className="session-labels">
                  {conversation.current ? <span className="session-current">{t("当前")}</span> : null}
                  {conversation.archivedAt ? <span>{t("已归档")}</span> : null}
                </div>
                <div className="session-actions">
                  {!conversation.current && !conversation.archivedAt ? (
                    <SessionAction
                      label={t("继续对话")}
                      icon={RotateCcw}
                      busy={busy === `activate:${key}`}
                      onClick={() => void run(`activate:${key}`, async () => {
                        await activateMainConversation(workspace, conversation.id);
                        await Promise.all([load(), onChanged()]);
                        onNotice(t("对话已恢复"));
                        onClose();
                      })}
                    />
                  ) : null}
                  <SessionAction
                    label={t("重命名对话")}
                    icon={Pencil}
                    disabled={Boolean(busy)}
                    onClick={() => startRename(editingKey, conversation.title)}
                  />
                  <SessionAction
                    label={conversation.archivedAt ? t("取消归档对话") : t("归档对话")}
                    icon={conversation.archivedAt ? ArchiveRestore : Archive}
                    disabled={conversation.current || Boolean(busy)}
                    busy={busy === `archive:${key}`}
                    onClick={() => void run(`archive:${key}`, async () => {
                      await archiveMainConversation(workspace, conversation.id, !conversation.archivedAt);
                      await Promise.all([load(), onChanged()]);
                      onNotice(conversation.archivedAt ? t("对话已恢复") : t("对话已归档"));
                    })}
                  />
                  <SessionAction
                    label={t("导出对话")}
                    icon={Download}
                    busy={busy === `export:${key}`}
                    onClick={() => void run(`export:${key}`, async () => {
                      const result = await exportMainConversation(workspace, conversation.id);
                      await window.parallelCodex.showPath(result.exported.path);
                      onNotice(t("对话已导出"));
                    })}
                  />
                </div>
              </div>
            );
          }) : null}
          {!loading && tab === "tasks" ? visibleTasks.map((task) => {
            const editingKey = `task:${task.id}`;
            return (
              <div className={`session-row ${task.id === activeTaskId ? "current" : ""}`} key={task.id}>
                <span className={`status-dot ${stateTone(task.status)}`} title={localizedToken(t, task.status)} />
                <div className="session-copy">
                  {editing === editingKey ? (
                    <RenameField
                      value={title}
                      onChange={setTitle}
                      onCancel={() => setEditing(null)}
                      onSubmit={() => void finishTaskRename(task)}
                    />
                  ) : <strong>{task.title}</strong>}
                  <small>{t("{turns} 轮对话 · {workers} 条 Worker 记录 · {time}", {
                    turns: task.turnCount,
                    workers: task.workerCount,
                    time: sessionTime(task.created_at, locale, t)
                  })}</small>
                </div>
                <div className="session-labels">
                  {task.id === activeTaskId ? <span className="session-current">{t("当前")}</span> : null}
                  {task.archived_at ? <span>{t("已归档")}</span> : null}
                </div>
                <div className="session-actions">
                  {task.id !== activeTaskId && !task.archived_at ? (
                    <SessionAction
                      label={t("打开任务")}
                      icon={RotateCcw}
                      busy={busy === `activate:${task.id}`}
                      onClick={() => void run(`activate:${task.id}`, async () => {
                        await onSelectTask(task.id);
                        onClose();
                      })}
                    />
                  ) : null}
                  <SessionAction
                    label={t("重命名任务")}
                    icon={Pencil}
                    disabled={Boolean(busy)}
                    onClick={() => startRename(editingKey, task.title)}
                  />
                  <SessionAction
                    label={task.archived_at ? t("取消归档任务") : t("归档任务")}
                    icon={task.archived_at ? ArchiveRestore : Archive}
                    disabled={task.id === activeTaskId || Boolean(busy)}
                    busy={busy === `archive:${task.id}`}
                    onClick={() => void run(`archive:${task.id}`, async () => {
                      await archiveTask(workspace, task.id, !task.archived_at);
                      await onChanged();
                      onNotice(task.archived_at ? t("任务已恢复") : t("任务已归档"));
                    })}
                  />
                  <SessionAction
                    label={t("导出任务")}
                    icon={Download}
                    busy={busy === `export:${task.id}`}
                    onClick={() => void run(`export:${task.id}`, async () => {
                      const result = await exportTask(workspace, task.id);
                      await window.parallelCodex.showPath(result.exported.path);
                      onNotice(t("任务已导出"));
                    })}
                  />
                </div>
              </div>
            );
          }) : null}
          {!loading && ((tab === "conversations" && visibleConversations.length === 0)
            || (tab === "tasks" && visibleTasks.length === 0)) ? (
              <div className="session-loading">{t("当前视图没有会话")}</div>
            ) : null}
        </div>
      </section>
    </div>
  );
}

function RenameField({
  value,
  onChange,
  onSubmit,
  onCancel
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  return (
    <form className="session-rename" onSubmit={(event) => {
      event.preventDefault();
      onSubmit();
    }}>
      <input
        autoFocus
        value={value}
        maxLength={160}
        aria-label={t("会话标题")}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
      />
      <button type="submit" title={t("保存")} aria-label={t("保存")}><Check size={13} /></button>
      <button type="button" title={t("取消")} aria-label={t("取消")} onClick={onCancel}><X size={13} /></button>
    </form>
  );
}

function SessionAction({
  label,
  icon: Icon,
  busy = false,
  disabled = false,
  onClick
}: {
  label: string;
  icon: typeof Archive;
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      title={label}
      aria-label={label}
      disabled={busy || disabled}
      onClick={onClick}
    >
      {busy ? <LoaderCircle size={14} className="spin" /> : <Icon size={14} />}
    </button>
  );
}

function conversationKey(id: string | null): string {
  return id ?? "legacy";
}

function sessionTime(value: string, locale: Locale, t: Translator): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t("未知时间");
  return new Intl.DateTimeFormat(locale, {
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function stateTone(state: string): string {
  if (["done", "completed"].includes(state)) return "success";
  if (["failed", "cancelled"].includes(state)) return "danger";
  if (["paused", "revision_needed", "waiting"].includes(state)) return "warning";
  if (["running", "starting", "judging", "actor_running", "critic_running", "integrating", "verifying"].includes(state)) return "active";
  return "muted";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
