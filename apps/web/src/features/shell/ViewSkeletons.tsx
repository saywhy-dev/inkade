import { Card, cn, Skeleton } from "@inkade/ui";
import type React from "react";
import { resolveReaderMeasureClass } from "./geometry.ts";
import { useReaderMeasure } from "./preferences-store.ts";
import {
  LibraryBoardSkeleton,
  LibraryGridSkeleton,
  LibraryListSkeleton,
  LibraryTableSkeleton,
  type LibraryGridSkeletonProps,
  type LibraryListSkeletonProps,
  type LibraryTableSkeletonProps,
} from "./skeletons/LibrarySkeletons.tsx";

export {
  LibraryBoardSkeleton,
  LibraryGridSkeleton,
  LibraryListSkeleton,
  LibraryTableSkeleton,
  type LibraryGridSkeletonProps,
  type LibraryListSkeletonProps,
  type LibraryTableSkeletonProps,
};

const OUTLINE_ROW_LAYOUT = [
  { depth: 0, width: "w-3/4", hasChip: false },
  { depth: 1, width: "w-3/5", hasChip: true },
  { depth: 1, width: "w-4/5", hasChip: false },
  { depth: 0, width: "w-2/3", hasChip: false },
  { depth: 1, width: "w-1/2", hasChip: false },
  { depth: 2, width: "w-2/5", hasChip: true },
  { depth: 0, width: "w-5/6", hasChip: false },
  { depth: 1, width: "w-7/12", hasChip: false },
] as const;

const TASK_ROW_WIDTHS = ["w-3/4", "w-2/3", "w-4/5", "w-3/5"] as const;

const GRAPH_SKELETON_NODES = [
  { top: "18%", left: "24%", size: "size-8" },
  { top: "24%", left: "66%", size: "size-7" },
  { top: "48%", left: "46%", size: "size-10" },
  { top: "68%", left: "26%", size: "size-7" },
  { top: "70%", left: "70%", size: "size-8" },
  { top: "38%", left: "16%", size: "size-5" },
  { top: "42%", left: "78%", size: "size-5" },
] as const;

export interface DocumentDetailSkeletonProps {
  readonly isSplitOpen?: boolean | undefined;
  readonly compact?: boolean | undefined;
}

/**
 * Top bar placeholder matching ViewHeaderBar (`title` + trailing `actions`) for standalone document loading.
 */
export function DocumentDetailHeaderSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex min-w-0 flex-1 items-center justify-between gap-2"
      data-slot="document-detail-header-skeleton"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Skeleton className="h-5 w-24 rounded-md" />
        <Skeleton className="h-5 w-14 rounded-full" />
        <Skeleton className="hidden h-3.5 w-32 sm:block" />
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Skeleton className="h-6 w-7 rounded-md" />
        <Skeleton className="h-6 w-16 rounded-md" />
        <Skeleton className="hidden h-6 w-16 rounded-md sm:block" />
        <Skeleton className="size-6 rounded-md" />
      </div>
    </div>
  );
}

function CompactDocumentDetailSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex flex-col gap-3.5 px-4 py-3"
      data-slot="document-detail-skeleton"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2.5">
        <div className="flex items-center gap-2">
          <Skeleton className="h-5 w-20 rounded-md" />
          <Skeleton className="h-5 w-14 rounded-full" />
        </div>
        <div className="flex items-center gap-1.5">
          <Skeleton className="h-6 w-14 rounded-md" />
          <Skeleton className="size-6 rounded-md" />
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-7 w-3/4 rounded-md" />
        <div className="flex items-center gap-1.5">
          <Skeleton className="h-5 w-14 rounded-full" />
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
      </div>
      <div className="flex flex-col gap-2.5 pt-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-4/5" />
      </div>
      <div className="mt-1 flex flex-col gap-2 rounded-xl border border-border/70 bg-card/60 p-3.5">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-3.5 w-full" />
        <Skeleton className="h-3.5 w-5/6" />
      </div>
    </div>
  );
}

