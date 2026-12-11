"use client";

import type {
  BridgeSessionRecord,
  EntityCommentId,
  EntityCommentRecord,
} from "@inkade/core";
import type React from "react";
import { useState } from "react";
import { MarginaliaHighlightCard } from "./MarginaliaHighlightCard.tsx";
import type { MarginaliaOverlayProps } from "./marginalia-overlay-props.ts";

interface MarginaliaCardRendererParams {
  readonly props: MarginaliaOverlayProps;
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly getCardRefCallback: (cardKey: string) => (node: HTMLDivElement | null) => void;
  readonly selectable: boolean;
  readonly selectedIds: ReadonlySet<EntityCommentId>;
  readonly onToggleSelected: (commentId: EntityCommentId) => void;
  readonly editingCommentId: EntityCommentId | null;
  readonly onEditingCommentChange: (next: EntityCommentId | null) => void;
  readonly expandedIds: ReadonlySet<string>;
  readonly onToggleExpandedId: (commentId: EntityCommentId, defaultExpanded: boolean) => void;
}

/**
 * Builds the `renderCard` closure shared by the rail and inline marginalia surfaces,
 * keeping draft replies, body editing, and hover state isolated from layout geometry.
 */
export function useMarginaliaCardRenderer({
  props,
  onlineBridgeSessions,
  getCardRefCallback,
  selectable,
  selectedIds,
  onToggleSelected,
  editingCommentId,
  onEditingCommentChange,
  expandedIds,
  onToggleExpandedId,
}: MarginaliaCardRendererParams) {
  const [bodyDraft, setBodyDraft] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [sessionPickerCommentId, setSessionPickerCommentId] = useState<EntityCommentId | null>(null);
  const [internalHoveredId, setInternalHoveredId] = useState<EntityCommentId | null>(null);
  const effectiveHoveredId =
    props.hoveredCommentId !== undefined ? props.hoveredCommentId : internalHoveredId;
  const focusedId = effectiveHoveredId ?? props.activeCommentId ?? null;

  return (comment: EntityCommentRecord, style?: React.CSSProperties, isDrifted = false) => {
    const isEditing = editingCommentId === comment.id;
    const isActive = props.activeCommentId === comment.id;
    const isExpanded = expandedIds.has(comment.id) || (isActive && comment.status !== "resolved");
    const isHovered = effectiveHoveredId === comment.id;
    const isDimmed = Boolean(focusedId && focusedId !== comment.id);

    return (
      <MarginaliaHighlightCard
        actions={{
          onToggleSelected,
          onSelectComment: props.onSelectComment,
          onToggleExpand: () => onToggleExpandedId(comment.id, isExpanded),
          onHoverChange: (hovered) => {
            const next = hovered ? comment.id : null;
            if (props.onHoverComment) props.onHoverComment(next);
            else setInternalHoveredId(next);
          },
          onToggleEdit: () => {
            onEditingCommentChange(isEditing ? null : comment.id);
            setBodyDraft(comment.bodyMarkdown);
          },
          onBodyDraftChange: setBodyDraft,
          onCancelEdit: () => onEditingCommentChange(null),
          onSaveEdit: () => {
            props.onUpdateComment?.(comment.id, { bodyMarkdown: bodyDraft });
            onEditingCommentChange(null);
          },
          onUpdateComment: props.onUpdateComment,
          onDeleteComment: props.onDeleteComment,
          onResolveComment: props.onResolveComment,
          onReopenComment: props.onReopenComment,
          onAskFromComment: props.onAskFromComment,
          onConvertToTask: props.onConvertToTask,
          onToggleLinkedTask: props.onToggleLinkedTask,
          onReplyDraftChange: (next) => setReplyDrafts((prev) => ({ ...prev, [comment.id]: next })),
          shouldSubmitOnKeyDown: props.shouldSubmitOnKeyDown,
          onSubmitReply: async (structured) => {
            const draft = structured.bodyMarkdown.trim();
            if (!draft || !props.onAddComment) return;
            await props.onAddComment(comment.id, draft, {
              ...(structured.mentionBindingId
                ? { mentionBindingId: structured.mentionBindingId }
                : {}),
              ...(structured.mentionAdeKind
                ? { mentionAdeKind: structured.mentionAdeKind }
                : {}),
            });
            setReplyDrafts((prev) => ({ ...prev, [comment.id]: "" }));
          },
          onSessionPickerOpenChange: (open) => setSessionPickerCommentId(open ? comment.id : null),
          onDispatchToAgent: async (options) => {
            if (!props.onSendToAgent) return;
            const draft = (replyDrafts[comment.id] ?? "").trim();
            await props.onSendToAgent(comment.id, { ...options, ...(draft ? { bodyMarkdown: draft } : {}) });
            if (draft) setReplyDrafts((prev) => ({ ...prev, [comment.id]: "" }));
            setSessionPickerCommentId(null);
          },
        }}
        cardRef={style ? getCardRefCallback(`comment:${comment.id}`) : undefined}
        item={{
          comment,
          replies: (props.repliesByCommentId ?? {})[comment.id] ?? [],
          bindings: props.bindings ?? [],
          onlineBridgeSessions,
          deliveryReceipt: (props.deliveryReceipts ?? {})[comment.id],
          linkedTasks: (props.linkedTasksByCommentId ?? {})[comment.id],
        }}
        key={comment.id}
        slots={{ RichTextSlot: props.RichTextSlot, ComposerSlot: props.ComposerSlot }}
        state={{
          isActive,
          isHovered,
          isDimmed,
          isDrifted,
          selectable,
          isSelected: selectedIds.has(comment.id),
          isEditing,
          isExpanded,
          isSending: props.sendingCommentId === comment.id,
          isReplying: props.replyingCommentId === comment.id,
          bodyDraft,
          replyDraft: replyDrafts[comment.id] ?? "",
          sessionPickerOpen: sessionPickerCommentId === comment.id,
          readOnly: props.readOnly ?? false,
          canAddComment: Boolean(props.onAddComment),
          canSendToAgent: Boolean(props.onSendToAgent),
        }}
        style={style}
      />
    );
  };
}
