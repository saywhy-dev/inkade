"use client";

import {
  formatHighlightsReviewMarkdown,
  type AdeThreadBinding,
  type BatchSendHighlightsMode,
  type BridgeSessionId,
  type BridgeSessionRecord,
  type DocumentHighlight,
  type HighlightColor,
  type HighlightComment,
  type HighlightId,
  type ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, Menu, MenuItem, MenuPopup, MenuTrigger } from "@inkade/ui";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MarginaliaBindingCard } from "./MarginaliaBindingCard.tsx";
import { MarginaliaHighlightCard } from "./MarginaliaHighlightCard.tsx";
import {
  computeMarginaliaLayout,
  estimateMarginaliaCardHeight,
  filterMarginaliaHighlights,
  formatThreadReceiptInfo,
  HIGHLIGHT_COLOR_SWATCHES,
  matchHighlightAnchor,
  resolveHighlightBinding,
  resolveMarginaliaCollisions,
  type AnchorMatchResult,
  type AnchorSpec,
  type EstimateMarginaliaHeightOptions,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaLayoutItem,
  type MarginaliaPositionedItem,
  type MarginaliaReceiptSummary,
  type MarginaliaStatusFilter,
} from "./marginalia-helpers.ts";

export {
  estimateMarginaliaCardHeight,
  filterMarginaliaHighlights,
  formatThreadReceiptInfo,
  HIGHLIGHT_COLOR_SWATCHES,
  matchHighlightAnchor,
  resolveHighlightBinding,
  resolveMarginaliaCollisions,
  type AnchorMatchResult,
  type AnchorSpec,
  type EstimateMarginaliaHeightOptions,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaLayoutItem,
  type MarginaliaPositionedItem,
  type MarginaliaReceiptSummary,
  type MarginaliaStatusFilter,
};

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
  readonly onSendToAgent?: ((highlightId: HighlightId, options?: { readonly bridgeSessionId?: BridgeSessionId | null | undefined; readonly bindingId?: ThreadBindingId | null | undefined; readonly bodyMarkdown?: string | undefined }) => void | Promise<unknown>) | undefined;
  readonly onResolveHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onReopenHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onAskFromHighlight?: ((highlight: DocumentHighlight) => void) | undefined;
  readonly docTitle?: string | undefined;
  readonly docMarkdown?: string | undefined;
  readonly batchSending?: boolean | undefined;
  readonly onBatchSendHighlights?: ((input: {
    readonly highlightIds: readonly HighlightId[];
    readonly mode: BatchSendHighlightsMode;
  }) => void | Promise<unknown>) | undefined;
  readonly mode?: "rail" | "inline" | undefined;
  readonly className?: string | undefined;
}