function FullDocumentDetailSkeleton({
  isSplitOpen,
  measureClass,
}: {
  readonly isSplitOpen: boolean;
  readonly measureClass: string;
}): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex h-full min-h-0 w-full overflow-hidden"
      data-slot="document-detail-skeleton"
    >
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className={cn("mx-auto flex w-full flex-col gap-4 px-4 py-5 lg:px-8", measureClass)}>
          <div className="flex flex-col gap-2 pb-1">
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="h-5 w-20 rounded-md" />
              <Skeleton className="h-5 w-14 rounded-full" />
              <Skeleton className="hidden h-3.5 w-28 sm:block" />
            </div>
            <div className="flex flex-col gap-2 pt-1">
              <Skeleton className="h-9 w-2/5 max-w-md min-w-52 rounded-md" />
              <div className="flex flex-wrap items-center gap-1.5">
                <Skeleton className="h-5 w-14 rounded-full" />
                <Skeleton className="h-5 w-20 rounded-full" />
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
            </div>
          </div>

          <div className="relative flex items-start gap-4 pt-2">
            <div className="min-w-0 flex-1">
              <div className="flex w-full flex-col gap-3.5">
                <div className="flex flex-col gap-2.5">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-11/12" />
                  <Skeleton className="h-4 w-4/6" />
                </div>
                <div className="mt-2 flex flex-col gap-2">
                  <Skeleton className="h-6 w-48 rounded-md" />
                  <div className="h-px w-full bg-border/60" />
                </div>
                <div className="flex flex-col gap-2.5">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-10/12" />
                  <Skeleton className="h-4 w-3/5" />
                </div>
                <div className="mt-1 flex flex-col gap-2 rounded-xl border border-border/70 bg-card/60 p-4">
                  <div className="flex items-center gap-2">
                    <Skeleton className="size-4 rounded-sm" />
                    <Skeleton className="h-4 w-36" />
                  </div>
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-4/5" />
                </div>
                <div className="mt-1 flex flex-col gap-2.5">
                  <Skeleton className="h-4 w-5/6" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              </div>
            </div>

            <div
              aria-hidden="true"
              className={cn(
                "hidden shrink-0 flex-col items-end gap-2 px-1.5 py-2",
                isSplitOpen ? "2xl:flex" : "xl:flex",
              )}
            >
              <Skeleton className="h-[2px] w-5 rounded-full" />
              <Skeleton className="h-[2px] w-3.5 rounded-full" />
              <Skeleton className="h-[2px] w-2 rounded-full" />
              <Skeleton className="h-[2px] w-3.5 rounded-full" />
              <Skeleton className="h-[2px] w-2 rounded-full" />
            </div>
          </div>

          <div className="mt-6 flex items-center justify-between gap-3 border-t border-border/50 pt-3">
            <Skeleton className="h-3 w-44" />
            <Skeleton className="h-4 w-9 rounded-md" />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Pixel-aligned loading placeholder for DocumentDetailView (primary and split panes).
 */
export function DocumentDetailSkeleton({
  isSplitOpen = false,
  compact = false,
}: DocumentDetailSkeletonProps): React.ReactElement {
  const { readerMeasure } = useReaderMeasure();
  if (compact) return <CompactDocumentDetailSkeleton />;
  return (
    <FullDocumentDetailSkeleton
      isSplitOpen={isSplitOpen}
      measureClass={resolveReaderMeasureClass(readerMeasure)}
    />
  );
}

export interface OutlineTreeSkeletonProps {
  readonly rows?: number | undefined;
  readonly showToolbar?: boolean | undefined;
  readonly compact?: boolean | undefined;
}

/**
 * Indented bullet-tree loading placeholder aligned to ProseMirrorOutlineEditor.
 */
export function OutlineTreeSkeleton({
  rows = 6,
  showToolbar = false,
  compact = false,
}: OutlineTreeSkeletonProps): React.ReactElement {
  const items = OUTLINE_ROW_LAYOUT.slice(0, rows);

  return (
    <div aria-busy="true" className="flex flex-col" data-slot="outline-tree-skeleton">
      {showToolbar && (
        <div className="mb-3 flex items-center justify-between gap-2 border-b border-border/60 pb-2">
          <Skeleton className="h-5 w-32 rounded-md" />
          <div className="flex items-center gap-1">
            <Skeleton className="size-6 rounded-md" />
            <Skeleton className="size-6 rounded-md" />
            <Skeleton className="h-6 w-16 rounded-md" />
          </div>
        </div>
      )}

      <div className={cn("flex flex-col", compact ? "gap-2" : "gap-2.5")}>
        {items.map((row, idx) => (
          <div
            className="flex items-center gap-2.5 py-0.5"
            key={idx}
            style={{ paddingLeft: `${row.depth * 22}px` }}
          >
            <Skeleton className="size-1.5 shrink-0 rounded-full" />
            <Skeleton className={cn(compact ? "h-3.5" : "h-4", row.width)} />
            {row.hasChip && <Skeleton className="h-4 w-14 shrink-0 rounded-full" />}
          </div>
        ))}
      </div>
    </div>
  );
}


