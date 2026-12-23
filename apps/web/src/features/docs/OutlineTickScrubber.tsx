import type { TocEntry } from "@inkade/core";
import { Badge, cn, GlideHighlight, ScrollArea } from "@inkade/ui";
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
          "flex w-full flex-col py-1.5",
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
                "group/tick flex h-[13px] w-full cursor-pointer items-center py-[5px]",
                isLeft ? "justify-start" : "justify-end",
              )}
              key={`tick-${entry.slug}-${entry.startOffset}`}
              onClick={() => onScrollToHeading(entry)}
              title={entry.text}
              type="button"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "block h-[3px] rounded-full transition-[width,background-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
                  tickWidth,
                  isActive
                    ? "w-7 bg-primary"
                    : "bg-muted-foreground/45 group-hover/scrubber:bg-muted-foreground/75 group-hover/tick:bg-foreground",
                )}
              />
            </button>
          );
        })}
      </div>
      <div
        className={cn(
          "pointer-events-none invisible absolute top-0 z-30 opacity-0 transition-[opacity,visibility,transform] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] group-hover/scrubber:pointer-events-auto group-hover/scrubber:visible group-hover/scrubber:translate-x-0 group-hover/scrubber:opacity-100 group-focus-within/scrubber:pointer-events-auto group-focus-within/scrubber:visible group-focus-within/scrubber:translate-x-0 group-focus-within/scrubber:opacity-100",
          isLeft ? "left-full pl-2 -translate-x-1" : "right-full pr-2 translate-x-1",
        )}
      >
        <div className="w-60 overflow-hidden rounded-lg border border-[var(--border-overlay)] bg-popover/95 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-md">
          <ScrollArea
            className="max-h-[65vh]"
            contentClassName="p-2.5"
            lockAxis="x"
            scrollbarGutter="auto"
            viewportClassName="max-h-[65vh]"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2 px-2">
              <p className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {outlineTitle}
              </p>
              {activeEntry ? (
                <Badge className="max-w-[9rem]" size="sm" variant="info">
                  <span className="truncate">{activeEntry.text}</span>
                </Badge>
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
          </ScrollArea>
        </div>
      </div>
    </nav>
  );
});
