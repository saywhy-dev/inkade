"use client";

import * as React from "react";
import { useIsomorphicLayoutEffect } from "usehooks-ts";
import { cn } from "../lib/utils.ts";
import { TagPill, type TagPillProps } from "./tag-pill.tsx";

export const TAG_OVERFLOW_PILL_BASE_CLASS =
  "inline-flex shrink-0 items-center rounded-[var(--nest-radius,var(--pill-radius))] border border-border/55 bg-muted/75 font-medium tracking-[0.01em] text-muted-foreground tabular-nums";

export const TAG_OVERFLOW_PILL_SIZE_CLASS: Readonly<Record<NonNullable<TagPillProps["size"]>, string>> = {
  xs: "h-[var(--inkade-pill-h-compact)] px-1.5 text-[length:var(--inkade-pill-text)]",
  sm: "h-5 px-1.5 text-[11px]",
  md: "h-6 px-2 text-xs",
};

/**
 * Computes how many tags fit cleanly on a single line before collapsing remainder into `+N`.
 */
export function computeVisibleTagCount(
  itemWidths: readonly number[],
  availableWidth: number,
  overflowWidth: number,
  gap = 4,
  minVisible = 1,
  safetyPadding = 0,
): number {
  if (itemWidths.length === 0) return 0;
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) {
    return itemWidths.length;
  }

  const effectiveBudget = Math.max(0, availableWidth - Math.max(0, safetyPadding));
  let used = 0;
  let visible = 0;

  for (let i = 0; i < itemWidths.length; i += 1) {
    const width = Math.max(0, itemWidths[i] ?? 0);
    const nextUsed = used + (visible > 0 ? gap : 0) + width;
    const remainingAfter = itemWidths.length - (i + 1);
    const neededWithOverflow =
      nextUsed + (remainingAfter > 0 ? gap + Math.max(0, overflowWidth) : 0);

    if (neededWithOverflow > effectiveBudget) {
      break;
    }
    used = nextUsed;
    visible += 1;
  }

  return Math.min(itemWidths.length, Math.max(minVisible, visible));
}

export interface TagListProps {
  readonly tags: readonly string[];
  readonly maxFallbackVisible?: number | undefined;
  readonly tone?: TagPillProps["tone"] | undefined;
  readonly size?: TagPillProps["size"] | undefined;
  readonly activeTag?: string | null | undefined;
  readonly onTagClick?: ((tag: string) => void) | undefined;
  readonly formatOverflow?: ((hiddenCount: number) => string) | undefined;
  readonly emptyFallback?: React.ReactNode | undefined;
  readonly className?: string | undefined;
}

/**
 * Single-row adaptive tag list that measures available container width and collapses overflow into `+N`.
 */
export function TagList({
  tags,
  maxFallbackVisible = 3,
  tone = "tinted",
  size = "sm",
  activeTag,
  onTagClick,
  formatOverflow,
  emptyFallback = null,
  className,
}: TagListProps): React.ReactElement | null {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const measureRef = React.useRef<HTMLDivElement | null>(null);
  const [visibleCount, setVisibleCount] = React.useState<number>(() =>
    Math.min(tags.length, Math.max(1, maxFallbackVisible)),
  );

  React.useEffect(() => {
    setVisibleCount((prev) =>
      tags.length === 0 ? 0 : Math.min(tags.length, Math.max(1, prev || maxFallbackVisible)),
    );
  }, [maxFallbackVisible, tags.length]);

  const tagsKey = tags.join("\0");

  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure || tags.length === 0) return;

    let cancelled = false;
    const update = () => {
      if (cancelled) return;
      const rect = container.getBoundingClientRect();
      const styles = getComputedStyle(container);
      const padX =
        (Number.parseFloat(styles.paddingLeft) || 0) +
        (Number.parseFloat(styles.paddingRight) || 0);
      const gap = Number.parseFloat(styles.columnGap) || 4;
      const available = Math.floor((rect.width > 0 ? rect.width : container.clientWidth) - padX);
      if (available <= 0) return;
      const tagWidths = Array.from(
        measure.querySelectorAll<HTMLElement>("[data-tag-measure]"),
        (el) => Math.ceil(el.getBoundingClientRect().width || el.offsetWidth),
      );
      const overflowEl = measure.querySelector<HTMLElement>("[data-overflow-measure]");
      const overflowWidth = overflowEl
        ? Math.ceil(overflowEl.getBoundingClientRect().width || overflowEl.offsetWidth || 28)
        : 28;
      const next = computeVisibleTagCount(tagWidths, available, overflowWidth, gap, 1, 2);
      setVisibleCount((prev) => (prev === next ? prev : next));
    };

    update();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(container);
    observer?.observe(measure);
    if (typeof document !== "undefined" && typeof document.fonts?.ready?.then === "function") {
      void document.fonts.ready.then(
        () => update(),
        () => {
          /* FontFaceSet rejection does not affect layout ResizeObserver updates */
        },
      );
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [tagsKey, size, tone, formatOverflow]);

  if (tags.length === 0) {
    return emptyFallback ? <>{emptyFallback}</> : null;
  }

  const clampedVisible = Math.min(tags.length, Math.max(1, visibleCount));
  const hiddenCount = tags.length - clampedVisible;
  const overflowText = formatOverflow ? formatOverflow(hiddenCount) : `+${hiddenCount}`;

  return (
    <div
      aria-label={tags.join(", ")}
      className={cn("relative flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden", className)}
      data-slot="tag-list"
      ref={containerRef}
      title={tags.join(", ")}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none invisible absolute top-0 left-0 flex flex-nowrap items-center gap-1 whitespace-nowrap"
        ref={measureRef}
      >
        {tags.map((tag) => (
          <span data-tag-measure="" key={tag}>
            <TagPill size={size} tag={tag} tone={tone} />
          </span>
        ))}
        <span data-overflow-measure="">
          <span className={cn(TAG_OVERFLOW_PILL_BASE_CLASS, TAG_OVERFLOW_PILL_SIZE_CLASS[size])}>
            {formatOverflow ? formatOverflow(tags.length) : `+${tags.length}`}
          </span>
        </span>
      </div>

      {tags.slice(0, clampedVisible).map((tag, index) => (
        <TagPill
          active={activeTag ? tag.toLowerCase() === activeTag.toLowerCase() : false}
          className={index === clampedVisible - 1 && hiddenCount > 0 ? "min-w-0 shrink" : undefined}
          key={tag}
          onClick={onTagClick ? () => onTagClick(tag) : undefined}
          size={size}
          tag={tag}
          tone={tone}
        />
      ))}

      {hiddenCount > 0 ? (
        <span
          data-testid="tag-list-overflow"
          className={cn(TAG_OVERFLOW_PILL_BASE_CLASS, TAG_OVERFLOW_PILL_SIZE_CLASS[size])}
        >
          {overflowText}
        </span>
      ) : null}
    </div>
  );
}