export interface TasksListSkeletonProps {
  readonly rows?: number | undefined;
  readonly showComposer?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * Task list card skeleton aligned to TasksVirtualList and DailyFocusTasksList rows.
 */
export function TasksListSkeleton({
  rows = 4,
  showComposer = false,
  className,
}: TasksListSkeletonProps): React.ReactElement {
  const items = TASK_ROW_WIDTHS.slice(0, rows);
  return (
    <div
      aria-busy="true"
      className={cn("min-h-0 flex-1 overflow-y-auto pb-4", className)}
      data-slot="tasks-list-skeleton"
      data-testid="tasks-loading"
    >
      <div className="flex flex-col gap-2.5">
        {showComposer ? (
          <Skeleton className="h-10 w-full rounded-lg" />
        ) : null}
        {items.map((wClass, idx) => (
          <Card className="gap-2 p-3.5" key={idx}>
            <div className="flex items-start gap-3">
              <Skeleton className="mt-0.5 size-4 shrink-0 rounded-sm" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-3">
                  <Skeleton className={cn("h-4 max-w-full", wClass)} />
                  <Skeleton className="h-3.5 w-14 shrink-0 rounded-sm" />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Skeleton className="h-5 w-20 rounded-md" />
                  <Skeleton className="h-5 w-24 rounded-full" />
                  <Skeleton className="h-4 w-14 rounded-full" />
                </div>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

/**
 * Board loading skeleton matching TasksBoardView group switcher + swimlanes.
 */
export function TasksBoardSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden"
      data-slot="tasks-board-skeleton"
      data-testid="tasks-loading"
    >
      <div className="flex shrink-0 items-center gap-2">
        <Skeleton className="h-3.5 w-14" />
        <Skeleton className="h-7 w-64 rounded-md" />
      </div>
      <LibraryBoardSkeleton />
    </div>
  );
}

/**
 * Two-column Agenda loading skeleton matching AgendaPlanningSidebar + AgendaCalendarToolbar + grid.
 */
export function TasksAgendaSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row lg:items-stretch"
      data-slot="tasks-agenda-skeleton"
      data-testid="tasks-loading"
    >
      <aside className="hidden w-72 shrink-0 flex-col gap-4 border-r border-border/60 bg-muted/15 p-3 lg:flex">
        <div className="flex items-center justify-between">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="size-6 rounded-md" />
        </div>
        <Skeleton className="h-44 w-full rounded-lg" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-11 w-full rounded-md" />
          <Skeleton className="h-11 w-full rounded-md" />
          <Skeleton className="h-11 w-5/6 rounded-md" />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <div className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 lg:px-4">
          <div className="flex items-center gap-2">
            <Skeleton className="size-4 rounded-sm" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
          <div className="flex items-center gap-1.5">
            <Skeleton className="h-7 w-40 rounded-md" />
            <Skeleton className="size-7 rounded-md" />
            <Skeleton className="h-7 w-24 rounded-md" />
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <div className="grid grid-cols-7 gap-2 border-b border-border/60 pb-2">
            {Array.from({ length: 7 }, (_, idx) => (
              <Skeleton className="h-5 w-full rounded-md" key={idx} />
            ))}
          </div>
          <div className="grid flex-1 grid-cols-7 gap-2">
            {Array.from({ length: 7 }, (_, colIdx) => (
              <div className="flex flex-col gap-2 rounded-md border border-border/40 p-1.5" key={colIdx}>
                <Skeleton className={cn("h-12 w-full rounded-md", colIdx % 2 === 1 && "opacity-60")} />
                {colIdx % 3 === 0 ? <Skeleton className="h-8 w-full rounded-md" /> : null}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Two-column Public Site loading skeleton matching PublicSiteHeader + PublicSiteNavSidebar + Article.
 */
export function PublicSiteSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex min-h-screen flex-col bg-background"
      data-slot="public-site-skeleton"
      data-testid="public-site-skeleton"
    >
      <header className="border-b border-[var(--inkade-divider)] bg-background/90">
        <div className="mx-auto flex h-[var(--inkade-header-h)] max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Skeleton className="size-4 rounded-sm" />
            <Skeleton className="h-5 w-36 rounded-md" />
            <Skeleton className="hidden h-5 w-16 rounded-full sm:block" />
          </div>
          <div className="flex items-center gap-1.5">
            <Skeleton className="h-7 w-20 rounded-md" />
            <Skeleton className="size-7 rounded-md" />
            <Skeleton className="size-7 rounded-md" />
          </div>
        </div>
      </header>
      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col md:flex-row">
        <aside className="w-full shrink-0 border-b border-[var(--inkade-divider)] bg-muted/15 p-3.5 sm:p-4 md:w-64 md:border-r md:border-b-0">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-7 w-full rounded-md" />
            <div className="flex flex-col gap-1.5 pt-1">
              <Skeleton className="h-7 w-full rounded-md" />
              <Skeleton className="h-7 w-11/12 rounded-md" />
              <Skeleton className="h-7 w-4/5 rounded-md" />
              <Skeleton className="h-7 w-5/6 rounded-md" />
            </div>
          </div>
        </aside>
        <main className="min-w-0 flex-1 px-4 py-8 sm:px-8">
          <div className="mx-auto flex max-w-4xl flex-col gap-5">
            <div className="flex flex-col gap-2.5 border-b pb-5">
              <Skeleton className="h-8 w-2/3 max-w-md rounded-md" />
              <div className="flex flex-wrap items-center gap-2">
                <Skeleton className="h-5 w-20 rounded-full" />
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-5 w-14 rounded-full" />
              </div>
            </div>
            <div className="flex flex-col gap-3">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-11/12" />
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="mt-2 h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

/**
 * Campaign header + segmented tabs + embedded task list skeleton for ProjectDetailView.
 */
export function ProjectDetailSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      data-slot="project-detail-skeleton"
      data-testid="project-detail-skeleton"
    >
      <div className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 lg:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Skeleton className="size-6 shrink-0 rounded-md" />
          <Skeleton className="size-3.5 shrink-0 rounded-full" />
          <Skeleton className="h-5 w-12 shrink-0 rounded-md" />
          <Skeleton className="h-4 w-40 rounded-md" />
          <Skeleton className="h-5 w-16 shrink-0 rounded-full" />
          <Skeleton className="hidden h-2 max-w-44 flex-1 rounded-full sm:block" />
        </div>
        <Skeleton className="h-6 w-20 shrink-0 rounded-md" />
      </div>
      <div className="flex shrink-0 items-center border-b border-border/60 px-4 py-1.5 lg:px-6">
        <Skeleton className="h-7 w-40 rounded-md" />
      </div>
      <TasksListSkeleton className="px-4 pt-3 lg:px-6" />
    </div>
  );
}

/**
 * Structured node-edge constellation loading placeholder for GraphCanvas.
 */
export function GraphCanvasSkeleton({
  label,
}: {
  readonly label?: string | undefined;
}): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden p-6"
      data-slot="graph-canvas-skeleton"
      data-testid="graph-loading-skeleton"
    >
      <div className="relative h-64 w-full max-w-2xl rounded-xl border border-border/60 bg-muted/15">
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full stroke-border/70"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          <line strokeWidth="0.4" x1="24" x2="46" y1="18" y2="48" />
          <line strokeWidth="0.4" x1="66" x2="46" y1="24" y2="48" />
          <line strokeWidth="0.4" x1="26" x2="46" y1="68" y2="48" />
          <line strokeWidth="0.4" x1="70" x2="46" y1="70" y2="48" />
          <line strokeWidth="0.4" x1="16" x2="24" y1="38" y2="18" />
          <line strokeWidth="0.4" x1="78" x2="66" y1="42" y2="24" />
        </svg>
        {GRAPH_SKELETON_NODES.map((node, idx) => (
          <Skeleton
            className={cn("absolute -translate-x-1/2 -translate-y-1/2 rounded-full", node.size)}
            key={idx}
            style={{ top: node.top, left: node.left }}
          />
        ))}
        <div className="absolute bottom-3 left-3 flex items-center gap-1.5 rounded-md border border-border/60 bg-background/80 px-2.5 py-1.5">
          <Skeleton className="size-2.5 rounded-full" />
          <Skeleton className="h-3 w-12" />
          <Skeleton className="size-2.5 rounded-full" />
          <Skeleton className="h-3 w-10" />
        </div>
      </div>
      {label ? <p className="mt-3 text-xs text-muted-foreground">{label}</p> : null}
    </div>
  );
}
