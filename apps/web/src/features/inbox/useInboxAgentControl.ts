import type {
  AdeThreadBinding,
  AgentBriefingRunRecord,
  AgentSteeringMode,
  AuditBatchDigestSummary,
  BriefingJobId,
  BriefingRunId,
  DocumentId,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeMutation } from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import type React from "react";
import { useCallback, useState } from "react";
import { useThreadBindingControlMutations } from "../agents/useThreadBindingControlMutations.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { formatLocalizedBriefingError, formatLocalizedBriefingSummary } from "./briefings-i18n.ts";
import type { InboxBatchDigestMetadata, UnifiedInboxEntry } from "./inbox-engine.ts";
import { isBindingBackedInboxItem } from "./inbox-kind-registry.ts";
import { useBoundItemMutation } from "./inbox-mutation-helpers.ts";
import { ADE_THREAD_STATUSES, BRIEFING_RUN_STATUSES, CORE_ENTITY_TYPES } from "@inkade/core";

/** Maps each document ID to its most recent audit batch or briefing run metadata. */
export function buildDocLatestBatchMap(
  auditBatches: readonly AuditBatchDigestSummary[],
  briefingRuns: readonly AgentBriefingRunRecord[],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): Record<string, InboxBatchDigestMetadata> {
  const map: Record<string, InboxBatchDigestMetadata> = {};
  for (const batch of auditBatches) {
    for (const target of batch.targets) {
      if (target.entityType !== CORE_ENTITY_TYPES.byKey.Document) continue;
      const docId = target.entityId;
      if (!map[docId]) {
        map[docId] = {
          batchId: batch.batchId,
          summary: formatLocalizedBriefingSummary(batch.summary, batch.summary, t),
          createdAt: batch.createdAt,
        };
      }
    }
  }
  for (const run of briefingRuns) {
    if (run.status === BRIEFING_RUN_STATUSES.byKey.Succeeded && run.documentId && run.batchId) {
      const ts = run.finishedAt ?? run.startedAt;
      const prev = map[run.documentId];
      if (!prev || ts >= prev.createdAt) {
        map[run.documentId] = {
          batchId: run.batchId,
          summary: formatLocalizedBriefingSummary(run.summary, run.jobName, t),
          createdAt: ts,
        };
      }
    }
  }
  return map;
}

function useInboxBriefingMutations(
  advanceSelectionIfActive: (removedItemId: string) => void,
  invalidateAllTriageQueries: (docId?: DocumentId) => void,
) {
  const { t } = useInkadeTranslation();

  const retryBriefingMutation = useInkadeMutation<
    AgentBriefingRunRecord,
    { readonly jobId: BriefingJobId; readonly itemId: string }
  >(
    { mutationFn: (client, { jobId }) => client.briefings.runJobNow(jobId) },
    {
      onSuccess: (run, vars) => {
        invalidateAllTriageQueries(run.documentId ?? undefined);
        if (run.status === BRIEFING_RUN_STATUSES.byKey.Failed) {
          presentUserFacingError(undefined, {
            notifier: inkadeNotifier,
            title: t("briefings.runFailedToast"),
            fallbackDescription: formatLocalizedBriefingError(run.errorMessage, t("inbox.failedSummaryEmpty"), t),
          });
          return;
        }
        advanceSelectionIfActive(vars.itemId);
        inkadeNotifier.success(t("inbox.retryBriefingSuccess"));
      },
      onError: (err) => inkadeNotifier.error(t("briefings.runFailedToast"), err),
    },
  );

  const dismissBriefingBase = useInkadeMutation<
    AgentBriefingRunRecord,
    { readonly runId: BriefingRunId; readonly itemId: string }
  >(
    { mutationFn: (client, vars) => client.briefings.dismissRun(vars.runId) },
    {
      onSuccess: (_data, vars) => {
        advanceSelectionIfActive(vars.itemId);
        invalidateAllTriageQueries();
        inkadeNotifier.success(t("inbox.dismissBriefingSuccess"));
      },
      onError: (err) => inkadeNotifier.error(t("briefings.saveFailedToast"), err),
    },
  );

  const resolveDismissVars = useCallback(
    (arg: BriefingRunId | { readonly runId: BriefingRunId; readonly itemId?: string | undefined }) => {
      const runId = typeof arg === "string" ? arg : arg.runId;
      return { runId, itemId: (typeof arg === "string" ? undefined : arg.itemId) ?? `brf:${runId}` };
    },
    [],
  );

  return {
    retryBriefingMutation,
    dismissBriefingMutation: useBoundItemMutation(dismissBriefingBase, resolveDismissVars),
  };
}

