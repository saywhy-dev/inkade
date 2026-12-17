import { cn, PaneHeader, Skeleton } from "@inkade/ui";
import type React from "react";

const INBOX_QUEUE_SKELETON_ROWS = [
  { title: "w-3/4", subtitle: "w-11/12", kind: "w-14", hasBadge: true },
  { title: "w-3/5", subtitle: "w-4/5", kind: "w-16", hasBadge: false },
  { title: "w-4/5", subtitle: "w-10/12", kind: "w-12", hasBadge: true },
  { title: "w-2/3", subtitle: "w-5/6", kind: "w-14", hasBadge: false },
  { title: "w-5/6", subtitle: "w-3/4", kind: "w-16", hasBadge: true },
  { title: "w-1/2", subtitle: "w-11/12", kind: "w-12", hasBadge: false },
] as const;

export interface InboxQueueSkeletonProps {
  readonly rows?: number | undefined;
}

/**
 * Domain-specific queue skeleton matching `InboxQueueRowItem` density inside `MasterListBody`
 * without adding redundant outer `p-2` padding.
 */
export function InboxQueueSkeleton({
  rows = 5,
}: InboxQueueSkeletonProps): React.ReactElement {
  const items = INBOX_QUEUE_SKELETON_ROWS.slice(0, rows);

  return (
    <div
      aria-busy="true"
      className="flex flex-col gap-1.5"
      data-slot="inbox-queue-skeleton"
      data-testid="inbox-queue-skeleton"
    >
      {items.map((row, idx) => (
        <div
          className="flex flex-col gap-1.5 rounded-md bg-muted/35 px-[var(--inkade-pad-row-x)] py-2.5"
          key={idx}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Skeleton className="size-2 shrink-0 rounded-full" />
              <Skeleton className="size-3.5 shrink-0 rounded-sm" />
              <Skeleton className={cn("h-3.5", row.title)} />
            </div>
            <Skeleton className="h-3 w-10 shrink-0" />
          </div>
          <div className="pl-3.5">
            <Skeleton className={cn("h-3", row.subtitle)} />
          </div>
          <div className="flex items-center gap-1.5 pl-3.5">
            <Skeleton className={cn("h-3.5 rounded-sm", row.kind)} />
            {row.hasBadge ? <Skeleton className="h-3.5 w-20 rounded-full" /> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

export interface InboxDetailSkeletonProps {
  readonly includeHeader?: boolean | undefined;
}

/**
 * Structured detail-pane skeleton mirroring `InboxDetailShell` header slots,
 * top triage bar, content body, and note container.
 */
export function InboxDetailSkeleton({
  includeHeader = true,
}: InboxDetailSkeletonProps): React.ReactElement {
  const body = (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/60 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <Skeleton className="h-5 w-16 rounded-full" />
          <Skeleton className="h-3.5 w-40" />
        </div>
        <div className="flex items-center gap-1.5">
          <Skeleton className="h-6 w-20 rounded-md" />
          <Skeleton className="h-6 w-18 rounded-md" />
        </div>
      </div>

      <div className="flex flex-col gap-2 pt-1">
        <Skeleton className="h-7 w-2/5 rounded-md" />
        <div className="flex items-center gap-1.5">
          <Skeleton className="h-5 w-14 rounded-full" />
          <Skeleton className="h-5 w-18 rounded-full" />
        </div>
      </div>

      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-10/12" />
        <Skeleton className="h-4 w-3/5" />
      </div>

      <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-3">
        <Skeleton className="h-3.5 w-28" />
        <Skeleton className="h-8 w-full rounded-md" />
      </div>
    </div>
  );

  if (!includeHeader) {
    return (
      <div
        aria-busy="true"
        data-slot="inbox-detail-skeleton"
        data-testid="inbox-detail-skeleton"
      >
        {body}
      </div>
    );
  }

  return (
    <div
      aria-busy="true"
      className="flex h-full min-h-0 flex-col"
      data-slot="inbox-detail-skeleton"
      data-testid="inbox-detail-skeleton"
    >
      <PaneHeader
        actions={
          <div className="flex items-center gap-1.5">
            <Skeleton className="h-6 w-16 rounded-md" />
            <Skeleton className="h-6 w-20 rounded-md" />
            <Skeleton className="h-6 w-16 rounded-md" />
          </div>
        }
        seamGroup="inbox"
      >
        <Skeleton className="size-4 shrink-0 rounded-sm" />
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-5 w-14 rounded-full" />
      </PaneHeader>
      <div className="mx-auto flex w-full max-w-[72ch] flex-col gap-4 px-4 py-6 lg:px-8">
        {body}
      </div>
    </div>
  );
}

/**
 * Digest diff placeholder matching the revision comparison surface inside `InboxDigestDetailView`.
 */
export function InboxDiffSkeleton(): React.ReactElement {
  return (
    <div
      aria-busy="true"
      className="overflow-hidden rounded-xl border border-border bg-card"
      data-slot="inbox-diff-skeleton"
      data-testid="inbox-diff-skeleton"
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
      <div className="flex flex-col gap-2.5 p-4">
        <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
          <Skeleton className="size-2 shrink-0 rounded-full" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
        <Skeleton className="h-3.5 w-full" />
        <Skeleton className="h-3.5 w-11/12" />
        <Skeleton className="h-3.5 w-4/5" />
      </div>
    </div>
  );
}
