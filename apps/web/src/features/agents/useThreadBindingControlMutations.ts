import type {
  AdeThreadBinding,
  AgentApprovalDecision,
  AgentSteeringMode,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeMutation, useUndoThreadApprovalMutation } from "@inkade/sdk/react";
import { toastManager } from "@inkade/ui";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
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

function patchBindingInCaches(queryClient: QueryClient, updated: AdeThreadBinding): void {
  queryClient.setQueriesData<readonly AdeThreadBinding[]>(
    { queryKey: inkadeQueryKeys.threadBindingsPrefix() },
    (prev) => (prev ? prev.map((binding) => (binding.id === updated.id ? updated : binding)) : prev),
  );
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
  const queryClient = useQueryClient();

  const callbacksRef = useRef({
    setRecentApprovalIds,
    setSteeringDraftById,
    onAfterMutation,
    notifier,
  });
  useLayoutEffect(() => {
    callbacksRef.current = { setRecentApprovalIds, setSteeringDraftById, onAfterMutation, notifier };
  }, [notifier, onAfterMutation, setRecentApprovalIds, setSteeringDraftById]);

  const patchBindingCaches = useCallback(
    (updated: AdeThreadBinding) => patchBindingInCaches(queryClient, updated),
    [queryClient],
  );

  const approveBindingMutation = useInkadeMutation<AdeThreadBinding, ApproveBindingInput>(
    {
      mutationFn: (client, vars) =>
        client.threadBindings.approve(vars.bindingId, {
          ...(vars.approvalId ? { approvalId: vars.approvalId } : {}),
          decision: vars.decision,
          ...(vars.note ? { note: vars.note } : {}),
        }),
      onSuccessInvalidate: ({ data, queryClient: qc }) => {
        patchBindingInCaches(qc, data);
        return [];
      },
    },
    {
      onSuccess: (_updated, vars) => {
        callbacksRef.current.setRecentApprovalIds?.((prev) => new Set(prev).add(vars.bindingId));
        callbacksRef.current.onAfterMutation?.();
        callbacksRef.current.notifier.success(t("agentControl.approvalSuccessToast"));
      },
      onError: (err) => {
        callbacksRef.current.onAfterMutation?.();
        callbacksRef.current.notifier.error(t("agentControl.approvalFailedToast"), err);
      },
    },
  );

  const undoApprovalMutation = useUndoThreadApprovalMutation({
    onSuccess: (_updated, binding) => {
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

  const steerBindingMutation = useInkadeMutation<AdeThreadBinding, SteerBindingInput>(
    {
      mutationFn: (client, vars) =>
        client.threadBindings.steer(vars.bindingId, { text: vars.text, mode: vars.mode }),
    },
    {
      onSuccess: (_data, vars) => {
        callbacksRef.current.setSteeringDraftById?.((prev) => ({ ...prev, [vars.bindingId]: "" }));
        callbacksRef.current.onAfterMutation?.();
        callbacksRef.current.notifier.success(t("agentControl.steeringSentToast"));
      },
      onError: (err) => callbacksRef.current.notifier.error(t("agentControl.steeringFailedToast"), err),
    },
  );

  const markBindingReadMutation = useInkadeMutation<AdeThreadBinding, ThreadBindingId>(
    {
      mutationFn: (client, bindingId) =>
        client.threadBindings.update(bindingId, { unreadResult: false }),
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.threadBindingChanged(qc),
    },
    {
      onSuccess: () => callbacksRef.current.onAfterMutation?.(),
      onError: (err) => callbacksRef.current.notifier.error(t("daily.markReadFailed"), err),
    },
  );

  const unbindMutation = useInkadeMutation<void, ThreadBindingId>(
    {
      mutationFn: (client, bindingId) => client.threadBindings.delete(bindingId),
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.threadBindingChanged(qc),
    },
    {
      onSuccess: () => {
        callbacksRef.current.onAfterMutation?.();
        callbacksRef.current.notifier.success(t("daily.unboundAde"));
      },
      onError: (err) => callbacksRef.current.notifier.error(t("daily.unbindFailed"), err),
    },
  );

  return {
    patchBindingCaches,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
    markBindingReadMutation,
    unbindMutation,
  };
}
