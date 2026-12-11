"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  DocumentHighlight,
  HighlightComment,
  HighlightId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Drawer,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  DrawerTrigger,
} from "@inkade/ui";
import { ChatIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  MarginaliaInlineLayer,
  MarginaliaOverlay,
  type MarginaliaDeliveryReceipt,
  type MarginaliaInlineAnchorTarget,
  type MarginaliaOverlayProps,
  type MarginaliaStatusFilter,
} from "../../core/MarginaliaOverlay.tsx";
import type {
  ArticleReaderAgentActions,
  ArticleReaderHighlightActions,
} from "./reader-actions.ts";
import type { useReaderInteractions } from "./use-reader-interactions.ts";

export interface ReaderMarginaliaSlotProps {
  readonly mode: "inline" | "rail";
  readonly docTitle: string;
  readonly docMarkdown: string;
  readonly highlights: readonly DocumentHighlight[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly commentsByHighlightId: Readonly<Record<string, readonly HighlightComment[]>> | undefined;
  readonly bridgeSessions: readonly BridgeSessionRecord[] | undefined;
  readonly anchorPositions: ReturnType<typeof useReaderInteractions>["anchorPositions"];
  readonly activeHighlightId: HighlightId | null;
  readonly hoveredHighlightId: HighlightId | null;
  readonly onHoverHighlight: (hlId: HighlightId | null) => void;
  readonly statusFilter: MarginaliaStatusFilter | undefined;
  readonly sendingHighlightId: HighlightId | null | undefined;
  readonly replyingHighlightId: HighlightId | null | undefined;
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>> | undefined;
  readonly readOnly: boolean;
  readonly linkedTasksByHighlightId?: MarginaliaOverlayProps["linkedTasksByHighlightId"] | undefined;
  readonly onConvertToTask?: MarginaliaOverlayProps["onConvertToTask"] | undefined;
  readonly onToggleLinkedTask?: MarginaliaOverlayProps["onToggleLinkedTask"] | undefined;
  readonly shouldSubmitOnKeyDown?: MarginaliaOverlayProps["shouldSubmitOnKeyDown"] | undefined;
  readonly highlightActions: ArticleReaderHighlightActions | undefined;
  readonly agentActions: ArticleReaderAgentActions | undefined;
  readonly onJumpToHighlight: (hlId: HighlightId) => void;
}

export function ReaderMarginaliaSlot(slotProps: ReaderMarginaliaSlotProps): React.ReactElement {
  const { highlightActions, agentActions, onJumpToHighlight, ...rest } = slotProps;
  return (
    <MarginaliaOverlay
      {...rest}
      batchSending={agentActions?.batchSendingHighlights}
      onAddComment={highlightActions?.onAddComment}
      onAskFromHighlight={agentActions?.onAskAgent ? (hl) => agentActions.onAskAgent?.({ quote: hl.quote }) : undefined}
      onBatchSendHighlights={agentActions?.onBatchSendHighlights}
      onDeleteHighlight={highlightActions?.onDelete}
      onOpenBinding={agentActions?.onOpenBinding}
      onReopenHighlight={highlightActions?.onReopen}
      onResolveHighlight={highlightActions?.onResolve}
      onSelectHighlight={(hlId) => {
        onJumpToHighlight(hlId);
        highlightActions?.onSelect?.(hlId);
      }}
      onSendToAgent={agentActions?.onSendToAgent}
      onStatusFilterChange={highlightActions?.onStatusFilterChange}
      onUpdateHighlight={highlightActions?.onUpdate}
    />
  );
}

export function ReaderTopMarginaliaDrawerTrigger({
  slotProps,
}: {
  readonly slotProps: ReaderMarginaliaSlotProps;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const count =
    slotProps.highlights.length +
    slotProps.bindings.filter((b) => Boolean(b.selectionAnchor?.quote)).length;

  return (
    <div className="flex items-center justify-end" data-testid="reader-top-marginalia-bar">
      <Drawer onOpenChange={setOpen} open={open} position="right">
        <DrawerTrigger
          render={
            <Button
              data-testid="reader-top-marginalia-trigger"
              size="xs"
              type="button"
              variant="outline"
            >
              <ChatIcon className="size-3.5" />
              <span>{t("reader.marginaliaCount", { count })}</span>
            </Button>
          }
        />
        <DrawerPopup className="w-[min(24rem,calc(100vw-2rem))]" showCloseButton>
          <DrawerHeader>
            <DrawerTitle>{t("reader.marginaliaTitle")}</DrawerTitle>
          </DrawerHeader>
          <DrawerPanel>
            <ReaderMarginaliaSlot
              {...slotProps}
              onJumpToHighlight={(hlId) => {
                setOpen(false);
                slotProps.onJumpToHighlight(hlId);
              }}
            />
          </DrawerPanel>
        </DrawerPopup>
      </Drawer>
    </div>
  );
}

export interface ReaderInlineMarginaliaLayerProps {
  readonly enabled: boolean;
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly slotProps: Omit<ReaderMarginaliaSlotProps, "mode">;
  readonly measureKey: string;
  readonly target: MarginaliaInlineAnchorTarget | null;
  readonly onTargetChange: (next: MarginaliaInlineAnchorTarget | null) => void;
}

export function ReaderInlineMarginaliaLayer({
  enabled,
  containerRef,
  slotProps,
  measureKey,
  target,
  onTargetChange,
}: ReaderInlineMarginaliaLayerProps): React.ReactElement {
  const { highlightActions, agentActions, onJumpToHighlight } = slotProps;
  return (
    <MarginaliaInlineLayer
      activeHighlightId={slotProps.activeHighlightId}
      bindings={slotProps.bindings}
      bridgeSessions={slotProps.bridgeSessions}
      commentsByHighlightId={slotProps.commentsByHighlightId}
      containerRef={containerRef}
      deliveryReceipts={slotProps.deliveryReceipts}
      docMarkdown={slotProps.docMarkdown}
      docTitle={slotProps.docTitle}
      enabled={enabled}
      highlights={slotProps.highlights}
      linkedTasksByHighlightId={slotProps.linkedTasksByHighlightId}
      measureKey={measureKey}
      onAddComment={highlightActions?.onAddComment}
      onAskFromHighlight={
        agentActions?.onAskAgent ? (hl) => agentActions.onAskAgent?.({ quote: hl.quote }) : undefined
      }
      onConvertToTask={slotProps.onConvertToTask}
      onDeleteHighlight={highlightActions?.onDelete}
      onOpenBinding={agentActions?.onOpenBinding}
      onReopenHighlight={highlightActions?.onReopen}
      onResolveHighlight={highlightActions?.onResolve}
      onSelectHighlight={(hlId) => {
        onJumpToHighlight(hlId);
        highlightActions?.onSelect?.(hlId);
      }}
      onSendToAgent={agentActions?.onSendToAgent}
      onTargetChange={onTargetChange}
      onToggleLinkedTask={slotProps.onToggleLinkedTask}
      onUpdateHighlight={highlightActions?.onUpdate}
      readOnly={slotProps.readOnly}
      replyingHighlightId={slotProps.replyingHighlightId}
      sendingHighlightId={slotProps.sendingHighlightId}
      shouldSubmitOnKeyDown={slotProps.shouldSubmitOnKeyDown}
      target={target}
    />
  );
}
