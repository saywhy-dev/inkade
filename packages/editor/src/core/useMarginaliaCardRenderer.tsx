"use client";

import type { BridgeSessionRecord, DocumentHighlight, HighlightId } from "@inkade/core";
import type React from "react";
import { useState } from "react";
import { MarginaliaHighlightCard } from "./MarginaliaHighlightCard.tsx";
import type { MarginaliaOverlayProps } from "./marginalia-overlay-props.ts";

interface MarginaliaCardRendererParams {
  readonly props: MarginaliaOverlayProps;
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly getCardRefCallback: (cardKey: string) => (node: HTMLDivElement | null) => void;
  readonly selectable: boolean;
  readonly selectedIds: ReadonlySet<HighlightId>;
  readonly onToggleSelected: (highlightId: HighlightId) => void;
  readonly editingHighlightId: HighlightId | null;
  readonly onEditingHighlightChange: (next: HighlightId | null) => void;
  readonly expandedIds: ReadonlySet<string>;
  readonly onToggleExpandedId: (highlightId: HighlightId, defaultExpanded: boolean) => void;
}

/**
 * Builds the `renderCard` closure shared by the rail and inline marginalia surfaces,
 * keeping draft replies, note editing, and hover state isolated from layout geometry.
 */
export function useMarginaliaCardRenderer({
  props,
  onlineBridgeSessions,
  getCardRefCallback,
  selectable,
  selectedIds,
  onToggleSelected,
  editingHighlightId,
  onEditingHighlightChange,
  expandedIds,
  onToggleExpandedId,
}: MarginaliaCardRendererParams) {
  const [noteDraft, setNoteDraft] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [sessionPickerHighlightId, setSessionPickerHighlightId] = useState<HighlightId | null>(null);
  const [internalHoveredId, setInternalHoveredId] = useState<HighlightId | null>(null);
  const effectiveHoveredId =
    props.hoveredHighlightId !== undefined ? props.hoveredHighlightId : internalHoveredId;
  const focusedId = effectiveHoveredId ?? props.activeHighlightId ?? null;

  return (hl: DocumentHighlight, style?: React.CSSProperties, isDrifted = false) => {
    const isEditing = editingHighlightId === hl.id;
    const isActive = props.activeHighlightId === hl.id;
    const isExpanded = expandedIds.has(hl.id) || (isActive && hl.status !== "resolved");
    const isHovered = effectiveHoveredId === hl.id;
    const isDimmed = Boolean(focusedId && focusedId !== hl.id);

    return (
      <MarginaliaHighlightCard
        actions={{
          onToggleSelected,
          onSelectHighlight: props.onSelectHighlight,
          onToggleExpand: () => onToggleExpandedId(hl.id, isExpanded),
          onHoverChange: (hovered) => {
            const next = hovered ? hl.id : null;
            if (props.onHoverHighlight) props.onHoverHighlight(next);
            else setInternalHoveredId(next);
          },
          onToggleEdit: () => {
            onEditingHighlightChange(isEditing ? null : hl.id);
            setNoteDraft(hl.noteMarkdown);
          },
          onNoteDraftChange: setNoteDraft,
          onCancelEdit: () => onEditingHighlightChange(null),
          onSaveEdit: () => {
            props.onUpdateHighlight?.(hl.id, { noteMarkdown: noteDraft });
            onEditingHighlightChange(null);
          },
          onUpdateHighlight: props.onUpdateHighlight,
          onDeleteHighlight: props.onDeleteHighlight,
          onResolveHighlight: props.onResolveHighlight,
          onReopenHighlight: props.onReopenHighlight,
          onAskFromHighlight: props.onAskFromHighlight,
          onConvertToTask: props.onConvertToTask,
          onToggleLinkedTask: props.onToggleLinkedTask,
          onReplyDraftChange: (next) => setReplyDrafts((prev) => ({ ...prev, [hl.id]: next })),
          shouldSubmitOnKeyDown: props.shouldSubmitOnKeyDown,
          onSubmitReply: async () => {
            const draft = (replyDrafts[hl.id] ?? "").trim();
            if (!draft || !props.onAddComment) return;
            await props.onAddComment(hl.id, draft);
            setReplyDrafts((prev) => ({ ...prev, [hl.id]: "" }));
          },
          onSessionPickerOpenChange: (open) => setSessionPickerHighlightId(open ? hl.id : null),
          onDispatchToAgent: async (options) => {
            if (!props.onSendToAgent) return;
            const draft = (replyDrafts[hl.id] ?? "").trim();
            await props.onSendToAgent(hl.id, { ...options, ...(draft ? { bodyMarkdown: draft } : {}) });
            if (draft) setReplyDrafts((prev) => ({ ...prev, [hl.id]: "" }));
            setSessionPickerHighlightId(null);
          },
        }}
        cardRef={style ? getCardRefCallback(`highlight:${hl.id}`) : undefined}
        item={{
          highlight: hl,
          comments: (props.commentsByHighlightId ?? {})[hl.id] ?? [],
          bindings: props.bindings ?? [],
          onlineBridgeSessions,
          deliveryReceipt: (props.deliveryReceipts ?? {})[hl.id],
          linkedTasks: (props.linkedTasksByHighlightId ?? {})[hl.id],
        }}
        key={hl.id}
        slots={{ RichTextSlot: props.RichTextSlot, ComposerSlot: props.ComposerSlot }}
        state={{
          isActive,
          isHovered,
          isDimmed,
          isDrifted,
          selectable,
          isSelected: selectedIds.has(hl.id),
          isEditing,
          isExpanded,
          isSending: props.sendingHighlightId === hl.id,
          isReplying: props.replyingHighlightId === hl.id,
          noteDraft,
          replyDraft: replyDrafts[hl.id] ?? "",
          sessionPickerOpen: sessionPickerHighlightId === hl.id,
          readOnly: props.readOnly ?? false,
          canAddComment: Boolean(props.onAddComment),
          canSendToAgent: Boolean(props.onSendToAgent),
        }}
        style={style}
      />
    );
  };
}
