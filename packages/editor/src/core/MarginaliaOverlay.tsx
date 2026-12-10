"use client";

import type React from "react";
import { useMemo } from "react";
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
} from "./marginalia-helpers.ts";
import type { MarginaliaOverlayProps } from "./marginalia-overlay-props.ts";
import { useMarginaliaCardMeasurements } from "./useMarginaliaCardMeasurements.ts";
import { useMarginaliaCardRenderer } from "./useMarginaliaCardRenderer.tsx";
import { useMarginaliaSelection } from "./useMarginaliaSelection.ts";

export type { MarginaliaOverlayProps } from "./marginalia-overlay-props.ts";

export {
  estimateMarginaliaCardHeight,
  filterMarginaliaHighlights,
  formatThreadReceiptInfo,
  HIGHLIGHT_COLOR_SWATCHES,
  matchHighlightAnchor,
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
};

/**
 * Marginalia rail (desktop right rail) and inline (mobile) surfaces. Layout, batch selection and
 * per-card draft state each live in their own hook so this component only arranges the surface.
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
  const { measuredHeights, getCardRefCallback } = useMarginaliaCardMeasurements();
  const selection = useMarginaliaSelection({
    highlights,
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
      }),
    [selection.filteredHighlights, anchoredBindings, anchorPositions, commentsByHighlightId, measuredHeights, readOnly, onAddComment, onSendToAgent, deliveryReceipts, bindings],
  );

  const renderCard = useMarginaliaCardRenderer({
    props,
    onlineBridgeSessions,
    getCardRefCallback,
    selectable: selection.selectable,
    selectedIds: selection.selectedIds,
    onToggleSelected: selection.toggleSelectHighlight,
  });

  if (highlights.length === 0 && anchoredBindings.length === 0) return null;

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
      highlights={highlights}
      mode={mode}
      onOpenBinding={onOpenBinding}
      onStatusFilterChange={selection.setStatusFilter}
      orphanHighlights={orphanHighlights}
      renderCard={renderCard}
      statusFilter={selection.statusFilter}
    />
  );
}
