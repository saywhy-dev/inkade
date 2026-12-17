"use client";

import type {
  AdeThreadBinding,
  EntityCommentId,
  EntityCommentRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, GridDisclosure } from "@inkade/ui";
import { ChevronDownIcon, ChevronRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import { MarginaliaBindingCard } from "./MarginaliaBindingCard.tsx";
import { MarginaliaFilterBar } from "./MarginaliaStatusFilterBar.tsx";
import { getCommentColorSpec } from "./marginalia-colors.ts";
import {
  partitionMarginaliaComments,
  readCommentMarkId,
  type MarginaliaStatusFilter,
} from "./marginalia-helpers.ts";
import type { computeMarginaliaLayout } from "./marginalia-layout.ts";

type AnchoredCard = ReturnType<typeof computeMarginaliaLayout>["anchoredCards"][number];

export interface MarginaliaSurfaceProps {
  readonly mode: "rail" | "inline";
  readonly comments: readonly EntityCommentRecord[];
  readonly repliesByCommentId?: Readonly<Record<string, readonly EntityCommentRecord[]>> | undefined;
  readonly anchoredBindings: readonly AdeThreadBinding[];
  readonly filteredComments: readonly EntityCommentRecord[];
  readonly anchoredCards: readonly AnchoredCard[];
  readonly orphanComments: readonly EntityCommentRecord[];
  readonly renderCard: (
    comment: EntityCommentRecord,
    style?: React.CSSProperties,
    isDrifted?: boolean,
    surface?: "standalone" | "embedded",
  ) => React.ReactElement;
  readonly getCardRefCallback: (cardKey: string) => (node: HTMLDivElement | null) => void;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly statusFilter: MarginaliaStatusFilter;
  readonly onStatusFilterChange: (next: MarginaliaStatusFilter) => void;
  readonly batchHeaderToggle: React.ReactNode;
  readonly batchBar: React.ReactNode;
  readonly className?: string | undefined;
}

function OrphanMarginaliaDisclosure({
  orphanComments,
  renderCard,
}: {
  readonly orphanComments: readonly EntityCommentRecord[];
  readonly renderCard: MarginaliaSurfaceProps["renderCard"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);

  return (
    <div className="mb-2 rounded-lg border border-warning/30 bg-warning/5 px-2.5 py-1.5" data-testid="marginalia-orphans-disclosure">
      <button
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs font-medium text-foreground"
        onClick={() => setOpen((prev) => !prev)}
        title={t("reader.orphanedMarginalia")}
        type="button"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {open ? <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate">{t("document.orphanAnnotationsTitle")}</span>
        </span>
        <Badge size="sm" variant="warning">{orphanComments.length}</Badge>
      </button>
      <GridDisclosure duration="quick" open={open}>
        <div className="mt-2 flex flex-col divide-y divide-border/50 border-t border-warning/20 pt-1.5">
          {orphanComments.map((comment) => renderCard(comment, undefined, true, "embedded"))}
        </div>
      </GridDisclosure>
    </div>
  );
}

/**
 * Two presentations of the same marginalia model: the outer desktop rail placed
 * at anchored offsets and the collapsible inline column used only on mobile.
 */
export function MarginaliaSurface({
  mode,
  comments,
  repliesByCommentId,
  anchoredBindings,
  filteredComments,
  anchoredCards,
  orphanComments,
  renderCard,
  getCardRefCallback,
  onOpenBinding,
  statusFilter,
  onStatusFilterChange,
  batchHeaderToggle,
  batchBar,
  className,
}: MarginaliaSurfaceProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const totalCount = filteredComments.length + anchoredBindings.length;
  const replyCount = filteredComments.reduce(
    (sum, comment) =>
      sum + (repliesByCommentId?.[comment.id] ?? []).filter((r) => r.deletedAt === null).length,
    0,
  );
  const totalMessageCount = filteredComments.length + replyCount;
  const countHeading =
    replyCount > 0 && anchoredBindings.length === 0
      ? t("reader.marginaliaCountWithMessages", {
          threads: filteredComments.length,
          messages: totalMessageCount,
        })
      : t("reader.marginaliaCount", { count: totalCount });

  if (mode === "inline") {
    return (
      <section aria-label={t("reader.marginaliaTitle")} className={cn("@container/marginalia-inline mt-6 flex min-w-0 max-w-full flex-col gap-3 border-t pt-4", className)}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
            data-testid="marginalia-count-heading"
          >
            {countHeading}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <MarginaliaFilterBar comments={comments} onChange={onStatusFilterChange} statusFilter={statusFilter} />
            {batchHeaderToggle}
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-2.5 @[540px]/marginalia-inline:grid-cols-2">
          {filteredComments.map((comment) => renderCard(comment))}
          {anchoredBindings.map((b) => <MarginaliaBindingCard binding={b} key={b.id} mode="inline" onOpenBinding={onOpenBinding} />)}
        </div>
        {batchBar}
      </section>
    );
  }

  const maxRailHeight = anchoredCards.reduce((max, card) => Math.max(max, card.top + card.estimatedHeight + 24), 160);
  return (
    <aside aria-label={t("reader.marginaliaTitle")} className={cn("relative w-full min-w-0 shrink-0", className)}>
      <div className="mb-2 flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <span
            className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
            data-testid="marginalia-count-heading"
          >
            {countHeading}
          </span>
          {batchHeaderToggle}
        </div>
        <MarginaliaFilterBar comments={comments} onChange={onStatusFilterChange} statusFilter={statusFilter} />
      </div>
      {orphanComments.length > 0 && (
        <OrphanMarginaliaDisclosure orphanComments={orphanComments} renderCard={renderCard} />
      )}
      <div className="relative" style={{ minHeight: `${maxRailHeight}px` }}>
        {anchoredCards.map(({ top, item }) => {
          if (item.kind === "comment" && item.comment) return renderCard(item.comment, { top: `${top}px` });
          if (item.kind === "binding" && item.binding) {
            return <MarginaliaBindingCard binding={item.binding} cardRef={getCardRefCallback(`binding:${item.binding.id}`)} key={item.id} mode="rail" onOpenBinding={onOpenBinding} top={top} />;
          }
          return null;
        })}
      </div>
      {batchBar}
    </aside>
  );
}

export interface MarginaliaInlineBadgeLayout {
  readonly comment: EntityCommentRecord;
  readonly replyCount: number;
  readonly top: number;
  readonly left: number;
}

export interface MarginaliaInlineAnchorBadgesProps {
  readonly enabled: boolean;
  readonly containerRef: React.RefObject<HTMLElement | null>;
  readonly comments: readonly EntityCommentRecord[];
  readonly repliesByCommentId?: Readonly<Record<string, readonly EntityCommentRecord[]>> | undefined;
  readonly activeCommentId?: EntityCommentId | null | undefined;
  readonly openCommentId?: EntityCommentId | null | undefined;
  readonly measureKey?: string | undefined;
  readonly onBadgeClick: (comment: EntityCommentRecord, badgeEl: HTMLElement) => void;
}

export function measureCommentInlineBadges(
  container: HTMLElement,
  comments: readonly EntityCommentRecord[],
  repliesByCommentId: Readonly<Record<string, readonly EntityCommentRecord[]>>,
): MarginaliaInlineBadgeLayout[] {
  const { anchoredComments } = partitionMarginaliaComments(comments);
  if (anchoredComments.length === 0) return [];

  const lastMarkById = new Map<string, HTMLElement>();
  for (const mark of container.querySelectorAll<HTMLElement>("mark[data-comment-id], mark[data-highlight-id]")) {
    const id = readCommentMarkId(mark);
    if (id) lastMarkById.set(id, mark);
  }

  const hostRect = container.getBoundingClientRect();
  const hostWidth = Math.round(hostRect.width);
  const viewportRight =
    typeof window !== "undefined" && window.innerWidth > 0
      ? window.innerWidth
      : hostRect.right + 48;
  const outerSpaceRight = viewportRight - hostRect.right;

  interface PlacedInlineBadge {
    readonly top: number;
    readonly left: number;
    readonly width: number;
  }
  const badges: MarginaliaInlineBadgeLayout[] = [];
  const placedBoxes: PlacedInlineBadge[] = [];

  for (const comment of anchoredComments) {
    const mark = lastMarkById.get(comment.id);
    if (!mark) continue;
    const rects = typeof mark.getClientRects === "function" ? mark.getClientRects() : null;
    const tailRect =
      rects && rects.length > 0
        ? (typeof rects.item === "function" ? rects.item(rects.length - 1) : rects[rects.length - 1])
        : null;
    const rect = tailRect ?? mark.getBoundingClientRect();
    const replyCount = (repliesByCommentId[comment.id] ?? []).filter((r) => r.deletedAt === null).length;
    const badgeWidth = replyCount > 0 ? 34 : 20;
    const anchorLeft =
      outerSpaceRight >= badgeWidth + 10
        ? hostWidth + 6
        : Math.max(
            0,
            Math.min(hostWidth - badgeWidth, Math.round(viewportRight - hostRect.left - badgeWidth - 4)),
          );

    let top = Math.max(0, Math.round(rect.top - hostRect.top));
    let left = Math.max(0, anchorLeft);

    let guard = 0;
    while (guard < 24) {
      guard += 1;
      const collided = placedBoxes.find(
        (placed) =>
          Math.abs(placed.top - top) < 18 &&
          placed.left < left + badgeWidth + 4 &&
          left < placed.left + placed.width + 4,
      );
      if (!collided) break;
      const shiftedLeft = collided.left - badgeWidth - 4;
      if (shiftedLeft >= 0) {
        left = shiftedLeft;
      } else {
        top = collided.top + 18;
        left = Math.max(0, anchorLeft);
      }
    }

    placedBoxes.push({ top, left, width: badgeWidth });
    badges.push({ comment, replyCount, top, left });
  }
  return badges;
}

function areBadgeLayoutsEqual(
  prev: readonly MarginaliaInlineBadgeLayout[],
  next: readonly MarginaliaInlineBadgeLayout[],
): boolean {
  if (prev.length !== next.length) return false;
  return prev.every((item, idx) => {
    const candidate = next[idx];
    return (
      candidate !== undefined &&
      item.comment.id === candidate.comment.id &&
      item.replyCount === candidate.replyCount &&
      item.top === candidate.top &&
      item.left === candidate.left
    );
  });
}

const EMPTY_REPLIES: Readonly<Record<string, readonly EntityCommentRecord[]>> = {};

/**
 * Floating inline comment anchor badges rendered right beside `mark[data-comment-id]`
 * when the outer margin rail is inactive (`< 1152px`, right rail open, split, or `full` measure).
 */
export function MarginaliaInlineAnchorBadges({
  enabled,
  containerRef,
  comments,
  repliesByCommentId = EMPTY_REPLIES,
  activeCommentId,
  openCommentId,
  measureKey,
  onBadgeClick,
}: MarginaliaInlineAnchorBadgesProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [badges, setBadges] = useState<readonly MarginaliaInlineBadgeLayout[]>([]);

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container || comments.length === 0) {
      setBadges((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    let rafId = 0;
    const syncBadges = (): void => {
      const host = containerRef.current;
      if (!host) return;
      const next = measureCommentInlineBadges(host, comments, repliesByCommentId);
      setBadges((prev) => (areBadgeLayoutsEqual(prev, next) ? prev : next));
    };

    const scheduleSync = (): void => {
      if (typeof requestAnimationFrame !== "function") {
        syncBadges();
        return;
      }
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncBadges);
    };

    syncBadges();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleSync) : null;
    ro?.observe(container);
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver((mutations) => {
            const hasProseMutation = mutations.some(
              (m) =>
                !(
                  m.target instanceof Element &&
                  m.target.closest('[data-slot="marginalia-inline-badges"]')
                ),
            );
            if (hasProseMutation) scheduleSync();
          })
        : null;
    mo?.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-comment-id", "data-highlight-id"],
    });

    return () => {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [comments, containerRef, enabled, measureKey, repliesByCommentId]);

  if (!enabled || badges.length === 0) return null;

  return (
    <div
      className="not-typeset pointer-events-none absolute inset-0 z-[var(--z-raised)]"
      data-slot="marginalia-inline-badges"
    >
      {badges.map(({ comment, replyCount, top, left }) => {
        const colorSpec = getCommentColorSpec(comment.color);
        const isActive = openCommentId === comment.id || activeCommentId === comment.id;
        return (
          <button
            aria-label={
              replyCount > 0
                ? t("reader.commentCountLabel", { count: replyCount })
                : t("reader.jumpToHighlight")
            }
            className={cn(
              "pointer-events-auto absolute inline-flex h-4 min-w-4 cursor-pointer items-center justify-center gap-0.5 rounded-full border px-1 text-[10px] font-medium leading-none text-foreground shadow-xs transition-[transform,box-shadow,background-color] duration-[var(--duration-quick)] hover:scale-105",
              isActive
                ? "border-primary/65 bg-primary/10"
                : "border-border/80 bg-popover/95 hover:border-primary/50 hover:bg-popover",
            )}
            data-comment-id={comment.id}
            data-highlight-id={comment.id}
            data-marginalia-anchor-badge={comment.id}
            data-testid={`marginalia-inline-badge-${comment.id}`}
            key={comment.id}
            onClick={(event) => {
              event.stopPropagation();
              onBadgeClick(comment, event.currentTarget);
            }}
            style={{ top: `${top}px`, left: `${left}px` }}
            title={comment.bodyMarkdown || comment.anchor?.quote || ""}
            type="button"
          >
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", colorSpec.dotClass)} />
            {replyCount > 0 ? (
              <span className="tabular-nums" data-testid={`marginalia-inline-badge-count-${comment.id}`}>
                {replyCount}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
