"use client";

import type { EntityCommentId } from "@inkade/core";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { readBindingQuote } from "./ade-status.ts";
import { MarginaliaBatchBar } from "./MarginaliaBatchBar.tsx";
import { MarginaliaBatchHeaderToggle } from "./MarginaliaStatusFilterBar.tsx";
import { MarginaliaSurface } from "./marginalia-surfaces.tsx";
import {
  COMMENT_COLOR_SPECS,
  COMMENT_COLOR_SPEC_MAP,
  getCommentColorSpec,
  normalizeCommentColor,
  type CommentColorSpec,
} from "./marginalia-colors.ts";
import {
  estimateMarginaliaCardHeight,
  filterMarginaliaComments,
  formatCommentsReviewMarkdown,
  formatThreadReceiptInfo,
  matchHighlightAnchor,
  partitionMarginaliaComments,
  readCommentMarkId,
  resolveCommentBinding,
  type AnchorMatchResult,
  type AnchorSpec,
  type BatchSendCommentsMode,
  type CommentWakeDeliveryTarget,
  type DispatchEntityCommentResult,
  type EstimateMarginaliaHeightOptions,
  type MarginaliaDeliveryReceipt,
  type MarginaliaReceiptSummary,
  type MarginaliaStatusFilter,
} from "./marginalia-helpers.ts";
import {
  computeMarginaliaLayout,
  resolveMarginaliaCollisions,
  type MarginaliaAnchorPosition,
  type MarginaliaLayoutItem,
  type MarginaliaPositionedItem,
  type ResolveMarginaliaCollisionOptions,
} from "./marginalia-layout.ts";
import type {
  CommentReplyMentionContext,
  LinkedCommentTaskSummary,
  MarginaliaOverlayProps,
} from "./marginalia-overlay-props.ts";
import { useMarginaliaCardMeasurements } from "./useMarginaliaCardMeasurements.ts";
import { useMarginaliaCardRenderer } from "./useMarginaliaCardRenderer.tsx";
import { useMarginaliaSelection } from "./useMarginaliaSelection.ts";

export type {
  CommentReplyMentionContext,
  LinkedCommentTaskSummary,
  MarginaliaOverlayProps,
};

export {
  MarginaliaInlineLayer,
  resolveClickedCommentMark,
  type MarginaliaInlineAnchorTarget,
} from "./MarginaliaInlinePopover.tsx";

export {
  COMMENT_COLOR_SPECS,
  COMMENT_COLOR_SPEC_MAP,
  computeMarginaliaLayout,
  estimateMarginaliaCardHeight,
  filterMarginaliaComments,
  formatCommentsReviewMarkdown,
  formatThreadReceiptInfo,
  getCommentColorSpec,
  matchHighlightAnchor,
  normalizeCommentColor,
  partitionMarginaliaComments,
  readCommentMarkId,
  resolveCommentBinding,
  resolveMarginaliaCollisions,
  type AnchorMatchResult,
  type AnchorSpec,
  type BatchSendCommentsMode,
  type CommentColorSpec,
  type CommentWakeDeliveryTarget,
  type DispatchEntityCommentResult,
  type EstimateMarginaliaHeightOptions,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaLayoutItem,
  type MarginaliaPositionedItem,
  type MarginaliaReceiptSummary,
  type MarginaliaStatusFilter,
  type ResolveMarginaliaCollisionOptions,
};

const EMPTY_REPLIES: Readonly<Record<string, readonly import("@inkade/core").EntityCommentRecord[]>> = {};
const EMPTY_BINDINGS: readonly import("@inkade/core").AdeThreadBinding[] = [];
const EMPTY_SESSIONS: readonly import("@inkade/core").BridgeSessionRecord[] = [];
const EMPTY_RECEIPTS: Readonly<Record<string, MarginaliaDeliveryReceipt>> = {};

/**
 * Marginalia rail (desktop outer margin column) and inline (mobile) surfaces.
 * Rail surface filters out whole-entity discussions (`anchorKind === "entity"`),
 * leaving them in Inspector Tab 2; mobile inline mode includes both.
 */
