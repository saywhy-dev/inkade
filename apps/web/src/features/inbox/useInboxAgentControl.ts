import type {
  AdeThreadBinding,
  AgentApprovalDecision,
  AgentBriefingRunRecord,
  AgentSteeringMode,
  AuditBatchDigestSummary,
  BriefingJobId,
  BriefingRunId,
  DocumentId,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { formatLocalizedBriefingSummary } from "./briefings-i18n.ts";
import type { InboxBatchDigestMetadata, UnifiedInboxEntry } from "./inbox-engine.ts";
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

function useInboxBindingApprovals(
  invalidateAllTriageQueries: (docId?: DocumentId) => void,
  setRecentApprovalIds: React.Dispatch<React.SetStateAction<ReadonlySet<ThreadBindingId>>>,
) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const notifier = inkadeNotifier;

  const [steeringDraftById, setSteeringDraftById] = useState<
    Readonly<Record<ThreadBindingId, string>>
  >({});
  const [steeringModeById, setSteeringModeById] = useState<
    Readonly<Record<ThreadBindingId, AgentSteeringMode>>
  >({});

  const patchBindingCaches = useCallback(
    (updated: AdeThreadBinding) => {
      queryClient.setQueriesData<readonly AdeThreadBinding[]>(
        { queryKey: [...inkadeQueryKeys.all, "thread-bindings"] },
        (prev) => (prev ? prev.map((b) => (b.id === updated.id ? updated : b)) : prev),
      );
    },
    [queryClient],
  );

  const approveBindingMutation = useMutation({
    mutationFn: (vars: {
      readonly bindingId: ThreadBindingId;
      readonly approvalId?: string | undefined;
      readonly decision: AgentApprovalDecision;
      readonly note?: string | undefined;
    }) =>
      client.threadBindings.approve(vars.bindingId, {
        ...(vars.approvalId ? { approvalId: vars.approvalId } : {}),
        decision: vars.decision,
        ...(vars.note ? { note: vars.note } : {}),
      }),
    onSuccess: (updated, vars) => {
      patchBindingCaches(updated);
      setRecentApprovalIds((prev) => new Set(prev).add(vars.bindingId));
      invalidateAllTriageQueries();
      notifier.success(t("agentControl.approvalSuccessToast"));
    },
    onError: (err) => {
      // A stale prompt is the usual reason: refetch before the user answers again.
      invalidateAllTriageQueries();
      notifier.error(t("agentControl.approvalFailedToast"), err);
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
      setRecentApprovalIds((prev) => {
        const next = new Set(prev);
        next.delete(binding.id);
        return next;
      });
      invalidateAllTriageQueries();
      notifier.success(t("agentControl.approvalUndoToast"));
    },
    onError: (err) => notifier.error(t("agentControl.approvalFailedToast"), err),
  });

  const steerBindingMutation = useMutation({
    mutationFn: (vars: {
      readonly bindingId: ThreadBindingId;
      readonly text: string;
      readonly mode: AgentSteeringMode;
    }) => client.threadBindings.steer(vars.bindingId, { text: vars.text, mode: vars.mode }),
    onSuccess: (_data, vars) => {
      setSteeringDraftById((prev) => ({ ...prev, [vars.bindingId]: "" }));
      invalidateAllTriageQueries();
      notifier.success(t("agentControl.steeringSentToast"));
    },
    onError: (err) => notifier.error(t("agentControl.steeringFailedToast"), err),
  });

  return {
    steeringDraftById,
    setSteeringDraftById,
    steeringModeById,
    setSteeringModeById,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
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
  const client = useInkadeClient();
  const notifier = inkadeNotifier;
  const approvals = useInboxBindingApprovals(invalidateAllTriageQueries, setRecentApprovalIds);

  const resolveBindingItemId = useCallback(
    (bindingId: ThreadBindingId): string => {
      if (
        selectedItem &&
        (selectedItem.kind === "blocking_question" ||
          selectedItem.kind === "failed" ||
          selectedItem.kind === "completed" ||
          selectedItem.kind === "attention") &&
        selectedItem.binding.id === bindingId
      ) {
        return selectedItem.id;
      }
      for (const list of [filteredItems, unifiedItems, snoozedItems]) {
        const match = list.find(
          (entry) =>
            (entry.kind === "blocking_question" ||
              entry.kind === "failed" ||
              entry.kind === "completed" ||
              entry.kind === "attention") &&
            entry.binding.id === bindingId,
        );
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

  const retryBindingBase = useMutation({
    mutationFn: (vars: { readonly bindingId: ThreadBindingId; readonly itemId: string }) =>
      client.threadBindings.update(vars.bindingId, { status: "queued" }),
    onSuccess: (_data, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries();
      notifier.success(t("agentControl.threadsRetrySuccess"));
    },
    onError: (err) => notifier.error(t("threads.updateFailed"), err),
  });
  const retryBindingMutation = useBoundItemMutation(retryBindingBase, resolveBindingArg);

  const archiveBindingBase = useMutation({
    mutationFn: (vars: { readonly bindingId: ThreadBindingId; readonly itemId: string }) =>
      client.threadBindings.update(vars.bindingId, { status: "archived" }),
    onSuccess: (_data, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries();
      notifier.success(t("inbox.archivedThreadToast"));
    },
    onError: (err) => notifier.error(t("threads.updateFailed"), err),
  });
  const archiveBindingMutation = useBoundItemMutation(archiveBindingBase, resolveBindingArg);

  const retryBriefingMutation = useMutation({
    mutationFn: ({ jobId }: { readonly jobId: BriefingJobId; readonly itemId: string }) =>
      client.briefings.runJobNow(jobId),
    onSuccess: (run, vars) => {
      invalidateAllTriageQueries(run.documentId ?? undefined);
      if (run.status === "failed") {
        notifier.error(t("briefings.runFailedToast"), run.errorMessage ?? undefined);
        return;
      }
      advanceSelectionIfActive(vars.itemId);
      notifier.success(t("inbox.retryBriefingSuccess"));
    },
    onError: (err) => notifier.error(t("briefings.runFailedToast"), err),
  });

  const dismissBriefingBase = useMutation({
    mutationFn: (vars: { readonly runId: BriefingRunId; readonly itemId: string }) =>
      client.briefings.dismissRun(vars.runId),
    onSuccess: (_data, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries();
      notifier.success(t("inbox.dismissBriefingSuccess"));
    },
    onError: (err) => notifier.error(t("briefings.saveFailedToast"), err),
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
    ...approvals,
    retryBindingMutation,
    archiveBindingMutation,
    retryBriefingMutation,
    dismissBriefingMutation,
  };
}
