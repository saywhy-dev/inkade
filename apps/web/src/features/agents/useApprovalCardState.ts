import type { AgentApprovalDecision, AgentPendingApproval } from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isImeEvent,
  useAppShortcut,
} from "../../lib/shortcuts.ts";
import { computeRemainingApprovalMs } from "./ApprovalResolvedRow.tsx";

export interface ApprovalKeyEventLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: Pick<KeyboardEvent, "isComposing" | "keyCode"> | undefined;
  readonly defaultPrevented: boolean;
  readonly target: EventTarget | null;
  preventDefault: () => void;
}

interface AdjustDraftState {
  readonly adjusting: boolean;
  readonly note: string;
  readonly error: string | null;
}

interface UseApprovalCardStateInput {
  readonly approval: AgentPendingApproval;
  readonly onDecision: (decision: AgentApprovalDecision, note?: string) => void | Promise<unknown>;
  readonly onUndo?: (() => void | Promise<unknown>) | undefined;
  readonly autoFocusShortcuts: boolean;
  readonly pending: boolean;
}

function useHonestApprovalCountdown(
  approval: AgentPendingApproval,
  resolvedDecision: AgentApprovalDecision | null,
  onSyncResolution: (next: {
    readonly decision: AgentApprovalDecision | null;
    readonly note: string | null;
  }) => void,
): number | null {
  const [remainingMs, setRemainingMs] = useState<number | null>(() =>
    computeRemainingApprovalMs(approval.expiresAt),
  );
  const syncedSnapshotRef = useRef({
    id: approval.id,
    expiresAt: approval.expiresAt,
    decision: approval.decision,
    decisionNote: approval.decisionNote,
  });

  useEffect(() => {
    const prev = syncedSnapshotRef.current;
    if (
      prev.id === approval.id &&
      prev.expiresAt === approval.expiresAt &&
      prev.decision === approval.decision &&
      prev.decisionNote === approval.decisionNote
    ) {
      return;
    }
    syncedSnapshotRef.current = {
      id: approval.id,
      expiresAt: approval.expiresAt,
      decision: approval.decision,
      decisionNote: approval.decisionNote,
    };
    setRemainingMs(computeRemainingApprovalMs(approval.expiresAt));
    if (approval.decision !== undefined) {
      onSyncResolution({ decision: approval.decision ?? null, note: approval.decisionNote ?? null });
    }
  }, [approval.id, approval.expiresAt, approval.decision, approval.decisionNote, onSyncResolution]);

  const expiresAt = approval.expiresAt ?? null;
  useEffect(() => {
    if (!expiresAt || resolvedDecision) return;
    const tick = (): void => setRemainingMs(computeRemainingApprovalMs(expiresAt));
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [expiresAt, resolvedDecision]);

  return remainingMs;
}

export function useApprovalCardState({
  approval,
  onDecision,
  onUndo,
  autoFocusShortcuts,
  pending,
}: UseApprovalCardStateInput) {
  const adjustInputRef = useRef<HTMLInputElement | null>(null);
  const [adjustState, setAdjustState] = useState<AdjustDraftState>({
    adjusting: false,
    note: "",
    error: null,
  });
  const [localResolution, setLocalResolution] = useState<{
    readonly decision: AgentApprovalDecision | null;
    readonly note: string | null;
  }>({ decision: null, note: null });

  const resolvedDecision = approval.decision ?? localResolution.decision;
  const resolvedNote = approval.decisionNote ?? localResolution.note;
  const remainingMs = useHonestApprovalCountdown(
    approval,
    resolvedDecision,
    setLocalResolution,
  );
  const expired = remainingMs !== null && remainingMs === 0;

  useEffect(() => {
    if (adjustState.adjusting) adjustInputRef.current?.focus();
  }, [adjustState.adjusting]);

  const commitDecision = useCallback(
    (decision: AgentApprovalDecision, note?: string) => {
      if (pending || expired || resolvedDecision) return;
      setLocalResolution({ decision, note: note ?? null });
      setAdjustState({ adjusting: false, note: "", error: null });
      void Promise.resolve(onDecision(decision, note)).catch((_err: unknown) => {
        setLocalResolution({ decision: null, note: null });
      });
    },
    [expired, onDecision, pending, resolvedDecision],
  );

  const handleUndo = useCallback(() => {
    if (pending) return;
    setLocalResolution({ decision: null, note: null });
    void onUndo?.();
  }, [onUndo, pending]);

  const handleApprovalKeyDown = useCallback(
    (event: ApprovalKeyEventLike, isGlobalListener: boolean) => {
      const isIme =
        (event.nativeEvent ? isImeEvent(event.nativeEvent) : false) ||
        isImeEvent({ isComposing: Boolean(event.isComposing), keyCode: event.keyCode ?? 0 });
      if (resolvedDecision || expired || isIme) return;
      if (isGlobalListener !== autoFocusShortcuts) return;

      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        if (
          isGlobalListener &&
          (isEditableEventTarget(event.target) || event.defaultPrevented || hasActiveOverlayInDom())
        ) {
          return;
        }
        event.preventDefault();
        const noteValue = adjustState.note.trim();
        const useAdjust = adjustState.adjusting && Boolean(noteValue);
        commitDecision(useAdjust ? "adjusted" : "approved", useAdjust ? noteValue : undefined);
        return;
      }

      if (event.key === "Escape") {
        if (isGlobalListener && (isEditableEventTarget(event.target) || event.defaultPrevented || hasActiveOverlayInDom())) {
          return;
        }
        event.preventDefault();
        if (adjustState.adjusting) {
          setAdjustState((prev) => ({ ...prev, adjusting: false }));
        } else {
          commitDecision("denied");
        }
      }
    },
    [adjustState.adjusting, adjustState.note, autoFocusShortcuts, commitDecision, expired, resolvedDecision],
  );

  const handleGlobalKeyDown = useCallback(
    (event: KeyboardEvent) => {
      handleApprovalKeyDown(event, true);
    },
    [handleApprovalKeyDown],
  );

  useAppShortcut({
    enabled: autoFocusShortcuts && !resolvedDecision && !expired,
    skipDefaultPrevented: false,
    ignoreTargets: "none",
    ignoreWhenOverlayOpen: false,
    onKeyDown: handleGlobalKeyDown,
  });

  return {
    adjustInputRef,
    adjustState,
    setAdjustState,
    expired,
    remainingMs,
    resolvedDecision,
    resolvedNote,
    commitDecision,
    handleUndo,
    handleApprovalKeyDown,
  };
}
