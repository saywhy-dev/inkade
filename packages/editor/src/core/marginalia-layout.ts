import type { AdeThreadBinding, EntityCommentId, EntityCommentRecord } from "@inkade/core";
import { readBindingQuote } from "./ade-status.ts";
import {
  estimateMarginaliaCardHeight,
  formatThreadReceiptInfo,
  partitionMarginaliaComments,
  resolveCommentBinding,
  type MarginaliaDeliveryReceipt,
} from "./marginalia-helpers.ts";
import { COMMENT_STATUSES } from "@inkade/core/pure";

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

export interface MarginaliaAnchorPosition {
  readonly kind: "comment" | "binding";
  readonly id: string;
  readonly top: number;
}

export interface AnchoredMarginaliaCardItem {
  readonly id: string;
  readonly kind: "comment" | "binding";
  readonly idealTop: number;
  readonly estimatedHeight: number;
  readonly comment?: EntityCommentRecord;
  readonly binding?: AdeThreadBinding;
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
    const clamped = Math.max(0, Math.min(prevItem.idealTop, nextTopBound - gap - h));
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

export function computeMarginaliaLayout(params: {
  readonly filteredComments: readonly EntityCommentRecord[];
  readonly anchoredBindings: readonly AdeThreadBinding[];
  readonly anchorPositions: readonly MarginaliaAnchorPosition[];
  readonly repliesByCommentId: Readonly<Record<string, readonly EntityCommentRecord[]>>;
  readonly measuredHeights: Readonly<Record<string, number>>;
  readonly hasReplyForm: boolean;
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>>;
  readonly bindings: readonly AdeThreadBinding[];
  readonly activeCommentId?: EntityCommentId | null | undefined;
  readonly suppressedAutoExpandId?: EntityCommentId | null | undefined;
  readonly editingCommentId?: EntityCommentId | null | undefined;
  readonly expandedCommentIds?: ReadonlySet<string> | undefined;
}) {
  const posMap = new Map<string, number>();
  for (const pos of params.anchorPositions) posMap.set(`${pos.kind}:${pos.id}`, pos.top);
  const rawItems: AnchoredMarginaliaCardItem[] = [];
  const orphanComments: EntityCommentRecord[] = [];
  const { anchoredComments } = partitionMarginaliaComments(params.filteredComments);

  for (const comment of anchoredComments) {
    const top = posMap.get(`comment:${comment.id}`);
    if (top === undefined) {
      orphanComments.push(comment);
      continue;
    }
    const replies = params.repliesByCommentId[comment.id] ?? [];
    const boundThread = resolveCommentBinding(comment, params.bindings);
    const receipt = formatThreadReceiptInfo({
      comment,
      replies,
      receipt: params.deliveryReceipts[comment.id],
      bindings: params.bindings,
    });
    const cardKey = `comment:${comment.id}`;
    const isExpanded = Boolean(
      params.editingCommentId === comment.id ||
        params.expandedCommentIds?.has(comment.id) ||
        (comment.status !== COMMENT_STATUSES.byKey.Resolved &&
          params.activeCommentId === comment.id &&
          params.suppressedAutoExpandId !== comment.id),
    );
    const baseEstimated = estimateMarginaliaCardHeight(comment, replies, {
      hasReplyForm: params.hasReplyForm && isExpanded,
      hasReceipt: Boolean(receipt),
      hasBoundThread: Boolean(boundThread),
      ignoreBoilerplateNote: true,
      isExpanded,
    });
    const measured = params.measuredHeights[cardKey];
    const estimatedHeight = measured && measured > 0 ? measured : baseEstimated;
    rawItems.push({ id: cardKey, kind: "comment", idealTop: top, estimatedHeight, comment });
  }

  for (const b of params.anchoredBindings) {
    if (!readBindingQuote(b)) continue;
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

  const activeId = params.activeCommentId ? `comment:${params.activeCommentId}` : null;
  const laidOut = resolveMarginaliaCollisions(rawItems, { gap: 10, activeId });
  const byId = new Map(rawItems.map((item) => [item.id, item]));
  const anchoredCards: Array<(typeof laidOut)[number] & { readonly item: AnchoredMarginaliaCardItem }> = [];
  for (const pos of laidOut) {
    const matched = byId.get(pos.id);
    if (matched) anchoredCards.push({ ...pos, item: matched });
  }
  return { anchoredCards, orphanComments };
}
