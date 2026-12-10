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
}

/**
 * Builds the `renderCard` closure used by both the rail and inline surfaces, owning every
 * per-card draft (note edit, reply, resolved expansion, session picker) so the overlay itself
 * stays a layout-only component.
 */
export function useMarginaliaCardRenderer({
  props,
  onlineBridgeSessions,
  getCardRefCallback,
  selectable,
  selectedIds,
  onToggleSelected,
}: MarginaliaCardRendererParams) {
  const [editingId, setEditingId] = useState<HighlightId | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [expandedResolvedIds, setExpandedResolvedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [sessionPickerHighlightId, setSessionPickerHighlightId] = useState<HighlightId | null>(null);
  const [internalHoveredId, setInternalHoveredId] = useState<HighlightId | null>(null);
  const effectiveHoveredId =
    props.hoveredHighlightId !== undefined ? props.hoveredHighlightId : internalHoveredId;
  const focusedId = effectiveHoveredId ?? props.activeHighlightId ?? null;

  return (hl: DocumentHighlight, style?: React.CSSProperties, isDrifted = false) => {
    const isEditing = editingId === hl.id;
    const isResolved = hl.status === "resolved";
    const isActive = props.activeHighlightId === hl.id;
    const isHovered = effectiveHoveredId === hl.id;
    const isDimmed = Boolean(focusedId && focusedId !== hl.id);
    return (
      <MarginaliaHighlightCard
        bindings={props.bindings ?? []}
        canAddComment={Boolean(props.onAddComment)}
        canSendToAgent={Boolean(props.onSendToAgent)}
        cardRef={style ? getCardRefCallback(`highlight:${hl.id}`) : undefined}
        comments={(props.commentsByHighlightId ?? {})[hl.id] ?? []}
        ComposerSlot={props.ComposerSlot}
        deliveryReceipt={(props.deliveryReceipts ?? {})[hl.id]}
        highlight={hl}
        isActive={isActive}
        isDimmed={isDimmed}
        isDrifted={isDrifted}
        isEditing={isEditing}
        isExpanded={!isResolved || expandedResolvedIds.has(hl.id)}
        isHovered={isHovered}
        isReplying={props.replyingHighlightId === hl.id}
        isSelected={selectedIds.has(hl.id)}
        isSending={props.sendingHighlightId === hl.id}
        key={hl.id}
        noteDraft={noteDraft}
        onAskFromHighlight={props.onAskFromHighlight}
        onCancelEdit={() => setEditingId(null)}
        onDeleteHighlight={props.onDeleteHighlight}
        onToggleSelected={onToggleSelected}
        selectable={selectable}
        onHoverChange={(hovered) => {
          const next = hovered ? hl.id : null;
          if (props.onHoverHighlight) props.onHoverHighlight(next);
          else setInternalHoveredId(next);
        }}
        onDispatchToAgent={async (options) => {
          if (!props.onSendToAgent) return;
          const draft = (replyDrafts[hl.id] ?? "").trim();
          await props.onSendToAgent(hl.id, { ...options, ...(draft ? { bodyMarkdown: draft } : {}) });
          if (draft) setReplyDrafts((prev) => ({ ...prev, [hl.id]: "" }));
          setSessionPickerHighlightId(null);
        }}
        onNoteDraftChange={setNoteDraft}
        onReopenHighlight={props.onReopenHighlight}
        onReplyDraftChange={(next) => setReplyDrafts((prev) => ({ ...prev, [hl.id]: next }))}
        onResolveHighlight={props.onResolveHighlight}
        onSaveEdit={() => {
          props.onUpdateHighlight?.(hl.id, { noteMarkdown: noteDraft });
          setEditingId(null);
        }}
        onSelectHighlight={props.onSelectHighlight}
        onSessionPickerOpenChange={(open) => setSessionPickerHighlightId(open ? hl.id : null)}
        shouldSubmitOnKeyDown={props.shouldSubmitOnKeyDown}
        onSubmitReply={async () => {
          const draft = (replyDrafts[hl.id] ?? "").trim();
          if (!draft || !props.onAddComment) return;
          await props.onAddComment(hl.id, draft);
          setReplyDrafts((prev) => ({ ...prev, [hl.id]: "" }));
        }}
        onToggleEdit={() => {
          setEditingId(isEditing ? null : hl.id);
          setNoteDraft(hl.noteMarkdown);
        }}
        onToggleResolvedExpand={() =>
          setExpandedResolvedIds((prev) => {
            const next = new Set(prev);
            if (next.has(hl.id)) next.delete(hl.id);
            else next.add(hl.id);
            return next;
          })
        }
        onUpdateHighlight={props.onUpdateHighlight}
        onlineBridgeSessions={onlineBridgeSessions}
        readOnly={props.readOnly ?? false}
        replyDraft={replyDrafts[hl.id] ?? ""}
        RichTextSlot={props.RichTextSlot}
        sessionPickerOpen={sessionPickerHighlightId === hl.id}
        style={style}
      />
    );
  };
}
