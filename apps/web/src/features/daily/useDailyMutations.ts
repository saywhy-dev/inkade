import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  OutlineNode,
  Space,
  TaskId,
  ThreadBindingId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import type { AgentComposerSubmitPayload } from "../agents/AgentComposerPanel.tsx";
import { useThreadBindingControlMutations } from "../agents/useThreadBindingControlMutations.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useBoundMutation } from "../shell/useBoundMutation.ts";
import { useDailyOutlineCrudMutations } from "./useDailyOutlineCrudMutations.ts";
import { useDailyReviewAndTemplateMutations } from "./useDailyReviewAndTemplateMutations.ts";
import { useDailyRolloverAndDefer } from "./useDailyRolloverAndDefer.ts";
import { useDailyTaskMutations } from "./useDailyTaskMutations.ts";

export interface UseDailyMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
  readonly spaces: readonly Space[];
  readonly docsById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly prevOutlineDocId: DocumentId | null;
  readonly rolloverTodos: readonly OutlineNode[];
  readonly dismissRollover: () => void;
  readonly quotingDocId: DocumentId | null;
  readonly setQuotingDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setExtraRolloverDatesById: React.Dispatch<React.SetStateAction<Map<DocumentId, string>>>;
  readonly setSchedulePopoverTaskId: React.Dispatch<React.SetStateAction<TaskId | null>>;
  readonly setRecentApprovalIds: React.Dispatch<React.SetStateAction<ReadonlySet<ThreadBindingId>>>;
  readonly setSteeringDraftById: React.Dispatch<
    React.SetStateAction<Readonly<Record<ThreadBindingId, string>>>
  >;
}

/**
 * Orchestrates Daily outline CRUD, rollover/defer, V2 first-class task scheduling, and ADE thread control mutations.
 */
export function useDailyMutations({
  t,
  activeDate,
  dailyDoc,
  spaces,
  docsById,
  prevOutlineDocId,
  rolloverTodos,
  dismissRollover,
  quotingDocId,
  setQuotingDocId,
  setExtraRolloverDatesById,
  setSchedulePopoverTaskId,
  setRecentApprovalIds,
  setSteeringDraftById,
}: UseDailyMutationsOptions) {
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const invalidateControlRoomQueries = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.threadBindingsPrefix() });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
  }, [queryClient]);

  const outlineCrud = useDailyOutlineCrudMutations({ t, activeDate, dailyDoc });
  const tasks = useDailyTaskMutations({
    t,
    activeDate,
    spaces,
    defaultSpaceId: dailyDoc?.spaceId,
    setSchedulePopoverTaskId,
  });
  const reviewAndTemplates = useDailyReviewAndTemplateMutations({
    t,
    activeDate,
    dailyDoc,
    quotingDocId,
    setQuotingDocId,
    createNodeMutateAsync: outlineCrud.createNodeMutation.mutateAsync,
  });
  const rolloverAndDefer = useDailyRolloverAndDefer({
    t,
    activeDate,
    dailyDoc,
    prevOutlineDocId,
    rolloverTodos,
    dismissRollover,
    setExtraRolloverDatesById,
  });
  const threadControls = useThreadBindingControlMutations({
    setRecentApprovalIds,
    setSteeringDraftById,
    onAfterMutation: invalidateControlRoomQueries,
    notifier: inkadeNotifier,
  });

  const quickDispatchMutation = useBoundMutation<
    Awaited<ReturnType<typeof client.threadBindings.upsert>>,
    Error,
    AgentComposerSubmitPayload,
    { readonly dailyDoc: DocumentRecord | null; readonly docsById: ReadonlyMap<DocumentId, DocumentSummary> }
  >({
    bound: { dailyDoc, docsById },
    mutationFn: async (payload, currentBound) => {
      if (!currentBound.dailyDoc) throw new Error("No active daily document");
      const targetDocId = payload.mentionedDocIds[0] ?? currentBound.dailyDoc.id;
      const targetDoc = currentBound.docsById.get(targetDocId);
      const docTitle = targetDoc?.title ?? currentBound.dailyDoc.title;
      const spaceId = targetDoc?.spaceId ?? currentBound.dailyDoc.spaceId;
      const mentionSuffix =
        payload.mentionedDocIds.length > 0
          ? payload.mentionedDocIds
              .map((docId) => `[[${currentBound.docsById.get(docId)?.title ?? docId}]]`)
              .join(" ")
          : "";
      const summary = [
        payload.prompt.trim(),
        mentionSuffix ? `@${mentionSuffix}` : "",
        payload.suggestionMode ? "[Track Changes]" : "",
      ]
        .filter(Boolean)
        .join(" ")
        .trim();

      return client.threadBindings.upsert({
        target: { entityType: "document", entityId: targetDocId },
        spaceId,
        anchor: null,
        adeKind: payload.adeKind,
        externalThreadId: `thr_pending_${Date.now().toString(36)}`,
        title: payload.prompt.trim().slice(0, 80) || docTitle,
        status: "queued",
        lastSummary: summary || null,
        unreadResult: false,
      });
    },
    onSuccess: () => {
      invalidateControlRoomQueries();
      inkadeNotifier.success(
        t("agentControl.composerDispatchedToast"),
        t("agentControl.composerDispatchedDesc"),
      );
    },
    errorTitle: () => t("dialogs.dispatchFailed"),
  });

  return {
    ...reviewAndTemplates,
    ...rolloverAndDefer,
    ...outlineCrud,
    ...tasks,
    markBindingReadMutation: threadControls.markBindingReadMutation,
    unbindMutation: threadControls.unbindMutation,
    approveBindingMutation: threadControls.approveBindingMutation,
    undoApprovalMutation: threadControls.undoApprovalMutation,
    steerBindingMutation: threadControls.steerBindingMutation,
    quickDispatchMutation,
  };
}
