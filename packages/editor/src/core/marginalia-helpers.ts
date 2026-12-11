import {
  HIGHLIGHT_COLOR_SPEC_MAP,
  matchHighlightAnchor,
  type AdeThreadBinding,
  type AnchorMatchResult,
  type AnchorSpec,
  type DocumentHighlight,
  type HighlightColor,
  type HighlightComment,
  type HighlightId,
  type HighlightStatus,
  type HighlightWakeDeliveryTarget,
} from "@inkade/core";

export { matchHighlightAnchor, type AnchorMatchResult, type AnchorSpec };

export type MarginaliaStatusFilter = HighlightStatus | "all";

export interface MarginaliaDeliveryReceipt {
  readonly deliveryTarget: HighlightWakeDeliveryTarget;
  readonly wakeStatus?: string | undefined;
  readonly agentLabel?: string | undefined;
}

export interface MarginaliaReceiptSummary {
  readonly kind: "woke" | "queued" | "unowned" | "sent";
  readonly targetLabel?: string | undefined;
}

export function filterMarginaliaHighlights(
  highlights: readonly DocumentHighlight[],
  filter: MarginaliaStatusFilter,
): readonly DocumentHighlight[] {
  if (filter === "all") return highlights;
  return highlights.filter((hl) => hl.status === filter);
}

/**
 * Separates quote-anchored highlights (prose margin rail & orphan checks) from
 * whole-document discussions (`anchorKind === "document"`), which never enter
 * `orphanHighlights`.
 */
export function partitionMarginaliaHighlights(
  highlights: readonly DocumentHighlight[],
): {
  readonly anchoredHighlights: readonly DocumentHighlight[];
  readonly documentDiscussions: readonly DocumentHighlight[];
} {
  const anchoredHighlights: DocumentHighlight[] = [];
  const documentDiscussions: DocumentHighlight[] = [];
  for (const hl of highlights) {
    if (hl.anchorKind === "document") {
      documentDiscussions.push(hl);
    } else {
      anchoredHighlights.push(hl);
    }
  }
  return { anchoredHighlights, documentDiscussions };
}

export function resolveHighlightBinding(
  highlight: DocumentHighlight,
  bindings: readonly AdeThreadBinding[],
): AdeThreadBinding | null {
  if (highlight.bindingId) {
    const direct = bindings.find((b) => b.id === highlight.bindingId && b.status !== "archived");
    if (direct) return direct;
  }
  return (
    bindings.find((b) => b.status === "running") ??
    bindings.find((b) => b.status === "waiting_input") ??
    bindings.find((b) => b.status === "queued") ??
    null
  );
}

export function formatCompactWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.length <= 34) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length <= 3) return trimmed;
  return `…/${parts.slice(-3).join("/")}`;
}

export function isLegacyArtifactBoilerplateNote(highlight: DocumentHighlight): boolean {
  return Boolean(
    highlight.prefixContext?.startsWith("inkade-artifact:") &&
      highlight.noteMarkdown.startsWith("Interactive artifact comment thread"),
  );
}

export interface EstimateMarginaliaHeightOptions {
  readonly hasReplyForm?: boolean | undefined;
  readonly hasReceipt?: boolean | undefined;
  readonly hasBoundThread?: boolean | undefined;
  readonly ignoreBoilerplateNote?: boolean | undefined;
  readonly isExpanded?: boolean | undefined;
}

export function estimateMarginaliaCardHeight(
  highlight: DocumentHighlight,
  comments: readonly HighlightComment[] = [],
  options?: EstimateMarginaliaHeightOptions,
): number {
  const hasBoundThread = Boolean(options?.hasBoundThread ?? highlight.bindingId);
  if (highlight.status === "resolved" && !options?.isExpanded) {
    return hasBoundThread ? 96 : 76;
  }
  if (!options) {
    return 124 + (highlight.noteMarkdown ? 44 : 24) + comments.length * 46;
  }
  const hasVisibleNote =
    Boolean(highlight.noteMarkdown) &&
    !(options.ignoreBoilerplateNote && isLegacyArtifactBoilerplateNote(highlight));

  if (options.isExpanded === false) {
    const previewHeight = hasVisibleNote ? 34 : 0;
    const hasFooter = comments.length > 0 || options.hasReceipt || hasBoundThread;
    const footerHeight = hasFooter ? (hasBoundThread ? 22 : 18) : 0;
    return 52 + previewHeight + footerHeight;
  }

  const noteHeight = hasVisibleNote
    ? Math.max(44, 18 + Math.ceil(highlight.noteMarkdown.length / 24) * 20)
    : options.hasReplyForm
      ? 24
      : 0;
  const commentsHeight = comments.reduce(
    (sum, c) => sum + Math.max(54, 34 + Math.ceil(c.bodyMarkdown.length / 22) * 18),
    0,
  );
  return (
    72 +
    noteHeight +
    commentsHeight +
    (hasBoundThread ? 22 : 0) +
    (options.hasReplyForm ? 104 : 0) +
    (options.hasReceipt ? 28 : 0)
  );
}

