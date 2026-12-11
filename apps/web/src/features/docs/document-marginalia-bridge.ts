import type { DocumentRecord, HighlightColor, HighlightId, SelectionAnchor } from "@inkade/core";
import type { MarginaliaAnchorPosition, MarginaliaOverlayProps } from "@inkade/editor/core";

export type LinkedHighlightTaskSummary = NonNullable<
  MarginaliaOverlayProps["linkedTasksByHighlightId"]
>[string][number];
import type React from "react";
import { EMPTY_BINDINGS, EMPTY_HIGHLIGHTS } from "./types.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export function buildSharedHighlightContext(state: DocumentDetailState, doc: DocumentRecord) {
  const { t, stage, review } = state;
  const askForAnchor = (anchor: SelectionAnchor): void =>
    state.openDispatch({
      documentId: doc.id,
      documentTitle: doc.title,
      selectionAnchor: anchor,
      excerpt: anchor.quote,
      defaultTitle: t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }),
    });

  const onCreate = (input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: HighlightColor;
    readonly noteMarkdown?: string | undefined;
  }) =>
    review.createHighlightMutation.mutate({
      quote: input.quote,
      prefixContext: input.prefixContext,
      suffixContext: input.suffixContext,
      color: input.color,
      ...(input.noteMarkdown !== undefined ? { noteMarkdown: input.noteMarkdown } : {}),
    });

  const highlightActions = {
    onAddComment: review.handleAddHighlightComment,
    onCreate,
    onDelete: (id: Parameters<typeof review.deleteHighlightMutation.mutate>[0]) => review.deleteHighlightMutation.mutate(id),
    onReopen: (highlightId: Parameters<typeof review.reopenHighlightMutation.mutate>[0]["highlightId"]) =>
      review.reopenHighlightMutation.mutate({ highlightId, documentId: doc.id }),
    onResolve: (highlightId: Parameters<typeof review.resolveHighlightMutation.mutate>[0]["highlightId"]) =>
      review.resolveHighlightMutation.mutate({ highlightId, documentId: doc.id }),
    onSelect: (hlId: Parameters<typeof stage.setActiveHighlightId>[0]) => stage.setActiveHighlightId(hlId),
    onSelectionQuoteChange: stage.setSelectedReaderQuote,
    onStatusFilterChange: stage.setHighlightStatusFilter,
    onUpdate: (
      highlightId: Parameters<typeof review.updateHighlightMutation.mutate>[0]["highlightId"],
      patch: Parameters<typeof review.updateHighlightMutation.mutate>[0]["patch"],
    ) => review.updateHighlightMutation.mutate({ highlightId, patch }),
  };

  return {
    askForAnchor,
    highlightActions,
    sharedBindings: review.bindingsQuery.data ?? EMPTY_BINDINGS,
    sharedHighlights: review.highlightsQuery.data ?? EMPTY_HIGHLIGHTS,
    replyingHighlightId: review.addCommentMutation.isPending ? (review.addCommentMutation.variables?.highlightId ?? null) : null,
    sendingHighlightId: review.sendHighlightToAgentMutation.isPending ? (review.sendHighlightToAgentMutation.variables?.highlightId ?? null) : null,
  };
}

export function buildDocumentRailMarginaliaProps(params: {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly anchorPositions: readonly MarginaliaAnchorPosition[];
  readonly hoveredHighlightId: HighlightId | null;
  readonly linkedTasksByHighlightId?: Readonly<Record<string, readonly LinkedHighlightTaskSummary[]>> | undefined;
  readonly onHoverHighlight: (hlId: HighlightId | null) => void;
  readonly shouldSubmitOnKeyDown: (event: React.KeyboardEvent) => boolean;
}): MarginaliaOverlayProps {
  const {
    state,
    doc,
    anchorPositions,
    hoveredHighlightId,
    linkedTasksByHighlightId,
    onHoverHighlight,
    shouldSubmitOnKeyDown,
  } = params;
  const { stage, review } = state;
  const ctx = buildSharedHighlightContext(state, doc);

  return {
    activeHighlightId: stage.activeHighlightId,
    anchorPositions,
    batchSending: review.batchSendHighlightsMutation.isPending,
    bindings: ctx.sharedBindings,
    bridgeSessions: stage.onlineBridgeSessions,
    commentsByHighlightId: review.commentsByHighlightId,
    deliveryReceipts: review.deliveryReceipts,
    docMarkdown: doc.contentMarkdown,
    docTitle: doc.title,
    highlights: ctx.sharedHighlights,
    hoveredHighlightId,
    linkedTasksByHighlightId,
    mode: "rail",
    onAddComment: ctx.highlightActions.onAddComment,
    onAskFromHighlight: (hl) => ctx.askForAnchor({ quote: hl.quote }),
    onBatchSendHighlights: review.handleBatchSendHighlights,
    onConvertToTask: (hl) => review.handleConvertHighlightToTask(hl, doc.spaceId),
    onDeleteHighlight: ctx.highlightActions.onDelete,
    onHoverHighlight,
    onOpenBinding: (binding) => state.openBindingTarget(binding),
    onReopenHighlight: ctx.highlightActions.onReopen,
    onResolveHighlight: ctx.highlightActions.onResolve,
    onSelectHighlight: (hlId) => {
      if (stage.editing) {
        stage.scrollToHighlight(hlId);
      } else {
        stage.setActiveHighlightId(hlId);
      }
    },
    onSendToAgent: review.handleSendHighlightToAgent,
    onStatusFilterChange: ctx.highlightActions.onStatusFilterChange,
    onToggleLinkedTask: review.handleToggleLinkedTask,
    onUpdateHighlight: ctx.highlightActions.onUpdate,
    readOnly: state.isReadOnly,
    replyingHighlightId: ctx.replyingHighlightId,
    sendingHighlightId: ctx.sendingHighlightId,
    shouldSubmitOnKeyDown,
    statusFilter: stage.highlightStatusFilter,
  };
}
