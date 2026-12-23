import type { AdeThreadBinding, ThreadBindingId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useCancelThreadBindingMutation, useInkadeMutation } from "@inkade/client-runtime";
import { useCallback } from "react";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";

type BindingLifecycleVariables = { readonly bindingId: ThreadBindingId };

/**
 * Thread detail retry/archive controls. Both call the dedicated SDK lifecycle endpoints
 * (`threadBindings.retry` / `threadBindings.archive`), matching Web `useThreadsMutations`.
 */
export function useThreadBindingLifecycleActions(
  onUpdated?: (binding: AdeThreadBinding) => void,
) {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const retryMutation = useInkadeMutation<AdeThreadBinding, BindingLifecycleVariables>(
    {
      mutationFn: (client, { bindingId }) => client.threadBindings.retry(bindingId),
      onSuccessInvalidate: ({ queryClient }) =>
        inkadeInvalidations.threadBindingChanged(queryClient),
    },
  );
  const archiveMutation = useInkadeMutation<AdeThreadBinding, BindingLifecycleVariables>(
    {
      mutationFn: (client, { bindingId }) => client.threadBindings.archive(bindingId),
      onSuccessInvalidate: ({ queryClient }) =>
        inkadeInvalidations.threadBindingChanged(queryClient),
    },
  );
  const cancelMutation = useCancelThreadBindingMutation();

  const retryBinding = useCallback(
    async (bindingId: ThreadBindingId): Promise<void> => {
      try {
        const updated = await retryMutation.mutateAsync({ bindingId });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.threads.retrySuccess"), tone: "success" });
        onUpdated?.(updated);
      } catch (error) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: formatErrorMessage(error, t), tone: "error" });
      }
    },
    [hapticsEnabled, onUpdated, retryMutation, showToast, t],
  );

  const archiveBinding = useCallback(
    async (bindingId: ThreadBindingId): Promise<void> => {
      try {
        const updated = await archiveMutation.mutateAsync({ bindingId });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.threads.archivedToast"), tone: "success" });
        onUpdated?.(updated);
      } catch (error) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: formatErrorMessage(error, t), tone: "error" });
      }
    },
    [archiveMutation, hapticsEnabled, onUpdated, showToast, t],
  );

  const cancelBinding = useCallback(
    async (
      bindingId: ThreadBindingId,
      input?: { readonly lastSummary?: string | undefined },
    ): Promise<void> => {
      try {
        const updated = await cancelMutation.mutateAsync({ bindingId, input });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.threads.canceledToast"), tone: "success" });
        onUpdated?.(updated);
      } catch (error) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: formatErrorMessage(error, t), tone: "error" });
      }
    },
    [cancelMutation, hapticsEnabled, onUpdated, showToast, t],
  );

  return {
    retryBinding,
    archiveBinding,
    cancelBinding,
    retrying: retryMutation.isPending,
    archiving: archiveMutation.isPending,
    canceling: cancelMutation.isPending,
  };
}
