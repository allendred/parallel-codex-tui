import {
  AlertCircle,
  ChevronRight,
  CircleStop,
  FolderOpen,
  FolderPlus,
  LayoutDashboard,
  ListTodo,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
  UsersRound,
  X
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { cancelRun, loadControlCenterEntries } from "./api";
import {
  attentionControlCenterTasks,
  collectControlCenterRuns,
  controlCenterEntryTone,
  sortControlCenterEntries,
  summarizeControlCenter,
  visibleControlCenterTasks,
  type ControlCenterEntry
} from "./control-center";
import type { ControlCenterWorkspaceState } from "./types";
import { localizedToken, useI18n, type Locale, type Translator } from "./i18n";
import { roleBadgeLabel } from "./workbench-presentation";

const roleOrder = ["main", "judge", "actor", "critic"] as const;

export function ControlCenterDialog({
  currentWorkspace,
  onClose,
  onOpenTarget,
  onChooseWorkspace,
  onCreateWorkspace,
  onError,
  onNotice
}: {
  currentWorkspace: string;
  onClose: () => void;
  onOpenTarget: (workspace: string, taskId?: string | null) => Promise<void>;
  onChooseWorkspace: () => Promise<void>;
  onCreateWorkspace: () => Promise<void>;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const { locale, t } = useI18n();
  const [entries, setEntries] = useState<ControlCenterEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const reload = useCallback(async (background = false) => {
    const requestId = ++requestIdRef.current;
    if (!background) setLoading(true);
    try {
      const next = await loadControlCenterEntries();
      if (requestId !== requestIdRef.current) return;
      setEntries(next);
      setUpdatedAt(new Date().toISOString());
    } catch (cause) {
      if (requestId === requestIdRef.current) {
        onError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (!background && requestId === requestIdRef.current) setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => void reload(true), 5_000);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      requestIdRef.current += 1;
      window.clearInterval(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose, reload]);

  const orderedEntries = useMemo(
    () => sortControlCenterEntries(entries, currentWorkspace),
    [currentWorkspace, entries]
  );
  const metrics = useMemo(() => summarizeControlCenter(entries), [entries]);
  const activeRuns = useMemo(() => collectControlCenterRuns(entries), [entries]);
  const attention = useMemo(() => entries.flatMap((entry) => (
    attentionControlCenterTasks(entry.snapshot).map((task) => ({ entry, task }))
  )), [entries]);

  const stopRun = async (workspace: string, runId: string) => {
    setStoppingRunId(runId);
    try {
      await cancelRun(workspace, runId);
      onNotice(t("正在停止请求"));
      await reload(true);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStoppingRunId(null);
    }
  };

  return (
    <div className="dialog-backdrop control-center-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section
        className="control-center-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="control-center-title"
      >
        <header className="control-center-header">
          <div className="control-center-title">
            <LayoutDashboard size={18} aria-hidden="true" />
            <div>
              <span>{t("全部工作区")}</span>
              <h2 id="control-center-title">{t("控制中心")}</h2>
            </div>
          </div>
          <div className="control-center-header-actions">
            <span>{updatedAt
              ? t("更新于 {time}", { time: relativeTime(updatedAt, locale, t) })
              : t("正在加载实时状态")}</span>
            <button
              className="command-button"
              onClick={() => void onCreateWorkspace()}
            >
              <FolderPlus size={14} aria-hidden="true" /> {t("新建")}
            </button>
            <button
              className="command-button"
              onClick={() => void onChooseWorkspace()}
            >
              <FolderOpen size={14} aria-hidden="true" /> {t("打开")}
            </button>
            <ControlIconButton
              label={t("刷新控制中心")}
              icon={RefreshCw}
              spinning={loading}
              onClick={() => void reload()}
            />
            <ControlIconButton label={t("关闭控制中心")} icon={X} onClick={onClose} />
          </div>
        </header>

        <div className="control-center-metrics" aria-label={t("工作区摘要")}>
          <ControlMetric icon={FolderOpen} label={t("工作区")} value={metrics.workspaceCount} />
          <ControlMetric
            icon={LoaderCircle}
            label={t("活动请求")}
            value={metrics.activeRunCount}
            tone={metrics.activeRunCount > 0 ? "active" : undefined}
          />
          <ControlMetric
            icon={TriangleAlert}
            label={t("需要处理")}
            value={metrics.attentionTaskCount}
            tone={metrics.attentionTaskCount > 0 ? "warning" : undefined}
          />
          <ControlMetric icon={ListTodo} label={t("未归档任务")} value={metrics.taskCount} />
          <ControlMetric icon={UsersRound} label={t("Worker 记录")} value={metrics.workerCount} />
        </div>

        <div className="control-center-content">
          {loading && entries.length === 0 ? (
            <div className="control-center-loading">
              <LoaderCircle size={18} className="spin" />
              <span>{t("正在读取工作区状态")}</span>
            </div>
          ) : (
            <>
              <ControlSection
                title={t("正在运行")}
                count={activeRuns.length}
                empty={t("当前没有正在运行的请求。")}
              >
                {activeRuns.map(({ workspace, run, task }) => (
                  <div className="control-live-row" key={`${workspace.path}:${run.run_id}`}>
                    <span className={`status-dot ${run.status === "cancelling" ? "warning" : "active"}`} />
                    <button
                      className="control-live-target"
                      onClick={() => void onOpenTarget(workspace.path, run.task_id)}
                    >
                      <span>
                        <strong>{task?.title ?? t("主对话")}</strong>
                        <small>{workspace.name} · {runKind(run.kind, t)}</small>
                      </span>
                    </button>
                    <span className={`control-state ${run.status === "cancelling" ? "warning" : "active"}`}>
                      {localizedToken(t, run.status)}
                    </span>
                    <time>{relativeTime(run.updated_at, locale, t)}</time>
                    <button
                      className="control-stop"
                      title={t("停止请求")}
                      aria-label={t("停止 {target}", { target: task?.title ?? t("请求") })}
                      disabled={run.status === "cancelling" || stoppingRunId === run.run_id}
                      onClick={() => void stopRun(workspace.path, run.run_id)}
                    >
                      {stoppingRunId === run.run_id
                        ? <LoaderCircle size={14} className="spin" />
                        : <CircleStop size={14} />}
                    </button>
                  </div>
                ))}
              </ControlSection>

              {attention.length > 0 ? (
                <ControlSection title={t("需要处理")} count={attention.length}>
                  {attention.map(({ entry, task }) => (
                    <button
                      className="control-attention-row"
                      key={`${entry.workspace.path}:${task.id}`}
                      onClick={() => void onOpenTarget(entry.workspace.path, task.id)}
                    >
                      <span className={`status-dot ${task.status === "failed" ? "danger" : "warning"}`} />
                      <span>
                        <strong>{task.title}</strong>
                        <small>{entry.workspace.name}</small>
                      </span>
                      <span className={`control-state ${task.status === "failed" ? "danger" : "warning"}`}>
                        {localizedToken(t, task.status)}
                      </span>
                      <ChevronRight size={15} aria-hidden="true" />
                    </button>
                  ))}
                </ControlSection>
              ) : null}

              <section className="control-section control-workspaces">
                <header>
                  <div>
                    <strong>{t("工作区")}</strong>
                    <span>{orderedEntries.length}</span>
                  </div>
                  <small>{t("来自本地 Daemon 的实时状态")}</small>
                </header>
                <div className="control-workspace-head" aria-hidden="true">
                  <span>{t("工作区")}</span>
                  <span>{t("当前焦点")}</span>
                  <span>{t("历史")}</span>
                  <span>{t("角色")}</span>
                  <span />
                </div>
                <div className="control-workspace-list">
                  {orderedEntries.map((entry) => (
                    <ControlWorkspaceRow
                      key={entry.workspace.path}
                      entry={entry}
                      current={entry.workspace.path === currentWorkspace}
                      onOpen={() => void onOpenTarget(
                        entry.workspace.path,
                        entry.snapshot?.activeTaskId
                      )}
                    />
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function ControlSection({
  title,
  count,
  empty,
  children
}: {
  title: string;
  count: number;
  empty?: string;
  children?: ReactNode;
}) {
  return (
    <section className="control-section">
      <header>
        <div><strong>{title}</strong><span>{count}</span></div>
      </header>
      {count === 0 && empty ? <div className="control-section-empty">{empty}</div> : children}
    </section>
  );
}

function ControlWorkspaceRow({
  entry,
  current,
  onOpen
}: {
  entry: ControlCenterEntry;
  current: boolean;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const tasks = visibleControlCenterTasks(entry.snapshot);
  const workers = tasks.reduce((total, task) => total + task.workerCount, 0);
  const activeTask = entry.snapshot?.tasks.find((task) => (
    task.id === entry.snapshot?.activeTaskId
  )) ?? null;
  const tone = controlCenterEntryTone(entry);
  return (
    <button className={`control-workspace-row ${current ? "current" : ""}`} onClick={onOpen}>
      <span className="control-workspace-identity">
        <span className={`status-dot ${tone}`} />
        <span>
          <strong>{entry.workspace.name}</strong>
          <small title={entry.workspace.path}>{entry.workspace.path}</small>
        </span>
        {current ? <b>{t("当前")}</b> : null}
      </span>
      <span className="control-workspace-focus">
        <strong>{entry.error ?? activeTask?.title ?? t("主对话")}</strong>
        <small className={tone}>
          {entry.error
            ? t("不可用")
            : activeTask ? localizedToken(t, activeTask.status) : t("就绪")}
        </small>
      </span>
      <span className="control-workspace-stats">
        <strong>{t("{count} 个任务", { count: tasks.length })}</strong>
        <small>{t("{count} 条 Worker 记录", { count: workers })}</small>
      </span>
      <ControlRoleTopology targets={entry.snapshot?.roleTargets ?? null} />
      <ChevronRight size={15} aria-hidden="true" />
    </button>
  );
}

function ControlRoleTopology({
  targets
}: {
  targets: ControlCenterWorkspaceState["roleTargets"] | null;
}) {
  const { t } = useI18n();
  return (
    <span className="control-role-topology">
      {roleOrder.map((role) => (
        <span key={role} title={targets ? `${localizedToken(t, role)}: ${targets[role].engine} ${targets[role].model}` : localizedToken(t, role)}>
          <b>{roleBadgeLabel(role, t)}</b>
          <small>{targets?.[role].engine ?? "—"}</small>
        </span>
      ))}
    </span>
  );
}

function ControlMetric({
  icon: Icon,
  label,
  value,
  tone
}: {
  icon: typeof FolderOpen;
  label: string;
  value: number;
  tone?: "active" | "warning";
}) {
  return (
    <div className={`control-metric ${tone ?? ""}`}>
      <Icon size={15} className={tone === "active" ? "spin-slow" : ""} aria-hidden="true" />
      <span><strong>{value}</strong><small>{label}</small></span>
    </div>
  );
}

function ControlIconButton({
  label,
  icon: Icon,
  spinning,
  onClick
}: {
  label: string;
  icon: typeof RefreshCw;
  spinning?: boolean;
  onClick: () => void;
}) {
  return (
    <button className="icon-button" title={label} aria-label={label} onClick={onClick}>
      <Icon size={16} className={spinning ? "spin" : ""} />
    </button>
  );
}

function runKind(kind: string, t: Translator): string {
  if (kind === "handle-request") return t("路由请求");
  if (kind === "retry-task") return t("任务重试");
  return localizedToken(t, kind);
}

function relativeTime(value: string, locale: Locale, t: Translator): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  const seconds = Math.round((time - Date.now()) / 1_000);
  if (Math.abs(seconds) < 60) return t("刚刚");
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(hours, "hour");
  return new Date(time).toLocaleDateString(locale, { month: "short", day: "numeric" });
}