function MarginaliaFilterBar({
  highlights,
  statusFilter,
  onChange,
}: {
  readonly highlights: readonly DocumentHighlight[];
  readonly statusFilter: MarginaliaStatusFilter;
  readonly onChange: (next: MarginaliaStatusFilter) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (highlights.length === 0) return null;
  const openCount = highlights.filter((hl) => hl.status !== "resolved").length;
  const filterItems: readonly { readonly key: MarginaliaStatusFilter; readonly label: string }[] = [
    { key: "all", label: `${t("reader.commentFilterAll")} (${highlights.length})` },
    { key: "open", label: `${t("reader.commentFilterOpen")} (${openCount})` },
    { key: "resolved", label: `${t("reader.commentFilterResolved")} (${highlights.length - openCount})` },
  ];
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="marginalia-status-filter">
      {filterItems.map((item) => (
        <button
          className={cn("cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors", statusFilter === item.key ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground")}
          key={item.key}
          onClick={() => onChange(item.key)}
          type="button"
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function useMeasuredMarginaliaCards() {
  const [measuredHeights, setMeasuredHeights] = useState<Readonly<Record<string, number>>>({});
  const cardNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const refCallbacksRef = useRef<Map<string, (node: HTMLDivElement | null) => void>>(new Map());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  const updateCardMeasurement = useCallback((cardKey: string, el: HTMLElement) => {
    const rectHeight = el.getBoundingClientRect().height;
    const measured = Math.ceil(rectHeight > 0 ? rectHeight : el.offsetHeight);
    if (measured <= 0) return;
    setMeasuredHeights((prev) => (Math.abs((prev[cardKey] ?? 0) - measured) < 1 ? prev : { ...prev, [cardKey]: measured }));
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (el.dataset.marginaliaCardKey) updateCardMeasurement(el.dataset.marginaliaCardKey, el);
      }
    });
    resizeObserverRef.current = observer;
    for (const [cardKey, node] of cardNodesRef.current.entries()) {
      observer.observe(node);
      updateCardMeasurement(cardKey, node);
    }
    return () => {
      observer.disconnect();
      resizeObserverRef.current = null;
    };
  }, [updateCardMeasurement]);

  const getCardRefCallback = useCallback(
    (cardKey: string) => {
      let cached = refCallbacksRef.current.get(cardKey);
      if (!cached) {
        cached = (node: HTMLDivElement | null) => {
          const prevNode = cardNodesRef.current.get(cardKey);
          if (prevNode && prevNode !== node) {
            resizeObserverRef.current?.unobserve(prevNode);
            cardNodesRef.current.delete(cardKey);
          }
          if (node) {
            cardNodesRef.current.set(cardKey, node);
            resizeObserverRef.current?.observe(node);
            updateCardMeasurement(cardKey, node);
          }
        };
        refCallbacksRef.current.set(cardKey, cached);
      }
      return cached;
    },
    [updateCardMeasurement],
  );

  return { measuredHeights, getCardRefCallback };
}

function useMarginaliaCardPropsFactory(params: {
  readonly props: MarginaliaOverlayProps;
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly getCardRefCallback: (cardKey: string) => (node: HTMLDivElement | null) => void;
  readonly selectable: boolean;
  readonly selectedIds: ReadonlySet<HighlightId>;
  readonly onToggleSelected: (highlightId: HighlightId) => void;
}) {
  const { props, onlineBridgeSessions, getCardRefCallback, selectable, selectedIds, onToggleSelected } = params;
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
          if (props.onHoverHighlight) {
            props.onHoverHighlight(next);
          } else {
            setInternalHoveredId(next);
          }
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
        sessionPickerOpen={sessionPickerHighlightId === hl.id}
        style={style}
      />
    );
  };
}

export function MarginaliaOverlay(props: MarginaliaOverlayProps): React.ReactElement | null {
  const {
    highlights,
    commentsByHighlightId = {},
    bindings = [],
    bridgeSessions = [],
    anchorPositions,
    statusFilter: statusFilterProp,
    onStatusFilterChange,
    deliveryReceipts = {},
    readOnly = false,
    onAddComment,
    onSendToAgent,
    onOpenBinding,
    docTitle = "",
    docMarkdown,
    batchSending = false,
    onBatchSendHighlights,
    mode = "rail",
    className,
  } = props;
  const { t, i18n } = useInkadeTranslation();
  const [internalFilter, setInternalFilter] = useState<MarginaliaStatusFilter>("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<HighlightId>>(() => new Set());
  const [copiedBatch, setCopiedBatch] = useState(false);
  const { measuredHeights, getCardRefCallback } = useMeasuredMarginaliaCards();

  const statusFilter = statusFilterProp ?? internalFilter;
  const setStatusFilter = onStatusFilterChange ?? setInternalFilter;
  const filteredHighlights = useMemo(() => filterMarginaliaHighlights(highlights, statusFilter), [highlights, statusFilter]);
  const openHighlights = useMemo(() => highlights.filter((hl) => hl.status !== "resolved"), [highlights]);
  const onlineBridgeSessions = useMemo(() => bridgeSessions.filter((s) => s.status === "online"), [bridgeSessions]);
  const anchoredBindings = useMemo(() => bindings.filter((b) => Boolean(b.selectionAnchor?.quote)), [bindings]);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const openIdSet = new Set(openHighlights.map((hl) => hl.id));
      let changed = false;
      const next = new Set<HighlightId>();
      for (const id of prev) {
        if (openIdSet.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [openHighlights]);

  const toggleSelectHighlight = useCallback((highlightId: HighlightId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(highlightId)) next.delete(highlightId);
      else next.add(highlightId);
      return next;
    });
  }, []);

  const selectable = !readOnly && openHighlights.length > 0;
  const selectedHighlightItems = useMemo(
    () =>
      openHighlights
        .filter((hl) => selectedIds.has(hl.id))
        .map((highlight) => ({
          highlight,
          comments: commentsByHighlightId[highlight.id] ?? [],
        })),
    [commentsByHighlightId, openHighlights, selectedIds],
  );

  const handleSelectAllOpen = useCallback(() => {
    if (selectedIds.size === openHighlights.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(openHighlights.map((hl) => hl.id)));
    }
  }, [openHighlights, selectedIds.size]);

  const handleCopyBatchChecklist = useCallback(async () => {
    if (selectedHighlightItems.length === 0) return;
    const locale: "zh-CN" | "en-US" = i18n.language.startsWith("en") ? "en-US" : "zh-CN";
    const markdown = formatHighlightsReviewMarkdown({
      docTitle,
      contentMarkdown: docMarkdown,
      items: selectedHighlightItems,
      locale,
    });
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(markdown);
      }
      setCopiedBatch(true);
      window.setTimeout(() => setCopiedBatch(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted browser contexts.
    }
  }, [docMarkdown, docTitle, i18n.language, selectedHighlightItems]);

  const handleBatchSend = useCallback(
    async (sendMode: BatchSendHighlightsMode) => {
      if (!onBatchSendHighlights || selectedHighlightItems.length === 0) return;
      try {
        await onBatchSendHighlights({
          highlightIds: selectedHighlightItems.map((item) => item.highlight.id),
          mode: sendMode,
        });
        setSelectedIds(new Set());
      } catch {
        // Caller surfaces error toast; preserve selection for retry.
      }
    },
    [onBatchSendHighlights, selectedHighlightItems],
  );

  const batchHeaderToggle = selectable ? (
    <button
      className="cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
      data-testid="marginalia-select-all-btn"
      onClick={handleSelectAllOpen}
      type="button"
    >
      {selectedIds.size === openHighlights.length
        ? t("reader.batchClearSelection")
        : t("reader.batchSelectOpen", { count: openHighlights.length })}
    </button>
  ) : null;

  const batchActionBar =
    selectable && selectedHighlightItems.length > 0 ? (
      <div
        className="sticky bottom-2 z-20 flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-border bg-card/95 p-2 shadow-[var(--shadow-card)] backdrop-blur-xs"
        data-testid="marginalia-batch-bar"
      >
        <div className="flex items-center gap-1.5">
          <Badge size="sm" variant="info">
            {t("reader.batchSelectedCount", { count: selectedHighlightItems.length })}
          </Badge>
          <button
            aria-label={t("reader.batchClearSelection")}
            className="inline-flex cursor-pointer items-center text-muted-foreground hover:text-foreground"
            onClick={() => setSelectedIds(new Set())}
            type="button"
          >
            <CloseIcon className="size-3" />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            data-testid="marginalia-batch-copy-btn"
            onClick={() => void handleCopyBatchChecklist()}
            size="xs"
            type="button"
            variant="outline"
          >
            {copiedBatch ? <CheckIcon className="size-3 text-success-text" /> : <CopyIcon className="size-3" />}
            <span>{copiedBatch ? t("reader.batchCopiedChecklist") : t("reader.batchCopyChecklist")}</span>
          </Button>
          {onBatchSendHighlights && (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    data-testid="marginalia-batch-send-trigger"
                    loading={batchSending}
                    size="xs"
                    type="button"
                    variant="default"
                  />
                }
              >
                <SparklesIcon className="size-3" />
                <span>{t("reader.batchReviseTrigger")}</span>
              </MenuTrigger>
              <MenuPopup align="end" side="top">
                <MenuItem
                  data-testid="marginalia-batch-ai-rewrite"
                  onClick={() => void handleBatchSend("ai_rewrite")}
                >
                  <SparklesIcon className="size-3.5" />
                  <span>{t("reader.batchReviseWithAi")}</span>
                </MenuItem>
                <MenuItem
                  data-testid="marginalia-batch-agent-dispatch"
                  onClick={() => void handleBatchSend("agent_dispatch")}
                >
                  <PlaneIcon className="size-3.5" />
                  <span>{t("reader.batchDispatchToAgent")}</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          )}
        </div>
      </div>
    ) : null;

  const { anchoredCards, orphanHighlights } = useMemo(
    () =>
      computeMarginaliaLayout({
        filteredHighlights,
        anchoredBindings,
        anchorPositions,
        commentsByHighlightId,
        measuredHeights,
        hasReplyForm: !readOnly && Boolean(onAddComment || onSendToAgent),
        deliveryReceipts,
        bindings,
      }),
    [filteredHighlights, anchoredBindings, anchorPositions, commentsByHighlightId, measuredHeights, readOnly, onAddComment, onSendToAgent, deliveryReceipts, bindings],
  );

  const renderCard = useMarginaliaCardPropsFactory({
    props,
    onlineBridgeSessions,
    getCardRefCallback,
    selectable,
    selectedIds,
    onToggleSelected: toggleSelectHighlight,
  });

  if (highlights.length === 0 && anchoredBindings.length === 0) return null;

  if (mode === "inline") {
    return (
      <section aria-label={t("reader.marginaliaTitle")} className={cn("mt-6 flex min-w-0 max-w-full flex-col gap-3 border-t pt-4", className)}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t("reader.marginaliaCount", { count: highlights.length + anchoredBindings.length })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <MarginaliaFilterBar highlights={highlights} onChange={setStatusFilter} statusFilter={statusFilter} />
            {batchHeaderToggle}
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
          {filteredHighlights.map((hl) => renderCard(hl))}
          {anchoredBindings.map((b) => <MarginaliaBindingCard binding={b} key={b.id} mode="inline" onOpenBinding={onOpenBinding} />)}
        </div>
        {batchActionBar}
      </section>
    );
  }

  const maxRailHeight = anchoredCards.reduce((max, card) => Math.max(max, card.top + card.estimatedHeight + 24), 160);
  return (
    <aside aria-label={t("reader.marginaliaTitle")} className={cn("relative w-68 min-w-0 shrink-0", className)}>
      <div className="mb-2 flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t("reader.marginaliaCount", { count: highlights.length + anchoredBindings.length })}
          </span>
          {batchHeaderToggle}
        </div>
        <MarginaliaFilterBar highlights={highlights} onChange={setStatusFilter} statusFilter={statusFilter} />
      </div>
      <div className="relative" style={{ minHeight: `${maxRailHeight}px` }}>
        {anchoredCards.map(({ top, item }) => {
          if (item.kind === "highlight" && item.highlight) return renderCard(item.highlight, { top: `${top}px` });
          if (item.kind === "binding" && item.binding) {
            return <MarginaliaBindingCard binding={item.binding} cardRef={getCardRefCallback(`binding:${item.binding.id}`)} key={item.id} mode="rail" onOpenBinding={onOpenBinding} top={top} />;
          }
          return null;
        })}
      </div>
      {orphanHighlights.length > 0 && (
        <div className="mt-4 flex flex-col gap-2 border-t pt-3">
          <div className="flex items-center gap-1.5"><Badge size="sm" variant="outline">{t("reader.orphanedMarginalia")}</Badge></div>
          {orphanHighlights.map((hl) => renderCard(hl, undefined, true))}
        </div>
      )}
      {batchActionBar}
    </aside>
  );
}
