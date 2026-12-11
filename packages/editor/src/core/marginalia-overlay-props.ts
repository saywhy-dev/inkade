import type {
  AdeThreadBinding,
  BatchSendHighlightsMode,
  BridgeSessionId,
  BridgeSessionRecord,
  DocumentHighlight,
  HighlightColor,
  HighlightComment,
  HighlightId,
  ThreadBindingId,
} from "@inkade/core";
import type React from "react";
import type {
  MarginaliaAnchorPosition,
  MarginaliaDeliveryReceipt,
  MarginaliaStatusFilter,
} from "./marginalia-helpers.ts";
import type {
  MarginaliaComposerSlotProps,
  MarginaliaRichTextSlotProps,
} from "./marginalia-slots.tsx";

/** Linked task summary surfaced directly on a highlight card. */
export interface LinkedHighlightTaskSummary {
  readonly id: string;
  readonly title: string;
  readonly completed: boolean;
}

/**
 * Public contract of the marginalia rail/inline surface. Declared in its own module so the
 * overlay, the card renderer and the batch-selection hook can share it without a cycle.
 */
export interface MarginaliaOverlayProps {
  readonly highlights: readonly DocumentHighlight[];
  readonly commentsByHighlightId?: Readonly<Record<string, readonly HighlightComment[]>> | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly bridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly anchorPositions: readonly MarginaliaAnchorPosition[];
  readonly activeHighlightId?: HighlightId | null | undefined;
  readonly hoveredHighlightId?: HighlightId | null | undefined;
  readonly statusFilter?: MarginaliaStatusFilter | undefined;
  readonly onStatusFilterChange?: ((next: MarginaliaStatusFilter) => void) | undefined;
  readonly sendingHighlightId?: HighlightId | null | undefined;
  readonly replyingHighlightId?: HighlightId | null | undefined;
  readonly deliveryReceipts?: Readonly<Record<string, MarginaliaDeliveryReceipt>> | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onSelectHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onHoverHighlight?: ((highlightId: HighlightId | null) => void) | undefined;
  readonly onUpdateHighlight?: ((highlightId: HighlightId, patch: { readonly color?: HighlightColor; readonly noteMarkdown?: string }) => void) | undefined;
  readonly onDeleteHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onAddComment?: ((highlightId: HighlightId, bodyMarkdown: string) => void | Promise<unknown>) | undefined;
  /** Host-owned send-key policy for the reply composer (`Enter` vs `⌘+Enter`). */
  readonly shouldSubmitOnKeyDown?: ((event: React.KeyboardEvent) => boolean) | undefined;
  readonly onSendToAgent?: ((highlightId: HighlightId, options?: { readonly bridgeSessionId?: BridgeSessionId | null | undefined; readonly bindingId?: ThreadBindingId | null | undefined; readonly bodyMarkdown?: string | undefined }) => void | Promise<unknown>) | undefined;
  readonly onResolveHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onReopenHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onAskFromHighlight?: ((highlight: DocumentHighlight) => void) | undefined;
  readonly onConvertToTask?: ((highlight: DocumentHighlight) => void | Promise<unknown>) | undefined;
  readonly linkedTasksByHighlightId?: Readonly<Record<string, readonly LinkedHighlightTaskSummary[]>> | undefined;
  readonly onToggleLinkedTask?: ((taskId: string, nextChecked: boolean) => void | Promise<unknown>) | undefined;
  readonly docTitle?: string | undefined;
  readonly docMarkdown?: string | undefined;
  readonly batchSending?: boolean | undefined;
  readonly onBatchSendHighlights?: ((input: {
    readonly highlightIds: readonly HighlightId[];
    readonly mode: BatchSendHighlightsMode;
  }) => void | Promise<unknown>) | undefined;
  readonly RichTextSlot?: React.ComponentType<MarginaliaRichTextSlotProps> | undefined;
  readonly ComposerSlot?: React.ComponentType<MarginaliaComposerSlotProps> | undefined;
  readonly mode?: "rail" | "inline" | undefined;
  readonly className?: string | undefined;
}
