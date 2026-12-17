import { Button, cn } from "@inkade/ui";
import type React from "react";

export interface WorkspacePaginationFooterProps {
  readonly summaryText: string;
  readonly hasMore: boolean;
  readonly loadingMoreLabel?: string | undefined;
  readonly loadMoreLabel?: string | undefined;
  readonly isFetchingNextPage: boolean;
  readonly onLoadMore: () => void;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

/**
 * Shared incremental pagination footer used across Tasks and Library views.
 */
export function WorkspacePaginationFooter({
  summaryText,
  hasMore,
  loadingMoreLabel,
  loadMoreLabel,
  isFetchingNextPage,
  onLoadMore,
  className,
  testId,
}: WorkspacePaginationFooterProps): React.ReactElement {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-2 py-2 text-xs text-muted-foreground",
        className,
      )}
      data-testid={testId}
    >
      <span className="tabular-nums">{summaryText}</span>
      {hasMore && (
        <Button
          loading={isFetchingNextPage}
          onClick={onLoadMore}
          size="xs"
          variant="outline"
        >
          {isFetchingNextPage ? loadingMoreLabel : loadMoreLabel}
        </Button>
      )}
    </div>
  );
}
