import type { AuditBatchId, BatchRollbackConflict, DocumentId } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface RollbackConflictPrompt {
  readonly batchId: AuditBatchId;
  readonly conflicts: readonly BatchRollbackConflict[];
}

/** Wraps a mutation to resolve and bind `itemId` eagerly at invocation time. */
export function useBoundItemMutation<TData, TArg, TVars>(
  base: UseMutationResult<TData, Error, TVars>,
  resolveVars: (arg: TArg) => TVars,
) {
  const { mutate: baseMutate, mutateAsync: baseMutateAsync } = base;
  const mutate = useCallback(
    (arg: TArg, options?: Parameters<typeof baseMutate>[1]) => {
      if (options !== undefined) baseMutate(resolveVars(arg), options);
      else baseMutate(resolveVars(arg));
    },
    [baseMutate, resolveVars],
  );
  const mutateAsync = useCallback(
    (arg: TArg, options?: Parameters<typeof baseMutateAsync>[1]) =>
      options !== undefined
        ? baseMutateAsync(resolveVars(arg), options)
        : baseMutateAsync(resolveVars(arg)),
    [baseMutateAsync, resolveVars],
  );
  return useMemo(() => ({ ...base, mutate, mutateAsync }), [base, mutate, mutateAsync]);
}

/** Provides a stable query invalidation callback across all inbox triage data sources. */
export function useInboxQueryInvalidator() {
  const queryClient = useQueryClient();
  return useCallback(
    (docId?: DocumentId) => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      if (docId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(docId) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(docId) });
      }
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "thread-bindings"] });
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "audit-batches"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.briefingJobs() });
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "briefing-runs"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    },
    [queryClient],
  );
}

/** Shows a toast with an undo action when supported by the notifier, falling back to a plain success toast. */
export function notifyWithUndo(title: string, onUndo: () => Promise<void>, description?: string): void {
  const opts = { title, ...(description !== undefined ? { description } : {}), onUndo };
  if (inkadeNotifier.withUndo) inkadeNotifier.withUndo(opts);
  else inkadeNotifier.success(title, description);
}

/** Manages transient inbox popovers, dialogs, rollback conflict prompts, and item exit animations. */
export function useInboxPopoverState({
  todayStr,
  invalidateAllTriageQueries,
}: {
  readonly todayStr: string;
  readonly invalidateAllTriageQueries: (docId?: DocumentId) => void;
}) {
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [snoozePopoverOpen, setSnoozePopoverOpen] = useState(false);
  const [customSnoozeDate, setCustomSnoozeDate] = useState(todayStr);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [rollbackConflictPrompt, setRollbackConflictPrompt] =
    useState<RollbackConflictPrompt | null>(null);
  const [exitingItemIds, setExitingItemIds] = useState<ReadonlySet<string>>(() => new Set());

  const animateTriageExit = useCallback(
    (itemId: string, docId?: DocumentId) => {
      setExitingItemIds((prev) => new Set(prev).add(itemId));
      window.setTimeout(() => {
        setExitingItemIds((prev) => {
          const next = new Set(prev);
          next.delete(itemId);
          return next;
        });
        invalidateAllTriageQueries(docId);
      }, 150);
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
