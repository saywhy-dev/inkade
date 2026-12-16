"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  EntityCommentId,
  EntityCommentRecord,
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
import { readBindingQuote } from "../../core/ade-status.ts";
import {
  MarginaliaInlineLayer,
  MarginaliaOverlay,
  type MarginaliaDeliveryReceipt,
  type MarginaliaInlineAnchorTarget,
  type MarginaliaOverlayProps,
  type MarginaliaSharedUiProps,
  type MarginaliaStatusFilter,
} from "../../core/MarginaliaOverlay.tsx";
import type {
  ArticleReaderAgentActions,
  ArticleReaderCommentActions,
} from "./reader-actions.ts";
import type { useReaderInteractions } from "./use-reader-interactions.ts";

export interface ReaderMarginaliaSlotProps {
  readonly mode: "inline" | "rail";
  readonly docTitle: string;
  readonly docMarkdown: string;
  readonly comments: readonly EntityCommentRecord[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly repliesByCommentId: Readonly<Record<string, readonly EntityCommentRecord[]>> | undefined;
  readonly bridgeSessions: readonly BridgeSessionRecord[] | undefined;
  readonly anchorPositions: ReturnType<typeof useReaderInteractions>["anchorPositions"];
  readonly activeCommentId: EntityCommentId | null;
  readonly hoveredCommentId: EntityCommentId | null;
  readonly onHoverComment: (commentId: EntityCommentId | null) => void;
  readonly marginaliaUi?: MarginaliaSharedUiProps | undefined;
  readonly statusFilter: MarginaliaStatusFilter | undefined;
  readonly sendingCommentId: EntityCommentId | null | undefined;
  readonly replyingCommentId: EntityCommentId | null | undefined;
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>> | undefined;
  readonly readOnly: boolean;
  readonly linkedTasksByCommentId?: MarginaliaOverlayProps["linkedTasksByCommentId"] | undefined;
  readonly onConvertToTask?: MarginaliaOverlayProps["onConvertToTask"] | undefined;
  readonly onToggleLinkedTask?: MarginaliaOverlayProps["onToggleLinkedTask"] | undefined;
  readonly shouldSubmitOnKeyDown?: MarginaliaOverlayProps["shouldSubmitOnKeyDown"] | undefined;
  readonly commentActions: ArticleReaderCommentActions | undefined;
  readonly agentActions: ArticleReaderAgentActions | undefined;
  readonly onJumpToComment: (commentId: EntityCommentId) => void;
}

export function ReaderMarginaliaSlot(slotProps: ReaderMarginaliaSlotProps): React.ReactElement {
  const { commentActions, agentActions, onJumpToComment, marginaliaUi, ...rest } = slotProps;
  return (
    <MarginaliaOverlay
      {...rest}
      {...marginaliaUi}
      batchSending={agentActions?.batchSendingComments}
      onAddComment={commentActions?.onAddComment}
      onAskFromComment={
        agentActions?.onAskAgent
          ? (comment) => agentActions.onAskAgent?.({ quote: comment.anchor?.quote ?? comment.bodyMarkdown })
          : undefined
      }
      onBatchSendComments={agentActions?.onBatchSendComments}
      onDeleteComment={commentActions?.onDelete}
      onOpenBinding={agentActions?.onOpenBinding}
      onReopenComment={commentActions?.onReopen}
      onResolveComment={commentActions?.onResolve}
      onSelectComment={(commentId) => {
        onJumpToComment(commentId);
        commentActions?.onSelect?.(commentId);
      }}
      onSendToAgent={agentActions?.onSendToAgent}
      onStatusFilterChange={commentActions?.onStatusFilterChange}
      onUpdateComment={commentActions?.onUpdate}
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
    slotProps.comments.length +
    slotProps.bindings.filter((b) => Boolean(readBindingQuote(b))).length;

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
              onJumpToComment={(commentId) => {
                setOpen(false);
                slotProps.onJumpToComment(commentId);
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
  const { commentActions, agentActions, onJumpToComment } = slotProps;
  return (
    <MarginaliaInlineLayer
      {...slotProps.marginaliaUi}
      activeCommentId={slotProps.activeCommentId}
      bindings={slotProps.bindings}
      bridgeSessions={slotProps.bridgeSessions}
      comments={slotProps.comments}
      containerRef={containerRef}
      deliveryReceipts={slotProps.deliveryReceipts}
      docMarkdown={slotProps.docMarkdown}
      docTitle={slotProps.docTitle}
      enabled={enabled}
      linkedTasksByCommentId={slotProps.linkedTasksByCommentId}
      measureKey={measureKey}
      onAddComment={commentActions?.onAddComment}
      onAskFromComment={
        agentActions?.onAskAgent
          ? (comment) => agentActions.onAskAgent?.({ quote: comment.anchor?.quote ?? comment.bodyMarkdown })
          : undefined
      }
      onConvertToTask={slotProps.onConvertToTask}
      onDeleteComment={commentActions?.onDelete}
      onOpenBinding={agentActions?.onOpenBinding}
      onReopenComment={commentActions?.onReopen}
      onResolveComment={commentActions?.onResolve}
      onSelectComment={(commentId) => {
        onJumpToComment(commentId);
        commentActions?.onSelect?.(commentId);
      }}
      onSendToAgent={agentActions?.onSendToAgent}
      onTargetChange={onTargetChange}
      onToggleLinkedTask={slotProps.onToggleLinkedTask}
      onUpdateComment={commentActions?.onUpdate}
      readOnly={slotProps.readOnly}
      repliesByCommentId={slotProps.repliesByCommentId}
      replyingCommentId={slotProps.replyingCommentId}
      sendingCommentId={slotProps.sendingCommentId}
      shouldSubmitOnKeyDown={slotProps.shouldSubmitOnKeyDown}
      target={target}
    />
  );
}
