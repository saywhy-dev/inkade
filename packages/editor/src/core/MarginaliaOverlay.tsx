"use client";

import type { HighlightId } from "@inkade/core";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { MarginaliaBatchBar } from "./MarginaliaBatchBar.tsx";
import { MarginaliaBatchHeaderToggle } from "./MarginaliaStatusFilterBar.tsx";
import { MarginaliaSurface } from "./marginalia-surfaces.tsx";
import {
  computeMarginaliaLayout,
  estimateMarginaliaCardHeight,
  filterMarginaliaHighlights,
  formatThreadReceiptInfo,
  HIGHLIGHT_COLOR_SWATCHES,
  matchHighlightAnchor,
  partitionMarginaliaHighlights,
  resolveHighlightBinding,
  resolveMarginaliaCollisions,
  type AnchorMatchResult,
  type AnchorSpec,
  type EstimateMarginaliaHeightOptions,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaLayoutItem,
  type MarginaliaPositionedItem,
  type MarginaliaReceiptSummary,
  type MarginaliaStatusFilter,
  type ResolveMarginaliaCollisionOptions,
} from "./marginalia-helpers.ts";
import type { MarginaliaOverlayProps } from "./marginalia-overlay-props.ts";
import { useMarginaliaCardMeasurements } from "./useMarginaliaCardMeasurements.ts";
import { useMarginaliaCardRenderer } from "./useMarginaliaCardRenderer.tsx";
import { useMarginaliaSelection } from "./useMarginaliaSelection.ts";

export type {
  LinkedHighlightTaskSummary,
  MarginaliaOverlayProps,
} from "./marginalia-overlay-props.ts";

export {
  MarginaliaInlineLayer,
  resolveClickedHighlightMark,
  type MarginaliaInlineAnchorTarget,
} from "./MarginaliaInlinePopover.tsx";

export {
  computeMarginaliaLayout,
  estimateMarginaliaCardHeight,
  filterMarginaliaHighlights,
  formatThreadReceiptInfo,
  HIGHLIGHT_COLOR_SWATCHES,
  matchHighlightAnchor,
  partitionMarginaliaHighlights,
  resolveHighlightBinding,
  resolveMarginaliaCollisions,
  type AnchorMatchResult,
  type AnchorSpec,
  type EstimateMarginaliaHeightOptions,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaLayoutItem,
  type MarginaliaPositionedItem,
  type MarginaliaReceiptSummary,
  type MarginaliaStatusFilter,
  type ResolveMarginaliaCollisionOptions,
};

/**
 * Marginalia rail (desktop outer margin column) and inline (mobile) surfaces.
 * Rail surface filters out whole-document discussions (`anchorKind === "document"`),
 * leaving them in Inspector Tab 2; mobile inline mode includes both.
 */
export function MarginaliaOverlay(props: MarginaliaOverlayProps): React.ReactElement | null {
  const {
    highlights,
    commentsByHighlightId = {},
    bindings = [],
    bridgeSessions = [],
    anchorPositions,
    deliveryReceipts = {},
    readOnly = false,
    onAddComment,
    onSendToAgent,
    onOpenBinding,
    docTitle = "",
    docMarkdown,
    batchSending = false,
    onBatchSendHighlights,
    mode = "rail",
    className,
  } = props;
  const [editingHighlightId, setEditingHighlightId] = useState<HighlightId | null>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const { measuredHeights, getCardRefCallback } = useMarginaliaCardMeasurements();

  const { anchoredHighlights } = useMemo(
    () => partitionMarginaliaHighlights(highlights),
    [highlights],
  );
  const surfaceHighlights = mode === "rail" ? anchoredHighlights : highlights;

  const selection = useMarginaliaSelection({
    highlights: surfaceHighlights,
    commentsByHighlightId,
    readOnly,
    statusFilter: props.statusFilter,
    onStatusFilterChange: props.onStatusFilterChange,
    docTitle,
    docMarkdown,
    onBatchSendHighlights,
  });

  const onlineBridgeSessions = useMemo(
    () => bridgeSessions.filter((session) => session.status === "online"),
    [bridgeSessions],
  );
  const anchoredBindings = useMemo(
    () => bindings.filter((binding) => Boolean(binding.selectionAnchor?.quote)),
    [bindings],
  );

  const toggleExpandedId = useCallback((highlightId: HighlightId, currentlyExpanded: boolean) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (currentlyExpanded) next.delete(highlightId);
      else next.add(highlightId);
      return next;
    });
  }, []);

  const { anchoredCards, orphanHighlights } = useMemo(
    () =>
      computeMarginaliaLayout({
        filteredHighlights: selection.filteredHighlights,
        anchoredBindings,
        anchorPositions,
        commentsByHighlightId,
        measuredHeights,
        hasReplyForm: !readOnly && Boolean(onAddComment || onSendToAgent),
        deliveryReceipts,
        bindings,
        activeHighlightId: props.activeHighlightId,
        editingHighlightId,
        expandedHighlightIds: expandedIds,
      }),
    [
      selection.filteredHighlights,
      anchoredBindings,
      anchorPositions,
      commentsByHighlightId,
      measuredHeights,
      readOnly,
      onAddComment,
      onSendToAgent,
      deliveryReceipts,
      bindings,
      props.activeHighlightId,
      editingHighlightId,
      expandedIds,
    ],
  );

  const renderCard = useMarginaliaCardRenderer({
    props,
    onlineBridgeSessions,
    getCardRefCallback,
    selectable: selection.selectable,
    selectedIds: selection.selectedIds,
    onToggleSelected: selection.toggleSelectHighlight,
    editingHighlightId,
    onEditingHighlightChange: setEditingHighlightId,
    expandedIds,
    onToggleExpandedId: toggleExpandedId,
  });

  if (surfaceHighlights.length === 0 && anchoredBindings.length === 0) return null;

  const batchHeaderToggle = selection.selectable ? (
    <MarginaliaBatchHeaderToggle
      allOpenSelected={selection.allOpenSelected}
      onToggleAll={selection.handleSelectAllOpen}
      openCount={selection.openHighlights.length}
    />
  ) : null;

  const batchBarNode = selection.selectable ? (
    <MarginaliaBatchBar
      batchSending={batchSending}
      copiedBatch={selection.copiedBatch}
      hasBatchSend={Boolean(onBatchSendHighlights)}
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
      filteredHighlights={selection.filteredHighlights}
      getCardRefCallback={getCardRefCallback}
      highlights={surfaceHighlights}
      mode={mode}
      onOpenBinding={onOpenBinding}
      onStatusFilterChange={selection.setStatusFilter}
      orphanHighlights={orphanHighlights}
      renderCard={renderCard}
      statusFilter={selection.statusFilter}
    />
  );
}
