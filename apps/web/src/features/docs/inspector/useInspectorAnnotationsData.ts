import type { DocumentId, HighlightComment, HighlightId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeBridgeSessions,
  useInkadeCommentThreads,
  useInkadeHighlights,
} from "@inkade/sdk/react";
import { useCallback, useMemo, useState } from "react";
import { useDocumentHighlightMutations } from "../useDocumentHighlightMutations.ts";

const NOOP_SET_DIFF = (): void => {};

export function useInspectorAnnotationsData({
  open,
  documentId,
  isReadOnly,
}: {
  readonly open: boolean;
  readonly documentId: DocumentId | null;
  readonly isReadOnly: boolean;
}) {
  const { t } = useInkadeTranslation();
  const [activeHighlightId, setActiveHighlightId] = useState<HighlightId | null>(null);

  const highlightsQuery = useInkadeHighlights(open && documentId ? documentId : undefined);
  const commentThreadsQuery = useInkadeCommentThreads(
    open && documentId ? documentId : undefined,
    "all",
  );
  const bridgeSessionsQuery = useInkadeBridgeSessions(
    { status: "online" },
    { enabled: Boolean(open && !isReadOnly) },
  );

  const mutations = useDocumentHighlightMutations({
    t,
    documentId: documentId ?? undefined,
    setShowAgentDiff: NOOP_SET_DIFF,
  });

  const highlights = highlightsQuery.data ?? [];
  const commentsByHighlightId = useMemo<Readonly<Record<string, readonly HighlightComment[]>>>(() => {
    const threads = commentThreadsQuery.data ?? [];
    if (threads.length === 0) return {};
    const map: Record<string, readonly HighlightComment[]> = {};
    for (const thread of threads) map[thread.highlight.id] = thread.comments;
    return map;
  }, [commentThreadsQuery.data]);

  const onlineBridgeSessions = bridgeSessionsQuery.data ?? [];

  const createDocumentDiscussion = useCallback(
    async (noteMarkdown: string): Promise<void> => {
      const trimmed = noteMarkdown.trim();
      if (!trimmed || !documentId) return;
      await mutations.createHighlightMutation.mutateAsync({
        anchorKind: "document",
        quote: "",
        prefixContext: "",
        suffixContext: "",
        color: "amber",
        noteMarkdown: trimmed,
      });
    },
    [documentId, mutations.createHighlightMutation],
  );

  return {
    highlights,
    commentsByHighlightId,
    onlineBridgeSessions,
    activeHighlightId,
    setActiveHighlightId,
    createDocumentDiscussion,
    creatingDiscussion: mutations.createHighlightMutation.isPending,
    updateHighlight: mutations.updateHighlightMutation.mutate,
    deleteHighlight: mutations.deleteHighlightMutation.mutate,
    resolveHighlight: mutations.resolveHighlightMutation.mutate,
    reopenHighlight: mutations.reopenHighlightMutation.mutate,
    addComment: mutations.handleAddHighlightComment,
    sendToAgent: mutations.handleSendHighlightToAgent,
    batchSendHighlights: mutations.handleBatchSendHighlights,
    batchSending: mutations.batchSendHighlightsMutation.isPending,
    sendingHighlightId: mutations.sendHighlightToAgentMutation.isPending
      ? (mutations.sendHighlightToAgentMutation.variables?.highlightId ?? null)
      : null,
    replyingHighlightId: mutations.addCommentMutation.isPending
      ? (mutations.addCommentMutation.variables?.highlightId ?? null)
      : null,
    deliveryReceipts: mutations.deliveryReceipts,
  };
}
