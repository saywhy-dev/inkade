import { cn, Skeleton } from "@inkade/ui";
import type React from "react";

const GRID_CARD_WIDTHS = [
  { title: "w-3/4", line1: "w-full", line2: "w-4/5", space: "w-20", badge: "w-14" },
  { title: "w-2/3", line1: "w-11/12", line2: "w-3/4", space: "w-24", badge: "w-12" },
  { title: "w-4/5", line1: "w-full", line2: "w-5/6", space: "w-18", badge: "w-16" },
  { title: "w-3/5", line1: "w-10/12", line2: "w-2/3", space: "w-20", badge: "w-14" },
  { title: "w-5/6", line1: "w-full", line2: "w-3/5", space: "w-24", badge: "w-12" },
  { title: "w-7/12", line1: "w-11/12", line2: "w-4/5", space: "w-16", badge: "w-14" },
] as const;

const LIST_ROW_WIDTHS = [
  { title: "w-3/4", excerpt: "w-11/12", space: "w-20" },
  { title: "w-3/5", excerpt: "w-4/5", space: "w-24" },
  { title: "w-4/5", excerpt: "w-10/12", space: "w-16" },
  { title: "w-2/3", excerpt: "w-5/6", space: "w-20" },
  { title: "w-5/6", excerpt: "w-3/4", space: "w-18" },
  { title: "w-1/2", excerpt: "w-11/12", space: "w-22" },
] as const;

const TABLE_ROW_WIDTHS = [
  { title: "w-48", space: "w-20" },
  { title: "w-40", space: "w-24" },
  { title: "w-56", space: "w-16" },
  { title: "w-36", space: "w-20" },
  { title: "w-44", space: "w-22" },
  { title: "w-52", space: "w-18" },
] as const;

export interface LibraryGridSkeletonProps {
  readonly compact?: boolean | undefined;
  readonly count?: number | undefined;
}

/**
 * Card-wall skeleton matching DocumentListView grid card chrome, tags, and footer separator.
 */
