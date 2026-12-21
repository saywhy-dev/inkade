"use client";

import type {
  BridgeSessionRecord,
  EntityCommentId,
  EntityCommentRecord,
} from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { MarginaliaHighlightCard } from "./MarginaliaHighlightCard.tsx";
import type { MarginaliaOverlayProps } from "./marginalia-overlay-props.ts";
import { COMMENT_STATUSES } from "@inkade/core/pure";

export interface MarginaliaActiveCollapseController {
  readonly suppressedAutoExpandId: EntityCommentId | null;
  readonly suppressActiveCollapse: (commentId: EntityCommentId) => void;
  readonly clearSuppressedCollapse: (commentId: EntityCommentId) => void;
}

/**
 * Tracks explicit user collapse of the currently active open comment so `activeCommentId`
 * auto-expands on focus change without locking the card open when the user clicks collapse.
 */
export function useMarginaliaActiveCollapse(
  activeCommentId: EntityCommentId | null | undefined,
): MarginaliaActiveCollapseController {
  const normalizedActiveId = activeCommentId ?? null;
  const [suppressedActive, setSuppressedActive] = useState<{
    readonly id: EntityCommentId;
    readonly activeRef: EntityCommentId | null;
  } | null>(null);

  useEffect(() => {
    setSuppressedActive(null);
  }, [normalizedActiveId]);

  const suppressedAutoExpandId =
    suppressedActive && suppressedActive.activeRef === normalizedActiveId
      ? suppressedActive.id
      : null;

  const suppressActiveCollapse = useCallback(
    (commentId: EntityCommentId) => {
      if (normalizedActiveId === commentId) {
        setSuppressedActive({ id: commentId, activeRef: normalizedActiveId });
      }
    },
    [normalizedActiveId],
  );

  const clearSuppressedCollapse = useCallback((commentId: EntityCommentId) => {
    setSuppressedActive((prev) => (prev?.id === commentId ? null : prev));
  }, []);

  return {
    suppressedAutoExpandId,
    suppressActiveCollapse,
    clearSuppressedCollapse,
  };
}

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
  readonly bodyDraftsById: Readonly<Record<string, string>>;
  readonly onBodyDraftChange: (commentId: EntityCommentId, next: string) => void;
  readonly onBodyDraftClear?: ((commentId: EntityCommentId) => void) | undefined;
  readonly replyDraftsById: Readonly<Record<string, string>>;
  readonly onReplyDraftChange: (commentId: EntityCommentId, next: string) => void;
  readonly surface?: "standalone" | "embedded" | undefined;
  readonly activeCollapse?: MarginaliaActiveCollapseController | undefined;
}

/**
 * Builds the `renderCard` closure shared by the rail, inline, and Inspector surfaces.
 * Editing target, expanded cards, and per-comment drafts are owned by the caller so a
 * surface switch or component unmount never drops an unsent draft.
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
  bodyDraftsById,
  onBodyDraftChange,
  onBodyDraftClear,
  replyDraftsById,
  onReplyDraftChange,
  surface = "standalone",
  activeCollapse: sharedActiveCollapse,
}: MarginaliaCardRendererParams) {
  const [sessionPickerCommentId, setSessionPickerCommentId] = useState<EntityCommentId | null>(null);
  const [internalHoveredId, setInternalHoveredId] = useState<EntityCommentId | null>(null);
  const localActiveCollapse = useMarginaliaActiveCollapse(props.activeCommentId);
  const activeCollapse = sharedActiveCollapse ?? localActiveCollapse;
  const effectiveHoveredId =
    props.hoveredCommentId !== undefined ? props.hoveredCommentId : internalHoveredId;
  const focusedId = effectiveHoveredId ?? props.activeCommentId ?? null;

  return (
    comment: EntityCommentRecord,
    style?: React.CSSProperties,
    isDrifted = false,
    surfaceOverride?: "standalone" | "embedded",
  ) => {
    const isEditing = editingCommentId === comment.id;
    const isActive = props.activeCommentId === comment.id;
    const isAutoExpanded =
      isActive &&
      comment.status !== COMMENT_STATUSES.byKey.Resolved &&
      activeCollapse.suppressedAutoExpandId !== comment.id;
    const isExpanded = expandedIds.has(comment.id) || isAutoExpanded;
    const isHovered = effectiveHoveredId === comment.id;
    const isDimmed = Boolean(focusedId && focusedId !== comment.id);
    const bodyDraft = bodyDraftsById[comment.id] ?? comment.bodyMarkdown;
    const replyDraft = replyDraftsById[comment.id] ?? "";

    return (
      <MarginaliaHighlightCard
        actions={{
          onToggleSelected,
          onSelectComment: props.onSelectComment,
          onToggleExpand: () => {
            if (isExpanded) {
              if (isActive && comment.status !== COMMENT_STATUSES.byKey.Resolved) {
                activeCollapse.suppressActiveCollapse(comment.id);
              }
              onToggleExpandedId(comment.id, true);
              return;
            }
            activeCollapse.clearSuppressedCollapse(comment.id);
            onToggleExpandedId(comment.id, false);
          },
          onHoverChange: (hovered) => {
            const next = hovered ? comment.id : null;
            if (props.onHoverComment) props.onHoverComment(next);
            else setInternalHoveredId(next);
          },
          onToggleEdit: () => {
            onEditingCommentChange(isEditing ? null : comment.id);
          },
          onBodyDraftChange: (next) => onBodyDraftChange(comment.id, next),
          onCancelEdit: () => {
            onBodyDraftClear?.(comment.id);
            onEditingCommentChange(null);
          },
          onSaveEdit: () => {
            const result = props.onUpdateComment?.(comment.id, { bodyMarkdown: bodyDraft });
            const closeAfterSave = (): void => {
              onBodyDraftClear?.(comment.id);
              onEditingCommentChange(null);
            };
            if (result && typeof result.then === "function") {
              void result.then(
                // Keep the draft and editing state when persistence fails.
                () => closeAfterSave(),
                () => undefined,
              );
              return;
            }
            closeAfterSave();
          },
          onUpdateComment: props.onUpdateComment,
          onDeleteComment: props.onDeleteComment,
          onResolveComment: props.onResolveComment,
          onReopenComment: props.onReopenComment,
          onAskFromComment: props.onAskFromComment,
          onConvertToTask: props.onConvertToTask,
          onToggleLinkedTask: props.onToggleLinkedTask,
          onReplyDraftChange: (next) => onReplyDraftChange(comment.id, next),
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
            onReplyDraftChange(comment.id, "");
          },
          onSessionPickerOpenChange: (open) => setSessionPickerCommentId(open ? comment.id : null),
          onDispatchToAgent: async (options) => {
            if (!props.onSendToAgent) return;
            const draft = replyDraft.trim();
            await props.onSendToAgent(comment.id, { ...options, ...(draft ? { bodyMarkdown: draft } : {}) });
            if (draft) onReplyDraftChange(comment.id, "");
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
          replyDraft,
          sessionPickerOpen: sessionPickerCommentId === comment.id,
          readOnly: props.readOnly ?? false,
          canAddComment: Boolean(props.onAddComment),
          canSendToAgent: Boolean(props.onSendToAgent),
        }}
        style={style}
        surface={surfaceOverride ?? surface}
      />
    );
  };
}
