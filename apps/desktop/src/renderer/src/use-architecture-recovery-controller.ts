import {
  useCallback,
  useEffect,
  useRef,
  useState
} from "react";
import {
  ArchitectureRecoveryController,
  ArchitectureRecoveryStateError,
  architectureCandidateFingerprint,
  architectureRecoveryLifecycleSignal,
  idleArchitectureRecoveryStatus,
  sameArchitectureRecoveryStatus,
  type ArchitectureRecoveryStatus
} from "./architecture-recovery-controller.js";
import {
  architectureRunCompletionSignal,
  type ArchitectureReviewAttention
} from "./architecture-view-model.js";
import type { RunView, TaskSnapshot } from "./types.js";

export function useArchitectureRecoveryController({
  workspace,
  runs,
  task,
  hasActiveRun,
  onAttentionChange,
  onReviewReady,
  onError
}: {
  workspace: string | null;
  runs: RunView[];
  task: TaskSnapshot | null;
  hasActiveRun: boolean;
  onAttentionChange: (attention: ArchitectureReviewAttention | null) => void;
  onReviewReady: () => void;
  onError: (message: string) => void;
}): {
  status: ArchitectureRecoveryStatus;
  revision: number;
  retry: () => void;
} {
  const controllerRef = useRef<ArchitectureRecoveryController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new ArchitectureRecoveryController(window.parallelCodex);
  }
  const [probeRevision, setProbeRevision] = useState(0);
  const [statusRecord, setStatusRecord] = useState<ArchitectureRecoveryStatus>(
    idleArchitectureRecoveryStatus(null)
  );
  const [recoveryRevisionRecord, setRecoveryRevisionRecord] = useState({
    workspace: null as string | null,
    revision: 0
  });
  const requestRef = useRef(0);
  const runCompletionRef = useRef<{
    workspace: string;
    signal: string;
  } | null>(null);
  const candidateFingerprintRef = useRef<{
    workspace: string;
    fingerprint: string;
  } | null>(null);
  const runsRef = useRef(runs);
  const taskRef = useRef(task);
  const hasActiveRunRef = useRef(hasActiveRun);
  const callbacksRef = useRef({ onAttentionChange, onReviewReady, onError });
  runsRef.current = runs;
  taskRef.current = task;
  hasActiveRunRef.current = hasActiveRun;
  callbacksRef.current = { onAttentionChange, onReviewReady, onError };

  const lifecycleSignal = architectureRecoveryLifecycleSignal(runs);
  const retry = useCallback(() => {
    setProbeRevision((current) => current + 1);
  }, []);

  useEffect(() => {
    if (!workspace) {
      setStatusRecord(idleArchitectureRecoveryStatus(null));
      callbacksRef.current.onAttentionChange(null);
      return;
    }
    const currentWorkspace = workspace;
    const currentRuns = runsRef.current;
    const runCompletionSignal = architectureRunCompletionSignal(currentRuns);
    const previousRunCompletionSignal =
      runCompletionRef.current?.workspace === currentWorkspace
        ? runCompletionRef.current.signal
        : null;
    runCompletionRef.current = {
      workspace: currentWorkspace,
      signal: runCompletionSignal
    };
    const request = requestRef.current + 1;
    requestRef.current = request;
    let active = true;
    let recoveryTimer: number | null = null;
    let lastKnownStatus = idleArchitectureRecoveryStatus(currentWorkspace);

    void controllerRef.current!.run({
      workspace: currentWorkspace,
      runs: currentRuns,
      task: taskRef.current,
      previousRunCompletionSignal,
      runCompletionSignal,
      hasActiveRun: hasActiveRunRef.current
    }, (nextStatus) => {
      lastKnownStatus = nextStatus;
      if (active && requestRef.current === request) {
        setStatusRecord((current) => (
          sameArchitectureRecoveryStatus(current, nextStatus)
            ? current
            : nextStatus
        ));
      }
    }, () => active && requestRef.current === request).then((result) => {
      if (!active || requestRef.current !== request) return;
      setStatusRecord((current) => (
        sameArchitectureRecoveryStatus(current, result.status)
          ? current
          : result.status
      ));
      callbacksRef.current.onAttentionChange(result.attention);

      const fingerprint = architectureCandidateFingerprint(result.update);
      const previousFingerprint = candidateFingerprintRef.current;
      const changed = previousFingerprint?.workspace === currentWorkspace
        && previousFingerprint.fingerprint !== fingerprint;
      candidateFingerprintRef.current = {
        workspace: currentWorkspace,
        fingerprint
      };
      if (result.finalized || changed) {
        setRecoveryRevisionRecord((current) => ({
          workspace: currentWorkspace,
          revision: current.workspace === currentWorkspace
            ? current.revision + 1
            : 1
        }));
      }

      if (
        (
          result.finalized
          || (
            previousRunCompletionSignal !== null
            && previousRunCompletionSignal !== runCompletionSignal
          )
        )
        && result.attention
        && result.attention.kind !== "candidate-generating"
      ) {
        callbacksRef.current.onReviewReady();
      }
      if (result.recoveryDelay !== null) {
        recoveryTimer = window.setTimeout(
          retry,
          Math.max(25, result.recoveryDelay)
        );
      }
    }).catch((cause) => {
      if (!active || requestRef.current !== request) return;
      const message = errorMessage(cause);
      const sourceStatus = cause instanceof ArchitectureRecoveryStateError
        ? cause.status
        : lastKnownStatus;
      const failedStatus: ArchitectureRecoveryStatus = {
        ...sourceStatus,
        workspace: currentWorkspace,
        phase: "failed",
        retryAt: null,
        error: message
      };
      setStatusRecord(failedStatus);
      callbacksRef.current.onError(message);
    });

    return () => {
      active = false;
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer);
    };
  }, [lifecycleSignal, probeRevision, retry, workspace]);

  return {
    status: statusRecord.workspace === workspace
      ? statusRecord
      : idleArchitectureRecoveryStatus(workspace),
    revision: recoveryRevisionRecord.workspace === workspace
      ? recoveryRevisionRecord.revision
      : 0,
    retry
  };
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
