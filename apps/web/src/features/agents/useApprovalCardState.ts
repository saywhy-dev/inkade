import type { AgentApprovalDecision, AgentPendingApproval } from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import { hasActiveOverlayInDom } from "../../lib/shortcuts.ts";
import { computeRemainingApprovalMs, stepApprovalCountdown } from "./ApprovalResolvedRow.tsx";

export interface ApprovalKeyEventLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly isComposing?: boolean;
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

function isEditableEventTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el?.isContentEditable,
  );
}

function useApprovalSyncAndCountdown(
  approval: AgentPendingApproval,
  isPaused: boolean,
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

  const hasExpiry = remainingMs !== null && remainingMs > 0;
  useEffect(() => {
    if (!hasExpiry || isPaused || resolvedDecision) return;
    const timer = setInterval(() => {
      setRemainingMs((prev) =>
        prev === null ? null : stepApprovalCountdown({ remainingMs: prev, paused: false }, 1000).remainingMs,
      );
    }, 1000);
    return () => clearInterval(timer);
  }, [hasExpiry, isPaused, resolvedDecision]);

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
  const [interaction, setInteraction] = useState({ hovered: false, focusedWithin: false });
  const [localResolution, setLocalResolution] = useState<{
    readonly decision: AgentApprovalDecision | null;
    readonly note: string | null;
  }>({ decision: null, note: null });

  const isPaused = interaction.hovered || interaction.focusedWithin;
  const resolvedDecision = approval.decision ?? localResolution.decision;
  const resolvedNote = approval.decisionNote ?? localResolution.note;
  const remainingMs = useApprovalSyncAndCountdown(
    approval,
    isPaused,
    resolvedDecision,
    setLocalResolution,
  );
  const expired = remainingMs === 0;

  useEffect(() => {
    if (adjustState.adjusting) adjustInputRef.current?.focus();
  }, [adjustState.adjusting]);

  const commitDecision = useCallback(
    (decision: AgentApprovalDecision, note?: string) => {
      if (pending || expired) return;
      setLocalResolution({ decision, note: note ?? null });
      setAdjustState({ adjusting: false, note: "", error: null });
      void Promise.resolve(onDecision(decision, note)).catch((_err: unknown) => {
        setLocalResolution({ decision: null, note: null });
      });
    },
    [expired, onDecision, pending],
  );

  const handleUndo = useCallback(() => {
    if (pending) return;
    setLocalResolution({ decision: null, note: null });
    void onUndo?.();
  }, [onUndo, pending]);

  const handleApprovalKeyDown = useCallback(
    (event: ApprovalKeyEventLike, isGlobalListener: boolean) => {
      if (resolvedDecision || event.isComposing) return;
      if (isGlobalListener !== autoFocusShortcuts) return;

      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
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
    [adjustState.adjusting, adjustState.note, autoFocusShortcuts, commitDecision, resolvedDecision],
  );

  useEventListener("keydown", (event: KeyboardEvent) => handleApprovalKeyDown(event, true));

  return {
    adjustInputRef,
    adjustState,
    setAdjustState,
    isPaused,
    expired,
    remainingMs,
    resolvedDecision,
    resolvedNote,
    setInteraction,
    commitDecision,
    handleUndo,
    handleApprovalKeyDown,
  };
}
