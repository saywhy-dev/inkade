import type { EntityCommentId, OutlineNodeId } from "@inkade/core";
import type { MarginaliaStatusFilter } from "@inkade/editor";
import { useState } from "react";

export function useDocumentHighlightFocusState({
  focusNodeId,
  focusCommentId,
}: {
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusCommentId?: EntityCommentId | undefined;
}) {
  const [highlightedNodeId, setHighlightedNodeId] = useState<OutlineNodeId | null>(focusNodeId ?? null);
  const [activeCommentId, setActiveCommentId] = useState<EntityCommentId | null>(focusCommentId ?? null);
  const [commentStatusFilter, setCommentStatusFilter] = useState<MarginaliaStatusFilter>("all");
  const [shareViewerContext, setShareViewerContext] = useState(false);
  const [selectedReaderQuote, setSelectedReaderQuote] = useState<string | null>(null);

  return {
    highlightedNodeId,
    setHighlightedNodeId,
    activeCommentId,
    setActiveCommentId,
    commentStatusFilter,
    setCommentStatusFilter,
    shareViewerContext,
    setShareViewerContext,
    selectedReaderQuote,
    setSelectedReaderQuote,
  };
}
