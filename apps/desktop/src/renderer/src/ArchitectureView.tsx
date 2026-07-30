import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Blocks,
  CheckCircle2,
  FileCode2,
  FileDiff,
  FolderOpen,
  GitBranch,
  GitCompareArrows,
  History,
  ListTree,
  LoaderCircle,
  LocateFixed,
  MessageSquareText,
  Paperclip,
  RefreshCw,
  RotateCcw,
  SquareTerminal,
  Trash2,
  WandSparkles
} from "lucide-react";
import { LikeC4Model } from "@likec4/core/model";
import type { LikeC4ModelDump } from "@likec4/core/types";
import {
  LikeC4ModelProvider,
  ReactLikeC4,
  type DiagramApi
} from "likec4/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  ArchitectureCandidateSnapshot,
  ArchitectureMemoryDriftSummary,
  ArchitectureMemoryHistory,
  ArchitectureMemoryRevisionSummary,
  ArchitectureMemorySummary,
  ArchitectureModelSnapshot,
  ArchitectureNodeContext,
  ArchitectureRevisionProvenance,
  ArchitectureScope,
  ArchitectureUpdateState
} from "../../shared/architecture.js";
import {
  localizedArchitectureModel,
  localizedArchitectureText
} from "../../shared/architecture-localization.js";
import {
  architectureChangeCoverage,
  architectureCodeChanges,
  architectureDifference,
  architectureImpactDiffSourceIds,
  architectureNodeImpact,
  architectureRunCompletionSignal,
  architectureScopeLabel,
  architectureReferenceForNode,
  executionArchitectureTask,
  shouldAutomaticallyAnalyzeArchitecture,
  type ArchitectureChangeKind,
  type ArchitectureCodeChange,
  type ArchitectureDifference,
  type ArchitectureImpactNode,
  type ArchitectureNodeImpact,
  type ArchitectureNodeChangeField
} from "./architecture-view-model.js";
import type {
  ArchitectureRecoveryStatus
} from "./architecture-recovery-controller.js";
import {
  projectArchitectureCoverageDraftRequest,
  projectArchitectureDriftDraftRequest,
  projectArchitectureImpactDraftRequest,
  type ProjectArchitectureRequestMode
} from "./architecture-draft.js";
import { loadTaskDiff } from "./api.js";
import type {
  DiffSource,
  MessageContextReference,
  RunView,
  TaskSnapshot
} from "./types.js";
import { localizedToken, useI18n, type Translator } from "./i18n.js";

type ArchitectureMemorySelection = "current" | `revision:${number}`;
type ArchitectureOverview = "architecture" | "candidate" | "code" | "drift";

const automaticallyAnalyzedWorkspaces = new Set<string>();
const SYSTEM_ARCHITECTURE_POLL_MS = 12_000;
const MAX_VISIBLE_ARCHITECTURE_CHANGES = 60;
const NO_WORKER_IDS: string[] = [];
const EMPTY_ARCHITECTURE_UPDATE: ArchitectureUpdateState = {
  candidate: null,
  rollback: null
};

