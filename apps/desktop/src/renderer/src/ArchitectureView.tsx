import {
  AlertTriangle,
  Blocks,
  FileCode2,
  GitBranch,
  History,
  ListTree,
  LoaderCircle,
  MessageSquareText,
  Paperclip,
  RefreshCw,
  SquareTerminal,
  WandSparkles
} from "lucide-react";
import { LikeC4Model } from "@likec4/core/model";
import type { LikeC4ModelDump } from "@likec4/core/types";
import { LikeC4ModelProvider, ReactLikeC4 } from "likec4/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  ArchitectureMemoryHistory,
  ArchitectureMemoryRevisionSummary,
  ArchitectureMemorySummary,
  ArchitectureModelSnapshot,
  ArchitectureNodeContext,
  ArchitectureScope
} from "../../shared/architecture.js";
import {
  architectureScopeLabel,
  architectureReferenceForNode,
  executionArchitectureTask
} from "./architecture-view-model.js";
import type { MessageContextReference, TaskSnapshot } from "./types.js";
import { useI18n, type Translator } from "./i18n.js";

type ArchitectureMemorySelection = "current" | `revision:${number}`;

export function ArchitectureView({
  workspace,
  task,
  onReference,
  onAsk,
  onOpenPlan,
  onOpenWorker,
  onAnalyzeProject,
  generationDisabled,
  onError
}: {
  workspace: string;
  task: TaskSnapshot | null;
  onReference: (reference: MessageContextReference) => void;
  onAsk: (reference: MessageContextReference) => void;
  onOpenPlan: (featureId?: string) => void;
  onOpenWorker: (workerId: string) => void;
  onAnalyzeProject: () => Promise<void>;
  generationDisabled: boolean;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const [scope, setScope] = useState<ArchitectureScope>("system");
  const [snapshot, setSnapshot] = useState<ArchitectureModelSnapshot | null>(null);
  const [memoryHistory, setMemoryHistory] = useState<ArchitectureMemoryHistory | null>(null);
  const [memorySelection, setMemorySelection] =
    useState<ArchitectureMemorySelection>("current");
  const [viewId, setViewId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const requestId = useRef(0);
  const executionTask = useMemo(() => executionArchitectureTask(task), [task]);

  const load = useCallback(async (refresh = false) => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setSelectedNodeId(null);
    try {
      if (scope === "execution" && !executionTask) {
        setSnapshot(null);
        setMemoryHistory(null);
        setMemorySelection("current");
        setViewId(null);
        return;
      }
      const next = scope === "system"
        ? await window.parallelCodex.loadSystemArchitecture(workspace, refresh)
        : await window.parallelCodex.loadExecutionArchitecture(executionTask!);
      const nextHistory = scope === "system" && next.memory
        ? await window.parallelCodex.loadSystemArchitectureHistory(workspace)
          .catch(() => null)
        : null;
      if (currentRequest !== requestId.current) return;
      setSnapshot(next);
      setMemoryHistory(nextHistory);
      setMemorySelection("current");
      setViewId((current) => next.views.some((view) => view.id === current)
        ? current
        : next.defaultViewId ?? next.views[0]?.id ?? null);
    } catch (cause) {
      if (currentRequest !== requestId.current) return;
      onError(errorMessage(cause));
      setSnapshot(null);
      setViewId(null);
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [executionTask, onError, scope, workspace]);

  const loadRevision = useCallback(async (revision: number) => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setSelectedNodeId(null);
    try {
      const next = await window.parallelCodex.loadSystemArchitectureRevision(
        workspace,
        revision
      );
      if (currentRequest !== requestId.current) return;
      setSnapshot(next);
      setMemorySelection(`revision:${revision}`);
      setViewId((current) => next.views.some((view) => view.id === current)
        ? current
        : next.defaultViewId ?? next.views[0]?.id ?? null);
    } catch (cause) {
      if (currentRequest !== requestId.current) return;
      onError(errorMessage(cause));
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [onError, workspace]);

  useEffect(() => {
    void load(false);
  }, [load, task?.generatedAt]);

  const model = useMemo(() => {
    if (!snapshot?.model) return null;
    try {
      return LikeC4Model.fromDump(snapshot.model as LikeC4ModelDump);
    } catch {
      return null;
    }
  }, [snapshot?.model]);
  const selectedNode = selectedNodeId ? snapshot?.nodes[selectedNodeId] ?? null : null;
  const currentMemoryRevision = memoryHistory?.currentRevision
    ?? (snapshot?.memory?.state === "historical" ? null : snapshot?.memory?.revision)
    ?? null;
  const historicalRevisions = memoryHistory?.revisions
    .filter((revision) => revision.revision !== currentMemoryRevision)
    ?? [];
  const analyzeProject = async () => {
    setGenerating(true);
    try {
      await onAnalyzeProject();
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setGenerating(false);
    }
  };

  const selectDiagramNode = (node: {
    id: string;
    modelRef?: string;
    deploymentRef?: string;
  }) => {
    const candidates = [node.modelRef, node.deploymentRef, node.id].filter(Boolean) as string[];
    setSelectedNodeId(candidates.find((id) => snapshot?.nodes[id]) ?? candidates.at(-1) ?? null);
  };

  return (
    <section className="architecture-view">
      <header className="architecture-toolbar">
        <div className="architecture-toolbar-group scope-group">
          <div className="architecture-scope" role="group" aria-label={t("架构范围")}>
            <button
              type="button"
              className={scope === "system" ? "active" : ""}
              aria-pressed={scope === "system"}
              onClick={() => setScope("system")}
            >
              <Blocks size={14} aria-hidden="true" />
              {architectureScopeLabel("system", t)}
            </button>
            <button
              type="button"
              className={scope === "execution" ? "active" : ""}
              aria-pressed={scope === "execution"}
              onClick={() => setScope("execution")}
            >
              <GitBranch size={14} aria-hidden="true" />
              {architectureScopeLabel("execution", t)}
            </button>
          </div>
        </div>
        {snapshot?.views.length ? (
          <div className="architecture-toolbar-group view-group">
            <label className="architecture-view-select">
               <span>{t("视图")}</span>
              <select value={viewId ?? ""} onChange={(event) => {
                setViewId(event.target.value);
                setSelectedNodeId(null);
              }}>
                {snapshot.views.map((view) => (
                  <option key={view.id} value={view.id}>{view.title}</option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
        <div className="architecture-toolbar-group action-group">
          {scope === "system" && snapshot?.memory ? (
            <label
              className="architecture-memory"
              title={[
                t("共 {count} 个版本", {
                  count: memoryHistory?.revisions.length ?? snapshot.memory.historyCount
                }),
                new Date(snapshot.memory.capturedAt).toLocaleString(t.locale)
              ].join(" · ")}
            >
              <History size={12} aria-hidden="true" />
              <select
                value={memorySelection}
                aria-label={t("架构记忆版本")}
                disabled={loading}
                onChange={(event) => {
                  const selection = event.target.value as ArchitectureMemorySelection;
                  if (selection === "current") {
                    void load(false);
                    return;
                  }
                  const revision = Number(selection.slice("revision:".length));
                  if (Number.isInteger(revision)) void loadRevision(revision);
                }}
              >
                <option value="current">
                  {currentMemoryRevision
                    ? t("架构记忆 v{revision}", { revision: currentMemoryRevision })
                    : t("当前记忆")}
                </option>
                {historicalRevisions.map((revision) => (
                  <option
                    key={revision.revision}
                    value={`revision:${revision.revision}`}
                  >
                    {architectureMemoryRevisionLabel(revision, t)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {snapshot ? (
            <span className={`architecture-status ${snapshot.stale ? "stale" : snapshot.status}`}>
              {architectureStatusLabel(snapshot, t)}
            </span>
          ) : null}
          {scope === "system" ? (
            <button
              type="button"
              className="architecture-icon-button"
              title={snapshot?.model ? t("重新分析工程") : t("分析工程")}
              aria-label={snapshot?.model ? t("重新分析工程") : t("分析工程")}
              disabled={generationDisabled || generating}
              onClick={() => void analyzeProject()}
            >
              {generating
                ? <LoaderCircle size={15} className="spin" aria-hidden="true" />
                : <WandSparkles size={15} aria-hidden="true" />}
            </button>
          ) : null}
          <button
            type="button"
            className="architecture-icon-button"
            title={snapshot?.memory?.state === "historical"
              ? t("返回当前架构")
              : t("刷新架构")}
            aria-label={snapshot?.memory?.state === "historical"
              ? t("返回当前架构")
              : t("刷新架构")}
            disabled={loading}
            onClick={() => void load(true)}
          >
            {loading
              ? <LoaderCircle size={15} className="spin" aria-hidden="true" />
              : <RefreshCw size={15} aria-hidden="true" />}
          </button>
        </div>
      </header>

      {snapshot?.stale && snapshot.diagnostics.length ? (
        <ArchitectureNotice
          title={architectureMemoryNoticeTitle(snapshot, t)}
          diagnostics={architectureMemoryNoticeDiagnostics(snapshot, t)}
        />
      ) : null}

      <div className="architecture-stage">
        <div className="architecture-canvas">
          {loading && !model ? (
            <ArchitectureLoading />
          ) : scope === "execution" && !executionTask ? (
            <ArchitectureEmpty
              icon={GitBranch}
              title={t("当前没有任务")}
              detail={t("选择或创建任务后即可查看执行拓扑。")}
            />
          ) : snapshot?.status === "missing" && !snapshot.model ? (
            <ArchitectureEmpty
              icon={FileCode2}
              title={t("尚无工程架构模型")}
              detail={t("当前工作区中未找到工程架构源文件。")}
              action={(
                <button
                  type="button"
                  className="architecture-generate"
                  disabled={generationDisabled || generating}
                  onClick={() => void analyzeProject()}
                >
                  {generating
                    ? <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    : <WandSparkles size={14} aria-hidden="true" />}
                    {t("分析工程")}
                </button>
              )}
            />
          ) : !model || !viewId ? (
            <ArchitectureEmpty
              icon={AlertTriangle}
              title={t("架构不可用")}
              detail={snapshot?.diagnostics[0]?.message ?? t("没有生成可渲染的视图。")}
            />
          ) : (
            <LikeC4ModelProvider likec4model={model}>
              <ReactLikeC4
                key={`${scope}:${snapshot?.generatedAt ?? "model"}:${viewId}`}
                viewId={viewId as never}
                colorScheme="dark"
                injectFontCss={false}
                background="transparent"
                controls
                pannable
                zoomable
                nodesSelectable
                enableSearch
                enableFocusMode
                enableElementDetails
                enableRelationshipDetails
                enableRelationshipBrowser
                keepAspectRatio={false}
                showNavigationButtons
                style={{ width: "100%", height: "100%" }}
                onNodeClick={(node) => selectDiagramNode(node)}
                onCanvasClick={() => setSelectedNodeId(null)}
                onNavigateTo={(nextViewId) => {
                  const id = String(nextViewId);
                  if (snapshot?.views.some((view) => view.id === id)) {
                    setViewId(id);
                    setSelectedNodeId(null);
                  }
                }}
              />
            </LikeC4ModelProvider>
          )}
        </div>
        <ArchitectureDetails
          scope={scope}
          memory={snapshot?.memory ?? null}
          node={selectedNode}
          onReference={onReference}
          onAsk={onAsk}
          onOpenPlan={onOpenPlan}
          onOpenWorker={onOpenWorker}
        />
      </div>
    </section>
  );
}

function ArchitectureDetails({
  scope,
  memory,
  node,
  onReference,
  onAsk,
  onOpenPlan,
  onOpenWorker
}: {
  scope: ArchitectureScope;
  memory: ArchitectureMemorySummary | null;
  node: ArchitectureNodeContext | null;
  onReference: (reference: MessageContextReference) => void;
  onAsk: (reference: MessageContextReference) => void;
  onOpenPlan: (featureId?: string) => void;
  onOpenWorker: (workerId: string) => void;
}) {
  const { t } = useI18n();
  if (!node) {
    return (
      <aside className="architecture-details empty" aria-label={t("架构节点详情")}>
        <Blocks size={18} aria-hidden="true" />
        <span>{t("节点详情")}</span>
        <strong>{t("选择节点以查看详情")}</strong>
      </aside>
    );
  }
  const reference = architectureReferenceForNode(scope, node, memory);
  const navigation = node.navigation;
  return (
    <aside className="architecture-details" aria-label={t("架构节点详情")}>
      <header>
        <span className="section-kicker">{node.kind}</span>
        <strong>{node.label}</strong>
      </header>
      {node.description ? <p>{node.description}</p> : null}
      <div className="architecture-actions">
        <button type="button" onClick={() => onReference(reference)}>
          <Paperclip size={13} aria-hidden="true" />
            {t("附加上下文")}
        </button>
        <button type="button" className="primary" onClick={() => onAsk(reference)}>
          <MessageSquareText size={13} aria-hidden="true" />
            {t("询问 Agent")}
        </button>
        {navigation?.kind === "plan" ? (
          <button type="button" onClick={() => onOpenPlan(navigation.featureId)}>
            <ListTree size={13} aria-hidden="true" />
              {t("打开计划")}
          </button>
        ) : null}
        {navigation?.kind === "worker" ? (
          <button type="button" onClick={() => onOpenWorker(navigation.workerId)}>
            <SquareTerminal size={13} aria-hidden="true" />
              {t("打开 Worker")}
          </button>
        ) : null}
      </div>
      <section className="architecture-relations">
        <h3>{t("关系")}</h3>
        {node.relationships.length ? (
          <ul>
            {node.relationships.map((relationship, index) => (
              <li key={`${relationship}:${index}`}>{relationship}</li>
            ))}
          </ul>
        ) : <p>{t("暂无")}</p>}
      </section>
      {node.sourcePath ? (
        <footer title={node.sourcePath}>
          <FileCode2 size={12} aria-hidden="true" />
          <span>{node.sourcePath}</span>
        </footer>
      ) : null}
    </aside>
  );
}

function ArchitectureNotice({ title, diagnostics }: { title: string; diagnostics: string[] }) {
  return (
    <div className="architecture-notice" role="status">
      <AlertTriangle size={14} aria-hidden="true" />
      <span>
        <strong>{title}</strong>
        <small>{diagnostics[0]}</small>
      </span>
    </div>
  );
}

function ArchitectureEmpty({
  icon: Icon,
  title,
  detail,
  action
}: {
  icon: typeof GitBranch;
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <div className="architecture-empty">
      <Icon size={22} aria-hidden="true" />
      <strong>{title}</strong>
      <span>{detail}</span>
      {action}
    </div>
  );
}

function ArchitectureLoading() {
  const { t } = useI18n();
  return (
    <div className="architecture-empty">
      <LoaderCircle size={22} className="spin" aria-hidden="true" />
      <strong>{t("正在加载架构")}</strong>
    </div>
  );
}

function architectureStatusLabel(
  snapshot: ArchitectureModelSnapshot,
  t: Translator
): string {
  if (snapshot.memory?.state === "workspace-changed") return t("工程已变化");
  if (snapshot.memory?.state === "source-missing") return t("源文件缺失");
  if (snapshot.memory?.state === "source-invalid") return t("源文件无效");
  if (snapshot.memory?.state === "historical") return t("历史版本");
  if (snapshot.status === "ready") return t("当前版本");
  if (snapshot.status === "missing") return t("缺失");
  if (snapshot.status === "invalid") return t("无效");
  return t("错误");
}

function architectureMemoryNoticeTitle(
  snapshot: ArchitectureModelSnapshot,
  t: Translator
): string {
  if (snapshot.memory?.state === "workspace-changed") {
    return t("工程已变化，正在显示上次架构记忆");
  }
  if (snapshot.memory?.state === "source-missing") {
    return t("架构源文件缺失，正在显示上次架构记忆");
  }
  if (snapshot.memory?.state === "source-invalid") {
    return t("架构源文件无效，正在显示上次有效记忆");
  }
  if (snapshot.memory?.state === "historical") {
    return t("正在查看架构记忆 v{revision}", {
      revision: snapshot.memory.revision
    });
  }
  return t("正在显示最近一次有效模型");
}

function architectureMemoryNoticeDiagnostics(
  snapshot: ArchitectureModelSnapshot,
  t: Translator
): string[] {
  if (snapshot.memory?.state === "historical") {
    return [t("这是已保存的历史快照，使用前请与当前工程核对。")];
  }
  return snapshot.diagnostics.map((diagnostic) => diagnostic.message);
}

function architectureMemoryRevisionLabel(
  revision: ArchitectureMemoryRevisionSummary,
  t: Translator
): string {
  return t("v{revision} · {date} · {count} 个节点", {
    revision: revision.revision,
    date: new Date(revision.capturedAt).toLocaleDateString(t.locale),
    count: revision.nodeCount
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
