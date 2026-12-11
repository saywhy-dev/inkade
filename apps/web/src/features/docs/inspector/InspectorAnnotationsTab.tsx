import type {
  AdeThreadBinding,
  DocumentHighlight,
  DocumentRecord,
  HighlightId,
} from "@inkade/core";
import {
  MarginaliaBatchBar,
  MarginaliaBatchHeaderToggle,
  MarginaliaFilterBar,
  partitionMarginaliaHighlights,
  useMarginaliaCardRenderer,
  useMarginaliaSelection,
  type MarginaliaOverlayProps,
} from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, TabsPanel, Textarea } from "@inkade/ui";
import { ChatIcon, SendIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../../lib/send-key.ts";
import type { useInspectorAnnotationsData } from "./useInspectorAnnotationsData.ts";

export interface InspectorAnnotationsTabProps {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly bindings: readonly AdeThreadBinding[];
  readonly annotations: ReturnType<typeof useInspectorAnnotationsData>;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}

function scrollToHighlightMarkInCanvas(highlightId: HighlightId): void {
  if (typeof document === "undefined") return;
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(highlightId) : highlightId;
  const el =
    document.querySelector<HTMLElement>(`[data-slot="document-canvas"] mark[data-highlight-id="${escaped}"]`) ??
    document.querySelector<HTMLElement>(`mark[data-highlight-id="${escaped}"]`);
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function DocumentDiscussionComposer({
  creating,
  sendMessageKey,
  onSubmitDiscussion,
}: {
  readonly creating: boolean;
  readonly sendMessageKey: ReturnType<typeof useSendMessageKey>;
  readonly onSubmitDiscussion: (noteMarkdown: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [draft, setDraft] = useState("");

  const submitNow = (): void => {
    const trimmed = draft.trim();
    if (!trimmed || creating) return;
    setDraft("");
    onSubmitDiscussion(trimmed);
  };

  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background p-2.5"
      data-testid="inspector-doc-discussion-form"
      onSubmit={(e) => {
        e.preventDefault();
        submitNow();
      }}
    >
      <Textarea
        aria-label={t("document.discussionsTitle")}
        className="min-h-16 resize-y text-xs"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (shouldSubmitWithSendKey(e, sendMessageKey)) {
            e.preventDefault();
            submitNow();
          }
        }}
        placeholder={t("document.addDiscussionPlaceholder")}
        value={draft}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">{t("document.discussionsTitle")}</span>
        <Button
          data-testid="inspector-post-discussion-btn"
          disabled={!draft.trim()}
          loading={creating}
          size="xs"
          type="submit"
          variant="default"
        >
          <SendIcon className="size-3" />
          <span>{t("document.postDiscussionBtn")}</span>
        </Button>
      </div>
    </form>
  );
}

function AnnotationsSectionsList({
  documentDiscussions,
  anchoredHighlights,
  renderCard,
}: {
  readonly documentDiscussions: readonly DocumentHighlight[];
  readonly anchoredHighlights: readonly DocumentHighlight[];
  readonly renderCard: (hl: DocumentHighlight) => React.ReactElement;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (documentDiscussions.length === 0 && anchoredHighlights.length === 0) {
    return (
      <Empty className="py-6" density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon"><ChatIcon /></EmptyMedia>
          <EmptyDescription>{t("reader.sidebarHighlightsEmpty")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <>
      {documentDiscussions.length > 0 ? (
        <section className="flex flex-col gap-2" data-testid="inspector-doc-discussions-list">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <span>{t("document.discussionsTitle")}</span>
            <span className="font-mono tabular-nums">{documentDiscussions.length}</span>
          </div>
          {documentDiscussions.map((hl) => renderCard(hl))}
        </section>
      ) : null}
      {anchoredHighlights.length > 0 ? (
        <section className="flex flex-col gap-2" data-testid="inspector-anchored-highlights-list">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <span>{t("reader.marginaliaTitle")}</span>
            <span className="font-mono tabular-nums">{anchoredHighlights.length}</span>
          </div>
          {anchoredHighlights.map((hl) => renderCard(hl))}
        </section>
      ) : null}
    </>
  );
}

export function InspectorAnnotationsTab({
  doc,
  isReadOnly,
  bindings,
  annotations,
  onOpenBinding,
}: InspectorAnnotationsTabProps): React.ReactElement {
  const sendMessageKey = useSendMessageKey();
  const [editingHighlightId, setEditingHighlightId] = useState<HighlightId | null>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const { highlights, commentsByHighlightId, onlineBridgeSessions, activeHighlightId, setActiveHighlightId } = annotations;

  const shouldSubmitOnKeyDown = useCallback(
    (event: React.KeyboardEvent) => shouldSubmitWithSendKey(event, sendMessageKey),
    [sendMessageKey],
  );
  const selection = useMarginaliaSelection({
    highlights,
    commentsByHighlightId,
    readOnly: isReadOnly,
    docTitle: doc.title,
    docMarkdown: doc.contentMarkdown,
    onBatchSendHighlights: annotations.batchSendHighlights,
  });
  const { anchoredHighlights, documentDiscussions } = useMemo(
    () => partitionMarginaliaHighlights(selection.filteredHighlights),
    [selection.filteredHighlights],
  );
  const toggleExpandedId = useCallback((highlightId: HighlightId, currentlyExpanded: boolean) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (currentlyExpanded) next.delete(highlightId);
      else next.add(highlightId);
      return next;
    });
  }, []);

  const overlayProxyProps: MarginaliaOverlayProps = {
    highlights,
    commentsByHighlightId,
    bindings,
    bridgeSessions: onlineBridgeSessions,
    anchorPositions: [],
    activeHighlightId,
    sendingHighlightId: annotations.sendingHighlightId,
    replyingHighlightId: annotations.replyingHighlightId,
    deliveryReceipts: annotations.deliveryReceipts,
    readOnly: isReadOnly,
    docTitle: doc.title,
    docMarkdown: doc.contentMarkdown,
    shouldSubmitOnKeyDown,
    onSelectHighlight: (hlId) => {
      setActiveHighlightId(hlId);
      scrollToHighlightMarkInCanvas(hlId);
    },
    onUpdateHighlight: (hlId, patch) => annotations.updateHighlight({ highlightId: hlId, patch }),
    onDeleteHighlight: (hlId) => annotations.deleteHighlight(hlId),
    onAddComment: annotations.addComment,
    onSendToAgent: annotations.sendToAgent,
    onResolveHighlight: (hlId) => annotations.resolveHighlight({ highlightId: hlId, documentId: doc.id }),
    onReopenHighlight: (hlId) => annotations.reopenHighlight({ highlightId: hlId, documentId: doc.id }),
    onOpenBinding,
    onBatchSendHighlights: annotations.batchSendHighlights,
    batchSending: annotations.batchSending,
  };

  const renderCard = useMarginaliaCardRenderer({
    props: overlayProxyProps,
    onlineBridgeSessions,
    getCardRefCallback: () => () => {},
    selectable: selection.selectable,
    selectedIds: selection.selectedIds,
    onToggleSelected: selection.toggleSelectHighlight,
    editingHighlightId,
    onEditingHighlightChange: setEditingHighlightId,
    expandedIds,
    onToggleExpandedId: toggleExpandedId,
  });

  return (
    <TabsPanel className="flex flex-col gap-3" data-testid="inspector-annotations-panel" value="annotations">
      {!isReadOnly ? (
        <DocumentDiscussionComposer
          creating={annotations.creatingDiscussion}
          onSubmitDiscussion={(body) => {
            void annotations.createDocumentDiscussion(body).catch(() => {
              // intentional-fallback: error toast handled inside useDocumentHighlightMutations
            });
          }}
          sendMessageKey={sendMessageKey}
        />
      ) : null}
      {highlights.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <MarginaliaFilterBar highlights={highlights} onChange={selection.setStatusFilter} statusFilter={selection.statusFilter} />
          {selection.selectable ? (
            <MarginaliaBatchHeaderToggle allOpenSelected={selection.allOpenSelected} onToggleAll={selection.handleSelectAllOpen} openCount={selection.openHighlights.length} />
          ) : null}
        </div>
      ) : null}
      <AnnotationsSectionsList anchoredHighlights={anchoredHighlights} documentDiscussions={documentDiscussions} renderCard={renderCard} />
      {selection.selectable ? (
        <MarginaliaBatchBar batchSending={annotations.batchSending} copiedBatch={selection.copiedBatch} hasBatchSend onBatchSend={(sendMode) => void selection.handleBatchSend(sendMode)} onClearSelection={selection.clearSelection} onCopyChecklist={selection.handleCopyBatchChecklist} selectedCount={selection.selectedCount} />
      ) : null}
    </TabsPanel>
  );
}
