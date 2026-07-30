import {
  Activity,
  AlertCircle,
  ArrowDownToLine,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleStop,
  Code2,
  Columns3,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  FolderPlus,
  GitCompareArrows,
  GripVertical,
  History,
  LayoutDashboard,
  Languages,
  ListTree,
  LogIn,
  LoaderCircle,
  MessageSquareText,
  Network,
  Paperclip,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  SquareTerminal,
  UserRound,
  UsersRound,
  X
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from "react";
import {
  activateTask,
  cancelRun,
  clearRoleConfiguration,
  featureCommand,
  listWorkspaces,
  loadSetupStatus,
  loadSnapshot,
  loadTask,
  loadTaskDiff,
  loadWorkerOutput,
  openWorkspace,
  retryTask,
  submitMessage,
  subscribeWorkspace,
  updateRoleConfiguration
} from "./api";
import { architectureCandidateIdempotencyKey } from "../../shared/architecture.js";
import { DiffViewer } from "./DiffViewer";
import { diffSourceOptionLabel } from "./diff-source-presentation";
import { ArchitectureView } from "./ArchitectureView";
import { projectArchitectureDraftRequest } from "./architecture-draft";
import {
  architectureCandidateRecoveryDelay,
  architectureCandidateSubmissionRun,
  architectureReviewAttention,
  architectureRevisionProvenance,
  architectureRunCompletionSignal,
  shouldFinalizeArchitectureCandidate,
  type ArchitectureReviewAttention
} from "./architecture-view-model";
import { ControlCenterDialog } from "./ControlCenterDialog";
import { NativeTerminalView } from "./NativeTerminal";
import { SessionManagerDialog } from "./SessionManagerDialog";
import { messagesForView } from "./chat-history";
import { buildChatTurns, type ChatTurnStatus } from "./chat-turns";
import { MarkdownContent } from "./MarkdownContent";
import { renderedWorkerMarkdownSource } from "./markdown-source";
import {
  addContextReference,
  contextReferenceKey,
  contextReferenceLabel,
  loadChatContextDraft,
  removeContextReference,
  saveChatContextDraft
} from "./chat-context";
import {
  clampPrimaryRatio,
  defaultWorkbenchLayout,
  inspectorViewForPrimary,
  inspectorViews,
  layoutForPrimaryView,
  loadWorkbenchLayout,
  primaryRatioFromPointer,
  saveWorkbenchLayout,
  workbenchGridTemplate,
  type InspectorView,
  type WorkbenchLayoutState,
  type WorkbenchView
} from "./workbench-state";
import {
  loadWorkspaceUiState,
  resolveWorkspaceUiState,
  saveWorkspaceUiState
} from "./workspace-ui-state";
import {
  groupWorkerRunsForDisplay,
  preferredWorkerForCurrentView,
  resumedWorkerRecordIds,
  workerStateDisplayLabel,
  workerRunContinuityById,
  workerTurnExecutionSummary,
  type WorkerRunContinuity,
  workerRunsInTurn
} from "./worker-run-groups";
import {
  appendWorkerLogChunk,
  prependWorkerLogChunk,
  replaceWorkerLogSegments,
  trimWorkerLogSegments,
  workerLogHasEarlier,
  workerLogStartCursor,
  workerLogText,
  type WorkerLogSegment
} from "./worker-log-window";
import {
  adjacentWorkerLogSearchIndex,
  findWorkerLogSearchMatches
} from "./worker-log-search";
import { presentFeatureState } from "./feature-state-presentation";
import { roleConfigurationBlockReason } from "./role-configuration-state";
import {
  buildDesktopSetupGuidance,
  codexOnlyConfigurationScopes,
  codexOnlyRoleSelection,
  type DesktopSetupIssue
} from "./setup-guidance";
import { localizedToken, useI18n, type Locale, type Translator } from "./i18n";
import type { CodexAuthSnapshot } from "../../shared/codex-auth";
import {
  taskFeatureState,
  taskStageIndex,
  taskStateLabel,
  composerDensity,
  filterTasksForNavigator,
  roleBadgeLabel,
  statusBarPresentation,
  taskHeaderTitle,
  taskNavigatorMeta
} from "./workbench-presentation";
import type {
  ChatRecord,
  CollaborationFeature,
  ConfigurableRole,
  DesktopSetupStatus,
  DaemonEvent,
  DiffSource,
  MessageContextReference,
  RoleConfigurationScope,
  RoleExecutionSelection,
  RunView,
  TaskSnapshot,
  TaskSummary,
  WorkerDetail,
  WorkspaceSnapshot,
  WorkspaceSummary
} from "./types";

type View = WorkbenchView;

export function App() {
  const { locale, t } = useI18n();
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [workspace, setWorkspace] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [task, setTask] = useState<TaskSnapshot | null>(null);
  const [view, setView] = useState<View>("chat");
  const [navOpen, setNavOpen] = useState(true);
  const [recentTaskId, setRecentTaskId] = useState<string | null>(null);
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [selectedWorkerByTask, setSelectedWorkerByTask] = useState<Record<string, string>>({});
  const selectedWorkerByTaskRef = useRef<Record<string, string>>({});
  const setupRequestRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupStatus, setSetupStatus] = useState<DesktopSetupStatus | null>(null);
  const [starterRequest, setStarterRequest] = useState<{
    workspace: string;
    taskId: string | null;
    text: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [roleDialogOpen, setRoleDialogOpen] = useState(false);
  const [sessionDialogOpen, setSessionDialogOpen] = useState(false);
  const [controlCenterOpen, setControlCenterOpen] = useState(false);
  const [workbenchRecord, setWorkbenchRecord] = useState<{
    workspace: string | null;
    layout: WorkbenchLayoutState;
  }>({ workspace: null, layout: { ...defaultWorkbenchLayout } });
  const [contextDraftRecord, setContextDraftRecord] = useState<{
    workspace: string | null;
    taskId: string | null;
    references: MessageContextReference[];
  }>({ workspace: null, taskId: null, references: [] });
  const [architectureAttentionRecord, setArchitectureAttentionRecord] = useState<{
    workspace: string | null;
    attention: ArchitectureReviewAttention | null;
  }>({ workspace: null, attention: null });
  const [architectureProbeRevision, setArchitectureProbeRevision] = useState(0);
  const architectureProbeRequestRef = useRef(0);
  const architectureRunSignalRef = useRef<{
    workspace: string;
    signal: string;
  } | null>(null);

  const refreshWorkspaces = useCallback(async () => {
    const choices = await listWorkspaces();
    setWorkspaces(choices);
    return choices;
  }, []);

  const checkSetup = useCallback(async (path: string) => {
    const request = setupRequestRef.current + 1;
    setupRequestRef.current = request;
    setSetupLoading(true);
    try {
      const next = await loadSetupStatus(path);
      if (setupRequestRef.current === request) {
        setSetupStatus(next);
      }
    } catch (cause) {
      if (setupRequestRef.current === request) {
        setSetupStatus({
          version: 1,
          generatedAt: new Date().toISOString(),
          ok: false,
          lines: [`preflight: failed (${errorMessage(cause)})`]
        });
      }
    } finally {
      if (setupRequestRef.current === request) {
        setSetupLoading(false);
      }
    }
  }, []);

  const openProject = useCallback(async (path: string) => {
    setupRequestRef.current += 1;
    setLoading(true);
    setSetupLoading(false);
    setSetupStatus(null);
    setError(null);
    try {
      let next = await openWorkspace(path);
      const restored = resolveWorkspaceUiState(
        next.activeTaskId,
        next.tasks,
        loadWorkspaceUiState(window.localStorage, next.workspace.path)
      );
      if (restored.selectedTaskId !== next.activeTaskId) {
        await activateTask(next.workspace.path, restored.selectedTaskId);
        next = await loadSnapshot(next.workspace.path);
      }
      setWorkspace(next.workspace.path);
      setSnapshot(next);
      setView(restored.view);
      setNavOpen(restored.navOpen);
      setRecentTaskId(restored.recentTaskId);
      selectedWorkerByTaskRef.current = restored.selectedWorkerByTask;
      setSelectedWorkerByTask(restored.selectedWorkerByTask);
      setSelectedWorkerId(
        restored.selectedTaskId
          ? restored.selectedWorkerByTask[restored.selectedTaskId] ?? null
          : null
      );
      void checkSetup(next.workspace.path);
      await refreshWorkspaces();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [checkSetup, refreshWorkspaces]);

  useEffect(() => {
    let active = true;
    void refreshWorkspaces().then((choices) => {
      if (!active) return;
      const first = choices.find((choice) => choice.exists);
      if (first) {
        void openProject(first.path);
      } else {
        setLoading(false);
      }
    }).catch((cause) => {
      if (active) {
        setLoading(false);
        setError(errorMessage(cause));
      }
    });
    return () => { active = false; };
  }, [openProject, refreshWorkspaces]);

  useEffect(() => {
    if (!workspace) return;
    return subscribeWorkspace(workspace, (event: DaemonEvent) => {
      if (event.type === "snapshot") {
        setSnapshot(event.payload as WorkspaceSnapshot);
        setError(null);
      } else {
        setError((event.payload as { message: string }).message);
      }
    });
  }, [workspace]);

  useEffect(() => {
    const taskId = snapshot?.activeTaskId;
    if (!workspace || !taskId) {
      setTask(null);
      setSelectedWorkerId(null);
      return;
    }
    let active = true;
    void loadTask(workspace, taskId).then((next) => {
      if (!active) return;
      const savedWorkerId = selectedWorkerByTaskRef.current[taskId]
        ?? loadWorkspaceUiState(window.localStorage, workspace)?.selectedWorkerByTask[taskId]
        ?? null;
      const nextWorkerId = savedWorkerId
        && next.details.workers.some((worker) => worker.id === savedWorkerId)
        ? savedWorkerId
        : next.details.workers.at(-1)?.id ?? null;
      setTask(next);
      setSelectedWorkerId(nextWorkerId);
      setSelectedWorkerByTask((current) => {
        if (nextWorkerId) {
          const nextSelections = current[taskId] === nextWorkerId
            ? current
            : { ...current, [taskId]: nextWorkerId };
          selectedWorkerByTaskRef.current = nextSelections;
          return nextSelections;
        }
        if (!(taskId in current)) return current;
        const nextSelections = { ...current };
        delete nextSelections[taskId];
        selectedWorkerByTaskRef.current = nextSelections;
        return nextSelections;
      });
    }).catch((cause) => {
      if (active) setError(errorMessage(cause));
    });
    return () => { active = false; };
  }, [snapshot?.activeTaskId, snapshot?.generatedAt, workspace]);

  useEffect(() => {
    if (!workspace) return;
    setWorkbenchRecord((current) => current.workspace === workspace
      ? current
      : {
          workspace,
          layout: loadWorkbenchLayout(window.localStorage, workspace)
        });
  }, [workspace]);

  useEffect(() => {
    if (!workspace || workbenchRecord.workspace !== workspace) return;
    saveWorkbenchLayout(window.localStorage, workspace, workbenchRecord.layout);
  }, [workbenchRecord, workspace]);

  useEffect(() => {
    if (!workspace || !snapshot) return;
    const selectedTaskId = snapshot.activeTaskId;
    const nextRecentTaskId = selectedTaskId ?? recentTaskId;
    saveWorkspaceUiState(window.localStorage, workspace, {
      selectedTaskId,
      recentTaskId: nextRecentTaskId,
      selectedWorkerByTask,
      view: selectedTaskId || view === "architecture" ? view : "chat",
      navOpen
    });
    if (selectedTaskId && selectedTaskId !== recentTaskId) {
      setRecentTaskId(selectedTaskId);
    }
  }, [navOpen, recentTaskId, selectedWorkerByTask, snapshot?.activeTaskId, view, workspace]);

  useEffect(() => {
    if (!workspace) return;
    const taskId = snapshot?.activeTaskId ?? null;
    setContextDraftRecord((current) => current.workspace === workspace && current.taskId === taskId
      ? current
      : {
          workspace,
          taskId,
          references: loadChatContextDraft(window.localStorage, workspace, taskId)
        });
  }, [snapshot?.activeTaskId, workspace]);

  useEffect(() => {
    const taskId = snapshot?.activeTaskId ?? null;
    if (!workspace
      || contextDraftRecord.workspace !== workspace
      || contextDraftRecord.taskId !== taskId) return;
    saveChatContextDraft(
      window.localStorage,
      workspace,
      taskId,
      contextDraftRecord.references
    );
  }, [contextDraftRecord, snapshot?.activeTaskId, workspace]);

  const updateWorkbench = useCallback((
    update: (current: WorkbenchLayoutState) => WorkbenchLayoutState
  ) => {
    if (!workspace) return;
    setWorkbenchRecord((current) => {
      const layout = current.workspace === workspace
        ? current.layout
        : loadWorkbenchLayout(window.localStorage, workspace);
      return { workspace, layout: update(layout) };
    });
  }, [workspace]);

  const changePrimaryView = useCallback((next: View) => {
    setView(next);
    updateWorkbench((current) => layoutForPrimaryView(current, next));
  }, [updateWorkbench]);

  const updateContextReferences = useCallback((
    update: (current: MessageContextReference[]) => MessageContextReference[]
  ) => {
    if (!workspace) return;
    const taskId = snapshot?.activeTaskId ?? null;
    setContextDraftRecord((current) => {
      const references = current.workspace === workspace && current.taskId === taskId
        ? current.references
        : loadChatContextDraft(window.localStorage, workspace, taskId);
      return { workspace, taskId, references: update(references) };
    });
  }, [snapshot?.activeTaskId, workspace]);

  const referenceInChat = useCallback((
    reference: MessageContextReference,
    sourceView?: InspectorView
  ) => {
    updateContextReferences((current) => addContextReference(current, reference));
    if (sourceView) {
      setView("chat");
      updateWorkbench((current) => ({
        ...current,
        inspectorOpen: true,
        inspectorView: sourceView
      }));
    }
    setNotice(t("已添加上下文"));
    window.setTimeout(() => setNotice(null), 1200);
  }, [t, updateContextReferences, updateWorkbench]);

  const askWithContext = useCallback((reference: MessageContextReference) => {
    referenceInChat(reference);
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>('textarea[data-composer-input="true"]')?.focus();
    });
  }, [referenceInChat]);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      const modifier = window.parallelCodex.platform === "darwin" ? event.metaKey : event.ctrlKey;
      if (!modifier || event.altKey || event.shiftKey || event.key !== "\\") return;
      if ((event.target as HTMLElement | null)?.closest(".native-terminal-pane")) return;
      if (!snapshot?.activeTaskId || view === "architecture") return;
      event.preventDefault();
      updateWorkbench((current) => ({
        ...current,
        inspectorOpen: !current.inspectorOpen,
        inspectorView: inspectorViewForPrimary(view, current.inspectorView)
      }));
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [snapshot?.activeTaskId, updateWorkbench, view]);

  const chooseWorkspace = useCallback(async () => {
    const path = await window.parallelCodex.chooseWorkspace(locale);
    if (path) await openProject(path);
  }, [locale, openProject]);

  const createWorkspace = useCallback(async () => {
    const path = await window.parallelCodex.createWorkspace(locale);
    if (path) await openProject(path);
  }, [locale, openProject]);

  const chooseTask = useCallback(async (taskId: string | null) => {
    if (!workspace) return;
    setError(null);
    setSelectedWorkerId(taskId ? selectedWorkerByTaskRef.current[taskId] ?? null : null);
    try {
      await activateTask(workspace, taskId);
      setSnapshot(await loadSnapshot(workspace));
      if (taskId) setRecentTaskId(taskId);
      setView("chat");
      if (!taskId) {
        updateWorkbench((current) => ({ ...current, inspectorOpen: false }));
      }
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [updateWorkbench, workspace]);

  const selectWorker = useCallback((workerId: string) => {
    const taskId = snapshot?.activeTaskId;
    setSelectedWorkerId(workerId);
    if (!taskId) return;
    setSelectedWorkerByTask((current) => {
      const nextSelections = current[taskId] === workerId
        ? current
        : { ...current, [taskId]: workerId };
      selectedWorkerByTaskRef.current = nextSelections;
      return nextSelections;
    });
  }, [snapshot?.activeTaskId]);

  const openControlTarget = useCallback(async (
    path: string,
    taskId?: string | null
  ) => {
    setControlCenterOpen(false);
    await openProject(path);
    if (taskId === undefined) return;
    try {
      await activateTask(path, taskId);
      setSnapshot(await loadSnapshot(path));
      setView("chat");
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [openProject]);

  const refresh = useCallback(async () => {
    if (!workspace) return;
    setLoading(true);
    try {
      const next = await loadSnapshot(workspace);
      setSnapshot(next);
      if (next.activeTaskId) {
        setTask(await loadTask(workspace, next.activeTaskId));
      } else {
        setTask(null);
      }
      void checkSetup(workspace);
      setNotice(t("已更新"));
      setTimeout(() => setNotice(null), 1200);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [checkSetup, t, workspace]);

  const useCodexOnly = useCallback(async () => {
    if (!workspace || !snapshot) return;
    if (newestActiveRun(snapshot.runs)) {
      throw new Error(t("请先等待当前任务结束或停止任务，再切换运行方式。"));
    }
    const roles = codexOnlyRoleSelection(snapshot.roles.providers);
    if (!roles) {
      throw new Error(t("Codex 尚未安装，完成安装并登录后再试。"));
    }
    for (const scope of codexOnlyConfigurationScopes(snapshot.activeTaskId)) {
      await updateRoleConfiguration({
        workspace,
        scope,
        taskId: scope === "future" ? null : snapshot.activeTaskId,
        roles
      });
    }
    setSnapshot(await loadSnapshot(workspace));
    await checkSetup(workspace);
  }, [checkSetup, snapshot, t, workspace]);

  const activeTask = snapshot?.tasks.find((item) => item.id === snapshot.activeTaskId) ?? null;
  const recentTask = snapshot?.tasks.find((item) => item.id === recentTaskId && !item.archived_at) ?? null;
  const activeRun = newestActiveRun(snapshot?.runs ?? []);
  const architectureCompletionSignal = architectureRunCompletionSignal(snapshot?.runs ?? []);
  const selectedWorker = task?.details.workers.find((worker) => worker.id === selectedWorkerId) ?? null;
  const storedWorkbench = workbenchRecord.workspace === workspace
    ? workbenchRecord.layout
    : defaultWorkbenchLayout;
  const workbench = activeTask
    ? storedWorkbench
    : { ...storedWorkbench, inspectorOpen: false };
  const contextReferences = contextDraftRecord.workspace === workspace
    && contextDraftRecord.taskId === (snapshot?.activeTaskId ?? null)
    ? contextDraftRecord.references
    : [];
  const architectureAttention = architectureAttentionRecord.workspace === workspace
    ? architectureAttentionRecord.attention
    : null;

  const updateArchitectureAttention = useCallback((
    next: ArchitectureReviewAttention | null
  ) => {
    if (!workspace) return;
    setArchitectureAttentionRecord((current) => (
      current.workspace === workspace
      && sameArchitectureAttention(current.attention, next)
        ? current
        : { workspace, attention: next }
    ));
  }, [workspace]);

  useEffect(() => {
    if (!workspace || !snapshot) return;
    const currentWorkspace = workspace;
    const currentSnapshot = snapshot;
    const previousRunCompletionSignal =
      architectureRunSignalRef.current?.workspace === currentWorkspace
        ? architectureRunSignalRef.current.signal
        : null;
    architectureRunSignalRef.current = {
      workspace: currentWorkspace,
      signal: architectureCompletionSignal
    };
    const request = architectureProbeRequestRef.current + 1;
    architectureProbeRequestRef.current = request;
    const provenance = architectureRevisionProvenance(currentSnapshot.runs, task);
    const hasActiveRun = Boolean(newestActiveRun(currentSnapshot.runs));
    let active = true;
    let recoveryTimer: number | null = null;

    void (async () => {
      let [nextSnapshot, nextUpdate] = await Promise.all([
        window.parallelCodex.loadSystemArchitecture(
          currentWorkspace,
          false,
          provenance ?? undefined
        ),
        window.parallelCodex.loadSystemArchitectureUpdate(currentWorkspace)
      ]);
      if (!active || architectureProbeRequestRef.current !== request) return;

      const candidateRun = architectureCandidateSubmissionRun(
        nextUpdate.candidate,
        currentSnapshot.runs
      );
      let finalizedCandidate = false;
      if (shouldFinalizeArchitectureCandidate({
        candidate: nextUpdate.candidate,
        runs: currentSnapshot.runs,
        previousRunCompletionSignal,
        runCompletionSignal: architectureCompletionSignal,
        hasActiveRun
      })) {
        const candidateProvenance = candidateRun
          ? architectureRevisionProvenance(
              currentSnapshot.runs,
              task,
              candidateRun.run_id
            )
          : nextUpdate.candidate?.submissionRoundId
            ? null
            : provenance;
        nextUpdate = await window.parallelCodex.finalizeSystemArchitectureUpdate(
          currentWorkspace,
          candidateProvenance ?? undefined
        );
        nextSnapshot = await window.parallelCodex.loadSystemArchitecture(
          currentWorkspace,
          false
        );
        finalizedCandidate = true;
      } else {
        const recoveryDelay = architectureCandidateRecoveryDelay(
          nextUpdate.candidate,
          currentSnapshot.runs,
          hasActiveRun
        );
        if (recoveryDelay !== null) {
          recoveryTimer = window.setTimeout(() => {
            setArchitectureProbeRevision((current) => current + 1);
          }, Math.max(25, recoveryDelay));
        }
      }
      if (!active || architectureProbeRequestRef.current !== request) return;

      const nextAttention = architectureReviewAttention(nextSnapshot, nextUpdate);
      updateArchitectureAttention(nextAttention);
      if (
        (
          finalizedCandidate
          || (
            previousRunCompletionSignal !== null
            && previousRunCompletionSignal !== architectureCompletionSignal
          )
        )
        && nextAttention
        && nextAttention.kind !== "candidate-generating"
      ) {
        const message = t("任务结束，工程架构需要审阅。");
        setNotice(message);
        window.setTimeout(() => {
          setNotice((current) => current === message ? null : current);
        }, 2400);
      }
    })().catch(() => undefined);

    return () => {
      active = false;
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer);
    };
  }, [
    architectureCompletionSignal,
    architectureProbeRevision,
    t,
    updateArchitectureAttention,
    workspace
  ]);

  if (loading && !snapshot && workspaces.length === 0) {
    return <Splash label={t("正在启动本地工作区")} />;
  }

  if (!workspace || !snapshot) {
    return (
      <WorkspaceStart
        workspaces={workspaces}
        error={error}
        onOpen={openProject}
        onChoose={chooseWorkspace}
        onCreate={createWorkspace}
      />
    );
  }

  return (
    <div className="app-shell">
      <Header
        snapshot={snapshot}
        workspaces={workspaces}
        task={activeTask}
        navOpen={navOpen}
        loading={loading}
        onToggleNav={() => setNavOpen((value) => !value)}
        onWorkspace={(path) => void openProject(path)}
        onChooseWorkspace={() => void chooseWorkspace()}
        onCreateWorkspace={() => void createWorkspace()}
        onRefresh={() => void refresh()}
        onControlCenter={() => setControlCenterOpen(true)}
        onManageSessions={() => setSessionDialogOpen(true)}
        onConfigureRoles={() => setRoleDialogOpen(true)}
      />
      <div className={`workspace-layout ${navOpen ? "nav-visible" : "nav-hidden"}`}>
        {navOpen ? (
           <TaskNavigator
             key={snapshot.workspace.path}
             tasks={snapshot.tasks}
            activeTaskId={snapshot.activeTaskId}
            onSelect={(taskId) => void chooseTask(taskId)}
            onNew={() => void chooseTask(null)}
          />
        ) : null}
        <main className="main-workspace">
          <ViewTabs
            view={view}
            onChange={changePrimaryView}
            task={task}
            selectedWorker={selectedWorker}
            architectureAttention={architectureAttention}
            recentTask={recentTask}
            onResumeTask={(taskId) => void chooseTask(taskId)}
            inspectorOpen={workbench.inspectorOpen}
            onToggleInspector={() => updateWorkbench((current) => ({
              ...current,
              inspectorOpen: !current.inspectorOpen,
              inspectorView: inspectorViewForPrimary(view, current.inspectorView)
            }))}
          />
          <Workbench
            layout={workbench}
            onRatio={(primaryRatio) => updateWorkbench((current) => ({ ...current, primaryRatio }))}
            primary={(
              <TaskViewContent
                view={view}
                workspace={workspace}
                activeTask={activeTask}
                snapshot={snapshot}
                task={task}
                activeRun={activeRun}
                setupStatus={setupStatus}
                setupLoading={setupLoading}
                selectedWorker={selectedWorker}
                onSelectWorker={selectWorker}
                onError={setError}
                onCheckSetup={() => void checkSetup(workspace)}
                onConfigureRoles={() => setRoleDialogOpen(true)}
                onUseCodexOnly={useCodexOnly}
                onStarterRequest={(text) => setStarterRequest({
                  workspace,
                  taskId: snapshot.activeTaskId,
                  text
                })}
                onNotice={(message) => {
                  setNotice(message);
                  window.setTimeout(() => setNotice(null), 1200);
                }}
                onRefresh={() => void refresh()}
                onReference={referenceInChat}
                onAskReference={askWithContext}
                onOpenView={changePrimaryView}
                onArchitectureAttentionChange={updateArchitectureAttention}
              />
            )}
            inspector={(
              <InspectorPane
                view={workbench.inspectorView}
                primaryView={view}
                onChange={(inspectorView) => updateWorkbench((current) => ({ ...current, inspectorView }))}
                onClose={() => updateWorkbench((current) => ({ ...current, inspectorOpen: false }))}
              >
                <TaskViewContent
                  view={workbench.inspectorView}
                  workspace={workspace}
                  activeTask={activeTask}
                  snapshot={snapshot}
                  task={task}
                  activeRun={activeRun}
                  setupStatus={setupStatus}
                  setupLoading={setupLoading}
                  selectedWorker={selectedWorker}
                  onSelectWorker={selectWorker}
                  onError={setError}
                  onCheckSetup={() => void checkSetup(workspace)}
                  onConfigureRoles={() => setRoleDialogOpen(true)}
                  onUseCodexOnly={useCodexOnly}
                  onStarterRequest={(text) => setStarterRequest({
                    workspace,
                    taskId: snapshot.activeTaskId,
                    text
                  })}
                  onNotice={(message) => {
                    setNotice(message);
                    window.setTimeout(() => setNotice(null), 1200);
                  }}
                  onRefresh={() => void refresh()}
                  onReference={referenceInChat}
                  onAskReference={askWithContext}
                  onOpenView={changePrimaryView}
                  onArchitectureAttentionChange={updateArchitectureAttention}
                />
              </InspectorPane>
            )}
          />
          <TaskComposer
            workspace={workspace}
            task={activeTask}
            taskSnapshot={task}
            messages={messagesForView(snapshot, task)}
            activeRun={activeRun}
            compact={view !== "chat"}
            onSubmitted={() => setNotice(t("请求已排队"))}
            onError={setError}
            onOpenView={changePrimaryView}
            onSelectWorker={selectWorker}
            onRefresh={() => void refresh()}
            starterRequest={starterRequest?.workspace === workspace
              && starterRequest.taskId === snapshot.activeTaskId
              ? starterRequest.text
              : null}
            onStarterRequestConsumed={() => setStarterRequest(null)}
            contextReferences={contextReferences}
            onContextReferences={(references) => updateContextReferences(() => references)}
          />
        </main>
      </div>
      <StatusBar
        activeTask={activeTask}
        activeRun={activeRun}
        setupAttention={Boolean(setupStatus && !setupStatus.ok)}
        notice={notice}
        error={error}
        onDismissError={() => setError(null)}
        onCancelRun={activeRun ? async () => {
          try {
            await cancelRun(workspace, activeRun.run_id);
          } catch (cause) {
            setError(errorMessage(cause));
          }
        } : undefined}
      />
      {controlCenterOpen ? (
        <ControlCenterDialog
          currentWorkspace={workspace}
          onClose={() => setControlCenterOpen(false)}
          onOpenTarget={openControlTarget}
          onChooseWorkspace={chooseWorkspace}
          onCreateWorkspace={createWorkspace}
          onError={setError}
          onNotice={(message) => {
            setNotice(message);
            window.setTimeout(() => setNotice(null), 1200);
          }}
        />
      ) : null}
      {roleDialogOpen ? (
        <RoleConfigurationDialog
          workspace={workspace}
          taskId={snapshot.activeTaskId}
          activeRun={activeRun}
          snapshot={snapshot}
          onClose={() => setRoleDialogOpen(false)}
          onSaved={async () => {
            setSnapshot(await loadSnapshot(workspace));
            void checkSetup(workspace);
            setNotice(t("角色配置已更新"));
          }}
          onError={setError}
        />
      ) : null}
      {sessionDialogOpen ? (
        <SessionManagerDialog
          workspace={workspace}
          tasks={snapshot.tasks}
          activeTaskId={snapshot.activeTaskId}
          onClose={() => setSessionDialogOpen(false)}
          onSelectTask={async (taskId) => chooseTask(taskId)}
          onChanged={async () => {
            const next = await loadSnapshot(workspace);
            setSnapshot(next);
            if (next.activeTaskId) {
              setTask(await loadTask(workspace, next.activeTaskId));
            } else {
              setTask(null);
              setView("chat");
            }
          }}
          onError={setError}
          onNotice={setNotice}
        />
      ) : null}
    </div>
  );
}

function Header({
  snapshot,
  workspaces,
  task,
  navOpen,
  loading,
  onToggleNav,
  onWorkspace,
  onChooseWorkspace,
  onCreateWorkspace,
  onRefresh,
  onControlCenter,
  onManageSessions,
  onConfigureRoles
}: {
  snapshot: WorkspaceSnapshot;
  workspaces: WorkspaceSummary[];
  task: TaskSummary | null;
  navOpen: boolean;
  loading: boolean;
  onToggleNav: () => void;
  onWorkspace: (path: string) => void;
  onChooseWorkspace: () => void;
  onCreateWorkspace: () => void;
  onRefresh: () => void;
  onControlCenter: () => void;
  onManageSessions: () => void;
  onConfigureRoles: () => void;
}) {
  const { locale, t, toggleLocale } = useI18n();
  const displayedTitle = taskHeaderTitle(task?.title, 44, t);
  return (
    <header className="app-header">
      <div className="header-leading">
        <IconButton
          label={navOpen ? t("隐藏任务导航") : t("显示任务导航")}
          icon={navOpen ? PanelLeftClose : PanelLeftOpen}
          onClick={onToggleNav}
        />
        <div className="brand-lockup">
          <Columns3 size={17} aria-hidden="true" />
          <strong>Parallel Codex</strong>
        </div>
        <div className="workspace-select-wrap">
          <select
            aria-label={t("工作区")}
            value={snapshot.workspace.path}
            onChange={(event) => onWorkspace(event.target.value)}
          >
            {uniqueWorkspaces(snapshot.workspace, workspaces).map((item) => (
              <option value={item.path} key={item.path}>{item.name}</option>
            ))}
          </select>
          <span className="workspace-path" title={snapshot.workspace.path}>{snapshot.workspace.path}</span>
        </div>
        <IconButton label={t("新建工程")} icon={FolderPlus} onClick={onCreateWorkspace} />
        <IconButton label={t("打开工作区")} icon={FolderOpen} onClick={onChooseWorkspace} />
      </div>
      <div className="header-focus" title={task?.title ?? t("主对话")}>
        <strong>{displayedTitle}</strong>
        <span className={task ? "task-kind" : "muted"}>
          {task
            ? taskStateLabel(task.status, t)
            : t("工作区对话")}
        </span>
      </div>
      <div className="header-trailing">
        <IconButton
          label={locale === "zh-CN" ? t("切换到 English") : t("切换到中文")}
          icon={Languages}
          onClick={toggleLocale}
        />
        <IconButton label={t("控制中心")} icon={LayoutDashboard} onClick={onControlCenter} />
        <IconButton label={t("管理会话")} icon={History} onClick={onManageSessions} />
        <IconButton label={t("配置角色")} icon={Settings2} onClick={onConfigureRoles} />
        <IconButton label={t("刷新")} icon={RefreshCw} onClick={onRefresh} spinning={loading} />
      </div>
    </header>
  );
}

const configurableRoles: ConfigurableRole[] = ["main", "judge", "actor", "critic"];

function localizedViews(t: Translator): Array<{
  id: View;
  label: string;
  icon: typeof MessageSquareText;
}> {
  return [
    { id: "chat", label: t("对话"), icon: MessageSquareText },
    { id: "plan", label: t("进度"), icon: ListTree },
    { id: "diff", label: t("变更"), icon: GitCompareArrows },
    { id: "architecture", label: t("架构"), icon: Network },
    { id: "workers", label: t("执行"), icon: UsersRound },
    { id: "activity", label: t("记录"), icon: Activity }
  ];
}

function architectureAttentionTitle(
  attention: ArchitectureReviewAttention,
  t: Translator
): string {
  switch (attention.kind) {
    case "drift":
      return attention.count === 1
        ? t("1 个工程文件变化待审阅")
        : t("{count} 个工程文件变化待审阅", { count: attention.count });
    case "candidate-generating":
      return t("架构更新正在整理");
    case "candidate-ready":
      return t("架构更新待确认");
    case "candidate-invalid":
      return t("架构更新需要处理");
  }
}

function sameArchitectureAttention(
  left: ArchitectureReviewAttention | null,
  right: ArchitectureReviewAttention | null
): boolean {
  return left === right
    || Boolean(
      left
      && right
      && left.kind === right.kind
      && left.count === right.count
    );
}

function RoleConfigurationDialog({
  workspace,
  taskId,
  activeRun,
  snapshot,
  onClose,
  onSaved,
  onError
}: {
  workspace: string;
  taskId: string | null;
  activeRun: RunView | null;
  snapshot: WorkspaceSnapshot;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const [scope, setScope] = useState<RoleConfigurationScope>(taskId ? "task" : "future");
  const [roles, setRoles] = useState<RoleExecutionSelection>(() => rolesForScope(snapshot, taskId ? "task" : "future"));
  const [busy, setBusy] = useState<"save" | "reset" | null>(null);
  const blockReason = roleConfigurationBlockReason({ scope, taskId, activeRun }, t);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const changeScope = (next: RoleConfigurationScope) => {
    setScope(next);
    setRoles(rolesForScope(snapshot, next));
  };
  const updateTarget = (role: ConfigurableRole, engine: string, model?: string) => {
    const provider = snapshot.roles.providers.find((candidate) => candidate.id === engine);
    setRoles((current) => ({
      ...current,
      [role]: {
        engine,
        model: model ?? provider?.model ?? ""
      }
    }));
  };
  const save = async () => {
    setBusy("save");
    try {
      await updateRoleConfiguration({ workspace, scope, taskId, roles });
      await onSaved();
      onClose();
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };
  const reset = async () => {
    setBusy("reset");
    try {
      await clearRoleConfiguration({ workspace, scope, taskId });
      await onSaved();
      onClose();
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="role-dialog" role="dialog" aria-modal="true" aria-labelledby="role-dialog-title">
        <header className="dialog-header">
          <div>
            <span className="section-kicker">{t("执行目标")}</span>
            <h2 id="role-dialog-title">{t("配置角色")}</h2>
          </div>
          <IconButton label={t("关闭")} icon={X} onClick={onClose} />
        </header>
        <div className="scope-control" aria-label={t("配置范围")}>
          <button className={scope === "next" ? "active" : ""} onClick={() => changeScope("next")}>{t("下次请求")}</button>
          <button
            className={scope === "task" ? "active" : ""}
            disabled={!taskId}
            onClick={() => changeScope("task")}
          >{t("当前任务")}</button>
          <button className={scope === "future" ? "active" : ""} onClick={() => changeScope("future")}>{t("后续任务")}</button>
        </div>
        <div className="role-editor">
          {configurableRoles.map((role) => {
            const target = roles[role];
            const provider = snapshot.roles.providers.find((candidate) => candidate.id === target.engine);
            const providers = snapshot.roles.providers.filter((candidate) => (
              candidate.assignable || candidate.id === target.engine
            ));
            return (
              <div className="role-editor-row" key={role}>
                <div className="role-editor-name">
                  <span>{roleBadgeLabel(role, t)}</span>
                  <div><strong>{localizedToken(t, role)}</strong><small>{roleDescription(role, t)}</small></div>
                </div>
                <label>
                  <span>{t("提供方")}</span>
                  <select value={target.engine} onChange={(event) => updateTarget(role, event.target.value)}>
                    {providers.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>{candidate.id}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{t("模型")}</span>
                  <input
                    value={target.model}
                    placeholder={provider?.model || t("默认模型")}
                    onChange={(event) => updateTarget(role, target.engine, event.target.value)}
                  />
                </label>
                <span className="provider-kind">
                  {provider?.modelProvider
                    ? provider.modelProvider === "custom" ? t("自定义") : provider.modelProvider
                    : t("自定义")}
                </span>
              </div>
            );
          })}
        </div>
        <footer className="dialog-actions">
          <span className={`role-dialog-note ${blockReason ? "blocked" : ""}`}>
            {blockReason ? <AlertCircle size={14} aria-hidden="true" /> : null}
            {blockReason ?? scopeDescription(scope, t)}
          </span>
          <button className="command-button" disabled={Boolean(busy || blockReason)} onClick={() => void reset()}>
            {busy === "reset" ? <LoaderCircle size={15} className="spin" /> : <RotateCcw size={15} />} {t("重置")}
          </button>
          <button className="command-button primary" disabled={Boolean(busy || blockReason)} onClick={() => void save()}>
            {busy === "save" ? <LoaderCircle size={15} className="spin" /> : <Settings2 size={15} />} {t("应用")}
          </button>
        </footer>
      </section>
    </div>
  );
}

function TaskNavigator({
  tasks,
  activeTaskId,
  onSelect,
  onNew
}: {
  tasks: TaskSummary[];
  activeTaskId: string | null;
  onSelect: (taskId: string) => void;
  onNew: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const allVisible = filterTasksForNavigator(tasks, "", t);
  const visible = filterTasksForNavigator(tasks, query, t);
  return (
    <aside className="task-navigator">
      <div className="navigator-heading">
        <span>{t("工作区")}</span>
        <IconButton label={t("新建请求")} icon={Plus} onClick={onNew} compact />
      </div>
      <button
        className={`task-row main-row ${activeTaskId === null ? "selected" : ""}`}
        onClick={onNew}
      >
        <MessageSquareText size={15} aria-hidden="true" />
        <span className="task-row-copy">
          <strong>{t("新建请求")}</strong>
          <small>{t("描述你的需求")}</small>
        </span>
      </button>
      <div className="task-search">
        <Search size={14} aria-hidden="true" />
        <input
          type="search"
          value={query}
          placeholder={t("搜索任务")}
          aria-label={t("搜索任务")}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setQuery("");
          }}
        />
        {query ? (
          <IconButton label={t("清除搜索")} icon={X} compact onClick={() => setQuery("")} />
        ) : null}
      </div>
      <div className="task-list" role="list">
        <div className="navigator-section-label">
          <span>{t("任务")}</span>
          <small title={query ? t("显示 {visible}/{total} 个任务", { visible: visible.length, total: allVisible.length }) : undefined}>
            {query ? `${visible.length}/${allVisible.length}` : allVisible.length}
          </small>
        </div>
        {visible.map((task) => {
          const meta = taskNavigatorMeta(task, new Date(), t);
          const state = taskStateLabel(task.status, t);
          return (
            <button
              key={task.id}
              role="listitem"
              className={`task-row ${task.id === activeTaskId ? "selected" : ""}`}
              onClick={() => onSelect(task.id)}
            >
              <StatusDot state={task.status} />
              <span className="task-row-copy">
                <strong title={task.title}>{task.title}</strong>
                <small className="task-row-meta">
                  <span className={`task-row-state ${stateTone(task.status)}`}>{state}</span>
                  <time dateTime={task.created_at}>{meta.time}</time>
                </small>
              </span>
            </button>
          );
        })}
        {visible.length === 0 ? (
          <div className="empty-list">{query ? t("没有匹配的任务") : t("暂无任务历史")}</div>
        ) : null}
      </div>
    </aside>
  );
}

function ViewTabs({
  view,
  onChange,
  task,
  selectedWorker,
  architectureAttention,
  recentTask,
  onResumeTask,
  inspectorOpen,
  onToggleInspector
}: {
  view: View;
  onChange: (view: View) => void;
  task: TaskSnapshot | null;
  selectedWorker: WorkerDetail | null;
  architectureAttention: ArchitectureReviewAttention | null;
  recentTask: TaskSummary | null;
  onResumeTask: (taskId: string) => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
}) {
  const { t } = useI18n();
  const views = localizedViews(t);
  const InspectorIcon = inspectorOpen ? PanelRightClose : PanelRightOpen;
  const selectedTurnId = task?.details.turns.at(-1)?.turnId
    ?? task?.details.workers.at(-1)?.turnId
    ?? selectedWorker?.turnId
    ?? null;
  const selectedTurnSummary = task
    ? workerTurnExecutionSummary(task.details.workers, selectedTurnId)
    : { logicalWorkers: 0, activeWorkers: 0, executionRuns: 0 };
  return (
    <nav className="view-tabs" aria-label={t("任务视图")}>
      {views.map((item) => {
        const Icon = item.icon;
        const disabled = item.id !== "chat" && item.id !== "architecture" && !task;
        const count = item.id === "workers"
          ? selectedTurnSummary.activeWorkers || undefined
          : item.id === "activity"
            ? task?.collaboration.events.length
            : item.id === "architecture" && architectureAttention
              ? architectureAttention.count > 99 ? "99+" : architectureAttention.count
              : undefined;
        const title = disabled
          ? t("选择任务后才能打开此视图")
          : item.id === "architecture" && architectureAttention
            ? `${item.label} · ${architectureAttentionTitle(architectureAttention, t)}`
          : item.id === "workers" && task
            ? t("{label} · {turn}有 {workers} 个 Worker · {runs} 次执行 · 共 {total} 次", {
                label: item.label,
                turn: selectedTurnId ? workerTurnLabel(selectedTurnId, t) : t("当前轮次"),
                workers: selectedTurnSummary.logicalWorkers,
                runs: selectedTurnSummary.executionRuns,
                total: task.details.workers.length
              })
            : item.label;
        return (
          <button
            key={item.id}
            className={[
              item.id === view ? "active" : "",
              item.id === "architecture" && architectureAttention ? "needs-attention" : ""
            ].filter(Boolean).join(" ")}
            disabled={disabled}
            title={title}
            onClick={() => onChange(item.id)}
          >
            <Icon size={15} aria-hidden="true" />
            <span>{item.label}</span>
            {count ? (
              <small className={
                item.id === "architecture" && architectureAttention
                  ? "view-tab-attention"
                  : undefined
              }>
                {count}
              </small>
            ) : null}
          </button>
        );
      })}
      <span className="view-tabs-spacer" />
      {!task && recentTask ? (
        <button
          className="resume-task-button"
          title={t("返回 {title}", { title: recentTask.title })}
          onClick={() => onResumeTask(recentTask.id)}
        >
          <History size={14} aria-hidden="true" />
          <span>{t("继续 {title}", { title: compact(recentTask.title, 34) })}</span>
        </button>
      ) : null}
      <button
        className={`view-tab-action ${inspectorOpen ? "selected" : ""}`}
        title={t("{action}检查器（{shortcut}）", {
          action: inspectorOpen ? t("关闭") : t("打开"),
          shortcut: `${window.parallelCodex.platform === "darwin" ? "Cmd" : "Ctrl"}+\\`
        })}
        aria-label={inspectorOpen ? t("关闭检查器") : t("打开检查器")}
        aria-pressed={inspectorOpen}
        disabled={!task || view === "architecture"}
        onClick={onToggleInspector}
      >
        <InspectorIcon size={16} aria-hidden="true" />
      </button>
    </nav>
  );
}

function Workbench({
  layout,
  primary,
  inspector,
  onRatio
}: {
  layout: WorkbenchLayoutState;
  primary: ReactNode;
  inspector: ReactNode;
  onRatio: (ratio: number) => void;
}) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  const stopResize = (target: HTMLDivElement, pointerId: number) => {
    if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
    document.body.classList.remove("workbench-resizing");
  };
  return (
    <div
      ref={rootRef}
      className={`workbench ${layout.inspectorOpen ? "split" : "single"}`}
      style={layout.inspectorOpen ? {
        gridTemplateColumns: workbenchGridTemplate(layout.primaryRatio)
      } : undefined}
    >
      <div className="workbench-pane workbench-primary">{primary}</div>
      {layout.inspectorOpen ? (
        <>
          <div
            className="workbench-divider"
            role="separator"
            aria-label={t("调整检查器宽度")}
            aria-orientation="vertical"
            aria-valuemin={42}
            aria-valuemax={72}
            aria-valuenow={Math.round(layout.primaryRatio * 100)}
            tabIndex={0}
            onDoubleClick={() => onRatio(defaultWorkbenchLayout.primaryRatio)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              onRatio(clampPrimaryRatio(
                layout.primaryRatio + (event.key === "ArrowLeft" ? -0.03 : 0.03)
              ));
            }}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              document.body.classList.add("workbench-resizing");
            }}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId) || !rootRef.current) return;
              const bounds = rootRef.current.getBoundingClientRect();
              onRatio(primaryRatioFromPointer(event.clientX, bounds.left, bounds.width));
            }}
            onPointerUp={(event) => stopResize(event.currentTarget, event.pointerId)}
            onPointerCancel={(event) => stopResize(event.currentTarget, event.pointerId)}
            onLostPointerCapture={() => document.body.classList.remove("workbench-resizing")}
          >
            <GripVertical size={13} aria-hidden="true" />
          </div>
          <aside className="workbench-pane workbench-inspector" aria-label={t("检查器")}>
            {inspector}
          </aside>
        </>
      ) : null}
    </div>
  );
}