export function ArchitectureView({
  workspace,
  task,
  runs,
  revisionProvenance,
  onReference,
  onAsk,
  onOpenPlan,
  onOpenWorker,
  onDraftRequest,
  onAnalyzeProject,
  generationDisabled,
  recoveryStatus,
  recoveryRevision,
  onRetryRecovery,
  onError
}: {
  workspace: string;
  task: TaskSnapshot | null;
  runs: RunView[];
  revisionProvenance: ArchitectureRevisionProvenance | null;
  onReference: (reference: MessageContextReference) => void;
  onAsk: (reference: MessageContextReference) => void;
  onOpenPlan: (featureId?: string) => void;
  onOpenWorker: (workerId: string) => void;
  onDraftRequest: (text: string) => void;
  onAnalyzeProject: (
    mode: ProjectArchitectureRequestMode,
    candidateId: string
  ) => Promise<void>;
  generationDisabled: boolean;
  recoveryStatus: ArchitectureRecoveryStatus;
  recoveryRevision: number;
  onRetryRecovery: () => void;
  onError: (message: string) => void;
}) {
  const { locale, t } = useI18n();
  const runCompletionSignal = architectureRunCompletionSignal(runs);
  const [scope, setScope] = useState<ArchitectureScope>("system");
  const [snapshot, setSnapshot] = useState<ArchitectureModelSnapshot | null>(null);
  const [architectureUpdate, setArchitectureUpdate] =
    useState<ArchitectureUpdateState>(EMPTY_ARCHITECTURE_UPDATE);
  const [memoryHistory, setMemoryHistory] = useState<ArchitectureMemoryHistory | null>(null);
  const [memorySelection, setMemorySelection] =
    useState<ArchitectureMemorySelection>("current");
  const [viewId, setViewId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [overview, setOverview] = useState<ArchitectureOverview>("architecture");
  const [diffSources, setDiffSources] = useState<DiffSource[]>([]);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [comparison, setComparison] = useState<{
    key: string;
    difference: ArchitectureDifference;
  } | null>(null);
  const requestId = useRef(0);
  const lastAutomaticLoadSignal = useRef<string | null>(null);
  const lastRunCompletionSignal = useRef(runCompletionSignal);
  const lastRecoveryRevision = useRef(recoveryRevision);
  const pendingRevisionProvenance = useRef<ArchitectureRevisionProvenance | null>(null);
  const lastPresentedCandidate = useRef<string | null>(null);
  const diagramApi = useRef<DiagramApi | null>(null);
  const executionTask = useMemo(() => executionArchitectureTask(task), [task]);

  const load = useCallback(async (
    refresh = false,
    provenance?: ArchitectureRevisionProvenance
  ) => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    try {
      if (scope === "execution" && !executionTask) {
        setSnapshot(null);
        setMemoryHistory(null);
        setMemorySelection("current");
        setViewId(null);
        setSelectedNodeId(null);
        return;
      }
      const next = scope === "system"
        ? await window.parallelCodex.loadSystemArchitecture(
          workspace,
          refresh,
          provenance
        )
        : await window.parallelCodex.loadExecutionArchitecture(executionTask!);
      const nextUpdate = scope === "system"
        ? await window.parallelCodex.loadSystemArchitectureUpdate(workspace)
        : EMPTY_ARCHITECTURE_UPDATE;
      const nextHistory = scope === "system" && next.memory
        ? await window.parallelCodex.loadSystemArchitectureHistory(workspace)
          .catch(() => null)
        : null;
      if (currentRequest !== requestId.current) return;
      setSnapshot(next);
      setArchitectureUpdate(nextUpdate);
      setMemoryHistory(nextHistory);
      setMemorySelection("current");
      setSelectedNodeId((current) => current && next.nodes[current] ? current : null);
      setViewId((current) => next.views.some((view) => view.id === current)
        ? current
        : next.defaultViewId ?? next.views[0]?.id ?? null);
    } catch (cause) {
      if (currentRequest !== requestId.current) return;
      onError(errorMessage(cause));
      setSnapshot(null);
      setArchitectureUpdate(EMPTY_ARCHITECTURE_UPDATE);
      setViewId(null);
      setSelectedNodeId(null);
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
      setOverview("architecture");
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

  const automaticLoadSignal = scope === "system"
    ? `system:${workspace}:${runCompletionSignal}`
    : `execution:${workspace}:${task?.generatedAt ?? "none"}`;

  useEffect(() => {
    if (lastRunCompletionSignal.current !== runCompletionSignal) {
      lastRunCompletionSignal.current = runCompletionSignal;
      pendingRevisionProvenance.current = revisionProvenance;
    }
    if (scope === "system" && memorySelection !== "current") return;
    if (
      scope === "system"
      && architectureUpdate.candidate?.state === "generating"
    ) {
      return;
    }
    if (lastAutomaticLoadSignal.current === automaticLoadSignal) return;
    lastAutomaticLoadSignal.current = automaticLoadSignal;
    const provenance = scope === "system"
      ? pendingRevisionProvenance.current ?? undefined
      : undefined;
    if (scope === "system") pendingRevisionProvenance.current = null;
    void load(false, provenance);
  }, [
    automaticLoadSignal,
    load,
    memorySelection,
    revisionProvenance,
    runCompletionSignal,
    scope,
    architectureUpdate.candidate?.state
  ]);

  const linkedTaskId = scope === "system"
    ? snapshot?.memory?.provenance?.taskId
    : task?.details.task.id;
  const taskId = task?.details.task.id ?? null;
  const canLoadTaskDiff = Boolean(
    taskId
    && scope === "system"
    && (!linkedTaskId || linkedTaskId === taskId)
  );

  useEffect(() => {
    let active = true;
    if (!taskId || !canLoadTaskDiff) {
      setDiffSources([]);
      setDiffError(null);
      setDiffLoading(false);
      return;
    }
    setDiffLoading(true);
    setDiffError(null);
    void loadTaskDiff(workspace, taskId)
      .then((result) => {
        if (active) setDiffSources(result.sources);
      })
      .catch((cause) => {
        if (!active) return;
        setDiffSources([]);
        setDiffError(errorMessage(cause));
      })
      .finally(() => {
        if (active) setDiffLoading(false);
      });
    return () => {
      active = false;
    };
  }, [canLoadTaskDiff, runCompletionSignal, taskId, workspace]);

  useEffect(() => {
    if (
      scope !== "system"
      || memorySelection !== "current"
      || generationDisabled
      || generating
      || loading
      || architectureUpdate.candidate !== null
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, SYSTEM_ARCHITECTURE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [
    generationDisabled,
    generating,
    load,
    loading,
    memorySelection,
    scope,
    architectureUpdate.candidate
  ]);

  const model = useMemo(() => {
    if (!snapshot?.model) return null;
    try {
      return LikeC4Model.fromDump(
        localizedArchitectureModel(snapshot.model, locale) as LikeC4ModelDump
      );
    } catch {
      return null;
    }
  }, [locale, snapshot?.model]);
  const selectedNode = useMemo(() => {
    const node = selectedNodeId ? snapshot?.nodes[selectedNodeId] ?? null : null;
    if (!node) return null;
    return {
      ...node,
      label: localizedArchitectureText(node.label, locale),
      ...(node.description
        ? { description: localizedArchitectureText(node.description, locale) }
        : {}),
      relationships: node.relationships.map((relationship) =>
        localizedArchitectureText(relationship, locale))
    };
  }, [locale, selectedNodeId, snapshot?.nodes]);
  const attributedWorkerIds = snapshot?.memory?.provenance?.origin === "run"
    ? snapshot.memory.provenance.workerIds
    : NO_WORKER_IDS;
  const attributableDiffSources = useMemo(
    () => snapshot?.memory?.state === "historical"
      ? diffSources.filter((source) => source.kind === "worker")
      : diffSources,
    [diffSources, snapshot?.memory?.state]
  );
  const codeChanges = useMemo(() => architectureCodeChanges(
    snapshot?.nodes ?? {},
    attributableDiffSources,
    attributedWorkerIds
  ), [attributableDiffSources, attributedWorkerIds, snapshot?.nodes]);
  const selectedNodeChanges = useMemo(
    () => selectedNodeId
      ? codeChanges.filter((change) => change.nodeIds.includes(selectedNodeId))
      : [],
    [codeChanges, selectedNodeId]
  );
  const selectedNodeImpact = useMemo(
    () => selectedNodeId
      ? architectureNodeImpact(selectedNodeId, snapshot?.nodes ?? {}, codeChanges)
      : null,
    [codeChanges, selectedNodeId, snapshot?.nodes]
  );
  const currentMemoryRevision = memoryHistory?.currentRevision
    ?? (snapshot?.memory?.state === "historical" ? null : snapshot?.memory?.revision)
    ?? null;
  const historicalRevisions = memoryHistory?.revisions
    .filter((revision) => revision.revision !== currentMemoryRevision)
    ?? [];
  const comparedRevision = scope === "system" ? snapshot?.memory?.revision ?? null : null;
  const previousRevision = comparedRevision
    ? memoryHistory?.revisions.find((revision) => revision.revision < comparedRevision)
      ?.revision ?? null
    : null;
  const comparisonKey = comparedRevision && previousRevision
    ? `${workspace}:${previousRevision}:${comparedRevision}`
    : null;
  const modelDifference = comparisonKey && comparison?.key === comparisonKey
    ? comparison.difference
    : null;
  const candidateDifference = useMemo(
    () => memorySelection === "current"
      && snapshot
      && architectureUpdate.candidate?.snapshot
      ? architectureDifference(snapshot, architectureUpdate.candidate.snapshot)
      : null,
    [architectureUpdate.candidate?.snapshot, memorySelection, snapshot]
  );

  useEffect(() => {
    const current = snapshot;
    if (
      scope !== "system"
      || !comparisonKey
      || !previousRevision
      || !current?.model
    ) {
      return;
    }
    let active = true;
    void window.parallelCodex.loadSystemArchitectureRevision(workspace, previousRevision)
      .then((previous) => {
        if (!active) return;
        setComparison({
          key: comparisonKey,
          difference: architectureDifference(previous, current)
        });
      })
      .catch(() => {
        if (active) setComparison(null);
      });
    return () => {
      active = false;
    };
  }, [comparedRevision, comparisonKey, previousRevision, scope, workspace]);

  useEffect(() => {
    if (lastRecoveryRevision.current === recoveryRevision) return;
    lastRecoveryRevision.current = recoveryRevision;
    if (scope === "system" && memorySelection === "current") {
      void load(false);
    }
  }, [load, memorySelection, recoveryRevision, scope]);

  useEffect(() => {
    const candidate = architectureUpdate.candidate;
    const key = candidate ? `${candidate.id}:${candidate.state}` : null;
    if (
      candidate
      && (candidate.state === "ready" || candidate.state === "invalid")
      && lastPresentedCandidate.current !== key
    ) {
      lastPresentedCandidate.current = key;
      setOverview("candidate");
      setSelectedNodeId(null);
    } else if (!candidate) {
      lastPresentedCandidate.current = null;
    }
  }, [architectureUpdate.candidate]);

  const analyzeProject = useCallback(async (mode: ProjectArchitectureRequestMode) => {
    automaticallyAnalyzedWorkspaces.add(workspace);
    setGenerating(true);
    let candidateStarted = false;
    try {
      const nextUpdate = await window.parallelCodex.beginSystemArchitectureUpdate(workspace);
      setArchitectureUpdate(nextUpdate);
      onRetryRecovery();
      candidateStarted = true;
      const candidateId = nextUpdate.candidate?.id;
      if (!candidateId) {
        throw new Error("Architecture candidate was not created");
      }
      await onAnalyzeProject(mode, candidateId);
    } catch (cause) {
      if (candidateStarted) {
        await window.parallelCodex.discardSystemArchitectureUpdate(workspace)
          .catch(() => undefined);
        setArchitectureUpdate(
          await window.parallelCodex.loadSystemArchitectureUpdate(workspace)
            .catch(() => EMPTY_ARCHITECTURE_UPDATE)
        );
        onRetryRecovery();
      }
      onError(errorMessage(cause));
    } finally {
      setGenerating(false);
    }
  }, [onAnalyzeProject, onError, onRetryRecovery, workspace]);
  const applyCandidate = useCallback(async () => {
    setUpdateBusy(true);
    try {
      await window.parallelCodex.applySystemArchitectureUpdate(workspace);
      setOverview("architecture");
      setSelectedNodeId(null);
      await load(false);
      onRetryRecovery();
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setUpdateBusy(false);
    }
  }, [load, onError, onRetryRecovery, workspace]);
  const discardCandidate = useCallback(async () => {
    setUpdateBusy(true);
    try {
      await window.parallelCodex.discardSystemArchitectureUpdate(workspace);
      setOverview("architecture");
      setSelectedNodeId(null);
      await load(false);
      onRetryRecovery();
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setUpdateBusy(false);
    }
  }, [load, onError, onRetryRecovery, workspace]);
  const rollbackArchitecture = useCallback(async () => {
    setUpdateBusy(true);
    try {
      await window.parallelCodex.rollbackSystemArchitectureUpdate(workspace);
      setOverview("architecture");
      setSelectedNodeId(null);
      await load(false);
      onRetryRecovery();
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setUpdateBusy(false);
    }
  }, [load, onError, onRetryRecovery, workspace]);
  const automaticAnalysisRequested = automaticallyAnalyzedWorkspaces.has(workspace);
  const pendingCandidate = architectureUpdate.candidate;
  const reviewCandidate = scope === "system" && memorySelection === "current"
    ? pendingCandidate
    : null;
  const reviewRecoveryStatus = reviewCandidate
    && recoveryStatus.workspace === workspace
    && recoveryStatus.candidateId === reviewCandidate.id
      ? recoveryStatus
      : null;
  const architectureGenerationRunning = generating
    || pendingCandidate?.state === "generating";
  const analysisDisabled = generationDisabled
    || architectureGenerationRunning
    || pendingCandidate !== null
    || updateBusy;
  const missingArchitectureDetail = architectureGenerationRunning
    ? t("正在生成工程架构。")
    : reviewCandidate
      ? t("架构候选已生成，请先审阅后确认应用。")
    : generationDisabled
      ? automaticAnalysisRequested
        ? t("架构分析任务正在运行。")
        : t("当前任务结束后将自动生成架构。")
      : automaticAnalysisRequested
        ? t("自动生成未完成，可手动重试。")
        : t("首次打开会自动分析工程并生成双语流程图。");

  useEffect(() => {
    if (!shouldAutomaticallyAnalyzeArchitecture({
      scope,
      status: snapshot?.status ?? null,
      hasModel: Boolean(snapshot?.model),
      loading,
      generating,
      generationDisabled,
      alreadyRequested: automaticallyAnalyzedWorkspaces.has(workspace)
    })) return;
    automaticallyAnalyzedWorkspaces.add(workspace);
    void analyzeProject("create");
  }, [
    analyzeProject,
    generationDisabled,
    generating,
    loading,
    scope,
    snapshot?.model,
    snapshot?.status,
    workspace
  ]);

  const selectDiagramNode = (node: {
    id: string;
    modelRef?: string;
    deploymentRef?: string;
  }) => {
    const candidates = [node.modelRef, node.deploymentRef, node.id].filter(Boolean) as string[];
    setSelectedNodeId(candidates.find((id) => snapshot?.nodes[id]) ?? candidates.at(-1) ?? null);
  };
  const addedNodes = modelDifference?.nodes.filter((change) => change.kind === "added").length ?? 0;
  const removedNodes = modelDifference?.nodes
    .filter((change) => change.kind === "removed").length ?? 0;
  const changedNodes = modelDifference?.nodes
    .filter((change) => change.kind === "changed").length ?? 0;
  const hasModelDifference = Boolean(
    modelDifference && (modelDifference.nodes.length > 0 || modelDifference.views.length > 0)
  );
  const candidateAddedNodes = candidateDifference?.nodes
    .filter((change) => change.kind === "added").length ?? 0;
  const candidateRemovedNodes = candidateDifference?.nodes
    .filter((change) => change.kind === "removed").length ?? 0;
  const candidateChangedNodes = candidateDifference?.nodes
    .filter((change) => change.kind === "changed").length ?? 0;

  const synchronizeDiagramSelection = useCallback((
    api: DiagramApi | null,
    nodeId: string | null
  ) => {
    if (!api) return;
    try {
      if (!nodeId) {
        api.unhighlightAll();
        return;
      }
      api.highlightNode(nodeId as never);
      api.centerViewportOnNode(nodeId as never);
    } catch {
      // A node can exist in the model without being present in the active view.
    }
  }, []);

  useEffect(() => {
    synchronizeDiagramSelection(diagramApi.current, selectedNodeId);
  }, [selectedNodeId, synchronizeDiagramSelection, viewId]);

  return (
    <section className="architecture-view">
      <header className="architecture-toolbar">
        <div className="architecture-toolbar-group scope-group">
          <div className="architecture-scope" role="group" aria-label={t("架构范围")}>
            <button
              type="button"
              className={scope === "system" ? "active" : ""}
              aria-pressed={scope === "system"}
              onClick={() => {
                setSelectedNodeId(null);
                setScope("system");
              }}
            >
              <Blocks size={14} aria-hidden="true" />
              {architectureScopeLabel("system", t)}
            </button>
            <button
              type="button"
              className={scope === "execution" ? "active" : ""}
              aria-pressed={scope === "execution"}
              onClick={() => {
                setSelectedNodeId(null);
                setScope("execution");
              }}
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
                  <option key={view.id} value={view.id}>
                    {localizedArchitectureText(view.title, locale)}
                  </option>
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
                    const provenance = pendingRevisionProvenance.current ?? undefined;
                    pendingRevisionProvenance.current = null;
                    void load(false, provenance);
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
          {reviewCandidate ? (
            <button
              type="button"
              className={`architecture-change-summary candidate ${reviewCandidate.state}`}
              title={t("审阅架构候选")}
              aria-label={t("审阅架构候选")}
              onClick={() => {
                setOverview("candidate");
                setSelectedNodeId(null);
              }}
            >
              {reviewCandidate.state === "generating" || updateBusy
                ? <LoaderCircle size={13} className="spin" aria-hidden="true" />
                : reviewCandidate.state === "invalid"
                  ? <AlertTriangle size={13} aria-hidden="true" />
                  : <GitCompareArrows size={13} aria-hidden="true" />}
              {reviewCandidate.state === "ready" ? (
                <>
                  <span className="added">+{candidateAddedNodes}</span>
                  <span className="removed">-{candidateRemovedNodes}</span>
                  <span className="changed">~{candidateChangedNodes}</span>
                </>
              ) : (
                <span>{reviewCandidate.sourceChanges.total}</span>
              )}
            </button>
          ) : null}
          {hasModelDifference ? (
            <button
              type="button"
              className="architecture-change-summary"
              title={t("查看架构变化")}
              aria-label={t("查看架构变化")}
              onClick={() => {
                setOverview("architecture");
                setSelectedNodeId(null);
              }}
            >
              <GitCompareArrows size={13} aria-hidden="true" />
              <span className="added">+{addedNodes}</span>
              <span className="removed">-{removedNodes}</span>
              <span className="changed">~{changedNodes}</span>
            </button>
          ) : null}
          {snapshot?.memory?.drift?.total ? (
            <button
              type="button"
              className="architecture-change-summary drift"
              title={t("查看工程漂移")}
              aria-label={t("查看工程漂移")}
              onClick={() => {
                setOverview("drift");
                setSelectedNodeId(null);
              }}
            >
              <AlertTriangle size={13} aria-hidden="true" />
              <span>{snapshot.memory.drift.total}</span>
            </button>
          ) : null}
          {canLoadTaskDiff && (diffLoading || diffError || codeChanges.length > 0) ? (
            <button
              type="button"
              className="architecture-change-summary code"
              title={t("查看代码变更映射")}
              aria-label={t("查看代码变更映射")}
              onClick={() => {
                setOverview("code");
                setSelectedNodeId(null);
              }}
            >
              {diffLoading
                ? <LoaderCircle size={13} className="spin" aria-hidden="true" />
                : <FileDiff size={13} aria-hidden="true" />}
              <span>{codeChanges.length}</span>
            </button>
          ) : null}
          {scope === "system" ? (
            <button
              type="button"
              className="architecture-icon-button"
              title={snapshot?.model ? t("重新分析工程") : t("分析工程")}
              aria-label={snapshot?.model ? t("重新分析工程") : t("分析工程")}
              disabled={analysisDisabled}
              onClick={() => void analyzeProject(snapshot?.model ? "update" : "create")}
            >
              {architectureGenerationRunning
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
          action={snapshot.memory?.state !== "historical" ? (
            <button
              type="button"
              disabled={analysisDisabled}
              onClick={() => void analyzeProject("update")}
            >
              {architectureGenerationRunning
                ? <LoaderCircle size={13} className="spin" aria-hidden="true" />
                : <WandSparkles size={13} aria-hidden="true" />}
              {architectureGenerationRunning ? t("正在更新架构") : t("更新架构")}
            </button>
          ) : undefined}
        />
      ) : null}
      {scope === "system"
        && memorySelection === "current"
        && architectureUpdate.rollback
        && !reviewCandidate ? (
        <div className="architecture-notice rollback" role="status">
          <CheckCircle2 size={14} aria-hidden="true" />
          <span>
            <strong>{t("架构更新已应用")}</strong>
            <small>
              {architectureUpdate.rollback.toRevision
                ? t("已保存为架构记忆 v{revision}，仍可撤销本次更新。", {
                  revision: architectureUpdate.rollback.toRevision
                })
                : t("架构更新已经应用，仍可撤销本次更新。")}
            </small>
          </span>
          <button
            type="button"
            disabled={updateBusy}
            onClick={() => void rollbackArchitecture()}
          >
            {updateBusy
              ? <LoaderCircle size={13} className="spin" aria-hidden="true" />
              : <RotateCcw size={13} aria-hidden="true" />}
            {t("撤销更新")}
          </button>
        </div>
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
              detail={missingArchitectureDetail}
              action={(
                <button
                  type="button"
                  className="architecture-generate"
                  disabled={analysisDisabled}
                  onClick={() => void analyzeProject("create")}
                >
                  {architectureGenerationRunning
                    ? <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    : <WandSparkles size={14} aria-hidden="true" />}
                    {architectureGenerationRunning ? t("正在生成架构") : t("分析工程")}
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
                key={`${scope}:${snapshot?.generatedAt ?? "model"}:${viewId}:${locale}`}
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
                onInitialized={({ diagram }) => {
                  diagramApi.current = diagram;
                  synchronizeDiagramSelection(diagram, selectedNodeId);
                }}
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
          candidate={reviewCandidate}
          candidateDifference={candidateDifference}
          recoveryStatus={reviewRecoveryStatus}
          updateBusy={updateBusy}
          node={selectedNode}
          nodes={snapshot?.nodes ?? {}}
          task={task}
          difference={modelDifference}
          codeChanges={codeChanges}
          selectedNodeChanges={selectedNodeChanges}
          selectedNodeImpact={selectedNodeImpact}
          codeChangesLoading={diffLoading}
          codeChangesError={diffError}
          overview={overview}
          fromRevision={previousRevision}
          toRevision={comparedRevision}
          onSelectNode={setSelectedNodeId}
          onSelectView={(nextViewId) => {
            if (snapshot?.views.some((view) => view.id === nextViewId)) {
              setViewId(nextViewId);
              setSelectedNodeId(null);
            }
          }}
          onOpenSource={(sourcePath) => {
            void window.parallelCodex.openWorkspacePath(workspace, sourcePath)
              .catch((cause) => onError(errorMessage(cause)));
          }}
          onReference={onReference}
          onAsk={onAsk}
          onOpenPlan={onOpenPlan}
          onOpenWorker={onOpenWorker}
          onPrepareDriftUpdate={(drift) => {
            const workspaceDiff = diffSources.find((source) => source.kind === "workspace");
            if (workspaceDiff) {
              onReference({ kind: "diff", sourceId: workspaceDiff.id });
            }
            onDraftRequest(projectArchitectureDriftDraftRequest(locale, drift));
          }}
          onPrepareImpactAnalysis={() => {
            if (!selectedNode || !selectedNodeImpact) return;
            onReference(architectureReferenceForNode(
              scope,
              selectedNode,
              snapshot?.memory ?? null
            ));
            for (const sourceId of architectureImpactDiffSourceIds(
              selectedNode.id,
              selectedNodeImpact,
              codeChanges
            )) {
              onReference({ kind: "diff", sourceId });
            }
            onDraftRequest(projectArchitectureImpactDraftRequest(
              locale,
              selectedNode,
              selectedNodeImpact,
              snapshot?.nodes ?? {},
              codeChanges
                .filter((change) => change.nodeIds.includes(selectedNode.id))
                .map((change) => change.path)
            ));
          }}
          onPrepareCoverageUpdate={(changes) => {
            const sourceIds = [...new Set(changes.flatMap((change) => change.sourceIds))]
              .slice(0, 4);
            for (const sourceId of sourceIds) {
              onReference({ kind: "diff", sourceId });
            }
            onDraftRequest(projectArchitectureCoverageDraftRequest(
              locale,
              changes.map((change) => change.path)
            ));
          }}
          onApplyCandidate={() => void applyCandidate()}
          onDiscardCandidate={() => void discardCandidate()}
          onRetryRecovery={onRetryRecovery}
        />
      </div>
    </section>
  );
}

function ArchitectureDetails({
  scope,
  memory,
  candidate,
  candidateDifference,
  recoveryStatus,
  updateBusy,
  node,
  nodes,
  task,
  difference,
  codeChanges,
  selectedNodeChanges,
  selectedNodeImpact,
  codeChangesLoading,
  codeChangesError,
  overview,
  fromRevision,
  toRevision,
  onSelectNode,
  onSelectView,
  onOpenSource,
  onReference,
  onAsk,
  onOpenPlan,
  onOpenWorker,
  onPrepareDriftUpdate,
  onPrepareImpactAnalysis,
  onPrepareCoverageUpdate,
  onApplyCandidate,
  onDiscardCandidate,
  onRetryRecovery
}: {
  scope: ArchitectureScope;
  memory: ArchitectureMemorySummary | null;
  candidate: ArchitectureCandidateSnapshot | null;
  candidateDifference: ArchitectureDifference | null;
  recoveryStatus: ArchitectureRecoveryStatus | null;
  updateBusy: boolean;
  node: ArchitectureNodeContext | null;
  nodes: ArchitectureModelSnapshot["nodes"];
  task: TaskSnapshot | null;
  difference: ArchitectureDifference | null;
  codeChanges: ArchitectureCodeChange[];
  selectedNodeChanges: ArchitectureCodeChange[];
  selectedNodeImpact: ArchitectureNodeImpact | null;
  codeChangesLoading: boolean;
  codeChangesError: string | null;
  overview: ArchitectureOverview;
  fromRevision: number | null;
  toRevision: number | null;
  onSelectNode: (nodeId: string) => void;
  onSelectView: (viewId: string) => void;
  onOpenSource: (sourcePath: string) => void;
  onReference: (reference: MessageContextReference) => void;
  onAsk: (reference: MessageContextReference) => void;
  onOpenPlan: (featureId?: string) => void;
  onOpenWorker: (workerId: string) => void;
  onPrepareDriftUpdate: (drift: ArchitectureMemoryDriftSummary) => void;
  onPrepareImpactAnalysis: () => void;
  onPrepareCoverageUpdate: (changes: ArchitectureCodeChange[]) => void;
  onApplyCandidate: () => void;
  onDiscardCandidate: () => void;
  onRetryRecovery: () => void;
}) {
  const { t } = useI18n();
  if (!node) {
    const hasCodeChangeState = codeChangesLoading
      || Boolean(codeChangesError)
      || codeChanges.length > 0;
    if (overview === "candidate" && candidate) {
      return (
        <ArchitectureCandidateReview
          candidate={candidate}
          difference={candidateDifference}
          recoveryStatus={recoveryStatus}
          busy={updateBusy}
          onApply={onApplyCandidate}
          onDiscard={onDiscardCandidate}
          onRetryRecovery={onRetryRecovery}
        />
      );
    }
    if (overview === "drift" && memory?.drift?.total) {
      return (
        <ArchitectureDrift
          revision={memory.revision}
          drift={memory.drift}
          onOpenSource={onOpenSource}
          onPrepareUpdate={onPrepareDriftUpdate}
        />
      );
    }
    if (overview === "code" && hasCodeChangeState) {
      return (
        <ArchitectureCodeChanges
          changes={codeChanges}
          nodes={nodes}
          loading={codeChangesLoading}
          error={codeChangesError}
          onSelectNode={onSelectNode}
          onOpenSource={onOpenSource}
          onPrepareUpdate={onPrepareCoverageUpdate}
        />
      );
    }
    if (
      difference
      && fromRevision
      && toRevision
      && (difference.nodes.length > 0 || difference.views.length > 0)
    ) {
      return (
        <ArchitectureChanges
          difference={difference}
          fromRevision={fromRevision}
          toRevision={toRevision}
          provenance={memory?.provenance}
          task={task}
          onSelectNode={onSelectNode}
          onSelectView={onSelectView}
          onOpenPlan={onOpenPlan}
          onOpenWorker={onOpenWorker}
        />
      );
    }
    if (hasCodeChangeState) {
      return (
        <ArchitectureCodeChanges
          changes={codeChanges}
          nodes={nodes}
          loading={codeChangesLoading}
          error={codeChangesError}
          onSelectNode={onSelectNode}
          onOpenSource={onOpenSource}
          onPrepareUpdate={onPrepareCoverageUpdate}
        />
      );
    }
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
      {selectedNodeChanges.length ? (
        <ArchitectureNodeChanges
          changes={selectedNodeChanges}
          onOpenSource={onOpenSource}
        />
      ) : null}
      {selectedNodeImpact?.connectedNodeCount ? (
        <ArchitectureImpact
          impact={selectedNodeImpact}
          nodes={nodes}
          onSelectNode={onSelectNode}
          onPrepareAnalysis={onPrepareImpactAnalysis}
        />
      ) : null}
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
          <button
            type="button"
            title={t("打开源码")}
            aria-label={t("打开源码")}
            onClick={() => onOpenSource(node.sourcePath!)}
          >
            <FolderOpen size={13} aria-hidden="true" />
          </button>
        </footer>
      ) : null}
    </aside>
  );
}

function ArchitectureCandidateReview({
  candidate,
  difference,
  recoveryStatus,
  busy,
  onApply,
  onDiscard,
  onRetryRecovery
}: {
  candidate: ArchitectureCandidateSnapshot;
  difference: ArchitectureDifference | null;
  recoveryStatus: ArchitectureRecoveryStatus | null;
  busy: boolean;
  onApply: () => void;
  onDiscard: () => void;
  onRetryRecovery: () => void;
}) {
  const { locale, t } = useI18n();
  const sourceEntries = [
    ...candidate.sourceChanges.added.map((path) => ({ kind: "added" as const, path })),
    ...candidate.sourceChanges.removed.map((path) => ({ kind: "removed" as const, path })),
    ...candidate.sourceChanges.changed.map((path) => ({ kind: "changed" as const, path }))
  ].slice(0, MAX_VISIBLE_ARCHITECTURE_CHANGES);
  const nodeChanges = difference?.nodes.slice(0, MAX_VISIBLE_ARCHITECTURE_CHANGES) ?? [];
  const nodeChangeCount = difference?.nodes.length ?? 0;
  const viewChangeCount = difference?.views.length ?? 0;
  return (
    <aside
      className={`architecture-details architecture-candidate ${candidate.state}`}
      aria-label={t("架构更新候选")}
    >
      <header>
        <span className="section-kicker">{t("架构更新候选")}</span>
        <strong>
          {candidate.state === "generating"
            ? t("正在等待架构 Agent 完成")
            : candidate.state === "invalid"
              ? t("候选架构未通过验证")
              : t("确认后才会修改正式架构")}
        </strong>
        <small>
          {candidate.baseRevision
            ? t("基于架构记忆 v{revision}", { revision: candidate.baseRevision })
            : t("基于尚未建模的工程")}
        </small>
      </header>

      {candidate.state === "generating" ? (
        <div className={`architecture-candidate-state ${recoveryStatus?.phase ?? ""}`}>
          {recoveryStatus?.phase === "failed"
            ? <AlertTriangle size={16} aria-hidden="true" />
            : <LoaderCircle size={16} className="spin" aria-hidden="true" />}
          <span>{architectureRecoveryLabel(recoveryStatus, t)}</span>
          {recoveryStatus?.runId ? (
            <small title={recoveryStatus.runId}>
              {t("Run {id} · {status}", {
                id: shortArchitectureRecoveryId(recoveryStatus.runId),
                status: localizedToken(t, recoveryStatus.runStatus ?? "queued")
              })}
            </small>
          ) : recoveryStatus?.submissionRoundId ? (
            <small title={recoveryStatus.submissionRoundId}>
              {t("轮次 {id}", {
                id: shortArchitectureRecoveryId(recoveryStatus.submissionRoundId)
              })}
            </small>
          ) : null}
          {recoveryStatus?.phase === "waiting-grace" && recoveryStatus.retryAt ? (
            <small>
              {t("将在 {time} 自动检查", {
                time: new Date(recoveryStatus.retryAt).toLocaleTimeString(locale, {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit"
                })
              })}
            </small>
          ) : null}
          {recoveryStatus?.error ? (
            <small className="architecture-recovery-error" title={recoveryStatus.error}>
              {recoveryStatus.error}
            </small>
          ) : null}
          {recoveryStatus?.phase === "failed"
            || recoveryStatus?.phase === "waiting-grace" ? (
              <button
                type="button"
                className="architecture-recovery-retry"
                onClick={onRetryRecovery}
              >
                <RefreshCw size={12} aria-hidden="true" />
                {t("重新检查")}
              </button>
            ) : null}
        </div>
      ) : (
        <>
          <div className="architecture-change-counts">
            <span className="added">
              <b>+{candidate.sourceChanges.addedCount}</b>{t("新增文件")}
            </span>
            <span className="removed">
              <b>-{candidate.sourceChanges.removedCount}</b>{t("删除文件")}
            </span>
            <span className="changed">
              <b>~{candidate.sourceChanges.changedCount}</b>{t("修改文件")}
            </span>
          </div>

          {candidate.state === "invalid" ? (
            <section className="architecture-candidate-diagnostics">
              <h3>{t("验证失败")}</h3>
              <ul>
                {(candidate.snapshot?.diagnostics ?? []).slice(0, 8).map((diagnostic, index) => (
                  <li key={`${diagnostic.message}:${index}`}>
                    {diagnostic.path ? `${diagnostic.path}: ` : ""}
                    {diagnostic.message}
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <section className="architecture-candidate-summary">
              <h3>{t("模型变化")}</h3>
              <p>
                {t("{nodes} 个节点变化 · {views} 个视图变化", {
                  nodes: nodeChangeCount,
                  views: viewChangeCount
                })}
              </p>
            </section>
          )}

          {sourceEntries.length ? (
            <section className="architecture-change-list candidate-sources">
              <h3>{t("架构源文件")}</h3>
              <ul>
                {sourceEntries.map((entry) => (
                  <li key={`${entry.kind}:${entry.path}`} className={entry.kind}>
                    <div>
                      <span className="architecture-change-kind">
                        {architectureChangeKindLabel(entry.kind, t)}
                      </span>
                      <span className="architecture-change-copy">
                        <strong title={entry.path}>{entry.path}</strong>
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {candidate.state === "ready" && nodeChanges.length ? (
            <section className="architecture-change-list candidate-nodes">
              <h3>{t("节点变化")}</h3>
              <ul>
                {nodeChanges.map((change) => {
                  const node = change.after ?? change.before!;
                  return (
                    <li key={`${change.kind}:${change.id}`} className={change.kind}>
                      <div>
                        <span className="architecture-change-kind">
                          {architectureChangeKindLabel(change.kind, t)}
                        </span>
                        <span className="architecture-change-copy">
                          <strong>{localizedArchitectureText(node.label, locale)}</strong>
                          <small>{change.id}</small>
                        </span>
                        {change.fields.length ? (
                          <em>
                            {change.fields
                              .map((field) => architectureNodeChangeFieldLabel(field, t))
                              .join(" · ")}
                          </em>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {nodeChangeCount > nodeChanges.length ? (
                <p>{t("另有 {count} 项节点变化", {
                  count: nodeChangeCount - nodeChanges.length
                })}</p>
              ) : null}
            </section>
          ) : null}
          {candidate.state === "ready" && difference?.views.length ? (
            <section className="architecture-change-list candidate-views">
              <h3>{t("视图变化")}</h3>
              <ul>
                {difference.views.slice(0, MAX_VISIBLE_ARCHITECTURE_CHANGES)
                  .map((change) => (
                    <li key={`${change.kind}:${change.id}`} className={change.kind}>
                      <div>
                        <span className="architecture-change-kind">
                          {architectureChangeKindLabel(change.kind, t)}
                        </span>
                        <span className="architecture-change-copy">
                          <strong>
                            {localizedArchitectureText(
                              change.afterTitle ?? change.beforeTitle ?? change.id,
                              locale
                            )}
                          </strong>
                          <small>{change.id}</small>
                        </span>
                      </div>
                    </li>
                  ))}
              </ul>
            </section>
          ) : null}
        </>
      )}

      {candidate.state !== "generating" ? (
        <footer className="architecture-candidate-actions">
          <button
            type="button"
            disabled={busy}
            onClick={onDiscard}
          >
            <Trash2 size={12} aria-hidden="true" />
            {t("放弃候选")}
          </button>
          {candidate.state === "ready" ? (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={onApply}
            >
              {busy
                ? <LoaderCircle size={12} className="spin" aria-hidden="true" />
                : <CheckCircle2 size={12} aria-hidden="true" />}
              {t("确认应用")}
            </button>
          ) : null}
        </footer>
      ) : null}
    </aside>
  );
}

function architectureRecoveryLabel(
  status: ArchitectureRecoveryStatus | null,
  t: Translator
): string {
  switch (status?.phase) {
    case "waiting-run":
      return status.runStatus === "queued"
        ? t("等待对应 Run 开始")
        : status.runStatus === "cancelling"
          ? t("等待对应 Run 停止")
          : t("对应 Run 正在生成架构");
    case "waiting-active-run":
      return t("等待其他任务结束后整理候选");
    case "waiting-grace":
      return t("正在确认候选所属任务");
    case "finalizing":
      return t("正在整理架构候选");
    case "review-ready":
      return t("架构候选已可审阅");
    case "failed":
      return t("架构候选恢复失败");
    default:
      return t("正式架构保持不变，任务完成后将在这里显示差异。");
  }
}

function shortArchitectureRecoveryId(value: string): string {
  return value.length > 18
    ? `${value.slice(0, 10)}…${value.slice(-5)}`
    : value;
}

function ArchitectureDrift({
  revision,
  drift,
  onOpenSource,
  onPrepareUpdate
}: {
  revision: number;
  drift: ArchitectureMemoryDriftSummary;
  onOpenSource: (sourcePath: string) => void;
  onPrepareUpdate: (drift: ArchitectureMemoryDriftSummary) => void;
}) {
  const { t } = useI18n();
  const entries = [
    ...drift.added.map((path) => ({ kind: "added" as const, path })),
    ...drift.removed.map((path) => ({ kind: "removed" as const, path })),
    ...drift.changed.map((path) => ({ kind: "changed" as const, path }))
  ];
  return (
    <aside
      className="architecture-details architecture-drift"
      aria-label={t("工程漂移")}
    >
      <header>
        <span className="section-kicker">{t("工程漂移")}</span>
        <strong>{t("自架构记忆 v{revision} 后的文件变化", { revision })}</strong>
        <small>{t("{count} 个工程文件发生变化", { count: drift.total })}</small>
      </header>
      <div className="architecture-change-counts">
        <span className="added"><b>+{drift.addedCount}</b>{t("新增")}</span>
        <span className="removed"><b>-{drift.removedCount}</b>{t("删除")}</span>
        <span className="changed"><b>~{drift.changedCount}</b>{t("修改")}</span>
      </div>
      <ul className="architecture-drift-list">
        {entries.map((entry) => (
          <li key={`${entry.kind}:${entry.path}`} className={entry.kind}>
            <button
              type="button"
              disabled={entry.kind === "removed"}
              title={entry.kind === "removed" ? undefined : t("打开源码")}
              onClick={() => onOpenSource(entry.path)}
            >
              <span>{architectureChangeKindLabel(entry.kind, t)}</span>
              <strong title={entry.path}>{entry.path}</strong>
              {entry.kind !== "removed"
                ? <FolderOpen size={11} aria-hidden="true" />
                : null}
            </button>
          </li>
        ))}
      </ul>
      {drift.truncated ? (
        <p className="architecture-drift-truncated">
          {t("路径详情已截断，统计数量仍为完整结果。")}
        </p>
      ) : null}
      <button
        type="button"
        className="architecture-drift-action"
        title={t("根据漂移文件准备待确认的架构更新请求")}
        onClick={() => onPrepareUpdate(drift)}
      >
        <WandSparkles size={12} aria-hidden="true" />
        {t("准备架构更新草稿")}
      </button>
    </aside>
  );
}

function ArchitectureImpact({
  impact,
  nodes,
  onSelectNode,
  onPrepareAnalysis
}: {
  impact: ArchitectureNodeImpact;
  nodes: ArchitectureModelSnapshot["nodes"];
  onSelectNode: (nodeId: string) => void;
  onPrepareAnalysis: () => void;
}) {
  const { locale, t } = useI18n();
  return (
    <section className="architecture-impact">
      <h3>
        <span>{t("直接影响范围")}</span>
        <b>{impact.connectedNodeCount}</b>
      </h3>
      <p>
        {t("{count} 个直接关联组件", { count: impact.connectedNodeCount })}
        {impact.changedNodeCount
          ? ` · ${t("{count} 个同时发生代码变更", { count: impact.changedNodeCount })}`
          : ""}
      </p>
      <ArchitectureImpactGroup
        title={t("连接到此节点")}
        direction="incoming"
        connections={impact.incoming}
        nodes={nodes}
        locale={locale}
        onSelectNode={onSelectNode}
      />
      <ArchitectureImpactGroup
        title={t("此节点连接到")}
        direction="outgoing"
        connections={impact.outgoing}
        nodes={nodes}
        locale={locale}
        onSelectNode={onSelectNode}
      />
      <button
        type="button"
        className="architecture-impact-action"
        title={t("附加架构和相关 Diff，填入待确认的影响分析请求")}
        onClick={onPrepareAnalysis}
      >
        <MessageSquareText size={12} aria-hidden="true" />
        {t("准备影响分析")}
      </button>
    </section>
  );
}

function ArchitectureImpactGroup({
  title,
  direction,
  connections,
  nodes,
  locale,
  onSelectNode
}: {
  title: string;
  direction: ArchitectureImpactNode["direction"];
  connections: ArchitectureImpactNode[];
  nodes: ArchitectureModelSnapshot["nodes"];
  locale: "zh-CN" | "en-US";
  onSelectNode: (nodeId: string) => void;
}) {
  const { t } = useI18n();
  if (!connections.length) return null;
  const DirectionIcon = direction === "incoming" ? ArrowDownLeft : ArrowUpRight;
  return (
    <div className={`architecture-impact-group ${direction}`}>
      <h4>
        <DirectionIcon size={11} aria-hidden="true" />
        {title}
      </h4>
      <ul>
        {connections.map((connection) => {
          const relatedNode = nodes[connection.nodeId];
          if (!relatedNode) return null;
          return (
            <li key={`${connection.direction}:${connection.nodeId}`}>
              <button
                type="button"
                title={t("查看关联节点")}
                onClick={() => onSelectNode(connection.nodeId)}
              >
                <span>
                  <strong>
                    {localizedArchitectureText(relatedNode.label, locale)}
                  </strong>
                  <small>
                    {connection.relationshipLabels.length
                      ? connection.relationshipLabels
                        .map((label) => localizedArchitectureText(label, locale))
                        .join(" · ")
                      : localizedArchitectureText(relatedNode.kind, locale)}
                  </small>
                </span>
                {connection.changedPaths.length ? (
                  <b title={connection.changedPaths.join("\n")}>
                    <FileDiff size={10} aria-hidden="true" />
                    {connection.changedPaths.length}
                  </b>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ArchitectureCodeChanges({
  changes,
  nodes,
  loading,
  error,
  onSelectNode,
  onOpenSource,
  onPrepareUpdate
}: {
  changes: ArchitectureCodeChange[];
  nodes: ArchitectureModelSnapshot["nodes"];
  loading: boolean;
  error: string | null;
  onSelectNode: (nodeId: string) => void;
  onOpenSource: (sourcePath: string) => void;
  onPrepareUpdate: (changes: ArchitectureCodeChange[]) => void;
}) {
  const { locale, t } = useI18n();
  const coverage = architectureChangeCoverage(changes);
  const unmappedChanges = changes.filter((change) => change.nodeIds.length === 0);
  return (
    <aside
      className="architecture-details architecture-code-changes"
      aria-label={t("代码变更映射")}
    >
      <header>
        <span className="section-kicker">{t("代码变更映射")}</span>
        <strong>{t("本次代码变更")}</strong>
        <small>
          {t("{count} 个变更文件", { count: changes.length })}
          {changes.length
            ? ` · ${t("{count} 个已映射", { count: coverage.mapped })}`
            : ""}
        </small>
      </header>
      {coverage.percentage !== null ? (
        <section className={`architecture-coverage ${coverage.state}`}>
          <header>
            <span>{t("本次变更覆盖")}</span>
            <strong>{coverage.percentage}%</strong>
          </header>
          <div
            className="architecture-coverage-track"
            role="progressbar"
            aria-label={t("本次变更覆盖")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={coverage.percentage}
          >
            <span style={{ width: `${coverage.percentage}%` }} />
          </div>
          <small>{t("{mapped}/{total} 个文件已映射", {
            mapped: coverage.mapped,
            total: coverage.total
          })}</small>
          {unmappedChanges.length ? (
            <button
              type="button"
              title={t("根据未映射文件准备架构更新")}
              onClick={() => onPrepareUpdate(unmappedChanges)}
            >
              <WandSparkles size={12} aria-hidden="true" />
              {t("补全架构映射")}
            </button>
          ) : null}
        </section>
      ) : null}
      {loading && changes.length === 0 ? (
        <div className="architecture-code-state">
          <LoaderCircle size={16} className="spin" aria-hidden="true" />
          <span>{t("正在加载代码变更")}</span>
        </div>
      ) : error ? (
        <div className="architecture-code-state danger">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{t("无法加载代码变更")}</span>
          <small>{error}</small>
        </div>
      ) : (
        <ul className="architecture-code-list">
          {changes.map((change) => (
            <li
              key={change.id}
              className={change.nodeIds.length ? "mapped" : "unmapped"}
            >
              <div className="architecture-code-file">
                <button
                  type="button"
                  title={change.nodeIds.length
                    ? t("定位架构节点")
                    : t("打开源码")}
                  onClick={() => {
                    const nodeId = change.nodeIds[0];
                    if (nodeId) onSelectNode(nodeId);
                    else onOpenSource(change.path);
                  }}
                >
                  {change.nodeIds.length
                    ? <LocateFixed size={13} aria-hidden="true" />
                    : <FileDiff size={13} aria-hidden="true" />}
                  <span>
                    <strong title={change.path}>{change.path}</strong>
                    <small>
                      <b className="added">+{change.additions}</b>
                      <b className="removed">-{change.deletions}</b>
                      {change.nodeIds.length
                        ? t("{count} 个关联节点", { count: change.nodeIds.length })
                        : t("未映射到架构节点")}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className="architecture-code-open"
                  title={t("打开源码")}
                  aria-label={t("打开源码")}
                  onClick={() => onOpenSource(change.path)}
                >
                  <FolderOpen size={12} aria-hidden="true" />
                </button>
              </div>
              {change.nodeIds.length ? (
                <div className="architecture-code-nodes">
                  {change.nodeIds.slice(0, 4).map((nodeId) => {
                    const linkedNode = nodes[nodeId];
                    return (
                      <button
                        key={nodeId}
                        type="button"
                        title={t("定位架构节点")}
                        onClick={() => onSelectNode(nodeId)}
                      >
                        <Blocks size={10} aria-hidden="true" />
                        <span>
                          {localizedArchitectureText(linkedNode?.label ?? nodeId, locale)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

function ArchitectureNodeChanges({
  changes,
  onOpenSource
}: {
  changes: ArchitectureCodeChange[];
  onOpenSource: (sourcePath: string) => void;
}) {
  const { t } = useI18n();
  return (
    <section className="architecture-node-changes">
      <h3>
        {t("相关代码变更")}
        <span>{changes.length}</span>
      </h3>
      <ul>
        {changes.map((change) => (
          <li key={change.id}>
            <button
              type="button"
              title={t("打开源码")}
              onClick={() => onOpenSource(change.path)}
            >
              <FileDiff size={12} aria-hidden="true" />
              <span title={change.path}>{change.path}</span>
              <b className="added">+{change.additions}</b>
              <b className="removed">-{change.deletions}</b>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ArchitectureChanges({
  difference,
  fromRevision,
  toRevision,
  provenance,
  task,
  onSelectNode,
  onSelectView,
  onOpenPlan,
  onOpenWorker
}: {
  difference: ArchitectureDifference;
  fromRevision: number;
  toRevision: number;
  provenance: ArchitectureRevisionProvenance | undefined;
  task: TaskSnapshot | null;
  onSelectNode: (nodeId: string) => void;
  onSelectView: (viewId: string) => void;
  onOpenPlan: (featureId?: string) => void;
  onOpenWorker: (workerId: string) => void;
}) {
  const { locale, t } = useI18n();
  const added = difference.nodes.filter((change) => change.kind === "added").length;
  const removed = difference.nodes.filter((change) => change.kind === "removed").length;
  const changed = difference.nodes.filter((change) => change.kind === "changed").length;
  const visibleNodes = difference.nodes.slice(0, MAX_VISIBLE_ARCHITECTURE_CHANGES);
  const remaining = difference.nodes.length - visibleNodes.length;
  const attributedTask = provenance?.taskId === task?.details.task.id ? task : null;
  const attributedWorkers = attributedTask
    ? provenance?.workerIds
      .map((workerId) => attributedTask.details.workers.find((worker) => worker.id === workerId))
      .filter((worker) => worker !== undefined)
      .slice(0, 3) ?? []
    : [];
  return (
    <aside className="architecture-details architecture-changes" aria-label={t("架构变化")}>
      <header>
        <span className="section-kicker">{t("架构变化")}</span>
        <strong>{t("v{from} → v{to}", { from: fromRevision, to: toRevision })}</strong>
        <small>{t("{count} 项变化", {
          count: difference.nodes.length + difference.views.length
        })}</small>
      </header>
      {provenance ? (
        <section className="architecture-provenance">
          <GitBranch size={14} aria-hidden="true" />
          <span>
            <strong>
              {provenance.origin === "run"
                ? attributedTask?.details.task.title
                  ?? t("任务 {id}", { id: shortIdentifier(provenance.taskId ?? provenance.runId) })
                : t("工作区变更")}
            </strong>
            <small>
              {provenance.runId
                ? provenance.turnId
                  ? t("Run {run} · Turn {turn}", {
                    run: shortIdentifier(provenance.runId),
                    turn: provenance.turnId
                  })
                  : t("Run {run}", { run: shortIdentifier(provenance.runId) })
                : t("未关联任务")}
              {provenance.workerIds.length
                ? ` · ${t("{count} 个 Worker", { count: provenance.workerIds.length })}`
                : ""}
            </small>
          </span>
          {attributedTask ? (
            <button
              type="button"
              title={t("打开计划")}
              aria-label={t("打开计划")}
              onClick={() => onOpenPlan()}
            >
              <ListTree size={13} aria-hidden="true" />
            </button>
          ) : null}
          {attributedWorkers.length ? (
            <div className="architecture-provenance-workers">
              {attributedWorkers.map((worker) => (
                <button
                  key={worker.id}
                  type="button"
                  title={`${t("打开 Worker")} · ${worker.id}`}
                  onClick={() => onOpenWorker(worker.id)}
                >
                  <SquareTerminal size={11} aria-hidden="true" />
                  <span>{worker.featureTitle ?? worker.role}</span>
                </button>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
      <div className="architecture-change-counts">
        <span className="added"><b>+{added}</b>{t("新增")}</span>
        <span className="removed"><b>-{removed}</b>{t("删除")}</span>
        <span className="changed"><b>~{changed}</b>{t("修改")}</span>
      </div>
      {visibleNodes.length ? (
        <section className="architecture-change-list">
          <h3>{t("节点变化")}</h3>
          <ul>
            {visibleNodes.map((change) => {
              const node = change.after ?? change.before!;
              const label = localizedArchitectureText(node.label, locale);
              return (
                <li key={`${change.kind}:${change.id}`} className={change.kind}>
                  <button
                    type="button"
                    disabled={change.kind === "removed"}
                    title={change.kind === "removed" ? undefined : t("查看节点")}
                    onClick={() => onSelectNode(change.id)}
                  >
                    <span className="architecture-change-kind">
                      {architectureChangeKindLabel(change.kind, t)}
                    </span>
                    <span className="architecture-change-copy">
                      <strong>{label}</strong>
                      <small>{change.id}</small>
                    </span>
                    {change.fields.length ? (
                      <em>
                        {change.fields
                          .map((field) => architectureNodeChangeFieldLabel(field, t))
                          .join(" · ")}
                      </em>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
          {remaining > 0 ? <p>{t("另有 {count} 项节点变化", { count: remaining })}</p> : null}
        </section>
      ) : null}
      {difference.views.length ? (
        <section className="architecture-change-list views">
          <h3>{t("视图变化")}</h3>
          <ul>
            {difference.views.map((change) => (
              <li key={`${change.kind}:${change.id}`} className={change.kind}>
                <button
                  type="button"
                  disabled={change.kind === "removed"}
                  title={change.kind === "removed" ? undefined : t("打开视图")}
                  onClick={() => onSelectView(change.id)}
                >
                  <span className="architecture-change-kind">
                    {architectureChangeKindLabel(change.kind, t)}
                  </span>
                  <span className="architecture-change-copy">
                    <strong>
                      {localizedArchitectureText(
                        change.afterTitle ?? change.beforeTitle ?? change.id,
                        locale
                      )}
                    </strong>
                    <small>{change.id}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </aside>
  );
}

function ArchitectureNotice({
  title,
  diagnostics,
  action
}: {
  title: string;
  diagnostics: string[];
  action?: ReactNode;
}) {
  return (
    <div className="architecture-notice" role="status">
      <AlertTriangle size={14} aria-hidden="true" />
      <span>
        <strong>{title}</strong>
        <small>{diagnostics[0]}</small>
      </span>
      {action}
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
  if (snapshot.memory?.state === "workspace-changed") {
    const drift = snapshot.memory.drift;
    return [drift
      ? t("检测到 {total} 个工程文件变化：新增 {added}、删除 {removed}、修改 {changed}。", {
        total: drift.total,
        added: drift.addedCount,
        removed: drift.removedCount,
        changed: drift.changedCount
      })
      : t("检测到工程源码变化。请重新分析工程以更新流程图。")];
  }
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

function architectureChangeKindLabel(
  kind: ArchitectureChangeKind,
  t: Translator
): string {
  if (kind === "added") return t("新增");
  if (kind === "removed") return t("删除");
  return t("修改");
}

function architectureNodeChangeFieldLabel(
  field: ArchitectureNodeChangeField,
  t: Translator
): string {
  if (field === "label") return t("名称");
  if (field === "kind") return t("类型");
  if (field === "description") return t("说明");
  if (field === "sourcePath") return t("源码");
  return t("关系");
}

function shortIdentifier(value: string | undefined): string {
  if (!value) return "unknown";
  if (value.length <= 20) return value;
  return `${value.slice(0, 10)}...${value.slice(-6)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
