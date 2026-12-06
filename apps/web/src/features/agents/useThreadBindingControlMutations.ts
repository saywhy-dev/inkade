import type {
  AdeThreadBinding,
  AgentApprovalDecision,
  AgentSteeringMode,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { toastManager } from "@inkade/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useLayoutEffect, useRef } from "react";

export interface ThreadBindingNotifier {
  readonly success: (title: string) => void;
  readonly error: (title: string, error?: unknown) => void;
}

const FALLBACK_NOTIFIER: ThreadBindingNotifier = {
  success: (title) => toastManager.add({ title, type: "success", timeout: 3000 }),
  error: (title, error) =>
    toastManager.add({
      title,
      description: error instanceof Error ? error.message : typeof error === "string" ? error : undefined,
      type: "error",
      timeout: 5000,
    }),
};

export interface UseThreadBindingControlMutationsOptions {
  readonly setRecentApprovalIds?:
    | React.Dispatch<React.SetStateAction<ReadonlySet<ThreadBindingId>>>
    | undefined;
  readonly setSteeringDraftById?:
    | React.Dispatch<React.SetStateAction<Readonly<Record<ThreadBindingId, string>>>>
    | undefined;
  readonly onAfterMutation?: (() => void) | undefined;
  readonly notifier?: ThreadBindingNotifier | undefined;
}

export interface ApproveBindingInput {
  readonly bindingId: ThreadBindingId;
  readonly approvalId?: string | undefined;
  readonly decision: AgentApprovalDecision;
  readonly note?: string | undefined;
}

export interface SteerBindingInput {
  readonly bindingId: ThreadBindingId;
  readonly text: string;
  readonly mode: AgentSteeringMode;
}

/**
 * Shared control-room mutations for approving, undoing approval, steering, marking read,
 * and unbinding `AdeThreadBinding` records across Daily and Inbox surfaces.
 */
export function useThreadBindingControlMutations({
  setRecentApprovalIds,
  setSteeringDraftById,
  onAfterMutation,
  notifier = FALLBACK_NOTIFIER,
}: UseThreadBindingControlMutationsOptions = {}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const callbacksRef = useRef({
    setRecentApprovalIds,
    setSteeringDraftById,
    onAfterMutation,
    notifier,
  });
  useLayoutEffect(() => {
    callbacksRef.current = {
      setRecentApprovalIds,
      setSteeringDraftById,
      onAfterMutation,
      notifier,
    };
  }, [notifier, onAfterMutation, setRecentApprovalIds, setSteeringDraftById]);

  const patchBindingCaches = useCallback(
    (updated: AdeThreadBinding) => {
      queryClient.setQueriesData<readonly AdeThreadBinding[]>(
        { queryKey: inkadeQueryKeys.threadBindingsPrefix() },
        (prev) => (prev ? prev.map((binding) => (binding.id === updated.id ? updated : binding)) : prev),
      );
    },
    [queryClient],
  );

  const approveBindingMutation = useMutation({
    mutationFn: (vars: ApproveBindingInput) =>
      client.threadBindings.approve(vars.bindingId, {
        ...(vars.approvalId ? { approvalId: vars.approvalId } : {}),
        decision: vars.decision,
        ...(vars.note ? { note: vars.note } : {}),
      }),
    onSuccess: (updated, vars) => {
      patchBindingCaches(updated);
      callbacksRef.current.setRecentApprovalIds?.((prev) => new Set(prev).add(vars.bindingId));
      callbacksRef.current.onAfterMutation?.();
      callbacksRef.current.notifier.success(t("agentControl.approvalSuccessToast"));
    },
    onError: (err) => {
      // Stale prompt IDs are the common cause of approval errors; refresh pending state.
      callbacksRef.current.onAfterMutation?.();
      callbacksRef.current.notifier.error(t("agentControl.approvalFailedToast"), err);
    },
  });

  const undoApprovalMutation = useMutation({
    mutationFn: async (binding: AdeThreadBinding) => {
      if (!binding.pendingApproval) return binding;
      return client.threadBindings.update(binding.id, {
        status: "waiting_input",
        pendingApproval: {
          ...binding.pendingApproval,
          decision: null,
          decisionNote: null,
          decidedAt: null,
        },
      });
    },
    onSuccess: (updated, binding) => {
      patchBindingCaches(updated);
      callbacksRef.current.setRecentApprovalIds?.((prev) => {
        const next = new Set(prev);
        next.delete(binding.id);
        return next;
      });
      callbacksRef.current.onAfterMutation?.();
      callbacksRef.current.notifier.success(t("agentControl.approvalUndoToast"));
    },
    onError: (err) => callbacksRef.current.notifier.error(t("agentControl.approvalFailedToast"), err),
  });

  const steerBindingMutation = useMutation({
    mutationFn: (vars: SteerBindingInput) =>
      client.threadBindings.steer(vars.bindingId, {
        text: vars.text,
        mode: vars.mode,
      }),
    onSuccess: (_data, vars) => {
      callbacksRef.current.setSteeringDraftById?.((prev) => ({ ...prev, [vars.bindingId]: "" }));
      callbacksRef.current.onAfterMutation?.();
      callbacksRef.current.notifier.success(t("agentControl.steeringSentToast"));
    },
    onError: (err) => callbacksRef.current.notifier.error(t("agentControl.steeringFailedToast"), err),
  });

  const markBindingReadMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) =>
      client.threadBindings.update(bindingId, { unreadResult: false }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.threadBindingsPrefix() });
      callbacksRef.current.onAfterMutation?.();
    },
    onError: (err) => callbacksRef.current.notifier.error(t("daily.markReadFailed"), err),
  });

  const unbindMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) => client.threadBindings.delete(bindingId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.threadBindingsPrefix() });
      callbacksRef.current.onAfterMutation?.();
      callbacksRef.current.notifier.success(t("daily.unboundAde"));
    },
    onError: (err) => callbacksRef.current.notifier.error(t("daily.unbindFailed"), err),
  });

  return {
    patchBindingCaches,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
    markBindingReadMutation,
    unbindMutation,
  };
}
