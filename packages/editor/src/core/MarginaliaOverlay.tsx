"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  EntityCommentId,
  EntityCommentRecord,
} from "@inkade/core";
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
  formatCommentsSourcedMarkdown,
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
  MarginaliaSharedUiProps,
} from "./marginalia-overlay-props.ts";
import { useMarginaliaCardMeasurements } from "./useMarginaliaCardMeasurements.ts";
import {
  useMarginaliaActiveCollapse,
  useMarginaliaCardRenderer,
} from "./useMarginaliaCardRenderer.tsx";
import { useMarginaliaSelection } from "./useMarginaliaSelection.ts";
import { BRIDGE_SESSION_STATUSES } from "@inkade/core/pure";

export type {
  CommentReplyMentionContext,
  LinkedCommentTaskSummary,
  MarginaliaOverlayProps,
  MarginaliaSharedUiProps,
};

export {
  MarginaliaInlineLayer,
  type MarginaliaInlineAnchorTarget,
} from "./MarginaliaInlinePopover.tsx";

export {
  COMMENT_COLOR_SPECS,
  COMMENT_COLOR_SPEC_MAP,
  computeMarginaliaLayout,
  estimateMarginaliaCardHeight,
  filterMarginaliaComments,
  formatCommentsReviewMarkdown,
  formatCommentsSourcedMarkdown,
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

const EMPTY_REPLIES: Readonly<Record<string, readonly EntityCommentRecord[]>> = {};
const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];
const EMPTY_SESSIONS: readonly BridgeSessionRecord[] = [];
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
    onToggleExpandedId: sharedOnToggleExpandedId,
    onBodyDraftChange: sharedOnBodyDraftChange,
    onBodyDraftClear: sharedOnBodyDraftClear,
    onReplyDraftChange: sharedOnReplyDraftChange,
    mode = "rail",
    className,
  } = props;
  const [localEditingCommentId, setLocalEditingCommentId] = useState<EntityCommentId | null>(null);
  const [localExpandedIds, setLocalExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [localBodyDraftsById, setLocalBodyDraftsById] = useState<Readonly<Record<string, string>>>({});
  const [localReplyDraftsById, setLocalReplyDraftsById] = useState<Readonly<Record<string, string>>>({});
  const editingCommentId =
    props.editingCommentId !== undefined ? props.editingCommentId : localEditingCommentId;
  const onEditingCommentChange = props.onEditingCommentChange ?? setLocalEditingCommentId;
  const expandedIds = props.expandedIds ?? localExpandedIds;
  const bodyDraftsById = props.bodyDraftsById ?? localBodyDraftsById;
  const replyDraftsById = props.replyDraftsById ?? localReplyDraftsById;
  const activeCollapse = useMarginaliaActiveCollapse(props.activeCommentId);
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
    selectedIds: props.selectedIds,
    onSelectedIdsChange: props.onSelectedIdsChange,
    docTitle,
    docMarkdown,
    onBatchSendComments,
  });

  const onlineBridgeSessions = useMemo(
    () => bridgeSessions.filter((session) => session.status === BRIDGE_SESSION_STATUSES.byKey.Online),
    [bridgeSessions],
  );
  const anchoredBindings = useMemo(
    () => bindings.filter((binding) => Boolean(readBindingQuote(binding))),
    [bindings],
  );

  const onToggleExpandedId = useCallback(
    (commentId: EntityCommentId, currentlyExpanded: boolean) => {
      if (sharedOnToggleExpandedId) {
        sharedOnToggleExpandedId(commentId, currentlyExpanded);
        return;
      }
      setLocalExpandedIds((prev) => {
        const next = new Set(prev);
        if (currentlyExpanded) next.delete(commentId);
        else next.add(commentId);
        return next;
      });
    },
    [sharedOnToggleExpandedId],
  );
  const onBodyDraftChange = useCallback(
    (commentId: EntityCommentId, next: string) => {
      if (sharedOnBodyDraftChange) {
        sharedOnBodyDraftChange(commentId, next);
        return;
      }
      setLocalBodyDraftsById((prev) => ({ ...prev, [commentId]: next }));
    },
    [sharedOnBodyDraftChange],
  );
  const onBodyDraftClear = useCallback(
    (commentId: EntityCommentId) => {
      if (sharedOnBodyDraftClear) {
        sharedOnBodyDraftClear(commentId);
        return;
      }
      setLocalBodyDraftsById((prev) => {
        if (!(commentId in prev)) return prev;
        const copy = { ...prev };
        delete copy[commentId];
        return copy;
      });
    },
    [sharedOnBodyDraftClear],
  );
  const onReplyDraftChange = useCallback(
    (commentId: EntityCommentId, next: string) => {
      if (sharedOnReplyDraftChange) {
        sharedOnReplyDraftChange(commentId, next);
        return;
      }
      setLocalReplyDraftsById((prev) => {
        if (!next) {
          if (!(commentId in prev)) return prev;
          const copy = { ...prev };
          delete copy[commentId];
          return copy;
        }
        return { ...prev, [commentId]: next };
      });
    },
    [sharedOnReplyDraftChange],
  );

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
        suppressedAutoExpandId: activeCollapse.suppressedAutoExpandId,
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
      activeCollapse.suppressedAutoExpandId,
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
    onEditingCommentChange,
    expandedIds,
    onToggleExpandedId,
    bodyDraftsById,
    onBodyDraftChange,
    onBodyDraftClear,
    replyDraftsById,
    onReplyDraftChange,
    activeCollapse,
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
      repliesByCommentId={repliesByCommentId}
      statusFilter={selection.statusFilter}
    />
  );
}
