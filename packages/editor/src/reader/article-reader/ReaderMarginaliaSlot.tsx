"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  DocumentHighlight,
  HighlightComment,
  HighlightId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { GridDisclosure } from "@inkade/ui";
import { ChevronDownIcon, ChevronRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  MarginaliaOverlay,
  type MarginaliaDeliveryReceipt,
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

export function MobileCollapsibleMarginalia({
  slotProps,
}: {
  readonly slotProps: ReaderMarginaliaSlotProps;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(true);
  const count = slotProps.highlights.length + slotProps.bindings.filter((b) => Boolean(b.selectionAnchor?.quote)).length;

  return (
    <div className="mt-4 md:hidden" data-testid="reader-mobile-marginalia">
      <button
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-xs font-medium text-foreground"
        onClick={() => setOpen((prev) => !prev)}
        type="button"
      >
        <span>{t("reader.marginaliaCount", { count })}</span>
        {open ? <ChevronDownIcon className="size-3.5 text-muted-foreground" /> : <ChevronRightIcon className="size-3.5 text-muted-foreground" />}
      </button>
      <GridDisclosure duration="quick" open={open}>
        <ReaderMarginaliaSlot {...slotProps} />
      </GridDisclosure>
    </div>
  );
}