export function MarginaliaOverlay(props: MarginaliaOverlayProps): React.ReactElement | null {
  const {
    comments,
    repliesByCommentId = EMPTY_REPLIES,
    bindings = EMPTY_BINDINGS,
    bridgeSessions = EMPTY_SESSIONS,
    anchorPositions,
    deliveryReceipts = EMPTY_RECEIPTS,
    readOnly = false,
    onAddComment,
    onSendToAgent,
    onOpenBinding,
    docTitle = "",
    docMarkdown,
    batchSending = false,
    onBatchSendComments,
    mode = "rail",
    className,
  } = props;
  const [editingCommentId, setEditingCommentId] = useState<EntityCommentId | null>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const { measuredHeights, getCardRefCallback } = useMarginaliaCardMeasurements();

  const { anchoredComments } = useMemo(
    () => partitionMarginaliaComments(comments),
    [comments],
  );
  const surfaceComments = mode === "rail" ? anchoredComments : comments;

  const selection = useMarginaliaSelection({
    comments: surfaceComments,
    repliesByCommentId,
    readOnly,
    statusFilter: props.statusFilter,
    onStatusFilterChange: props.onStatusFilterChange,
    docTitle,
    docMarkdown,
    onBatchSendComments,
  });

  const onlineBridgeSessions = useMemo(
    () => bridgeSessions.filter((session) => session.status === "online"),
    [bridgeSessions],
  );
  const anchoredBindings = useMemo(
    () => bindings.filter((binding) => Boolean(readBindingQuote(binding))),
    [bindings],
  );

  const toggleExpandedId = useCallback((commentId: EntityCommentId, currentlyExpanded: boolean) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (currentlyExpanded) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  }, []);

  const { anchoredCards, orphanComments } = useMemo(
    () =>
      computeMarginaliaLayout({
        filteredComments: selection.filteredComments,
        anchoredBindings,
        anchorPositions,
        repliesByCommentId,
        measuredHeights,
        hasReplyForm: !readOnly && Boolean(onAddComment || onSendToAgent),
        deliveryReceipts,
        bindings,
        activeCommentId: props.activeCommentId,
        editingCommentId,
        expandedCommentIds: expandedIds,
      }),
    [
      selection.filteredComments,
      anchoredBindings,
      anchorPositions,
      repliesByCommentId,
      measuredHeights,
      readOnly,
      onAddComment,
      onSendToAgent,
      deliveryReceipts,
      bindings,
      props.activeCommentId,
      editingCommentId,
      expandedIds,
    ],
  );

  const renderCard = useMarginaliaCardRenderer({
    props,
    onlineBridgeSessions,
    getCardRefCallback,
    selectable: selection.selectable,
    selectedIds: selection.selectedIds,
    onToggleSelected: selection.toggleSelectComment,
    editingCommentId,
    onEditingCommentChange: setEditingCommentId,
    expandedIds,
    onToggleExpandedId: toggleExpandedId,
  });

  if (surfaceComments.length === 0 && anchoredBindings.length === 0) return null;

  const batchHeaderToggle = selection.selectable ? (
    <MarginaliaBatchHeaderToggle
      allOpenSelected={selection.allOpenSelected}
      onToggleAll={selection.handleSelectAllOpen}
      openCount={selection.openComments.length}
    />
  ) : null;

  const batchBarNode = selection.selectable ? (
    <MarginaliaBatchBar
      batchSending={batchSending}
      copiedBatch={selection.copiedBatch}
      hasBatchSend={Boolean(onBatchSendComments)}
      onBatchSend={(sendMode) => void selection.handleBatchSend(sendMode)}
      onClearSelection={selection.clearSelection}
      onCopyChecklist={selection.handleCopyBatchChecklist}
      selectedCount={selection.selectedCount}
    />
  ) : null;

  return (
    <MarginaliaSurface
      anchoredBindings={anchoredBindings}
      anchoredCards={anchoredCards}
      batchBar={batchBarNode}
      batchHeaderToggle={batchHeaderToggle}
      className={className}
      comments={surfaceComments}
      filteredComments={selection.filteredComments}
      getCardRefCallback={getCardRefCallback}
      mode={mode}
      onOpenBinding={onOpenBinding}
      onStatusFilterChange={selection.setStatusFilter}
      orphanComments={orphanComments}
      renderCard={renderCard}
      statusFilter={selection.statusFilter}
    />
  );
}
