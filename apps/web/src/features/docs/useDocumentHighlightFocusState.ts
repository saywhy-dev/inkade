import type { HighlightId, OutlineNodeId } from "@inkade/core";
import type { MarginaliaStatusFilter } from "@inkade/editor";
import { useState } from "react";

export function useDocumentHighlightFocusState({
  focusNodeId,
  focusHighlightId,
}: {
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusHighlightId?: HighlightId | undefined;
}) {
  const [highlightedNodeId, setHighlightedNodeId] = useState<OutlineNodeId | null>(focusNodeId ?? null);
  const [activeHighlightId, setActiveHighlightId] = useState<HighlightId | null>(focusHighlightId ?? null);
  const [highlightStatusFilter, setHighlightStatusFilter] = useState<MarginaliaStatusFilter>("all");
  const [shareViewerContext, setShareViewerContext] = useState(false);
  const [selectedReaderQuote, setSelectedReaderQuote] = useState<string | null>(null);

  return {
    highlightedNodeId,
    setHighlightedNodeId,
    activeHighlightId,
    setActiveHighlightId,
    highlightStatusFilter,
    setHighlightStatusFilter,
    shareViewerContext,
    setShareViewerContext,
    selectedReaderQuote,
    setSelectedReaderQuote,
  };
}
