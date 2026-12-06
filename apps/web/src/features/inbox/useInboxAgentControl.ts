import type {
  AgentBriefingRunRecord,
  AgentSteeringMode,
  AuditBatchDigestSummary,
  BriefingJobId,
  BriefingRunId,
  DocumentId,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useState } from "react";
import { useThreadBindingControlMutations } from "../agents/useThreadBindingControlMutations.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { formatLocalizedBriefingSummary } from "./briefings-i18n.ts";
import type { InboxBatchDigestMetadata, UnifiedInboxEntry } from "./inbox-engine.ts";
import { isBindingBackedInboxItem } from "./inbox-kind-registry.ts";
import { useBoundItemMutation } from "./useInboxPopoverState.ts";

/** Maps each document ID to its most recent audit batch or briefing run metadata. */
export function buildDocLatestBatchMap(
  auditBatches: readonly AuditBatchDigestSummary[],
  briefingRuns: readonly AgentBriefingRunRecord[],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): Record<string, InboxBatchDigestMetadata> {
  const map: Record<string, InboxBatchDigestMetadata> = {};
  for (const batch of auditBatches) {
    for (const docId of batch.documentIds) {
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
    if (run.status === "succeeded" && run.documentId && run.batchId) {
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
  const client = useInkadeClient();

  const [steeringDraftById, setSteeringDraftById] = useState<
    Readonly<Record<ThreadBindingId, string>>
  >({});
  const [steeringModeById, setSteeringModeById] = useState<
    Readonly<Record<ThreadBindingId, AgentSteeringMode>>
  >({});

  const refreshInboxQueries = useCallback(() => {
    invalidateAllTriageQueries();
  }, [invalidateAllTriageQueries]);

  const { approveBindingMutation, undoApprovalMutation, steerBindingMutation } =
    useThreadBindingControlMutations({
      setRecentApprovalIds,
      setSteeringDraftById,
      onAfterMutation: refreshInboxQueries,
      notifier: inkadeNotifier,
    });

  const resolveBindingItemId = useCallback(
    (bindingId: ThreadBindingId): string => {
      if (isBindingBackedInboxItem(selectedItem) && selectedItem.binding.id === bindingId) {
        return selectedItem.id;
      }
      for (const list of [filteredItems, unifiedItems, snoozedItems]) {
        const match = list.find(
          (entry) => isBindingBackedInboxItem(entry) && entry.binding.id === bindingId,
        );
        if (match) return match.id;
      }
      return `fail:${bindingId}`;
    },
    [filteredItems, selectedItem, snoozedItems, unifiedItems],
  );

  const resolveBindingArg = useCallback(
    (
      arg:
        | ThreadBindingId
        | { readonly bindingId: ThreadBindingId; readonly itemId?: string | undefined },
    ) => {
      const bindingId = typeof arg === "string" ? arg : arg.bindingId;
      return {
        bindingId,
        itemId: (typeof arg === "string" ? undefined : arg.itemId) ?? resolveBindingItemId(bindingId),
      };
    },
    [resolveBindingItemId],
  );

  const retryBindingBase = useMutation({
    mutationFn: (vars: { readonly bindingId: ThreadBindingId; readonly itemId: string }) =>
      client.threadBindings.update(vars.bindingId, { status: "queued" }),
    onSuccess: (_data, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries();
      inkadeNotifier.success(t("agentControl.threadsRetrySuccess"));
    },
    onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
  });
  const retryBindingMutation = useBoundItemMutation(retryBindingBase, resolveBindingArg);

  const archiveBindingBase = useMutation({
    mutationFn: (vars: { readonly bindingId: ThreadBindingId; readonly itemId: string }) =>
      client.threadBindings.update(vars.bindingId, { status: "archived" }),
    onSuccess: (_data, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries();
      inkadeNotifier.success(t("inbox.archivedThreadToast"));
    },
    onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
  });
  const archiveBindingMutation = useBoundItemMutation(archiveBindingBase, resolveBindingArg);

  const retryBriefingMutation = useMutation({
    mutationFn: ({ jobId }: { readonly jobId: BriefingJobId; readonly itemId: string }) =>
      client.briefings.runJobNow(jobId),
    onSuccess: (run, vars) => {
      invalidateAllTriageQueries(run.documentId ?? undefined);
      if (run.status === "failed") {
        inkadeNotifier.error(t("briefings.runFailedToast"), run.errorMessage ?? undefined);
        return;
      }
      advanceSelectionIfActive(vars.itemId);
      inkadeNotifier.success(t("inbox.retryBriefingSuccess"));
    },
    onError: (err) => inkadeNotifier.error(t("briefings.runFailedToast"), err),
  });

  const dismissBriefingBase = useMutation({
    mutationFn: (vars: { readonly runId: BriefingRunId; readonly itemId: string }) =>
      client.briefings.dismissRun(vars.runId),
    onSuccess: (_data, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries();
      inkadeNotifier.success(t("inbox.dismissBriefingSuccess"));
    },
    onError: (err) => inkadeNotifier.error(t("briefings.saveFailedToast"), err),
  });
  const resolveDismissVars = useCallback(
    (arg: BriefingRunId | { readonly runId: BriefingRunId; readonly itemId?: string | undefined }) => {
      const runId = typeof arg === "string" ? arg : arg.runId;
      return { runId, itemId: (typeof arg === "string" ? undefined : arg.itemId) ?? `brf:${runId}` };
    },
    [],
  );
  const dismissBriefingMutation = useBoundItemMutation(dismissBriefingBase, resolveDismissVars);

  return {
    steeringDraftById,
    setSteeringDraftById,
    steeringModeById,
    setSteeringModeById,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
    retryBindingMutation,
    archiveBindingMutation,
    retryBriefingMutation,
    dismissBriefingMutation,
  };
}