export function LibraryGridSkeleton({
  compact = false,
  count = 6,
}: LibraryGridSkeletonProps): React.ReactElement {
  const items = GRID_CARD_WIDTHS.slice(0, count);

  return (
    <div
      aria-busy="true"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3"
      data-slot="library-grid-skeleton"
    >
      {items.map((item, idx) => (
        <div
          className={cn(
            "flex flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-card",
            compact ? "gap-2 p-3" : "gap-3 p-4",
          )}
          key={idx}
        >
          <div className="flex flex-col gap-2">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Skeleton className="size-4 shrink-0 rounded-sm" />
                <Skeleton className={cn("h-4.5", item.title)} />
              </div>
              <Skeleton className="size-3.5 shrink-0 rounded-sm" />
            </div>
            <div className="flex flex-col gap-1.5 pt-0.5">
              <Skeleton className={cn("h-3", item.line1)} />
              <Skeleton className={cn("h-3", item.line2)} />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5">
              <Skeleton className={cn("h-5 rounded-full", item.space)} />
              <Skeleton className={cn("h-5 rounded-full", item.badge)} />
            </div>
            <div
              className={cn(
                "flex items-center justify-between gap-2 border-t border-border/60",
                compact ? "pt-2.5" : "pt-3",
              )}
            >
              <div className="flex items-center gap-1.5">
                <Skeleton className="h-4 w-12 rounded-full" />
                <Skeleton className="h-4 w-14 rounded-full" />
              </div>
              <Skeleton className="h-3 w-12" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export interface LibraryTableSkeletonProps {
  readonly compact?: boolean | undefined;
  readonly rows?: number | undefined;
}

/**
 * Property-table skeleton matching DocumentListView `<Table variant="card">` geometry.
 */
export function LibraryTableSkeleton({
  compact = false,
  rows = 6,
}: LibraryTableSkeletonProps): React.ReactElement {
  const items = TABLE_ROW_WIDTHS.slice(0, rows);

  return (
    <div
      aria-busy="true"
      className="overflow-hidden rounded-[var(--radius-panel)] border border-border bg-card"
      data-slot="library-table-skeleton"
    >
      <div className="flex items-center gap-4 border-b border-border/70 bg-muted/25 px-3.5 py-2.5">
        <Skeleton className="size-4 shrink-0 rounded-sm" />
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="hidden h-3.5 w-14 sm:block" />
        <Skeleton className="hidden h-3.5 w-20 md:block" />
        <Skeleton className="hidden h-3.5 w-20 lg:block" />
        <Skeleton className="ml-auto h-3.5 w-16" />
      </div>

      <div className="divide-y divide-border/60">
        {items.map((item, idx) => (
          <div
            className={cn("flex items-center gap-4 px-3.5", compact ? "py-2" : "py-3")}
            key={idx}
          >
            <Skeleton className="size-4 shrink-0 rounded-sm" />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Skeleton className="size-3.5 shrink-0 rounded-sm" />
              <Skeleton className={cn("h-4 max-w-full", item.title)} />
            </div>
            <Skeleton className="hidden h-5 w-14 shrink-0 rounded-full sm:block" />
            <Skeleton className={cn("hidden h-5 shrink-0 rounded-md md:block", item.space)} />
            <Skeleton className="hidden h-4 w-16 shrink-0 rounded-full lg:block" />
            <Skeleton className="ml-auto h-3.5 w-14 shrink-0" />
          </div>
        ))}
      </div>
    </div>
  );
}

export interface LibraryListSkeletonProps {
  readonly compact?: boolean | undefined;
  readonly rows?: number | undefined;
}

/**
 * Slim split-list row skeleton matching DocumentListView list pane density.
 */
export function LibraryListSkeleton({
  compact = false,
  rows = 6,
}: LibraryListSkeletonProps): React.ReactElement {
  const items = LIST_ROW_WIDTHS.slice(0, rows);

  return (
    <div
      aria-busy="true"
      className="flex flex-col gap-1.5 p-2"
      data-slot="library-list-skeleton"
    >
      {items.map((item, idx) => (
        <div
          className={cn(
            "flex flex-col rounded-md bg-muted/35 px-[var(--inkade-pad-row-x)]",
            compact ? "gap-1 py-1.5" : "gap-1.5 py-2.5",
          )}
          key={idx}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <Skeleton className="size-3.5 shrink-0 rounded-sm" />
              <Skeleton className={cn("h-4", item.title)} />
            </div>
            <Skeleton className="size-3 shrink-0 rounded-sm" />
          </div>
          <Skeleton className={cn("h-3", item.excerpt)} />
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Skeleton className={cn("h-4.5 rounded-full", item.space)} />
              <Skeleton className="h-4 w-12 rounded-full" />
            </div>
            <Skeleton className="h-3 w-12 shrink-0" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Kanban swimlane skeleton aligned with BoardLane geometry so board view loading causes zero CLS.
 */
export function LibraryBoardSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto pb-1"
      data-slot="library-board-skeleton"
    >
      {[0, 1, 2].map((colIdx) => (
        <div
          className="flex h-full min-h-0 w-[82vw] max-w-[340px] flex-none flex-col overflow-hidden rounded-[var(--radius-panel)] border border-border/75 bg-muted/25 sm:w-auto sm:min-w-[var(--inkade-board-lane-min)] sm:max-w-none sm:flex-1"
          key={colIdx}
        >
          <div className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-3">
            <Skeleton className="h-4 w-20 rounded-md" />
            <Skeleton className="h-3.5 w-6 rounded-sm" />
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
            {["w-3/4", "w-5/6", "w-2/3"].map((titleW, cardIdx) => (
              <div
                className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background p-2.5"
                key={cardIdx}
              >
                <Skeleton className={cn("h-4", titleW)} />
                <Skeleton className="h-3 w-11/12" />
                <div className="flex items-center gap-1.5">
                  <Skeleton className="h-4 w-14 rounded-full" />
                  <Skeleton className="h-4 w-12 rounded-full" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
