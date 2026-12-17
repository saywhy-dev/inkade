import type {
  AdeKind,
  AdeThreadBinding,
  BridgeSessionId,
  BridgeSessionRecord,
  CommentColor,
  EntityCommentId,
  EntityCommentRecord,
  ThreadBindingId,
} from "@inkade/core";
import type React from "react";
import type {
  BatchSendCommentsMode,
  MarginaliaDeliveryReceipt,
  MarginaliaStatusFilter,
} from "./marginalia-helpers.ts";
import type { MarginaliaAnchorPosition } from "./marginalia-layout.ts";
import type {
  MarginaliaComposerSlotProps,
  MarginaliaRichTextSlotProps,
} from "./marginalia-slots.tsx";

/** Linked task summary surfaced directly on a marginalia comment card. */
export interface LinkedCommentTaskSummary {
  readonly id: string;
  readonly title: string;
  readonly completed: boolean;
}

export interface CommentReplyMentionContext {
  readonly mentionBindingId?: ThreadBindingId | undefined;
  readonly mentionAdeKind?: AdeKind | undefined;
}

/**
 * Public contract of the marginalia rail/inline surface. Declared in its own module so the
 * overlay, the card renderer and the batch-selection hook can share it without a cycle.
 */
export interface MarginaliaSharedUiProps {
  readonly editingCommentId?: EntityCommentId | null | undefined;
  readonly onEditingCommentChange?: ((next: EntityCommentId | null) => void) | undefined;
  readonly expandedIds?: ReadonlySet<string> | undefined;
  readonly onToggleExpandedId?: ((commentId: EntityCommentId, currentlyExpanded: boolean) => void) | undefined;
  readonly bodyDraftsById?: Readonly<Record<string, string>> | undefined;
  readonly onBodyDraftChange?: ((commentId: EntityCommentId, next: string) => void) | undefined;
  readonly onBodyDraftClear?: ((commentId: EntityCommentId) => void) | undefined;
  readonly replyDraftsById?: Readonly<Record<string, string>> | undefined;
  readonly onReplyDraftChange?: ((commentId: EntityCommentId, next: string) => void) | undefined;
  readonly selectedIds?: ReadonlySet<EntityCommentId> | undefined;
  readonly onSelectedIdsChange?: ((next: ReadonlySet<EntityCommentId>) => void) | undefined;
}

export interface MarginaliaOverlayProps extends MarginaliaSharedUiProps {
  readonly comments: readonly EntityCommentRecord[];
  readonly repliesByCommentId?: Readonly<Record<string, readonly EntityCommentRecord[]>> | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly bridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly anchorPositions: readonly MarginaliaAnchorPosition[];
  readonly activeCommentId?: EntityCommentId | null | undefined;
  readonly hoveredCommentId?: EntityCommentId | null | undefined;
  readonly statusFilter?: MarginaliaStatusFilter | undefined;
  readonly onStatusFilterChange?: ((next: MarginaliaStatusFilter) => void) | undefined;
  readonly sendingCommentId?: EntityCommentId | null | undefined;
  readonly replyingCommentId?: EntityCommentId | null | undefined;
  readonly deliveryReceipts?: Readonly<Record<string, MarginaliaDeliveryReceipt>> | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onSelectComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onHoverComment?: ((commentId: EntityCommentId | null) => void) | undefined;
  readonly onUpdateComment?: ((
    commentId: EntityCommentId,
    patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
  ) => void | Promise<unknown>) | undefined;
  readonly onDeleteComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onAddComment?: ((
    commentId: EntityCommentId,
    bodyMarkdown: string,
    mention?: CommentReplyMentionContext,
  ) => void | Promise<unknown>) | undefined;
  /** Host-owned send-key policy for the reply composer (`Enter` vs `⌘+Enter`). */
  readonly shouldSubmitOnKeyDown?: ((event: React.KeyboardEvent) => boolean) | undefined;
  readonly onSendToAgent?: ((
    commentId: EntityCommentId,
    options?: {
      readonly bridgeSessionId?: BridgeSessionId | null | undefined;
      readonly bindingId?: ThreadBindingId | null | undefined;
      readonly bodyMarkdown?: string | undefined;
      readonly mentionBindingId?: ThreadBindingId | null | undefined;
    },
  ) => void | Promise<unknown>) | undefined;
  readonly onResolveComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onReopenComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onAskFromComment?: ((comment: EntityCommentRecord) => void) | undefined;
  readonly onConvertToTask?: ((comment: EntityCommentRecord) => void | Promise<unknown>) | undefined;
  readonly linkedTasksByCommentId?: Readonly<Record<string, readonly LinkedCommentTaskSummary[]>> | undefined;
  readonly onToggleLinkedTask?: ((taskId: string, nextChecked: boolean) => void | Promise<unknown>) | undefined;
  readonly docTitle?: string | undefined;
  readonly docMarkdown?: string | undefined;
  readonly batchSending?: boolean | undefined;
  readonly onBatchSendComments?: ((input: {
    readonly commentIds: readonly EntityCommentId[];
    readonly mode: BatchSendCommentsMode;
  }) => void | Promise<unknown>) | undefined;
  readonly RichTextSlot?: React.ComponentType<MarginaliaRichTextSlotProps> | undefined;
  readonly ComposerSlot?: React.ComponentType<MarginaliaComposerSlotProps> | undefined;
  readonly mode?: "rail" | "inline" | undefined;
  readonly className?: string | undefined;
}