export function formatThreadReceiptInfo(params: {
  readonly highlight: DocumentHighlight;
  readonly comments: readonly HighlightComment[];
  readonly receipt?: MarginaliaDeliveryReceipt | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
}): MarginaliaReceiptSummary | null {
  const { highlight, comments, receipt, bindings = [] } = params;
  if (receipt) {
    if (receipt.deliveryTarget === "unowned") return { kind: "unowned" };
    if (receipt.wakeStatus === "pending") return { kind: "queued" };
    return { kind: "woke", targetLabel: receipt.agentLabel || "Agent" };
  }

  const latestSent = [...comments].reverse().find((c) => c.sentToAgentAt !== null);
  if (!latestSent) return null;

  const bound = resolveHighlightBinding(highlight, bindings);
  if (bound) return { kind: "woke", targetLabel: bound.title || bound.adeKind };
  return { kind: "sent" };
}

export interface MarginaliaLayoutItem {
  readonly id: string;
  readonly idealTop: number;
  readonly estimatedHeight: number;
}

export interface MarginaliaPositionedItem extends MarginaliaLayoutItem {
  readonly top: number;
}

export interface ResolveMarginaliaCollisionOptions {
  readonly gap?: number | undefined;
  readonly activeId?: string | null | undefined;
}

function clampItemHeight(height: number): number {
  return Math.max(48, height);
}

function resolveForwardCollisions(
  sorted: readonly MarginaliaLayoutItem[],
  gap: number,
): MarginaliaPositionedItem[] {
  const placed: MarginaliaPositionedItem[] = [];
  let cursorBottom = 0;
  for (const item of sorted) {
    const top = Math.max(0, item.idealTop, cursorBottom);
    placed.push({ ...item, top });
    cursorBottom = top + clampItemHeight(item.estimatedHeight) + gap;
  }
  return placed;
}

function resolveBidirectionalCollisions(
  sorted: readonly MarginaliaLayoutItem[],
  gap: number,
  activeIndex: number,
): MarginaliaPositionedItem[] {
  const tops = Array.from({ length: sorted.length }, () => 0);
  const activeItem = sorted[activeIndex];
  if (!activeItem) return resolveForwardCollisions(sorted, gap);

  const initialActiveTop = Math.max(0, activeItem.idealTop);
  tops[activeIndex] = initialActiveTop;

  let nextTopBound = initialActiveTop;
  for (let i = activeIndex - 1; i >= 0; i -= 1) {
    const prevItem = sorted[i];
    if (!prevItem) continue;
    const h = clampItemHeight(prevItem.estimatedHeight);
    const candidate = Math.min(prevItem.idealTop, nextTopBound - gap - h);
    const clamped = Math.max(0, candidate);
    tops[i] = clamped;
    nextTopBound = clamped;
  }

  let upperCursor = 0;
  for (let i = 0; i < activeIndex; i += 1) {
    const curItem = sorted[i];
    if (!curItem) continue;
    const resolvedTop = Math.max(upperCursor, tops[i] ?? 0);
    tops[i] = resolvedTop;
    upperCursor = resolvedTop + clampItemHeight(curItem.estimatedHeight) + gap;
  }
  const effectiveActiveTop = Math.max(initialActiveTop, upperCursor);
  tops[activeIndex] = effectiveActiveTop;

  let lowerCursor = effectiveActiveTop + clampItemHeight(activeItem.estimatedHeight) + gap;
  for (let i = activeIndex + 1; i < sorted.length; i += 1) {
    const nextItem = sorted[i];
    if (!nextItem) continue;
    const resolvedTop = Math.max(0, nextItem.idealTop, lowerCursor);
    tops[i] = resolvedTop;
    lowerCursor = resolvedTop + clampItemHeight(nextItem.estimatedHeight) + gap;
  }

  return sorted.map((item, idx) => ({ ...item, top: tops[idx] ?? 0 }));
}

/**
 * Collision-free vertical layout solver for right-rail marginalia cards.
 * Supports `(items, gap = 10)` and `(items, { gap, activeId })`: when `activeId`
 * is set, locks it at `idealTop` and gently pushes crowded neighbors above upward
 * (clamped >= 0) and below downward.
 */
export function resolveMarginaliaCollisions(
  items: readonly MarginaliaLayoutItem[],
  gapOrOptions: number | ResolveMarginaliaCollisionOptions = 10,
): MarginaliaPositionedItem[] {
  const gap = typeof gapOrOptions === "number" ? gapOrOptions : (gapOrOptions.gap ?? 10);
  const activeId = typeof gapOrOptions === "number" ? null : (gapOrOptions.activeId ?? null);
  const sorted = [...items].sort((a, b) => a.idealTop - b.idealTop);
  const activeIndex = activeId ? sorted.findIndex((item) => item.id === activeId) : -1;
  if (activeIndex < 0) return resolveForwardCollisions(sorted, gap);
  return resolveBidirectionalCollisions(sorted, gap, activeIndex);
}