/** Manages agent approvals, steering drafts, thread binding retry/archive, and briefing triage mutations. */
export function useInboxAgentControl({
  selectedItem,
  filteredItems,
  unifiedItems,
  snoozedItems,
  advanceSelectionIfActive,
  invalidateAllTriageQueries,
  setRecentApprovalIds,
}: {
  readonly selectedItem: UnifiedInboxEntry | null;
  readonly filteredItems: readonly UnifiedInboxEntry[];
  readonly unifiedItems: readonly UnifiedInboxEntry[];
  readonly snoozedItems: readonly UnifiedInboxEntry[];
  readonly advanceSelectionIfActive: (removedItemId: string) => void;
  readonly invalidateAllTriageQueries: (docId?: DocumentId) => void;
  readonly setRecentApprovalIds: React.Dispatch<React.SetStateAction<ReadonlySet<ThreadBindingId>>>;
}) {
  const { t } = useInkadeTranslation();
  const [steeringDraftById, setSteeringDraftById] = useState<Readonly<Record<ThreadBindingId, string>>>({});
  const [steeringModeById, setSteeringModeById] = useState<Readonly<Record<ThreadBindingId, AgentSteeringMode>>>({});

  const refreshInboxQueries = useCallback(() => invalidateAllTriageQueries(), [invalidateAllTriageQueries]);

  const { approveBindingMutation, undoApprovalMutation, steerBindingMutation } =
    useThreadBindingControlMutations({
      setRecentApprovalIds,
      setSteeringDraftById,
      onAfterMutation: refreshInboxQueries,
      notifier: inkadeNotifier,
    });

  const resolveBindingItemId = useCallback(
    (bindingId: ThreadBindingId): string => {
      if (isBindingBackedInboxItem(selectedItem) && selectedItem.binding.id === bindingId) return selectedItem.id;
      for (const list of [filteredItems, unifiedItems, snoozedItems]) {
        const match = list.find((entry) => isBindingBackedInboxItem(entry) && entry.binding.id === bindingId);
        if (match) return match.id;
      }
      return `fail:${bindingId}`;
    },
    [filteredItems, selectedItem, snoozedItems, unifiedItems],
  );

  const resolveBindingArg = useCallback(
    (arg: ThreadBindingId | { readonly bindingId: ThreadBindingId; readonly itemId?: string | undefined }) => {
      const bindingId = typeof arg === "string" ? arg : arg.bindingId;
      return {
        bindingId,
        itemId: (typeof arg === "string" ? undefined : arg.itemId) ?? resolveBindingItemId(bindingId),
      };
    },
    [resolveBindingItemId],
  );

  const retryBindingBase = useInkadeMutation<AdeThreadBinding, { readonly bindingId: ThreadBindingId; readonly itemId: string }>(
    { mutationFn: (client, vars) => client.threadBindings.retry(vars.bindingId) },
    {
      onSuccess: (_data, vars) => {
        advanceSelectionIfActive(vars.itemId);
        invalidateAllTriageQueries();
        inkadeNotifier.success(t("agentControl.threadsRetrySuccess"));
      },
      onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
    },
  );
  const archiveBindingBase = useInkadeMutation<AdeThreadBinding, { readonly bindingId: ThreadBindingId; readonly itemId: string }>(
    { mutationFn: (client, vars) => client.threadBindings.archive(vars.bindingId) },
    {
      onSuccess: (_data, vars) => {
        advanceSelectionIfActive(vars.itemId);
        invalidateAllTriageQueries();
        inkadeNotifier.success(t("inbox.archivedThreadToast"));
      },
      onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
    },
  );

  const cancelBindingBase = useInkadeMutation<
    AdeThreadBinding,
    { readonly bindingId: ThreadBindingId; readonly itemId: string }
  >(
    { mutationFn: (client, vars) => client.threadBindings.cancel(vars.bindingId) },
    {
      onSuccess: (updated, vars) => {
        if (updated.status === ADE_THREAD_STATUSES.byKey.Canceled || updated.status === ADE_THREAD_STATUSES.byKey.Expired) {
          advanceSelectionIfActive(vars.itemId);
        }
        invalidateAllTriageQueries();
        inkadeNotifier.success(t("threads.canceledToast"));
      },
      onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
    },
  );
  const releaseBindingBase = useInkadeMutation<
    AdeThreadBinding,
    { readonly bindingId: ThreadBindingId; readonly itemId: string }
  >(
    { mutationFn: (client, vars) => client.threadBindings.release(vars.bindingId) },
    {
      onSuccess: (_updated, vars) => {
        advanceSelectionIfActive(vars.itemId);
        invalidateAllTriageQueries();
        inkadeNotifier.success(t("threads.releasedToast"));
      },
      onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
    },
  );

  return {
    steeringDraftById,
    setSteeringDraftById,
    steeringModeById,
    setSteeringModeById,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
    retryBindingMutation: useBoundItemMutation(retryBindingBase, resolveBindingArg),
    archiveBindingMutation: useBoundItemMutation(archiveBindingBase, resolveBindingArg),
    cancelBindingMutation: useBoundItemMutation(cancelBindingBase, resolveBindingArg),
    cancelingBindingId: cancelBindingBase.isPending ? cancelBindingBase.variables?.bindingId : undefined,
    releaseBindingMutation: useBoundItemMutation(releaseBindingBase, resolveBindingArg),
    ...useInboxBriefingMutations(advanceSelectionIfActive, invalidateAllTriageQueries),
  };
}
