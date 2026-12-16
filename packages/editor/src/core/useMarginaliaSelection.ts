"use client";

import type { EntityCommentId, EntityCommentRecord } from "@inkade/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCopyFeedback } from "./editor-formatters.ts";
import {
  filterMarginaliaComments,
  formatCommentsReviewMarkdown,
  type BatchSendCommentsMode,
  type MarginaliaStatusFilter,
} from "./marginalia-helpers.ts";

export interface MarginaliaSelectionOptions {
  readonly comments: readonly EntityCommentRecord[];
  readonly repliesByCommentId: Readonly<Record<string, readonly EntityCommentRecord[]>>;
  readonly readOnly: boolean;
  readonly statusFilter?: MarginaliaStatusFilter | undefined;
  readonly onStatusFilterChange?: ((next: MarginaliaStatusFilter) => void) | undefined;
  readonly docTitle: string;
  readonly docMarkdown?: string | undefined;
  readonly onBatchSendComments?: ((input: {
    readonly commentIds: readonly EntityCommentId[];
    readonly mode: BatchSendCommentsMode;
  }) => void | Promise<unknown>) | undefined;
}

/**
 * Status filter + multi-select batch model for the marginalia surface: which open comments are
 * selected, the clipboard checklist for them, and the batch hand-off to an agent thread.
 */
export function useMarginaliaSelection({
  comments,
  repliesByCommentId,
  readOnly,
  statusFilter: statusFilterProp,
  onStatusFilterChange,
  docTitle,
  onBatchSendComments,
}: MarginaliaSelectionOptions) {
  const [internalFilter, setInternalFilter] = useState<MarginaliaStatusFilter>("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EntityCommentId>>(() => new Set());
  const { copied: copiedBatch, copyText: copyBatchText } = useCopyFeedback(1800);

  const statusFilter = statusFilterProp ?? internalFilter;
  const setStatusFilter = onStatusFilterChange ?? setInternalFilter;
  const filteredComments = useMemo(
    () => filterMarginaliaComments(comments, statusFilter),
    [comments, statusFilter],
  );
  const openComments = useMemo(
    () => comments.filter((c) => c.deletedAt === null && c.parentId === null && c.status !== "resolved"),
    [comments],
  );

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const openIdSet = new Set(openComments.map((c) => c.id));
      let changed = false;
      const next = new Set<EntityCommentId>();
      for (const id of prev) {
        if (openIdSet.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [openComments]);

  const toggleSelectComment = useCallback((commentId: EntityCommentId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(commentId)) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const selectable = !readOnly && openComments.length > 0;
  const allOpenSelected = selectedIds.size === openComments.length;
  const selectedCommentItems = useMemo(
    () =>
      openComments
        .filter((c) => selectedIds.has(c.id))
        .map((comment) => ({ comment, replies: repliesByCommentId[comment.id] ?? [] })),
    [openComments, repliesByCommentId, selectedIds],
  );

  const handleSelectAllOpen = useCallback(() => {
    setSelectedIds(
      allOpenSelected ? new Set() : new Set(openComments.map((c) => c.id)),
    );
  }, [allOpenSelected, openComments]);

  const handleCopyBatchChecklist = useCallback(() => {
    if (selectedCommentItems.length === 0) return;
    const markdown = formatCommentsReviewMarkdown({
      docTitle,
      items: selectedCommentItems,
    });
    void copyBatchText(markdown);
  }, [copyBatchText, docTitle, selectedCommentItems]);

  const handleBatchSend = useCallback(
    async (sendMode: BatchSendCommentsMode) => {
      if (!onBatchSendComments || selectedCommentItems.length === 0) return;
      try {
        await onBatchSendComments({
          commentIds: selectedCommentItems.map((item) => item.comment.id),
          mode: sendMode,
        });
        setSelectedIds(new Set());
      } catch {
        // intentional-fallback: caller surfaces the error toast; keep the selection for retry
      }
    },
    [onBatchSendComments, selectedCommentItems],
  );

  return {
    statusFilter,
    setStatusFilter,
    filteredComments,
    openComments,
    selectedIds,
    selectable,
    allOpenSelected,
    selectedCount: selectedCommentItems.length,
    copiedBatch,
    toggleSelectComment,
    clearSelection,
    handleSelectAllOpen,
    handleCopyBatchChecklist,
    handleBatchSend,
  };
}
