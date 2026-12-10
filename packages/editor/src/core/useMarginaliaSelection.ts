"use client";

import {
  formatHighlightsReviewMarkdown,
  type BatchSendHighlightsMode,
  type DocumentHighlight,
  type HighlightComment,
  type HighlightId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCopyFeedback } from "./editor-formatters.ts";
import { filterMarginaliaHighlights, type MarginaliaStatusFilter } from "./marginalia-helpers.ts";

export interface MarginaliaSelectionOptions {
  readonly highlights: readonly DocumentHighlight[];
  readonly commentsByHighlightId: Readonly<Record<string, readonly HighlightComment[]>>;
  readonly readOnly: boolean;
  readonly statusFilter?: MarginaliaStatusFilter | undefined;
  readonly onStatusFilterChange?: ((next: MarginaliaStatusFilter) => void) | undefined;
  readonly docTitle: string;
  readonly docMarkdown?: string | undefined;
  readonly onBatchSendHighlights?: ((input: {
    readonly highlightIds: readonly HighlightId[];
    readonly mode: BatchSendHighlightsMode;
  }) => void | Promise<unknown>) | undefined;
}

/**
 * Status filter + multi-select batch model for the marginalia surface: which open highlights are
 * selected, the clipboard checklist for them, and the batch hand-off to an agent thread.
 */
export function useMarginaliaSelection({
  highlights,
  commentsByHighlightId,
  readOnly,
  statusFilter: statusFilterProp,
  onStatusFilterChange,
  docTitle,
  docMarkdown,
  onBatchSendHighlights,
}: MarginaliaSelectionOptions) {
  const { i18n } = useInkadeTranslation();
  const [internalFilter, setInternalFilter] = useState<MarginaliaStatusFilter>("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<HighlightId>>(() => new Set());
  const { copied: copiedBatch, copyText: copyBatchText } = useCopyFeedback(1800);

  const statusFilter = statusFilterProp ?? internalFilter;
  const setStatusFilter = onStatusFilterChange ?? setInternalFilter;
  const filteredHighlights = useMemo(
    () => filterMarginaliaHighlights(highlights, statusFilter),
    [highlights, statusFilter],
  );
  const openHighlights = useMemo(
    () => highlights.filter((hl) => hl.status !== "resolved"),
    [highlights],
  );

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const openIdSet = new Set(openHighlights.map((hl) => hl.id));
      let changed = false;
      const next = new Set<HighlightId>();
      for (const id of prev) {
        if (openIdSet.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [openHighlights]);

  const toggleSelectHighlight = useCallback((highlightId: HighlightId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(highlightId)) next.delete(highlightId);
      else next.add(highlightId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const selectable = !readOnly && openHighlights.length > 0;
  const allOpenSelected = selectedIds.size === openHighlights.length;
  const selectedHighlightItems = useMemo(
    () =>
      openHighlights
        .filter((hl) => selectedIds.has(hl.id))
        .map((highlight) => ({ highlight, comments: commentsByHighlightId[highlight.id] ?? [] })),
    [commentsByHighlightId, openHighlights, selectedIds],
  );

  const handleSelectAllOpen = useCallback(() => {
    setSelectedIds(
      allOpenSelected ? new Set() : new Set(openHighlights.map((hl) => hl.id)),
    );
  }, [allOpenSelected, openHighlights]);

  const handleCopyBatchChecklist = useCallback(() => {
    if (selectedHighlightItems.length === 0) return;
    const locale: "zh-CN" | "en-US" = i18n.language.startsWith("en") ? "en-US" : "zh-CN";
    const markdown = formatHighlightsReviewMarkdown({
      docTitle,
      contentMarkdown: docMarkdown,
      items: selectedHighlightItems,
      locale,
    });
    void copyBatchText(markdown);
  }, [copyBatchText, docMarkdown, docTitle, i18n.language, selectedHighlightItems]);

  const handleBatchSend = useCallback(
    async (sendMode: BatchSendHighlightsMode) => {
      if (!onBatchSendHighlights || selectedHighlightItems.length === 0) return;
      try {
        await onBatchSendHighlights({
          highlightIds: selectedHighlightItems.map((item) => item.highlight.id),
          mode: sendMode,
        });
        setSelectedIds(new Set());
      } catch {
        // intentional-fallback: caller surfaces the error toast; keep the selection for retry
      }
    },
    [onBatchSendHighlights, selectedHighlightItems],
  );

  return {
    statusFilter,
    setStatusFilter,
    filteredHighlights,
    openHighlights,
    selectedIds,
    selectable,
    allOpenSelected,
    selectedCount: selectedHighlightItems.length,
    copiedBatch,
    toggleSelectHighlight,
    clearSelection,
    handleSelectAllOpen,
    handleCopyBatchChecklist,
    handleBatchSend,
  };
}
