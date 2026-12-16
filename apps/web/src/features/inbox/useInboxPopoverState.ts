import type { AuditBatchId, BatchRollbackConflict, DocumentId } from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";

export interface RollbackConflictPrompt {
  readonly batchId: AuditBatchId;
  readonly conflicts: readonly BatchRollbackConflict[];
}

/** Manages transient inbox popovers, dialogs, rollback conflict prompts, and item exit animations. */
export function useInboxPopoverState({
  invalidateAllTriageQueries,
}: {
  readonly invalidateAllTriageQueries: (docId?: DocumentId) => void;
}) {
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [snoozePopoverOpen, setSnoozePopoverOpen] = useState(false);
  const [customSnoozeDate, setCustomSnoozeDate] = useState("");
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [rollbackConflictPrompt, setRollbackConflictPrompt] =
    useState<RollbackConflictPrompt | null>(null);
  const [exitingItemIds, setExitingItemIds] = useState<ReadonlySet<string>>(() => new Set());
  const exitTimersRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const timers = exitTimersRef.current;
    return () => {
      for (const timerId of timers) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const animateTriageExit = useCallback(
    (itemId: string, docId?: DocumentId, opts?: { readonly skipInvalidate?: boolean | undefined }) => {
      setExitingItemIds((prev) => new Set(prev).add(itemId));
      const timerId = window.setTimeout(() => {
        exitTimersRef.current.delete(timerId);
        setExitingItemIds((prev) => {
          const next = new Set(prev);
          next.delete(itemId);
          return next;
        });
        if (!opts?.skipInvalidate) invalidateAllTriageQueries(docId);
      }, 150);
      exitTimersRef.current.add(timerId);
    },
    [invalidateAllTriageQueries],
  );

  return {
    moveMenuOpen,
    setMoveMenuOpen,
    snoozePopoverOpen,
    setSnoozePopoverOpen,
    customSnoozeDate,
    setCustomSnoozeDate,
    dispatchTarget,
    setDispatchTarget,
    rollbackConflictPrompt,
    setRollbackConflictPrompt,
    exitingItemIds,
    animateTriageExit,
  };
}