function InspectorPane({
  view,
  primaryView,
  onChange,
  onClose,
  children
}: {
  view: InspectorView;
  primaryView: View;
  onChange: (view: InspectorView) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const views = localizedViews(t);
  const activeView = views.find((item) => item.id === view)!;
  const ActiveIcon = activeView.icon;
  return (
    <div className="inspector-shell">
      <header className="inspector-header">
        <span className="inspector-title">
          <ActiveIcon size={14} aria-hidden="true" />
          <strong>{activeView.label}</strong>
        </span>
        <nav className="inspector-tabs" aria-label={t("检查器视图")}>
          {inspectorViews.map((item) => {
            const definition = views.find((candidate) => candidate.id === item)!;
            const Icon = definition.icon;
            return (
              <button
                key={item}
                className={item === view ? "active" : ""}
                title={item === primaryView
                  ? t("{label}已在主面板打开", { label: definition.label })
                  : definition.label}
                aria-label={definition.label}
                aria-pressed={item === view}
                disabled={item === primaryView}
                onClick={() => onChange(item)}
              >
                <Icon size={14} aria-hidden="true" />
              </button>
            );
          })}
        </nav>
        <IconButton label={t("关闭检查器")} icon={X} onClick={onClose} compact />
      </header>
      <div className="inspector-content">{children}</div>
    </div>
  );
}

function TaskViewContent({
  view,
  workspace,
  activeTask,
  snapshot,
  task,
  activeRun,
  setupStatus,
  setupLoading,
  selectedWorker,
  onSelectWorker,
  onError,
  onCheckSetup,
  onConfigureRoles,
  onUseCodexOnly,
  onStarterRequest,
  onNotice,
  onRefresh,
  onReference,
  onAskReference,
  onOpenView,
  onArchitectureAttentionChange
}: {
  view: View;
  workspace: string;
  activeTask: TaskSummary | null;
  snapshot: WorkspaceSnapshot;
  task: TaskSnapshot | null;
  activeRun: RunView | null;
  setupStatus: DesktopSetupStatus | null;
  setupLoading: boolean;
  selectedWorker: WorkerDetail | null;
  onSelectWorker: (workerId: string) => void;
  onError: (message: string) => void;
  onCheckSetup: () => void;
  onConfigureRoles: () => void;
  onUseCodexOnly: () => Promise<void>;
  onStarterRequest: (text: string) => void;
  onNotice: (message: string) => void;
  onRefresh: () => void;
  onReference: (reference: MessageContextReference, sourceView?: InspectorView) => void;
  onAskReference: (reference: MessageContextReference) => void;
  onOpenView: (view: View) => void;
  onArchitectureAttentionChange: (
    attention: ArchitectureReviewAttention | null
  ) => void;
}) {
  const { locale, t } = useI18n();
  const retryCurrentTask = async () => {
    if (!task) return;
    try {
      await retryTask(workspace, task.details.task.id);
      onRefresh();
    } catch (cause) {
      onError(errorMessage(cause));
    }
  };
  if (view === "chat") {
    return (
      <ChatView
        task={activeTask}
        taskSnapshot={task}
        messages={messagesForView(snapshot, task)}
        runs={snapshot.runs}
        activeRun={activeRun}
        setupStatus={setupStatus}
        setupLoading={setupLoading}
        onCheckSetup={onCheckSetup}
        onConfigureRoles={onConfigureRoles}
        onUseCodexOnly={onUseCodexOnly}
        onStarterRequest={onStarterRequest}
        onNotice={onNotice}
        onError={onError}
      />
    );
  }
  if (view === "architecture") {
    return (
      <ArchitectureView
        workspace={workspace}
        task={task}
        runs={snapshot.runs}
        revisionProvenance={architectureRevisionProvenance(snapshot.runs, task)}
        onReference={onReference}
        onAsk={onAskReference}
        onOpenPlan={() => onOpenView("plan")}
        onOpenWorker={(workerId) => {
          onSelectWorker(workerId);
          onOpenView("workers");
        }}
        onDraftRequest={onStarterRequest}
        onAttentionChange={onArchitectureAttentionChange}
        onAnalyzeProject={async (mode, candidateId) => {
          await submitMessage(
            workspace,
            projectArchitectureDraftRequest(locale, mode),
            null,
            [],
            architectureCandidateIdempotencyKey(candidateId)
          );
          onRefresh();
        }}
        generationDisabled={Boolean(activeRun)}
        onError={onError}
      />
    );
  }
  if (view === "plan") {
    return (
      <TaskProgressView
        task={task}
        workspace={workspace}
        onError={onError}
        onRefresh={onRefresh}
        onRetryTask={retryCurrentTask}
      />
    );
  }
  if (view === "workers") {
    return (
      <WorkersView
        workspace={workspace}
        task={task}
        selectedWorker={selectedWorker}
        onSelect={onSelectWorker}
        onReference={(reference) => onReference(reference, "workers")}
      />
    );
  }
  if (view === "diff") {
    return task
      ? (
        <DiffViewer
          workspace={workspace}
          task={task}
          selectedWorker={selectedWorker}
          onReference={(reference) => onReference(reference, "diff")}
        />
      )
      : <EmptyState icon={GitCompareArrows} label={t("当前没有任务")} />;
  }
  return <ActivityView task={task} />;
}

function ChatView({
  task,
  taskSnapshot,
  messages,
  runs,
  activeRun,
  setupStatus,
  setupLoading,
  onCheckSetup,
  onConfigureRoles,
  onUseCodexOnly,
  onStarterRequest,
  onNotice,
  onError
}: {
  task: TaskSummary | null;
  taskSnapshot: TaskSnapshot | null;
  messages: ChatRecord[];
  runs: RunView[];
  activeRun: RunView | null;
  setupStatus: DesktopSetupStatus | null;
  setupLoading: boolean;
  onCheckSetup: () => void;
  onConfigureRoles: () => void;
  onUseCodexOnly: () => Promise<void>;
  onStarterRequest: (text: string) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { locale, t } = useI18n();
  const tailRef = useRef<HTMLDivElement>(null);
  const turns = buildChatTurns(messages, runs);
  const activeRunForView = activeRun && (task
    ? activeRun.task_id === task.id
    : activeRun.task_id === null)
    ? activeRun
    : null;
  useEffect(() => {
    void tailRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, activeRunForView?.status]);

  return (
    <section className="chat-view">
      <div className={`message-scroll ${turns.length === 0 ? "empty-chat-scroll" : ""}`}>
        {task ? (
          <TaskProgressSteps state={task.status} compact />
        ) : null}
        {setupLoading || (setupStatus && !setupStatus.ok) ? (
          <SetupNotice
            status={setupStatus}
            loading={setupLoading}
            onRetry={onCheckSetup}
            onConfigureRoles={onConfigureRoles}
            onUseCodexOnly={onUseCodexOnly}
            onNotice={onNotice}
            onError={onError}
          />
        ) : null}
        {turns.length === 0 ? (
          <div className="chat-empty">
            <Bot size={28} aria-hidden="true" />
            <strong>
              {task
                ? task.title
                : t("告诉我你想完成什么")}
            </strong>
            {!task ? (
              <div
                className="starter-prompts common"
                aria-label={t("起步请求")}
              >
                <StarterPrompt
                  icon={FileText}
                  label={t("帮我看懂这个工程")}
                  onClick={() => onStarterRequest(t("帮我看懂这个工程"))}
                />
                <StarterPrompt
                  icon={Search}
                  label={t("帮我修复一个问题")}
                  onClick={() => onStarterRequest(t("帮我修复一个问题"))}
                />
                <StarterPrompt
                  icon={Code2}
                  label={t("帮我实现一个功能")}
                  onClick={() => onStarterRequest(t("帮我实现一个功能"))}
                />
                <StarterPrompt
                  icon={Plus}
                  label={t("从零创建一个小项目")}
                  onClick={() => onStarterRequest(t("从零创建一个小项目"))}
                />
              </div>
            ) : null}
          </div>
        ) : turns.map((turn, index) => (
          <section className="chat-turn" key={turn.id}>
            <div className="chat-turn-heading">
              <span>
                {t("第 {turn} 次请求", { turn: index + 1 })}
              </span>
              <span className={`chat-turn-state ${chatTurnTone(turn.status)}`}>
                {chatTurnStatusLabel(turn.status, t)}
              </span>
              <time>{shortTime(turn.startedAt, locale)}</time>
            </div>
            {turn.request ? <ChatMessage message={turn.request} task={taskSnapshot} /> : null}
            {turn.responses.map((message, responseIndex) => (
              <ChatMessage message={message} task={taskSnapshot} key={`${message.time}:${responseIndex}`} />
            ))}
            {turn.run && ["queued", "running", "cancelling"].includes(turn.run.status) ? (
              <div className="run-in-progress turn-progress">
                <LoaderCircle size={16} className="spin" />
                <span>{runLabel(turn.run, t, task?.status)}</span>
              </div>
            ) : null}
          </section>
        ))}
        {activeRunForView && !activeRunForView.chat_round_id ? (
          <div className="run-in-progress">
            <LoaderCircle size={16} className="spin" />
            <span>{runLabel(activeRunForView, t, task?.status)}</span>
          </div>
        ) : null}
        <div ref={tailRef} />
      </div>
    </section>
  );
}

function StarterPrompt({
  icon: Icon,
  label,
  onClick
}: {
  icon: typeof Activity;
  label: string;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick}>
      <Icon size={15} aria-hidden="true" />
      <span>{label}</span>
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  );
}

function TaskProgressSteps({
  state,
  compact = false
}: {
  state: string;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const current = taskStageIndex(state);
  const completed = ["done", "approved", "completed"].includes(state);
  const steps = [
    t("理解需求"),
    t("编写代码"),
    t("检查结果"),
    t("完成")
  ];
  return (
    <div
      className={`task-progress-steps ${compact ? "compact" : ""}`}
      role="progressbar"
      aria-label={t("任务进度")}
      aria-valuemin={1}
      aria-valuemax={steps.length}
      aria-valuenow={current + 1}
    >
      {steps.map((label, index) => {
        const stepState = index < current || (completed && index === current)
          ? "complete"
          : index === current ? "current" : "pending";
        return (
          <span className={`task-progress-step ${stepState}`} key={label}>
            <i>
              {stepState === "complete"
                ? <Check size={12} aria-hidden="true" />
                : index + 1}
            </i>
            <b>{label}</b>
          </span>
        );
      })}
    </div>
  );
}

function TaskProgressView({
  task,
  workspace,
  onError,
  onRefresh,
  onRetryTask
}: {
  task: TaskSnapshot | null;
  workspace: string;
  onError: (message: string) => void;
  onRefresh: () => void;
  onRetryTask: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  if (!task) {
    return <EmptyState icon={ListTree} label={t("当前没有任务")} />;
  }
  const status = task.details.task.status;
  const features = task.collaboration.features;
  const featureNames = new Map(features.map((feature) => [feature.id, feature.title]));
  const control = async (feature: CollaborationFeature, action: "pause" | "cancel" | "resume") => {
    setBusy(`${feature.id}:${action}`);
    try {
      await featureCommand(workspace, task.details.task.id, feature.id, action);
      onRefresh();
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="task-progress-view">
      <header>
        <span>
          <small>{t("任务进度")}</small>
          <h2>{task.details.task.title}</h2>
        </span>
        <div className="task-progress-actions">
          <strong className={stateTone(status)}>{taskStateLabel(status, t)}</strong>
          {task.canRetry ? (
            <button
              className="command-button"
              disabled={Boolean(busy)}
              onClick={async () => {
                setBusy("task:retry");
                try {
                  await onRetryTask();
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === "task:retry"
                ? <LoaderCircle size={15} className="spin" />
                : <RotateCcw size={15} />} {t("重试任务")}
            </button>
          ) : null}
        </div>
      </header>
      <TaskProgressSteps state={status} />
      <section className="task-work-items">
        <h3>{t("工作内容")}</h3>
        {features.map((feature, index) => {
          const presentation = presentFeatureState(status, feature.state, t);
          const friendlyState = presentation.terminalCheckpoint
            ? t("需要处理")
            : taskFeatureState(feature.state, t);
          return (
            <div className="task-work-row" key={feature.id}>
              <span>{index + 1}</span>
              <div>
                <strong>{feature.title}</strong>
                {feature.description ? <p>{feature.description}</p> : null}
                <details className="work-item-details">
                  <summary>
                    <ChevronRight size={12} aria-hidden="true" />
                    <span>{t("执行详情")}</span>
                  </summary>
                  <div>
                    <span><b>{t("实现者")}</b>{feature.actorEngine ?? t("默认")}</span>
                    <span><b>{t("审查者")}</b>{feature.criticEngine ?? t("默认")}</span>
                    <span>{t("{count} 条发现", { count: feature.findings })}</span>
                    {feature.dependsOn.length ? (
                      <span title={feature.dependsOn.join(", ")}>
                        {t("前置：{dependencies}", {
                          dependencies: feature.dependsOn.map((id) => featureNames.get(id) ?? id).join(", ")
                        })}
                      </span>
                    ) : null}
                    {presentation.recordedLabel ? (
                      <span>{t("记录状态：{state}", { state: presentation.recordedLabel })}</span>
                    ) : null}
                  </div>
                </details>
              </div>
              <div className="task-work-outcome">
                <small className={presentation.toneOverride ?? stateTone(feature.state)}>
                  {friendlyState}
                </small>
                <span className="task-work-controls">
                  {presentation.controlsAllowed && feature.state === "paused" ? (
                    <IconButton
                      label={t("继续功能")}
                      icon={Play}
                      compact
                      disabled={Boolean(busy)}
                      onClick={() => void control(feature, "resume")}
                    />
                  ) : presentation.controlsAllowed && isFeatureActive(feature.state) ? (
                    <IconButton
                      label={t("暂停功能")}
                      icon={Pause}
                      compact
                      disabled={Boolean(busy)}
                      onClick={() => void control(feature, "pause")}
                    />
                  ) : null}
                  {presentation.controlsAllowed && isFeatureActive(feature.state) ? (
                    <IconButton
                      label={t("取消功能")}
                      icon={CircleStop}
                      compact
                      danger
                      disabled={Boolean(busy)}
                      onClick={() => void control(feature, "cancel")}
                    />
                  ) : null}
                </span>
              </div>
            </div>
          );
        })}
        {features.length === 0 ? (
          <div className="task-work-empty">{t("还没有拆分具体工作")}</div>
        ) : null}
      </section>
    </section>
  );
}

function SetupNotice({
  status,
  loading,
  onRetry,
  onConfigureRoles,
  onUseCodexOnly,
  onNotice,
  onError
}: {
  status: DesktopSetupStatus | null;
  loading: boolean;
  onRetry: () => void;
  onConfigureRoles: () => void;
  onUseCodexOnly: () => Promise<void>;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const guidance = buildDesktopSetupGuidance(status);
  const [switchingToCodex, setSwitchingToCodex] = useState(false);
  const [codexAuth, setCodexAuth] = useState<CodexAuthSnapshot | null>(null);
  const [codexAuthBusy, setCodexAuthBusy] = useState(false);
  useEffect(() => {
    if (codexAuth?.state !== "waiting" && codexAuth?.state !== "starting") {
      return;
    }
    let disposed = false;
    const poll = async () => {
      try {
        const next = await window.parallelCodex.codexAuthStatus();
        if (disposed) return;
        setCodexAuth(next);
        if (next.state === "signed-in") {
          onNotice(t("Codex 登录成功"));
          onRetry();
        } else if (next.state === "failed" || next.state === "unavailable") {
          onError(next.message ?? t("Codex 登录失败，请重试。"));
        }
      } catch (cause) {
        if (!disposed) {
          onError(errorMessage(cause));
        }
      }
    };
    const timer = window.setInterval(() => void poll(), 1200);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [codexAuth?.state, onError, onNotice, onRetry, t]);
  const copyInstallCommand = async (command: string) => {
    try {
      await window.parallelCodex.writeClipboard(command);
      onNotice(t("安装命令已复制"));
    } catch (cause) {
      onError(errorMessage(cause));
    }
  };
  const switchToCodex = async () => {
    setSwitchingToCodex(true);
    try {
      await onUseCodexOnly();
      onNotice(t("已切换为仅使用 Codex"));
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setSwitchingToCodex(false);
    }
  };
  const startCodexAuth = async () => {
    setCodexAuthBusy(true);
    try {
      const next = await window.parallelCodex.startCodexAuth();
      setCodexAuth(next);
      if (next.state === "signed-in") {
        onNotice(t("Codex 已经登录"));
        onRetry();
      } else if (next.state === "failed" || next.state === "unavailable") {
        onError(next.message ?? t("Codex 登录失败，请重试。"));
      }
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setCodexAuthBusy(false);
    }
  };
  const copyCodexCode = async () => {
    if (!codexAuth?.userCode) return;
    try {
      await window.parallelCodex.writeClipboard(codexAuth.userCode);
      onNotice(t("登录码已复制"));
    } catch (cause) {
      onError(errorMessage(cause));
    }
  };
  const cancelCodexAuth = async () => {
    try {
      setCodexAuth(await window.parallelCodex.cancelCodexAuth());
    } catch (cause) {
      onError(errorMessage(cause));
    }
  };

  return (
    <section className={`setup-notice ${loading ? "checking" : ""}`} aria-live="polite">
      <div className="setup-notice-head">
        {loading
          ? <LoaderCircle size={18} className="spin" aria-hidden="true" />
          : <AlertCircle size={18} aria-hidden="true" />}
        <span>
          <strong>{loading ? t("正在检查 Agent 环境") : t("Agent 尚未准备好")}</strong>
          <small>
            {loading
              ? t("确认本机命令、工作区权限和网络配置。")
              : t("完成以下设置后，受影响的 Agent 任务即可运行。")}
          </small>
        </span>
        <IconButton
          label={t("重新检查")}
          icon={RefreshCw}
          compact
          spinning={loading}
          disabled={loading}
          onClick={onRetry}
        />
      </div>
      {!loading && guidance.issues.length > 0 ? (
        <div className="setup-issues">
          {guidance.issues.map((issue) => (
            <div className="setup-issue" key={issue.id} title={issue.detail}>
              <span>{setupIssueLabel(issue, t)}</span>
              {issue.kind === "authentication" ? (
                <button
                  type="button"
                  className="setup-copy setup-signin"
                  disabled={codexAuthBusy || codexAuth?.state === "waiting"}
                  onClick={() => void startCodexAuth()}
                >
                  {codexAuthBusy
                    ? <LoaderCircle size={13} className="spin" aria-hidden="true" />
                    : <LogIn size={13} aria-hidden="true" />}
                  {codexAuth?.state === "waiting" ? t("等待浏览器登录") : t("登录 Codex")}
                </button>
              ) : issue.installCommand ? (
                <button
                  type="button"
                  className="setup-copy"
                  title={issue.installCommand}
                  onClick={() => void copyInstallCommand(issue.installCommand!)}
                >
                  <Copy size={13} aria-hidden="true" /> {t("复制安装命令")}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {!loading && guidance.canSignInToCodex && codexAuth?.state === "waiting" ? (
        <div className="codex-auth-flow">
          <span className="codex-auth-copy">
            <strong>{t("在浏览器中完成 Codex 登录")}</strong>
            <small>{t("浏览器已打开。确认页面地址属于 OpenAI，然后输入下面的登录码。")}</small>
          </span>
          <button
            type="button"
            className="codex-auth-code"
            title={t("复制登录码")}
            onClick={() => void copyCodexCode()}
          >
            <code>{codexAuth.userCode}</code>
            <Copy size={13} aria-hidden="true" />
          </button>
          <span className="codex-auth-actions">
            <button
              type="button"
              className="command-button"
              onClick={() => void window.parallelCodex.openCodexAuthPage()}
            >
              <ExternalLink size={13} aria-hidden="true" />
              {t("重新打开登录页")}
            </button>
            <button type="button" className="command-button" onClick={() => void cancelCodexAuth()}>
              <X size={13} aria-hidden="true" />
              {t("取消")}
            </button>
          </span>
        </div>
      ) : null}
      {!loading && guidance.issues.some((issue) => issue.installCommand) ? (
        <div className="setup-terminal-hint">
          <SquareTerminal size={14} aria-hidden="true" />
          <span>{t("复制后打开系统的“终端”应用，粘贴并按回车。")}</span>
        </div>
      ) : null}
      {!loading && guidance.canConfigureRoles ? (
        <div className="setup-actions">
          {guidance.canUseCodexOnly ? (
            <span className="setup-action-copy">
              <strong>{t("不安装 Claude 也可以继续")}</strong>
              <small>{t("让所有步骤都由 Codex 完成，之后仍可随时修改。")}</small>
            </span>
          ) : null}
          <span className="setup-action-buttons">
            {guidance.canUseCodexOnly ? (
              <button
                type="button"
                className="command-button primary"
                disabled={switchingToCodex}
                onClick={() => void switchToCodex()}
              >
                {switchingToCodex
                  ? <LoaderCircle size={14} className="spin" aria-hidden="true" />
                  : <Check size={14} aria-hidden="true" />}
                {switchingToCodex ? t("正在切换...") : t("仅使用 Codex（推荐）")}
              </button>
            ) : null}
            <button type="button" className="command-button" onClick={onConfigureRoles}>
              <Settings2 size={14} aria-hidden="true" />
              {guidance.canUseCodexOnly ? t("高级设置") : t("配置角色")}
            </button>
          </span>
        </div>
      ) : null}
    </section>
  );
}

function TaskComposer({
  workspace,
  task,
  taskSnapshot,
  messages,
  activeRun,
  compact: compactMode,
  onSubmitted,
  onError,
  onOpenView,
  onSelectWorker,
  onRefresh,
  starterRequest,
  onStarterRequestConsumed,
  contextReferences,
  onContextReferences
}: {
  workspace: string;
  task: TaskSummary | null;
  taskSnapshot: TaskSnapshot | null;
  messages: ChatRecord[];
  activeRun: RunView | null;
  compact: boolean;
  onSubmitted: () => void;
  onError: (error: string) => void;
  onOpenView: (view: View) => void;
  onSelectWorker: (workerId: string) => void;
  onRefresh: () => void;
  starterRequest: string | null;
  onStarterRequestConsumed: () => void;
  contextReferences: MessageContextReference[];
  onContextReferences: (references: MessageContextReference[]) => void;
}) {
  const { t } = useI18n();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [focused, setFocused] = useState(false);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [historyDraft, setHistoryDraft] = useState("");
  const draftKey = `${workspace}\u0000${task?.id ?? "main"}`;
  const value = drafts[draftKey] ?? "";
  const userHistory = messages
    .filter((message) => message.from === "user")
    .map((message) => message.text);
  const activeRunForTask = activeRun && (task
    ? activeRun.task_id === task.id
    : activeRun.task_id === null)
    ? activeRun
    : null;
  const attentionWorker = latestAttentionWorker(taskSnapshot?.details.workers ?? []);
  const needsRecovery = Boolean(task && taskNeedsAttention(task.status));
  const density = composerDensity(
    compactMode,
    focused,
    value,
    contextReferences.length,
    needsRecovery
  );
  const composerPlaceholder = task
    ? t("继续说明你希望调整的内容")
    : t("描述你想实现或修改的内容");
  const setValue = (next: string) => {
    setDrafts((current) => current[draftKey] === next
      ? current
      : { ...current, [draftKey]: next });
  };

  useEffect(() => {
    setHistoryIndex(null);
    setHistoryDraft("");
  }, [draftKey]);

  useEffect(() => {
    if (!starterRequest) return;
    setDrafts((current) => ({
      ...current,
      [draftKey]: starterRequest
    }));
    setHistoryIndex(null);
    setHistoryDraft("");
    onStarterRequestConsumed();
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>('textarea[data-composer-input="true"]')?.focus();
    });
  }, [draftKey, onStarterRequestConsumed, starterRequest]);

  const submit = async () => {
    const request = value.trim();
    if (!request || submitting || activeRun) return;
    setSubmitting(true);
    setValue("");
    setHistoryIndex(null);
    setHistoryDraft("");
    try {
      await submitMessage(workspace, request, task?.id ?? null, contextReferences);
      onContextReferences([]);
      onSubmitted();
    } catch (cause) {
      setValue(request);
      onError(errorMessage(cause));
    } finally {
      setSubmitting(false);
    }
  };

  const retryCurrentTask = async () => {
    if (!taskSnapshot || retrying || activeRunForTask) return;
    setRetrying(true);
    try {
      await retryTask(workspace, taskSnapshot.details.task.id);
      onSubmitted();
      onRefresh();
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      className={`composer-wrap ${density}`}
      data-mode={density}
      aria-label={t("任务输入框")}
    >
      {needsRecovery ? (
        <div className="task-recovery-strip" role="status">
          <div className="task-recovery-copy">
            <AlertCircle size={16} aria-hidden="true" />
            <span>
              <strong>{t("任务需要处理")}</strong>
              <small>
                {attentionWorker
                  ? `${workerDisplayTitle(attentionWorker, t)} · ${workerStateDisplayLabel(attentionWorker, t)}`
                  : localizedToken(t, task?.status ?? "failed")}
              </small>
            </span>
          </div>
          <div className="task-recovery-actions">
            {attentionWorker ? (
              <button
                type="button"
                className="command-button"
                onClick={() => {
                  onSelectWorker(attentionWorker.id);
                  onOpenView("workers");
                }}
              >
                <SquareTerminal size={14} aria-hidden="true" />
                {t("执行详情")}
              </button>
            ) : null}
            <button type="button" className="command-button" onClick={() => onOpenView("plan")}>
              <ListTree size={14} aria-hidden="true" />
              {t("进度")}
            </button>
            {taskSnapshot?.canRetry ? (
              <button
                type="button"
                className="command-button primary"
                disabled={retrying || Boolean(activeRunForTask)}
                onClick={() => void retryCurrentTask()}
              >
                {retrying
                  ? <LoaderCircle size={14} className="spin" />
                  : <RotateCcw size={14} aria-hidden="true" />}
                {t("重试")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="composer-context">
        <span>{t("描述你的需求")}</span>
      </div>
      {contextReferences.length > 0 ? (
        <div className="context-chips" aria-label={t("已附加上下文")}>
          {contextReferences.map((reference) => (
            <span className="context-chip" key={contextReferenceKey(reference)}>
              <Paperclip size={11} aria-hidden="true" />
              <span>{contextReferenceLabel(reference, taskSnapshot, t)}</span>
              <button
                title={t("移除上下文")}
                aria-label={t("移除 {label}", { label: contextReferenceLabel(reference, taskSnapshot, t) })}
                onClick={() => onContextReferences(removeContextReference(contextReferences, reference))}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="composer">
        <ContextPicker
          workspace={workspace}
          task={taskSnapshot}
          references={contextReferences}
          onChange={onContextReferences}
        />
        <textarea
          key={draftKey}
          value={value}
          data-composer-input="true"
          rows={density === "full" ? 2 : 1}
          aria-label={t("消息")}
          aria-placeholder={composerPlaceholder}
          placeholder={composerPlaceholder}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(event) => {
            setValue(event.target.value);
            if (historyIndex !== null) {
              setHistoryIndex(null);
              setHistoryDraft("");
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp"
              && userHistory.length > 0
              && (value.length === 0 || !value.includes("\n") || event.currentTarget.selectionStart === 0)) {
              event.preventDefault();
              const next = historyIndex === null
                ? userHistory.length - 1
                : Math.max(0, historyIndex - 1);
              if (historyIndex === null) setHistoryDraft(value);
              setHistoryIndex(next);
              setValue(userHistory[next] ?? value);
              return;
            }
            if (event.key === "ArrowDown" && historyIndex !== null) {
              event.preventDefault();
              const next = historyIndex + 1;
              if (next >= userHistory.length) {
                setHistoryIndex(null);
                setValue(historyDraft);
              } else {
                setHistoryIndex(next);
                setValue(userHistory[next] ?? value);
              }
              return;
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <button
          className="send-button"
          title={t("发送")}
          aria-label={t("发送")}
          disabled={!value.trim() || submitting || Boolean(activeRun)}
          onClick={() => void submit()}
        >
          {submitting ? <LoaderCircle size={17} className="spin" /> : <Send size={17} />}
        </button>
      </div>
    </div>
  );
}

function ContextPicker({
  workspace,
  task,
  references,
  onChange
}: {
  workspace: string;
  task: TaskSnapshot | null;
  references: MessageContextReference[];
  onChange: (references: MessageContextReference[]) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [filePath, setFilePath] = useState("");
  const [diffSources, setDiffSources] = useState<DiffSource[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = new Set(references.map(contextReferenceKey));

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !task) {
      if (!task) setDiffSources([]);
      return;
    }
    let active = true;
    void loadTaskDiff(workspace, task.details.task.id).then((snapshot) => {
      if (active) setDiffSources(snapshot.sources);
    }).catch(() => {
      if (active) setDiffSources([]);
    });
    return () => { active = false; };
  }, [open, task?.details.task.id, workspace]);

  const toggle = (reference: MessageContextReference) => {
    onChange(selected.has(contextReferenceKey(reference))
      ? removeContextReference(references, reference)
      : addContextReference(references, reference));
  };
  const addFile = () => {
    const path = filePath.trim();
    if (!path) return;
    onChange(addContextReference(references, { kind: "file", path }));
    setFilePath("");
  };

  return (
    <div className="context-picker" ref={rootRef}>
      <button
        type="button"
        className={`composer-tool ${open ? "active" : ""}`}
        title={t("附加上下文")}
        aria-label={t("附加上下文")}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Paperclip size={16} aria-hidden="true" />
        {references.length > 0 ? <small>{references.length}</small> : null}
      </button>
      {open ? (
        <div className="context-menu" role="dialog" aria-label={t("附加上下文")}>
          <header>
            <strong>{t("上下文")}</strong>
            <span>{references.length}/12</span>
          </header>
          {task?.details.turns.length ? (
            <ContextMenuGroup label={t("对话轮次")}>
              {task.details.turns.map((turn) => (
                <ContextOption
                  key={turn.turnId}
                  label={t("第 {turn} 轮", { turn: Number(turn.turnId) })}
                  detail={compact(turn.request, 48)}
                  selected={selected.has(`turn:${turn.turnId}`)}
                  onClick={() => toggle({ kind: "turn", turnId: turn.turnId })}
                />
              ))}
            </ContextMenuGroup>
          ) : null}
          {task?.details.workers.length ? (
            <ContextMenuGroup label="Worker">
              {task.details.workers.map((worker) => (
                <ContextOption
                  key={worker.id}
                  label={worker.featureTitle || worker.id}
                  detail={`${localizedToken(t, worker.role)}/${worker.engine} · ${workerStateDisplayLabel(worker, t)}`}
                  selected={selected.has(`worker:${worker.id}`)}
                  onClick={() => toggle({ kind: "worker", workerId: worker.id })}
                />
              ))}
            </ContextMenuGroup>
          ) : null}
          {task && diffSources.length > 0 ? (
            <ContextMenuGroup label="Diff">
              {diffSources.map((source) => (
                <ContextOption
                  key={`diff:${source.id}`}
                  label={diffSourceOptionLabel(source, t)}
                  detail={source.kind === "workspace"
                    ? t("当前工作树")
                    : t("{role} 补丁", { role: localizedToken(t, source.workerRole ?? "worker") })}
                  selected={selected.has(`diff:${source.id}`)}
                  onClick={() => toggle({ kind: "diff", sourceId: source.id })}
                />
              ))}
            </ContextMenuGroup>
          ) : null}
          <form
            className="context-file-form"
            onSubmit={(event) => {
              event.preventDefault();
              addFile();
            }}
          >
            <label htmlFor="context-file-path">{t("文件")}</label>
            <input
              id="context-file-path"
              value={filePath}
              placeholder="relative/path.ts"
              onChange={(event) => setFilePath(event.target.value)}
            />
            <button type="submit" title={t("附加文件")} aria-label={t("附加文件")} disabled={!filePath.trim()}>
              <Plus size={14} aria-hidden="true" />
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

function ContextMenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="context-menu-group">
      <h4>{label}</h4>
      <div>{children}</div>
    </section>
  );
}

function ContextOption({
  label,
  detail,
  selected,
  onClick
}: {
  label: string;
  detail: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={selected ? "selected" : ""}
      aria-pressed={selected}
      onClick={onClick}
    >
      <span>
        <strong>{label}</strong>
        <small>{detail}</small>
      </span>
      {selected ? <Check size={14} aria-hidden="true" /> : null}
    </button>
  );
}

function ChatMessage({ message, task }: { message: ChatRecord; task: TaskSnapshot | null }) {
  const { t } = useI18n();
  return (
    <article className={`message ${message.from}`}>
      <div className="message-author">
        {message.from === "user" ? <UserRound size={15} /> : <Bot size={15} />}
        <span>{message.from === "user" ? t("你") : "Parallel Codex"}</span>
        {message.recovered ? <span className="message-origin">{t("已恢复轮次")}</span> : null}
      </div>
      {message.context_references?.length ? (
        <div className="message-context-references" aria-label={t("消息上下文")}>
          {message.context_references.map((reference) => (
            <span key={contextReferenceKey(reference)}>
              <Paperclip size={10} aria-hidden="true" />
              {contextReferenceLabel(reference, task, t)}
            </span>
          ))}
        </div>
      ) : null}
      <MarkdownContent className="message-body" text={message.text} />
    </article>
  );
}

function WorkersView({
  workspace,
  task,
  selectedWorker,
  onSelect,
  onReference
}: {
  workspace: string;
  task: TaskSnapshot | null;
  selectedWorker: WorkerDetail | null;
  onSelect: (id: string) => void;
  onReference: (reference: MessageContextReference) => void;
}) {
  const { t } = useI18n();
  const [attachedWorkerId, setAttachedWorkerId] = useState<string | null>(null);
  const [workerListModeRecord, setWorkerListModeRecord] = useState<{
    taskId: string | null;
    mode: "current" | "history";
  }>({ taskId: null, mode: "current" });
  const workerListRef = useRef<HTMLDivElement>(null);
  const selectedRowRef = useRef<HTMLButtonElement>(null);
  const ensureSelectedWorkerVisible = useCallback(() => {
    const list = workerListRef.current;
    const row = selectedRowRef.current;
    if (!list || !row) return;
    const listBounds = list.getBoundingClientRect();
    const rowBounds = row.getBoundingClientRect();
    const visibleTop = listBounds.top + 79;
    const visibleBottom = listBounds.bottom - 8;
    if (rowBounds.top < visibleTop) {
      list.scrollTop += rowBounds.top - visibleTop;
    } else if (rowBounds.bottom > visibleBottom) {
      list.scrollTop += rowBounds.bottom - visibleBottom;
    }
  }, []);
  useEffect(() => {
    setAttachedWorkerId(null);
    setWorkerListModeRecord({
      taskId: task?.details.task.id ?? null,
      mode: "current"
    });
  }, [task?.details.task.id]);
  useEffect(() => {
    const frame = window.requestAnimationFrame(ensureSelectedWorkerVisible);
    return () => window.cancelAnimationFrame(frame);
  }, [
    ensureSelectedWorkerVisible,
    selectedWorker?.id,
    task?.details.task.id,
    task?.details.workers.length,
    workerListModeRecord.mode
  ]);
  useEffect(() => {
    const list = workerListRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = null;
        ensureSelectedWorkerVisible();
      });
    });
    observer.observe(list);
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [ensureSelectedWorkerVisible, task?.details.task.id]);
  const taskId = task?.details.task.id ?? null;
  const currentTurnId = task?.details.turns.at(-1)?.turnId
    ?? task?.details.workers.at(-1)?.turnId
    ?? null;
  const currentWorkers = task ? workerRunsInTurn(task.details.workers, currentTurnId) : [];
  const currentDisplayGroups = groupWorkerRunsForDisplay(currentWorkers, t);
  const visibleCurrentWorkerIds = new Set(currentDisplayGroups
    .filter((group) => group.kind === "feature"
      || group.kind === "implementation"
      || group.workers.some((worker) => workerGroupShouldStayOpen(worker.state)))
    .flatMap((group) => group.workers.map((worker) => worker.id)));
  const workerListMode = workerListModeRecord.taskId === taskId
    ? workerListModeRecord.mode
    : "current";
  useEffect(() => {
    if (!task || workerListMode !== "current" || !currentTurnId) return;
    if (selectedWorker && visibleCurrentWorkerIds.has(selectedWorker.id)) return;
    const worker = preferredWorkerForCurrentView(currentWorkers);
    if (worker) onSelect(worker.id);
  }, [
    currentTurnId,
    currentWorkers,
    onSelect,
    selectedWorker,
    task,
    visibleCurrentWorkerIds,
    workerListMode
  ]);
  if (!task) return <EmptyState icon={UsersRound} label={t("当前没有任务")} />;
  const attachedWorker = task.details.workers.find((worker) => worker.id === attachedWorkerId) ?? null;
  const workerGroups = groupWorkersByTurn(task.details.workers);
  const resumedWorkerIds = resumedWorkerRecordIds(task.details.workers);
  const continuityByWorkerId = workerRunContinuityById(task.details.workers);
  const currentSummary = workerTurnExecutionSummary(task.details.workers, currentTurnId);
  const historyWorkerGroups = [...workerGroups]
    .filter((group) => group.turnId !== currentTurnId)
    .reverse();
  const toolbarSummary = currentSummary.activeWorkers > 0
    ? t("{count} 个运行中", { count: currentSummary.activeWorkers })
    : t("{count} 次执行", { count: currentSummary.executionRuns });
  const renderWorkerRow = (worker: WorkerDetail, historical = false) => {
    const title = historical ? workerDisplayTitle(worker, t) : localizedToken(t, worker.role);
    const sessionResumed = resumedWorkerIds.has(worker.id);
    const continuity = continuityByWorkerId.get(worker.id) ?? null;
    const meta = workerDisplayMeta(worker, t, {
      continuity,
      includeRole: historical,
      includeTurn: false
    });
    const fullMeta = workerDisplayMeta(worker, t, {
      sessionResumed,
      continuity,
      includeRole: historical,
      includeTurn: false
    });
    return (
      <button
        className={`worker-row ${worker.id === selectedWorker?.id ? "selected" : ""}`}
        key={worker.id}
        ref={worker.id === selectedWorker?.id ? selectedRowRef : undefined}
        aria-pressed={worker.id === selectedWorker?.id}
        onClick={() => onSelect(worker.id)}
      >
        <StatusDot state={worker.state} />
        <span className="worker-copy">
          <strong title={title}>{title}</strong>
          <small title={fullMeta}>{meta}</small>
        </span>
        <span className="worker-row-state">
          <span className={`worker-state ${stateTone(worker.state)}`}>{workerStateDisplayLabel(worker, t)}</span>
          {sessionResumed ? (
            <span className="worker-session-resumed" title={t("继续使用此前的原生 Agent 会话")}>
              <History size={10} aria-hidden="true" />
              <span>{t("已恢复")}</span>
            </span>
          ) : null}
        </span>
      </button>
    );
  };
  const selectWorkerListMode = (mode: "current" | "history") => {
    setAttachedWorkerId(null);
    setWorkerListModeRecord({ taskId: task.details.task.id, mode });
    const visibleWorkers = mode === "current"
      ? currentWorkers
      : historyWorkerGroups.at(0)?.workers ?? [];
    if (visibleWorkers.some((worker) => worker.id === selectedWorker?.id)) return;
    const worker = visibleWorkers.at(-1);
    if (worker) onSelect(worker.id);
  };
  return (
    <section className="workers-view">
      <div className="worker-list" ref={workerListRef}>
        <div className="pane-heading worker-list-toolbar">
          <span
            className="worker-list-title"
            title={t("当前轮次有 {workers} 个 Worker，{runs} 次执行", {
              workers: currentSummary.logicalWorkers,
              runs: currentSummary.executionRuns
            })}
          >
            <span>
              <strong>{t("Worker")}</strong>
              <b>{currentSummary.logicalWorkers}</b>
            </span>
            <small>{toolbarSummary}</small>
          </span>
          <div className="worker-list-mode" role="group" aria-label={t("Worker 轮次")}>
            <button
              type="button"
              className={workerListMode === "current" ? "active" : ""}
              aria-pressed={workerListMode === "current"}
              title={t("显示当前轮次")}
              onClick={() => selectWorkerListMode("current")}
            >
              {t("当前")}
            </button>
            <button
              type="button"
              className={workerListMode === "history" ? "active" : ""}
              aria-pressed={workerListMode === "history"}
              title={t("显示历史执行")}
              onClick={() => selectWorkerListMode("history")}
            >
              {t("历史")}
            </button>
          </div>
        </div>
        {workerListMode === "current" ? (
          currentDisplayGroups.length > 0 ? currentDisplayGroups.map((group) => (
            <CollapsibleDetails
              className={`worker-run-display-group ${group.kind}`}
              key={group.id}
              defaultOpen={group.kind === "feature"
                || group.kind === "implementation"
                || group.workers.some((worker) => workerGroupShouldStayOpen(worker.state))}
            >
              <summary className="worker-run-group-heading">
                <ChevronRight className="group-chevron" size={12} aria-hidden="true" />
                <span>
                  <small>{group.kind === "feature" ? t("功能") : t("阶段")}</small>
                  <strong title={group.label}>{group.label}</strong>
                </span>
                <b>{group.workers.length}</b>
              </summary>
              {group.workers.map((worker) => renderWorkerRow(worker))}
            </CollapsibleDetails>
          )) : (
            <div className="worker-list-empty">{t("当前轮次没有 Worker")}</div>
          )
        ) : (
          historyWorkerGroups.length > 0 ? historyWorkerGroups.map((group) => {
            const summary = workerTurnExecutionSummary(task.details.workers, group.turnId);
            return (
              <details className="worker-turn-group" key={group.turnId}>
                <summary className="worker-turn-heading">
                  <span>
                    <ChevronRight className="group-chevron" size={12} aria-hidden="true" />
                    <strong>{workerTurnLabel(group.turnId, t)}</strong>
                  </span>
                  <small>{t("{workers} 个 Worker · {runs} 次执行", {
                    workers: summary.logicalWorkers,
                    runs: summary.executionRuns
                  })}</small>
                </summary>
                {group.workers.map((worker) => renderWorkerRow(worker, true))}
              </details>
            );
          }) : (
            <div className="worker-list-empty">{t("暂无历史执行")}</div>
          )
        )}
      </div>
      {attachedWorker ? (
        <NativeTerminalView
          workspace={workspace}
          taskId={task.details.task.id}
          worker={attachedWorker}
          onClose={() => setAttachedWorkerId(null)}
        />
      ) : (
        <WorkerLog
          workspace={workspace}
          taskId={task.details.task.id}
          worker={selectedWorker}
          sessionResumed={Boolean(selectedWorker && resumedWorkerIds.has(selectedWorker.id))}
          continuity={selectedWorker ? continuityByWorkerId.get(selectedWorker.id) ?? null : null}
          onAttach={(workerId) => setAttachedWorkerId(workerId)}
          onReference={onReference}
        />
      )}
    </section>
  );
}

function CollapsibleDetails({
  className,
  defaultOpen,
  children
}: {
  className: string;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);
  return (
    <details
      className={className}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      {children}
    </details>
  );
}

const WORKER_LOG_PAGE_BYTES = 256 * 1024;
const WORKER_LOG_AUTO_WINDOW_BYTES = 512 * 1024;
const WORKER_LOG_SEARCH_LIMIT = 500;
const WORKER_LOG_SEARCH_HIGHLIGHT = "worker-log-search";
const WORKER_LOG_CURRENT_HIGHLIGHT = "worker-log-search-current";

interface HighlightRegistryLike {
  delete: (name: string) => boolean;
  set: (name: string, highlight: unknown) => void;
}

function workerLogHighlightSupport(): {
  registry: HighlightRegistryLike;
  Highlight: new (...ranges: Range[]) => unknown;
} | null {
  const registry = (CSS as unknown as { highlights?: HighlightRegistryLike }).highlights;
  const Highlight = (globalThis as unknown as {
    Highlight?: new (...ranges: Range[]) => unknown;
  }).Highlight;
  return registry && Highlight ? { registry, Highlight } : null;
}

function clearWorkerLogHighlights(): void {
  const support = workerLogHighlightSupport();
  support?.registry.delete(WORKER_LOG_SEARCH_HIGHLIGHT);
  support?.registry.delete(WORKER_LOG_CURRENT_HIGHLIGHT);
}

function workerLogSearchRanges(container: HTMLElement, query: string): {
  ranges: Range[];
  truncated: boolean;
} {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Array<{ node: Text; start: number; end: number }> = [];
  let fullText = "";
  let current = walker.nextNode();
  while (current) {
    const value = current.nodeValue ?? "";
    if (value) {
      const start = fullText.length;
      fullText += value;
      nodes.push({ node: current as Text, start, end: start + value.length });
    }
    current = walker.nextNode();
  }

  const result = findWorkerLogSearchMatches(fullText, query, WORKER_LOG_SEARCH_LIMIT);
  const ranges = result.matches.flatMap((match) => {
    const startNode = nodes.find((entry) => match.start >= entry.start && match.start < entry.end);
    const endNode = nodes.find((entry) => match.end - 1 >= entry.start && match.end - 1 < entry.end);
    if (!startNode || !endNode) return [];
    const range = document.createRange();
    range.setStart(startNode.node, match.start - startNode.start);
    range.setEnd(endNode.node, match.end - endNode.start);
    return [range];
  });
  return { ranges, truncated: result.truncated };
}

function scrollWorkerLogRangeIntoView(range: Range, scroller: HTMLElement): void {
  const matchBounds = range.getBoundingClientRect();
  const viewportBounds = scroller.getBoundingClientRect();
  if (matchBounds.height > 0) {
    scroller.scrollTop += matchBounds.top
      - viewportBounds.top
      - (scroller.clientHeight - matchBounds.height) / 2;
    return;
  }
  range.startContainer.parentElement?.scrollIntoView({
    block: "center",
    inline: "nearest"
  });
}

function WorkerLog({
  workspace,
  taskId,
  worker,
  sessionResumed,
  continuity,
  onAttach,
  onReference
}: {
  workspace: string;
  taskId: string;
  worker: WorkerDetail | null;
  sessionResumed: boolean;
  continuity: WorkerRunContinuity | null;
  onAttach: (workerId: string) => void;
  onReference: (reference: MessageContextReference) => void;
}) {
  const { t } = useI18n();
  const [segments, setSegments] = useState<WorkerLogSegment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [outputMode, setOutputMode] = useState<"rendered" | "raw">("rendered");
  const [followingOutput, setFollowingOutput] = useState(true);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchCount, setSearchMatchCount] = useState(0);
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const [searchMatchesTruncated, setSearchMatchesTruncated] = useState(false);
  const cursorRef = useRef(0);
  const workerIdRef = useRef(worker?.id ?? null);
  const preserveLoadedHistoryRef = useRef(false);
  const prependAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const logDocumentRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchMatchesRef = useRef<Range[]>([]);
  workerIdRef.current = worker?.id ?? null;
  const text = workerLogText(segments);
  const hasEarlier = workerLogHasEarlier(segments);
  useEffect(() => {
    setSegments([]);
    setError(null);
    setFollowingOutput(true);
    setLoadingEarlier(false);
    setSearchOpen(false);
    setSearchQuery("");
    setSearchMatchCount(0);
    setSearchMatchIndex(0);
    setSearchMatchesTruncated(false);
    searchMatchesRef.current = [];
    clearWorkerLogHighlights();
    cursorRef.current = 0;
    preserveLoadedHistoryRef.current = false;
    prependAnchorRef.current = null;
    if (!worker) return;
    let active = true;
    let timer: number | null = null;
    let firstRequest = true;
    const poll = async () => {
      try {
        const initialRequest = firstRequest;
        const chunk = await loadWorkerOutput(
          workspace,
          taskId,
          worker.id,
          cursorRef.current,
          {
            mode: initialRequest ? "tail" : "forward",
            maxBytes: WORKER_LOG_PAGE_BYTES
          }
        );
        if (!active) return;
        firstRequest = false;
        cursorRef.current = chunk.nextCursor;
        if (chunk.reset) {
          preserveLoadedHistoryRef.current = false;
        }
        setSegments((current) => (
          initialRequest || chunk.reset
            ? replaceWorkerLogSegments(chunk)
            : appendWorkerLogChunk(
              current,
              chunk,
              WORKER_LOG_AUTO_WINDOW_BYTES,
              preserveLoadedHistoryRef.current
            )
        ));
        setError(null);
      } catch (cause) {
        if (active) setError(errorMessage(cause));
      } finally {
        if (active) timer = window.setTimeout(poll, 900);
      }
    };
    void poll();
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [taskId, worker?.id, workspace]);
  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    const target = scrollRef.current;
    if (!anchor || !target) return;
    target.scrollTop = anchor.scrollTop + target.scrollHeight - anchor.scrollHeight;
    prependAnchorRef.current = null;
  }, [segments]);
  useEffect(() => {
    if (scrollRef.current && followingOutput) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [followingOutput, outputMode, text]);
  useEffect(() => {
    const handleFindShortcut = (event: KeyboardEvent) => {
      if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "f") {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement
        && target.closest("input, textarea, [contenteditable='true']")
        && target !== searchInputRef.current
      ) {
        return;
      }
      event.preventDefault();
      setSearchOpen(true);
      window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    };
    document.addEventListener("keydown", handleFindShortcut);
    return () => document.removeEventListener("keydown", handleFindShortcut);
  }, []);
  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [searchOpen]);
  useLayoutEffect(() => {
    clearWorkerLogHighlights();
    const container = logDocumentRef.current;
    const query = searchQuery.trim();
    if (!searchOpen || !container || !query) {
      searchMatchesRef.current = [];
      setSearchMatchCount(0);
      setSearchMatchIndex(0);
      setSearchMatchesTruncated(false);
      return;
    }

    const result = workerLogSearchRanges(container, query);
    if (
      result.ranges.length === 0
      && outputMode === "rendered"
      && findWorkerLogSearchMatches(text, query, 1).matches.length > 0
    ) {
      setOutputMode("raw");
      return;
    }
    searchMatchesRef.current = result.ranges;
    setSearchMatchCount(result.ranges.length);
    setSearchMatchIndex((current) => (
      result.ranges.length > 0 ? Math.min(current, result.ranges.length - 1) : 0
    ));
    setSearchMatchesTruncated(result.truncated);
    const support = workerLogHighlightSupport();
    if (support && result.ranges.length > 0) {
      support.registry.set(
        WORKER_LOG_SEARCH_HIGHLIGHT,
        new support.Highlight(...result.ranges)
      );
    }
    return clearWorkerLogHighlights;
  }, [outputMode, searchOpen, searchQuery, text]);
  useLayoutEffect(() => {
    const range = searchMatchesRef.current[searchMatchIndex];
    const support = workerLogHighlightSupport();
    support?.registry.delete(WORKER_LOG_CURRENT_HIGHLIGHT);
    if (!searchOpen || !range) return;
    if (support) {
      support.registry.set(
        WORKER_LOG_CURRENT_HIGHLIGHT,
        new support.Highlight(range)
      );
    }
    const scroller = scrollRef.current;
    if (scroller) scrollWorkerLogRangeIntoView(range, scroller);
  }, [outputMode, searchMatchCount, searchMatchIndex, searchOpen, searchQuery, text]);

  if (!worker) return <EmptyState icon={SquareTerminal} label={t("请选择 Worker")} />;
  const title = workerDisplayTitle(worker, t);
  const meta = workerDisplayMeta(worker, t, { sessionResumed, continuity });
  const selectOutputMode = (mode: "rendered" | "raw") => {
    setOutputMode(mode);
    preserveLoadedHistoryRef.current = false;
    setSegments((current) => trimWorkerLogSegments(current, WORKER_LOG_AUTO_WINDOW_BYTES));
    setFollowingOutput(true);
  };
  const updateFollowState = () => {
    const target = scrollRef.current;
    if (!target) return;
    const nextFollowing = target.scrollHeight - target.scrollTop - target.clientHeight < 48;
    setFollowingOutput(nextFollowing);
    if (nextFollowing && preserveLoadedHistoryRef.current && !searchOpen) {
      preserveLoadedHistoryRef.current = false;
      setSegments((current) => trimWorkerLogSegments(current, WORKER_LOG_AUTO_WINDOW_BYTES));
    }
  };
  const jumpToLatest = () => {
    const target = scrollRef.current;
    if (target) target.scrollTo({ top: target.scrollHeight, behavior: "smooth" });
    preserveLoadedHistoryRef.current = false;
    setSegments((current) => trimWorkerLogSegments(current, WORKER_LOG_AUTO_WINDOW_BYTES));
    setFollowingOutput(true);
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchMatchCount(0);
    setSearchMatchIndex(0);
    setSearchMatchesTruncated(false);
    searchMatchesRef.current = [];
    clearWorkerLogHighlights();
  };
  const moveSearch = (direction: -1 | 1) => {
    setSearchMatchIndex((current) => (
      adjacentWorkerLogSearchIndex(current, searchMatchCount, direction)
    ));
    setFollowingOutput(false);
  };
  const loadEarlier = async () => {
    if (!worker || loadingEarlier) return;
    const before = workerLogStartCursor(segments);
    if (before <= 0) return;
    const target = scrollRef.current;
    const expectedWorkerId = worker.id;
    setLoadingEarlier(true);
    setFollowingOutput(false);
    preserveLoadedHistoryRef.current = true;
    if (target) {
      prependAnchorRef.current = {
        scrollHeight: target.scrollHeight,
        scrollTop: target.scrollTop
      };
    }
    try {
      const chunk = await loadWorkerOutput(
        workspace,
        taskId,
        worker.id,
        before,
        { mode: "before", maxBytes: WORKER_LOG_PAGE_BYTES }
      );
      if (workerIdRef.current !== expectedWorkerId) return;
      setSegments((current) => prependWorkerLogChunk(current, chunk));
      setError(null);
    } catch (cause) {
      if (workerIdRef.current === expectedWorkerId) {
        prependAnchorRef.current = null;
        setError(errorMessage(cause));
      }
    } finally {
      if (workerIdRef.current === expectedWorkerId) {
        setLoadingEarlier(false);
      }
    }
  };
  return (
    <div className="worker-log-pane">
      <div className="worker-log-heading">
        <div className="worker-log-identity">
          <div className="worker-log-title-line">
            <strong title={title}>{title}</strong>
            <span className={`state-label ${stateTone(worker.state)}`}>{workerStateDisplayLabel(worker, t)}</span>
          </div>
          <span title={meta}>{meta}</span>
        </div>
        <div className="worker-log-tools">
          <button
            type="button"
            className={`worker-log-search-toggle${searchOpen ? " active" : ""}`}
            aria-label={t("搜索 Worker 输出")}
            aria-pressed={searchOpen}
            title={t("搜索 Worker 输出")}
            onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}
          >
            <Search size={13} aria-hidden="true" />
          </button>
          <div className="worker-log-mode" role="group" aria-label={t("Worker 输出格式")}>
            <button
              type="button"
              className={outputMode === "rendered" ? "active" : ""}
              aria-pressed={outputMode === "rendered"}
              title={t("渲染 Markdown")}
              onClick={() => selectOutputMode("rendered")}
            >
              <FileText size={12} aria-hidden="true" />
              <span>Markdown</span>
            </button>
            <button
              type="button"
              className={outputMode === "raw" ? "active" : ""}
              aria-pressed={outputMode === "raw"}
              title={t("显示原始输出")}
              onClick={() => selectOutputMode("raw")}
            >
              <Code2 size={12} aria-hidden="true" />
              <span>{t("原始")}</span>
            </button>
          </div>
          <button
            className="context-action-button"
            title={t("将 Worker 附加到对话")}
            aria-label={t("将 Worker 附加到对话")}
            onClick={() => onReference({ kind: "worker", workerId: worker.id })}
          >
            <Paperclip size={13} aria-hidden="true" /> <span>{t("上下文")}</span>
          </button>
          {worker.nativeSession ? (
            <button className="native-attach-button" title={t("继续会话 {session}", { session: worker.nativeSession.sessionId })} onClick={() => onAttach(worker.id)}>
              <SquareTerminal size={13} /> <span>{t("接入")}</span>
            </button>
          ) : null}
        </div>
      </div>
      <div className="worker-log-content">
        {searchOpen ? (
          <div className="worker-log-searchbar">
            <Search size={13} aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              aria-label={t("搜索 Worker 输出")}
              placeholder={t("搜索当前已加载输出")}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setSearchMatchIndex(0);
                setFollowingOutput(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  closeSearch();
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  moveSearch(event.shiftKey ? -1 : 1);
                }
              }}
            />
            <span className="worker-log-search-count" aria-live="polite">
              {searchMatchCount > 0
                ? `${searchMatchIndex + 1}/${searchMatchCount}${searchMatchesTruncated ? "+" : ""}`
                : "0"}
            </span>
            {hasEarlier ? (
              <button
                type="button"
                className="worker-log-search-earlier"
                disabled={loadingEarlier}
                title={t("在更早输出中继续查找")}
                aria-label={t("在更早输出中继续查找")}
                onClick={() => void loadEarlier()}
              >
                {loadingEarlier
                  ? <LoaderCircle size={13} className="spin" aria-hidden="true" />
                  : <ChevronUp size={13} aria-hidden="true" />}
                <span>{t("更早")}</span>
              </button>
            ) : null}
            <button
              type="button"
              disabled={searchMatchCount === 0}
              title={t("上一个匹配")}
              aria-label={t("上一个匹配")}
              onClick={() => moveSearch(-1)}
            >
              <ChevronUp size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={searchMatchCount === 0}
              title={t("下一个匹配")}
              aria-label={t("下一个匹配")}
              onClick={() => moveSearch(1)}
            >
              <ChevronDown size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t("关闭搜索")}
              aria-label={t("关闭搜索")}
              onClick={closeSearch}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {error ? <div className="inline-error"><AlertCircle size={14} /> {error}</div> : null}
        <div className="worker-log-stage">
          <div className="worker-log" ref={scrollRef} onScroll={updateFollowState}>
            {hasEarlier ? (
              <div className="worker-log-history">
                <button
                  type="button"
                  disabled={loadingEarlier}
                  onClick={() => void loadEarlier()}
                >
                  {loadingEarlier
                    ? <LoaderCircle size={13} className="spin" aria-hidden="true" />
                    : <ChevronUp size={13} aria-hidden="true" />}
                  <span>{loadingEarlier ? t("正在加载") : t("加载更早")}</span>
                </button>
                <small>{t("较早输出未载入")}</small>
              </div>
            ) : null}
            <div className="worker-log-document" ref={logDocumentRef}>
              {text ? (
                outputMode === "rendered"
                  ? <MarkdownContent className="worker-log-markdown" text={renderedWorkerMarkdownSource(text)} />
                  : <pre className="worker-log-raw">{text}</pre>
              ) : <span className="worker-log-empty">{t("等待输出...")}</span>}
            </div>
          </div>
          {!followingOutput ? (
            <button
              type="button"
              className="worker-log-latest"
              title={t("跳转到最新输出")}
              aria-label={t("跳转到最新输出")}
              onClick={jumpToLatest}
            >
              <ArrowDownToLine size={13} aria-hidden="true" />
              <span>{t("最新")}</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ActivityView({ task }: { task: TaskSnapshot | null }) {
  const { locale, t } = useI18n();
  if (!task) return <EmptyState icon={Activity} label={t("当前没有任务")} />;
  const events = task.collaboration.events.slice().reverse();
  const featureNames = new Map(task.collaboration.features.map((feature) => [feature.id, feature.title]));
  return (
    <section className="activity-view">
      <header className="activity-header">
        <div>
          <span className="section-kicker">{t("任务活动")}</span>
          <strong>{task.details.task.title}</strong>
        </div>
        <span>{t("{count} 条事件 · 最新优先", { count: events.length })}</span>
      </header>
      <div className="activity-timeline">
        <div className="activity-rail" />
        {events.map((event) => (
          <article className="activity-event" key={event.id}>
            <div className="activity-time">{shortDateTime(event.time, locale)}</div>
            <div className={`activity-marker role-${event.role ?? "supervisor"}`} />
            <div className="activity-copy">
              <div>
                <strong>{event.action || localizedToken(t, event.type)}</strong>
                <span className={`activity-role role-${event.role ?? "supervisor"}`}>
                  {localizedToken(t, event.role ?? "supervisor")}
                </span>
                {event.featureId ? (
                  <span title={event.featureId}>{featureNames.get(event.featureId) ?? event.featureId}</span>
                ) : null}
              </div>
              {event.message ? <p>{event.message}</p> : null}
            </div>
          </article>
        ))}
        {events.length === 0 ? (
          <EmptyState icon={Activity} label={t("暂无活动")} detail={t("任务事件会随着编排推进显示在这里。")} />
        ) : null}
      </div>
    </section>
  );
}

function StatusBar({
  activeTask,
  activeRun,
  setupAttention,
  notice,
  error,
  onDismissError,
  onCancelRun
}: {
  activeTask: TaskSummary | null;
  activeRun: RunView | null;
  setupAttention: boolean;
  notice: string | null;
  error: string | null;
  onDismissError: () => void;
  onCancelRun?: () => void;
}) {
  const { t } = useI18n();
  const [detailsOpen, setDetailsOpen] = useState(false);
  useEffect(() => setDetailsOpen(false), [error]);
  const presentation = statusBarPresentation({
    error,
    notice,
    run: activeRun,
    taskStatus: activeTask?.status ?? null,
    setupAttention
  }, t);
  return (
    <div className="status-region">
      {error && detailsOpen ? (
        <div className="status-error-detail" role="alert">
          <AlertCircle size={17} aria-hidden="true" />
          <div>
            <strong>{t("请求错误")}</strong>
            <p>{error}</p>
          </div>
          <IconButton
            label={t("关闭错误")}
            icon={X}
            compact
            onClick={() => {
              setDetailsOpen(false);
              onDismissError();
            }}
          />
        </div>
      ) : null}
      <footer className={`status-bar tone-${presentation.tone} ${error ? "has-error" : ""}`} aria-live="polite">
        <div className="status-primary">
          {error
            ? <AlertCircle size={14} />
            : activeRun
              ? <LoaderCircle size={14} className="spin" />
              : <span className={`online-dot ${presentation.tone}`} />}
          <strong>{presentation.label}</strong>
          {error ? (
            <>
              <button
                type="button"
                className="status-detail-toggle"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((current) => !current)}
              >
                <span>{t("详情")}</span>
                {detailsOpen
                  ? <ChevronDown size={13} aria-hidden="true" />
                  : <ChevronUp size={13} aria-hidden="true" />}
              </button>
              <IconButton label={t("关闭错误")} icon={X} compact onClick={onDismissError} />
            </>
          ) : null}
        </div>
        <div className="status-secondary">
          {presentation.showStop && onCancelRun ? (
            <button className="status-command" onClick={onCancelRun}><CircleStop size={13} /> {t("停止")}</button>
          ) : null}
        </div>
      </footer>
    </div>
  );
}

function WorkspaceStart({
  workspaces,
  error,
  onOpen,
  onChoose,
  onCreate
}: {
  workspaces: WorkspaceSummary[];
  error: string | null;
  onOpen: (path: string) => Promise<void>;
  onChoose: () => Promise<void>;
  onCreate: () => Promise<void>;
}) {
  const { locale, t, toggleLocale } = useI18n();
  const existingWorkspaces = workspaces.filter((item) => item.exists);
  return (
    <div className="workspace-start">
      <header className="start-header">
        <span className="start-brand">
          <Columns3 size={20} />
          <strong>Parallel Codex</strong>
        </span>
        <IconButton
          label={locale === "zh-CN" ? t("切换到 English") : t("切换到中文")}
          icon={Languages}
          compact
          onClick={toggleLocale}
        />
      </header>
      <main>
        <div className="start-title">
          <span>
            <strong>{t("选择工程")}</strong>
            <small>{t("代码和文件所在的位置；也可以从空文件夹开始。")}</small>
          </span>
          <div className="start-actions">
            <button className="command-button primary" onClick={() => void onCreate()}>
              <FolderPlus size={16} /> {t("新建工程")}
            </button>
            <button className="command-button" onClick={() => void onChoose()}>
              <FolderOpen size={16} /> {t("打开已有工程")}
            </button>
          </div>
        </div>
        {error ? <div className="start-error"><AlertCircle size={15} /> {error}</div> : null}
        {existingWorkspaces.length > 0 ? <div className="start-section-label">{t("最近使用")}</div> : null}
        <div className="workspace-rows">
          {existingWorkspaces.map((item) => (
            <button key={item.path} onClick={() => void onOpen(item.path)}>
              <FolderOpen size={17} />
              <span><strong>{item.name}</strong><small>{item.path}</small></span>
              <ChevronRight size={16} />
            </button>
          ))}
          {existingWorkspaces.length === 0 ? (
            <div className="start-empty">
              <FolderOpen size={24} aria-hidden="true" />
              <strong>{t("还没有工程")}</strong>
              <span>{t("新建空工程或打开已有工程后即可开始。")}</span>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}

function Splash({ label }: { label: string }) {
  return <div className="splash"><Columns3 size={24} /><LoaderCircle size={17} className="spin" /><span>{label}</span></div>;
}

function EmptyState({
  icon: Icon,
  label,
  detail
}: {
  icon: typeof Activity;
  label: string;
  detail?: string;
}) {
  return (
    <div className="empty-state">
      <Icon size={25} />
      <strong>{label}</strong>
      {detail ? <span>{detail}</span> : null}
    </div>
  );
}

function IconButton({
  label,
  icon: Icon,
  onClick,
  disabled,
  compact,
  danger,
  spinning
}: {
  label: string;
  icon: typeof Activity;
  onClick?: () => void;
  disabled?: boolean;
  compact?: boolean;
  danger?: boolean;
  spinning?: boolean;
}) {
  return (
    <button
      className={`icon-button ${compact ? "compact" : ""} ${danger ? "danger" : ""}`}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={compact ? 14 : 16} className={spinning ? "spin" : ""} />
    </button>
  );
}

function StatusDot({ state }: { state: string }) {
  const { t } = useI18n();
  return <span className={`status-dot ${stateTone(state)}`} title={localizedToken(t, state)} />;
}

function newestActiveRun(runs: RunView[]): RunView | null {
  return runs.find((run) => !["completed", "failed", "cancelled"].includes(run.status)) ?? null;
}

function uniqueWorkspaces(
  current: WorkspaceSummary,
  choices: WorkspaceSummary[]
): WorkspaceSummary[] {
  const ordered = [current, ...choices.filter((item) => item.exists)];
  return ordered.filter((item, index) => ordered.findIndex((candidate) => candidate.path === item.path) === index);
}

function rolesForScope(snapshot: WorkspaceSnapshot, scope: RoleConfigurationScope): RoleExecutionSelection {
  const configured = scope === "future"
    ? snapshot.roles.future
    : scope === "next"
      ? snapshot.roles.next ?? snapshot.roles.future
      : snapshot.roles.task ?? snapshot.roles.future;
  return Object.fromEntries(configurableRoles.map((role) => [role, { ...configured[role] }])) as RoleExecutionSelection;
}

function roleDescription(role: ConfigurableRole, t: Translator): string {
  if (role === "main") return t("快速问答");
  if (role === "judge") return t("需求梳理与验收");
  if (role === "actor") return t("功能实现");
  return t("审查与验证");
}

function setupIssueLabel(issue: DesktopSetupIssue, t: Translator): string {
  if (issue.kind === "workspace-permissions") {
    return t("工作区不可写");
  }
  if (issue.kind === "missing-command") {
    return t("{name} 命令未安装", { name: issue.subject });
  }
  if (issue.kind === "authentication") {
    return t("Codex 尚未登录");
  }
  if (issue.kind === "missing-environment") {
    return t("缺少环境变量 {name}", { name: issue.subject });
  }
  if (issue.kind === "incompatible-command") {
    return t("{name} 与当前配置不兼容", { name: issue.subject });
  }
  if (issue.kind === "proxy") {
    return t("配置的代理无法连接");
  }
  return t("运行环境检查失败");
}

function workerDisplayTitle(worker: WorkerDetail, t: Translator): string {
  return worker.featureTitle?.trim() || roleDescription(worker.role, t);
}

function groupWorkersByTurn(workers: WorkerDetail[]): Array<{
  turnId: string;
  workers: WorkerDetail[];
}> {
  const groups = new Map<string, WorkerDetail[]>();
  for (const worker of workers) {
    const group = groups.get(worker.turnId);
    if (group) group.push(worker);
    else groups.set(worker.turnId, [worker]);
  }
  return [...groups].map(([turnId, groupedWorkers]) => ({
    turnId,
    workers: groupedWorkers
  }));
}

function workerTurnLabel(turnId: string, t: Translator): string {
  const turnNumber = Number(turnId);
  return Number.isFinite(turnNumber)
    ? t("第 {turn} 轮", { turn: turnNumber })
    : t("轮次 {turn}", { turn: turnId });
}

function workerDisplayMeta(
  worker: WorkerDetail,
  t: Translator,
  {
    sessionResumed = false,
    continuity = null,
    includeRole = true,
    includeTurn = true
  }: {
    sessionResumed?: boolean;
    continuity?: WorkerRunContinuity | null;
    includeRole?: boolean;
    includeTurn?: boolean;
  } = {}
): string {
  return [
    includeRole ? localizedToken(t, worker.role) : null,
    worker.engine,
    worker.model || null,
    continuity ? t("第 {run}/{total} 次", {
      run: continuity.runNumber,
      total: continuity.runCount
    }) : null,
    includeTurn ? workerTurnLabel(worker.turnId, t) : null,
    sessionResumed ? t("已恢复会话") : null
  ].filter(Boolean).join(" · ");
}

function workerGroupShouldStayOpen(state: WorkerDetail["state"]): boolean {
  return ["starting", "running", "waiting", "failed", "cancelled"].includes(state);
}

function latestAttentionWorker(workers: WorkerDetail[]): WorkerDetail | null {
  for (let index = workers.length - 1; index >= 0; index -= 1) {
    const worker = workers[index];
    if (worker && taskNeedsAttention(worker.state)) return worker;
  }
  return null;
}

function taskNeedsAttention(state: string): boolean {
  return ["failed", "cancelled", "revision_needed"].includes(state);
}

function scopeDescription(scope: RoleConfigurationScope, t: Translator): string {
  if (scope === "next") return t("仅使用一次，执行后自动清除。");
  if (scope === "task") return t("用于当前任务的重试和后续轮次。");
  return t("作为所有工作区中新任务的默认配置。");
}

function runLabel(
  run: RunView,
  t: Translator,
  taskState?: string
): string {
  if (run.status === "queued") return t("请求已排队");
  if (run.status === "cancelling") return t("正在停止请求");
  return run.kind === "handle-request"
    ? t("正在理解你的请求")
    : taskStateLabel(taskState ?? "running", t);
}

function chatTurnStatusLabel(status: ChatTurnStatus, t: Translator): string {
  if (status === "answered" || status === "completed") return t("已回答");
  if (status === "queued") return t("排队中");
  if (status === "running") return t("处理中");
  if (status === "cancelling") return t("正在停止");
  if (status === "cancelled") return t("已取消");
  if (status === "failed") return t("失败");
  return t("暂无最终回复");
}

function chatTurnTone(status: ChatTurnStatus): string {
  if (status === "answered" || status === "completed") return "success";
  if (status === "failed" || status === "cancelled") return "danger";
  if (status === "unanswered") return "muted";
  return "active";
}

function stateTone(state: string): string {
  if (["done", "approved", "completed", "critic_done", "actor_done"].includes(state)) return "success";
  if (["failed", "cancelled"].includes(state)) return "danger";
  if (["paused", "revision_needed", "waiting"].includes(state)) return "warning";
  if (["running", "starting", "queued", "routed", "judging", "ready_for_pair", "actor_running", "critic_running", "integrating", "verifying"].includes(state)) return "active";
  return "muted";
}

function isFeatureActive(state: string): boolean {
  return !["approved", "failed", "cancelled", "paused"].includes(state);
}

function shortTime(value: string, locale: Locale): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

function shortDateTime(value: string, locale: Locale): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function compact(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
