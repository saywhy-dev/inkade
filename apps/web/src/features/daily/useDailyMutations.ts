import type {
  DocumentId,
  DocumentRecord,
  OutlineNode,
  Space,
  ThreadBindingId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { invalidateQueryKeys } from "../../lib/query-invalidation.ts";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import { useThreadBindingControlMutations } from "../agents/useThreadBindingControlMutations.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useDailyOutlineCrudMutations } from "./useDailyOutlineCrudMutations.ts";
import { useDailyReviewAndTemplateMutations } from "./useDailyReviewAndTemplateMutations.ts";
import { useDailyRolloverAndDefer } from "./useDailyRolloverAndDefer.ts";
import { useDailyTaskMutations } from "./useDailyTaskMutations.ts";

export interface UseDailyMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
  readonly spaces: readonly Space[];
  readonly prevOutlineDocId: DocumentId | null;
  readonly prevOutlineDate?: string | null | undefined;
  readonly rolloverTodos: readonly OutlineNode[];
  readonly dismissRollover: () => void;
  readonly quotingDocId: DocumentId | null;
  readonly setQuotingDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setExtraRolloverDatesById: React.Dispatch<React.SetStateAction<Map<DocumentId, string>>>;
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
  prevOutlineDocId,
  prevOutlineDate,
  rolloverTodos,
  dismissRollover,
  quotingDocId,
  setQuotingDocId,
  setExtraRolloverDatesById,
  setRecentApprovalIds,
  setSteeringDraftById,
}: UseDailyMutationsOptions) {
  const queryClient = useQueryClient();

  const invalidateControlRoomQueries = useCallback(() => {
    void invalidateQueryKeys(queryClient, [
      inkadeQueryKeys.threadBindingsPrefix(),
      inkadeQueryKeys.workspaceSummary(),
    ]);
  }, [queryClient]);

  const outlineCrud = useDailyOutlineCrudMutations({ t, activeDate, dailyDoc });
  const tasks = useDailyTaskMutations({
    t,
    activeDate,
    spaces,
    defaultSpaceId: dailyDoc?.spaceId,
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
    prevOutlineDate,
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
  };
}
