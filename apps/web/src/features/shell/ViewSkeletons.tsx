import { cn, Skeleton } from "@inkade/ui";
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

export interface DocumentDetailSkeletonProps {
  readonly isSplitOpen?: boolean | undefined;
  readonly compact?: boolean | undefined;
}

function CompactDocumentDetailSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="flex flex-col gap-3.5"
      data-slot="document-detail-skeleton"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Skeleton className="h-5 w-20 rounded-md" />
        <Skeleton className="h-5 w-14 rounded-full" />
        <Skeleton className="h-3.5 w-24" />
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Skeleton className="h-5 w-24 rounded-md" />
                <Skeleton className="h-5 w-14 rounded-full" />
                <Skeleton className="hidden h-3.5 w-32 sm:block" />
              </div>
              <div className="flex items-center gap-1.5">
                <Skeleton className="h-6 w-7 rounded-md" />
                <Skeleton className="h-6 w-20 rounded-md" />
                <Skeleton className="hidden h-6 w-20 rounded-md sm:block" />
                <Skeleton className="size-6 rounded-md" />
              </div>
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

export interface TrackChangesSkeletonProps {
  readonly compact?: boolean | undefined;
}

/**
 * Bordered diff-viewer skeleton matching InlineTrackChangesViewer header and hunk geometry.
 */
export function TrackChangesSkeleton({
  compact = false,
}: TrackChangesSkeletonProps): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="overflow-hidden rounded-xl border border-border bg-card"
      data-slot="track-changes-skeleton"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Skeleton className="h-5 w-14 rounded-full" />
          <Skeleton className="h-3 w-3 rounded-full" />
          <Skeleton className="h-5 w-20 rounded-full" />
        </div>
        <div className="flex items-center gap-1.5">
          <Skeleton className="h-6 w-16 rounded-md" />
          <Skeleton className="h-6 w-20 rounded-md" />
        </div>
      </div>

      <div className={cn("flex flex-col gap-3", compact ? "p-3" : "p-4")}>
        <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
          <Skeleton className="size-2 shrink-0 rounded-full" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-11/12" />
        </div>
        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-3">
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="h-3.5 w-3/5" />
        </div>
      </div>
    </div>
  );
}
