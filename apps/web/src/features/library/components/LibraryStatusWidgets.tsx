import type { SavedView } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  TagPill,
} from "@inkade/ui";
import { BookmarkIcon, FilePlusIcon, LibraryIcon } from "@inkade/ui/icons";
import type React from "react";
import { WorkspacePaginationFooter } from "../../shared/WorkspacePaginationFooter.tsx";
import { ViewLoadErrorCard } from "../../shell/ViewLoadErrorCard.tsx";

export function LibraryPaginationBar({
  className,
  isPending,
  hasNextPage,
  isFetchingNextPage,
  totalLoaded,
  onLoadMore,
}: {
  readonly className?: string | undefined;
  readonly isPending: boolean;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly totalLoaded: number;
  readonly onLoadMore: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (isPending || (!hasNextPage && totalLoaded === 0)) return null;
  return (
    <WorkspacePaginationFooter
      className={cn("mt-3 px-2 pt-3", className)}
      hasMore={hasNextPage}
      isFetchingNextPage={isFetchingNextPage}
      loadMoreLabel={t("library.loadMore")}
      loadingMoreLabel={t("library.loadingMore")}
      onLoadMore={onLoadMore}
      summaryText={
        hasNextPage
          ? t("library.loadedCounter", { loaded: totalLoaded })
          : t("library.allDocsLoaded", { count: totalLoaded })
      }
    />
  );
}
export function LibraryErrorState({
  onRetry,
}: {
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ViewLoadErrorCard
      description={t("library.loadFailedDesc")}
      onRetry={onRetry}
      testId="library-error-state"
      title={t("library.loadFailedTitle")}
    />
  );
}

export function LibraryEmptyState({
  onCreateArticle,
  isReadOnly = false,
  canResetFilters = false,
  onResetFilters,
}: {
  readonly onCreateArticle: () => void;
  readonly isReadOnly?: boolean | undefined;
  readonly canResetFilters?: boolean | undefined;
  readonly onResetFilters?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const showReset = canResetFilters && Boolean(onResetFilters);
  return (
    <Empty className="py-12">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <LibraryIcon />
        </EmptyMedia>
        <EmptyTitle>{t("library.emptyTitle")}</EmptyTitle>
        <EmptyDescription>{t("library.emptyDesc")}</EmptyDescription>
      </EmptyHeader>
      {!isReadOnly || showReset ? (
        <EmptyContent>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {showReset ? (
              <Button onClick={onResetFilters} size="sm" type="button" variant="outline">
                {t("library.clearFilters")}
              </Button>
            ) : null}
            {!isReadOnly ? (
              <Button
                className="active:scale-[0.985] transition-[transform,colors]"
                onClick={onCreateArticle}
                size="sm"
                variant="outline"
              >
                <FilePlusIcon />
                {t("library.createArticle")}
              </Button>
            ) : null}
          </div>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

function LibraryEmptyDailiesToggle({
  show,
  showEmptyDailies,
  hiddenCount,
  onToggle,
}: {
  readonly show: boolean;
  readonly showEmptyDailies: boolean;
  readonly hiddenCount: number;
  readonly onToggle: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!show) return null;
  return (
    <button
      className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-muted/45 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-muted hover:text-foreground"
      data-testid="library-toggle-empty-dailies"
      onClick={onToggle}
      type="button"
    >
      {showEmptyDailies ? (
        <span>{t("library.hideEmptyDailies")}</span>
      ) : (
        <>
          <span>{t("library.emptyDailiesHiddenCount", { count: hiddenCount })}</span>
          <span aria-hidden="true">·</span>
          <span className="text-foreground underline-offset-2 hover:underline">
            {t("library.revealEmptyDailies")}
          </span>
        </>
      )}
    </button>
  );
}

export function LibraryActiveFilterBadges({
  activeSavedView,
  pinnedOnly,
  unreadOnly,
  tagFilter,
  showEmptyDailiesPill,
  showEmptyDailies,
  hiddenEmptyDailyCount,
  omitEmptyDailies = false,
  onClearTag,
  onToggleEmptyDailies,
}: {
  readonly activeSavedView: SavedView | null;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
  readonly tagFilter: string | null;
  readonly showEmptyDailiesPill: boolean;
  readonly showEmptyDailies: boolean;
  readonly hiddenEmptyDailyCount: number;
  readonly omitEmptyDailies?: boolean | undefined;
  readonly onClearTag: () => void;
  readonly onToggleEmptyDailies: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const includeEmptyPill = !omitEmptyDailies && showEmptyDailiesPill;
  if (!activeSavedView && !pinnedOnly && !unreadOnly && !tagFilter && !includeEmptyPill) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {activeSavedView && (
        <Badge size="sm" variant="info">
          <BookmarkIcon className="size-3" />
          <span>{t("library.savedViewBadge", { name: activeSavedView.name })}</span>
        </Badge>
      )}
      {pinnedOnly && (
        <Badge size="sm" variant="secondary">
          {t("library.pinnedFilterBadge")}
        </Badge>
      )}
      {unreadOnly && (
        <Badge size="sm" variant="warning">
          {t("library.unreadFilterBadge")}
        </Badge>
      )}
      {tagFilter && <TagPill active onClick={onClearTag} size="sm" tag={tagFilter} />}
      <LibraryEmptyDailiesToggle
        hiddenCount={hiddenEmptyDailyCount}
        onToggle={onToggleEmptyDailies}
        show={includeEmptyPill}
        showEmptyDailies={showEmptyDailies}
      />
    </div>
  );
}
