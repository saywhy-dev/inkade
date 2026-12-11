import type { TocEntry } from "@inkade/core";
import { cn, GlideHighlight } from "@inkade/ui";
import type React from "react";
import { memo, useSyncExternalStore } from "react";
import type { ActiveHeadingStore } from "./active-heading-store.ts";

export const OutlineTickScrubber = memo(function OutlineTickScrubber({
  store,
  toc,
  isSplitOpen,
  side = "right",
  onScrollToHeading,
  ariaLabel,
  outlineTitle,
}: {
  readonly store: ActiveHeadingStore;
  readonly toc: readonly TocEntry[];
  readonly isSplitOpen: boolean;
  readonly side?: "left" | "right" | undefined;
  readonly onScrollToHeading: (entry: TocEntry) => void;
  readonly ariaLabel: string;
  readonly outlineTitle: string;
}): React.ReactElement {
  const activeHeadingSlug = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.getSnapshot(),
    () => store.getSnapshot(),
  );
  const isLeft = side === "left";
  const activeEntry = activeHeadingSlug
    ? (toc.find((entry) => entry.slug === activeHeadingSlug) ?? null)
    : null;

  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        "group/scrubber relative hidden w-9 shrink-0 flex-col py-2",
        isLeft ? "items-start" : "items-end",
        isSplitOpen ? "2xl:flex" : "xl:flex",
      )}
      data-side={side}
      data-testid="outline-tick-scrubber"
    >
      <div
        className={cn(
          "flex flex-col gap-1.5 rounded-full border border-border/45 bg-background/75 px-1.5 py-2.5 shadow-[var(--elevation-hairline)] backdrop-blur-sm transition-[background-color,border-color,box-shadow] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] group-hover/scrubber:border-border/80 group-hover/scrubber:bg-popover/90 group-hover/scrubber:shadow-[var(--elevation-control)]",
          isLeft ? "items-start" : "items-end",
        )}
      >
        {toc.map((entry) => {
          const isActive = activeHeadingSlug === entry.slug;
          const tickWidth =
            entry.depth === 1 ? "w-6" : entry.depth === 2 ? "w-4" : "w-2";
          return (
            <button
              aria-current={isActive ? "location" : undefined}
              aria-label={entry.text}
              className={cn(
                "h-[3px] cursor-pointer rounded-full transition-[width,background-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
                tickWidth,
                isActive
                  ? "w-7 bg-primary"
                  : "bg-muted-foreground/45 group-hover/scrubber:bg-muted-foreground/75 hover:bg-foreground",
              )}
              key={`tick-${entry.slug}-${entry.startOffset}`}
              onClick={() => onScrollToHeading(entry)}
              title={entry.text}
              type="button"
            />
          );
        })}
      </div>
      <div
        className={cn(
          "pointer-events-none invisible absolute top-1/2 z-30 max-h-[65vh] w-60 -translate-y-1/2 overflow-y-auto rounded-lg border border-[var(--border-overlay)] bg-popover/95 p-2.5 opacity-0 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-md transition-[opacity,visibility,transform] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] [scrollbar-gutter:stable] group-hover/scrubber:pointer-events-auto group-hover/scrubber:visible group-hover/scrubber:translate-x-0 group-hover/scrubber:opacity-100 group-focus-within/scrubber:pointer-events-auto group-focus-within/scrubber:visible group-focus-within/scrubber:translate-x-0 group-focus-within/scrubber:opacity-100",
          isLeft ? "left-full ml-2 -translate-x-1" : "right-full mr-2 translate-x-1",
        )}
      >
        <div className="mb-1.5 flex items-center justify-between gap-2 px-2">
          <p className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {outlineTitle}
          </p>
          {activeEntry ? (
            <span className="max-w-[9rem] truncate rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
              {activeEntry.text}
            </span>
          ) : null}
        </div>
        <GlideHighlight
          className="flex flex-col gap-0.5"
          highlightClassName="rounded-md bg-accent"
          mode="pointer"
        >
          {toc.map((entry) => {
            const isActive = activeHeadingSlug === entry.slug;
            return (
              <button
                className={cn(
                  "relative z-10 w-full cursor-pointer truncate rounded-md py-1 pr-2 text-left text-xs transition-colors",
                  isActive
                    ? "bg-accent/70 font-medium text-primary"
                    : "text-muted-foreground hover:bg-accent in-data-[glide-visible=true]:hover:bg-transparent hover:text-foreground",
                )}
                data-glide-item
                key={`card-${entry.slug}-${entry.startOffset}`}
                onClick={() => onScrollToHeading(entry)}
                style={{ paddingLeft: `${Math.max(0, entry.depth - 1) * 10 + 8}px` }}
                type="button"
              >
                {entry.text}
              </button>
            );
          })}
        </GlideHighlight>
      </div>
    </nav>
  );
});
