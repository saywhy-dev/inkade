import type {
  AdeThreadBinding,
  AgentApprovalDecision,
  AgentSteeringMode,
  PatchThreadBindingInput,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/sdk/react";
import type React from "react";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface UseThreadsMutationsInput {
  readonly isReadOnly: boolean;
  readonly setRecentApprovalIds: React.Dispatch<React.SetStateAction<ReadonlySet<ThreadBindingId>>>;
  readonly setSteeringDraftById: React.Dispatch<
    React.SetStateAction<Readonly<Record<ThreadBindingId, string>>>
  >;
}

function useThreadApprovalAndUndoMutations(
  isReadOnly: boolean,
  setRecentApprovalIds: React.Dispatch<React.SetStateAction<ReadonlySet<ThreadBindingId>>>,
) {
  const { t } = useInkadeTranslation();

  const approveBindingMutation = useInkadeMutation<
    AdeThreadBinding,
    {
      readonly id: ThreadBindingId;
      readonly approvalId?: string | undefined;
      readonly decision: AgentApprovalDecision;
      readonly note?: string | undefined;
    }
  >(
    {
      mutationFn: (client, vars) => {
        if (isReadOnly) throw new Error("Read-only mode");
        return client.threadBindings.approve(vars.id, {
          ...(vars.approvalId ? { approvalId: vars.approvalId } : {}),
          decision: vars.decision,
          ...(vars.note ? { note: vars.note } : {}),
        });
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.threadBindingChanged(queryClient),
    },
    {
      onSuccess: (_data, vars) => {
        setRecentApprovalIds((prev) => new Set(prev).add(vars.id));
        inkadeNotifier.success(t("agentControl.approvalSuccessToast"));
      },
      onError: (err) => inkadeNotifier.error(t("agentControl.approvalFailedToast"), err),
    },
  );

  const undoApprovalMutation = useInkadeMutation<AdeThreadBinding, AdeThreadBinding>(
    {
      mutationFn: async (client, binding) => {
        if (isReadOnly) throw new Error("Read-only mode");
        if (!binding.pendingApproval) return binding;
        return client.threadBindings.undoApproval(binding.id);
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.threadBindingChanged(queryClient),
    },
    {
      onSuccess: (_data, binding) => {
        setRecentApprovalIds((prev) => {
          const next = new Set(prev);
          next.delete(binding.id);
          return next;
        });
        inkadeNotifier.success(t("agentControl.approvalUndoToast"));
      },
      onError: (err) => inkadeNotifier.error(t("agentControl.approvalFailedToast"), err),
    },
  );

  return { approveBindingMutation, undoApprovalMutation };
}

export function useThreadsMutations({
  isReadOnly,
  setRecentApprovalIds,
  setSteeringDraftById,
}: UseThreadsMutationsInput) {
  const { t } = useInkadeTranslation();
  const { approveBindingMutation, undoApprovalMutation } = useThreadApprovalAndUndoMutations(
    isReadOnly,
    setRecentApprovalIds,
  );

  const updateBindingMutation = useInkadeMutation<
    AdeThreadBinding,
    {
      readonly id: ThreadBindingId;
      readonly patch: PatchThreadBindingInput;
    }
  >(
    {
      mutationFn: (client, vars) => {
        if (isReadOnly) throw new Error("Read-only mode");
        return client.threadBindings.update(vars.id, vars.patch);
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.threadBindingChanged(queryClient),
    },
    { onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err) },
  );

  const retryBindingMutation = useInkadeMutation<AdeThreadBinding, ThreadBindingId>(
    {
      mutationFn: (client, id) => {
        if (isReadOnly) throw new Error("Read-only mode");
        return client.threadBindings.retry(id);
      },
      onSuccessInvalidate: ({ queryClient }) => [
        ...inkadeInvalidations.threadBindingChanged(queryClient),
        ...inkadeInvalidations.wakeChanged(queryClient),
      ],
    },
    {
      onSuccess: () => inkadeNotifier.success(t("agentControl.threadsRetrySuccess")),
      onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
    },
  );

  const completeBindingMutation = useInkadeMutation<AdeThreadBinding, ThreadBindingId>(
    {
      mutationFn: (client, id) => {
        if (isReadOnly) throw new Error("Read-only mode");
        return client.threadBindings.complete(id);
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.threadBindingChanged(queryClient),
    },
    { onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err) },
  );

  const archiveBindingMutation = useInkadeMutation<AdeThreadBinding, ThreadBindingId>(
    {
      mutationFn: (client, id) => {
        if (isReadOnly) throw new Error("Read-only mode");
        return client.threadBindings.archive(id);
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.threadBindingChanged(queryClient),
    },
    { onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err) },
  );

  const steerBindingMutation = useInkadeMutation<
    AdeThreadBinding,
    { readonly bindingId: ThreadBindingId; readonly text: string; readonly mode: AgentSteeringMode }
  >(
    {
      mutationFn: (client, vars) => {
        if (isReadOnly) throw new Error("Read-only mode");
        return client.threadBindings.steer(vars.bindingId, { text: vars.text, mode: vars.mode });
      },
      onSuccessInvalidate: ({ queryClient }) => [
        ...inkadeInvalidations.threadBindingChanged(queryClient),
        ...inkadeInvalidations.wakeChanged(queryClient),
      ],
    },
    {
      onSuccess: (_data, vars) => {
        setSteeringDraftById((prev) => ({ ...prev, [vars.bindingId]: "" }));
        inkadeNotifier.success(t("agentControl.steeringSentToast"));
      },
      onError: (err) => inkadeNotifier.error(t("agentControl.steeringFailedToast"), err),
    },
  );

  const cancelBindingMutation = useInkadeMutation<AdeThreadBinding, ThreadBindingId>(
    {
      mutationFn: (client, id) => {
        if (isReadOnly) throw new Error("Read-only mode");
        return client.threadBindings.cancel(id);
      },
      onSuccessInvalidate: ({ queryClient }) => [
        ...inkadeInvalidations.threadBindingChanged(queryClient),
        ...inkadeInvalidations.wakeChanged(queryClient),
      ],
    },
    {
      onSuccess: () => inkadeNotifier.success(t("threads.canceledToast")),
      onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
    },
  );

  const releaseBindingMutation = useInkadeMutation<AdeThreadBinding, ThreadBindingId>(
    {
      mutationFn: (client, id) => {
        if (isReadOnly) throw new Error("Read-only mode");
        return client.threadBindings.release(id);
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.threadBindingChanged(queryClient),
    },
    {
      onSuccess: () => inkadeNotifier.success(t("threads.releasedToast")),
      onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
    },
  );

  const deleteBindingMutation = useInkadeMutation<void, ThreadBindingId>(
    {
      mutationFn: (client, id) => {
        if (isReadOnly) throw new Error("Read-only mode");
        return client.threadBindings.delete(id);
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.threadBindingChanged(queryClient),
    },
    {
      onSuccess: () => inkadeNotifier.success(t("threads.unboundToast")),
      onError: (err) => inkadeNotifier.error(t("threads.unbindFailed"), err),
    },
  );

  return {
    updateBindingMutation,
    retryBindingMutation,
    completeBindingMutation,
    archiveBindingMutation,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
    cancelBindingMutation,
    releaseBindingMutation,
    deleteBindingMutation,
  };
}