export const HIGHLIGHT_COLOR_SWATCHES: Readonly<
  Record<HighlightColor, { readonly dotClass: string; readonly borderClass: string }>
> = {
  amber: {
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.amber.dotClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.amber.borderClass,
  },
  emerald: {
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.dotClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.emerald.borderClass,
  },
  blue: {
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.blue.dotClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.blue.borderClass,
  },
  rose: {
    dotClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.dotClass,
    borderClass: HIGHLIGHT_COLOR_SPEC_MAP.rose.borderClass,
  },
};

export interface MarginaliaAnchorPosition {
  readonly kind: "highlight" | "binding";
  readonly id: string;
  readonly top: number;
}

export interface AnchoredMarginaliaCardItem {
  readonly id: string;
  readonly kind: "highlight" | "binding";
  readonly idealTop: number;
  readonly estimatedHeight: number;
  readonly highlight?: DocumentHighlight;
  readonly binding?: AdeThreadBinding;
}

export function computeMarginaliaLayout(params: {
  readonly filteredHighlights: readonly DocumentHighlight[];
  readonly anchoredBindings: readonly AdeThreadBinding[];
  readonly anchorPositions: readonly MarginaliaAnchorPosition[];
  readonly commentsByHighlightId: Readonly<Record<string, readonly HighlightComment[]>>;
  readonly measuredHeights: Readonly<Record<string, number>>;
  readonly hasReplyForm: boolean;
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>>;
  readonly bindings: readonly AdeThreadBinding[];
  readonly activeHighlightId?: HighlightId | null | undefined;
  readonly editingHighlightId?: HighlightId | null | undefined;
  readonly expandedHighlightIds?: ReadonlySet<string> | undefined;
}) {
  const posMap = new Map<string, number>();
  for (const pos of params.anchorPositions) posMap.set(`${pos.kind}:${pos.id}`, pos.top);
  const rawItems: AnchoredMarginaliaCardItem[] = [];
  const orphanHighlights: DocumentHighlight[] = [];
  const { anchoredHighlights } = partitionMarginaliaHighlights(params.filteredHighlights);

  for (const hl of anchoredHighlights) {
    const top = posMap.get(`highlight:${hl.id}`);
    if (top === undefined) {
      orphanHighlights.push(hl);
      continue;
    }
    const comments = params.commentsByHighlightId[hl.id] ?? [];
    const boundThread = resolveHighlightBinding(hl, params.bindings);
    const receipt = formatThreadReceiptInfo({
      highlight: hl,
      comments,
      receipt: params.deliveryReceipts[hl.id],
      bindings: params.bindings,
    });
    const cardKey = `highlight:${hl.id}`;
    const isExpanded = Boolean(
      params.editingHighlightId === hl.id ||
        params.expandedHighlightIds?.has(hl.id) ||
        (hl.status !== "resolved" && params.activeHighlightId === hl.id),
    );
    const baseEstimated = estimateMarginaliaCardHeight(hl, comments, {
      hasReplyForm: params.hasReplyForm && isExpanded,
      hasReceipt: Boolean(receipt),
      hasBoundThread: Boolean(boundThread),
      ignoreBoilerplateNote: true,
      isExpanded,
    });
    const measured = params.measuredHeights[cardKey];
    const estimatedHeight = measured && measured > 0 ? measured : baseEstimated;
    rawItems.push({
      id: cardKey,
      kind: "highlight",
      idealTop: top,
      estimatedHeight,
      highlight: hl,
    });
  }

  for (const b of params.anchoredBindings) {
    const top = posMap.get(`binding:${b.id}`);
    if (top === undefined) continue;
    const cardKey = `binding:${b.id}`;
    rawItems.push({
      id: cardKey,
      kind: "binding",
      idealTop: top,
      estimatedHeight: Math.max(96, params.measuredHeights[cardKey] ?? 0),
      binding: b,
    });
  }

  const activeId = params.activeHighlightId ? `highlight:${params.activeHighlightId}` : null;
  const laidOut = resolveMarginaliaCollisions(rawItems, { gap: 10, activeId });
  const byId = new Map(rawItems.map((item) => [item.id, item]));
  const anchoredCards: Array<(typeof laidOut)[number] & { readonly item: AnchoredMarginaliaCardItem }> = [];
  for (const pos of laidOut) {
    const matched = byId.get(pos.id);
    if (matched) anchoredCards.push({ ...pos, item: matched });
  }
  return {
    anchoredCards,
    orphanHighlights,
  };
}

export function resolveClickedHighlightMark(eventTarget: EventTarget | null): HTMLElement | null {
  if (!(eventTarget instanceof Element)) return null;
  if (eventTarget.closest('[data-inkade-ui-overlay="true"]')) return null;
  if (typeof window !== "undefined") {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return null;
  }
  const mark = eventTarget.closest("mark[data-highlight-id]");
  if (!(mark instanceof HTMLElement)) return null;
  const hlId = mark.getAttribute("data-highlight-id")?.trim();
  return hlId ? mark : null;
}
