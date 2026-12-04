import type { LibraryViewMode, SavedView, SortDirection } from "@inkade/core";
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
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  TagPill,
} from "@inkade/ui";
import { ArrowDownIcon } from "@solar-icons/react/linear/arrow-down";
import { ArrowUpIcon } from "@solar-icons/react/linear/arrow-up";
import { BookmarkIcon } from "@solar-icons/react/linear/bookmark";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { FileAddIcon } from "@solar-icons/react/linear/file-add";
import { Grid2x2Icon } from "@solar-icons/react/linear/grid-2x2";
import { KanbanSquareIcon } from "@solar-icons/react/linear/kanban-square";
import { LibraryIcon } from "@solar-icons/react/linear/library";
import { ListIcon } from "@solar-icons/react/linear/list";
import { SortVerticalIcon } from "@solar-icons/react/linear/sort-vertical";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { TableIcon } from "@solar-icons/react/linear/table";
import type React from "react";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import { ADE_STATUS_BADGE_VARIANT, type AdeSummary } from "./types.ts";

export function SortColumnHeader({
  label,
  field,
  activeField,
  direction,
  onToggle,
  onClick,
}: {
  readonly label: React.ReactNode;
  readonly field?: DocumentSortField | undefined;
  readonly activeField?: DocumentSortField | undefined;
  readonly direction: SortDirection | false;
  readonly onToggle?: ((field: DocumentSortField) => void) | undefined;
  readonly onClick?: ((event: React.MouseEvent<HTMLButtonElement>) => void) | undefined;
}): React.ReactElement {
  const isActive =
    field !== undefined && activeField !== undefined ? activeField === field : direction !== false;
  return (
    <button
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 font-medium transition-colors hover:text-foreground",
        isActive ? "text-foreground" : "text-muted-foreground",
      )}
      onClick={(event) => {
        if (onClick) {
          onClick(event);
        } else if (field !== undefined && onToggle) {
          onToggle(field);
        }
      }}
      type="button"
    >
      <span>{label}</span>
      {isActive ? (
        direction === "asc" ? (
          <ArrowUpIcon className="size-3" />
        ) : (
          <ArrowDownIcon className="size-3" />
        )
      ) : (
        <SortVerticalIcon className="size-3 opacity-60" />
      )}
    </button>
  );
}

export function DocAdeBadge({
  summary,
}: {
  readonly summary: AdeSummary | null;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!summary) return null;
  return (
    <Badge size="sm" variant={ADE_STATUS_BADGE_VARIANT[summary.primaryStatus]}>
      <SparklesIcon className="size-3" />
      <span>
        {summary.waitingCount > 0
          ? t("library.adeWaitingCount", { count: summary.waitingCount })
          : t("library.adeCount", { count: summary.total })}
      </span>
    </Badge>
  );
}

export function LibraryViewSwitcher({
  viewMode,
  compact = false,
  onViewModeChange,
}: {
  readonly viewMode: LibraryViewMode;
  readonly compact?: boolean | undefined;
  readonly onViewModeChange: (next: LibraryViewMode) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SegmentedControl aria-label={t("library.viewModeLabel")} size="sm">
      <SegmentedControlItem
        aria-label={t("library.viewList")}
        data-pressed={viewMode === "list" ? "" : undefined}
        onClick={() => onViewModeChange("list")}
        title={t("library.viewList")}
      >
        <ListIcon className="size-3.5" />
        {!compact && <span>{t("library.viewList")}</span>}
      </SegmentedControlItem>
      <SegmentedControlItem
        aria-label={t("library.viewGrid")}
        data-pressed={viewMode === "grid" ? "" : undefined}
        onClick={() => onViewModeChange("grid")}
        title={t("library.viewGrid")}
      >
        <Grid2x2Icon className="size-3.5" />
        {!compact && <span>{t("library.viewGrid")}</span>}
      </SegmentedControlItem>
      <SegmentedControlItem
        aria-label={t("library.viewTable")}
        data-pressed={viewMode === "table" ? "" : undefined}
        onClick={() => onViewModeChange("table")}
        title={t("library.viewTable")}
      >
        <TableIcon className="size-3.5" />
        {!compact && <span>{t("library.viewTable")}</span>}
      </SegmentedControlItem>
      <SegmentedControlItem
        aria-label={t("library.viewBoard")}
        data-pressed={viewMode === "board" ? "" : undefined}
        onClick={() => onViewModeChange("board")}
        title={t("library.viewBoard")}
      >
        <KanbanSquareIcon className="size-3.5" />
        {!compact && <span>{t("library.viewBoard")}</span>}
      </SegmentedControlItem>
    </SegmentedControl>
  );
}

export function LibrarySortControls({
  sortBy,
  sortDir,
  compact = false,
  iconOnly = false,
  onSortByChange,
  onToggleSortDir,
}: {
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
  readonly compact?: boolean | undefined;
  readonly iconOnly?: boolean | undefined;
  readonly onSortByChange: (field: DocumentSortField) => void;
  readonly onToggleSortDir: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sortLabels: Readonly<Record<DocumentSortField, string>> = {
    updatedAt: t("library.sortUpdatedAt"),
    createdAt: t("library.sortCreatedAt"),
    title: t("library.sortTitle"),
    kind: t("library.sortKind"),
    space: t("library.sortSpace"),
  };

  if (iconOnly) {
    return (
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={t("library.sortLabel")}
              size="icon-xs"
              title={`${t("library.sortLabel")}: ${sortLabels[sortBy]}`}
              variant="ghost"
            />
          }
        >
          <SortVerticalIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {(["updatedAt", "createdAt", "title", "kind", "space"] as const).map((field) => (
            <MenuItem key={field} onClick={() => onSortByChange(field)}>
              <CheckIcon
                className={cn(
                  "size-3.5 transition-opacity",
                  sortBy === field ? "opacity-100" : "opacity-0",
                )}
              />
              <span>{sortLabels[field]}</span>
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onClick={onToggleSortDir}>
            {sortDir === "asc" ? <ArrowUpIcon /> : <ArrowDownIcon />}
            <span>{sortDir === "asc" ? t("library.sortDirAsc") : t("library.sortDirDesc")}</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <Select
        onValueChange={(value) => {
          if (value) onSortByChange(value);
        }}
        value={sortBy}
      >
        <SelectTrigger
          aria-label={t("library.sortLabel")}
          className={compact ? "min-w-24 text-xs" : "min-w-28 text-xs"}
          size="sm"
        >
          <SelectValue>{sortLabels[sortBy]}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {(["updatedAt", "createdAt", "title", "kind", "space"] as const).map((field) => (
            <SelectItem key={field} value={field}>
              {sortLabels[field]}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <Button
        aria-label={t("library.sortDirectionAria")}
        onClick={onToggleSortDir}
        size="icon-sm"
        title={sortDir === "asc" ? t("library.sortDirAsc") : t("library.sortDirDesc")}
        variant="outline"
      >
        {sortDir === "asc" ? <ArrowUpIcon /> : <ArrowDownIcon />}
      </Button>
    </div>
  );
}

export function LibraryPaginationFooter({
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
    <div
      className={cn(
        "mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-2 pt-3 text-xs text-muted-foreground",
        className,
      )}
    >
      <span className="tabular-nums">
        {hasNextPage
          ? t("library.loadedCounter", { loaded: totalLoaded })
          : t("library.allDocsLoaded", { count: totalLoaded })}
      </span>
      {hasNextPage && (
        <Button
          loading={isFetchingNextPage}
          onClick={onLoadMore}
          size="xs"
          variant="outline"
        >
          {isFetchingNextPage ? t("library.loadingMore") : t("library.loadMore")}
        </Button>
      )}
    </div>
  );
}

export function LibraryEmptyState({
  onCreateArticle,
}: {
  readonly onCreateArticle: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Empty className="py-12">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <LibraryIcon />
        </EmptyMedia>
        <EmptyTitle>{t("library.emptyTitle")}</EmptyTitle>
        <EmptyDescription>{t("library.emptyDesc")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button
          className="active:scale-[0.985] transition-[transform,colors]"
          onClick={onCreateArticle}
          size="sm"
          variant="outline"
        >
          <FileAddIcon />
          {t("library.createArticle")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

export function LibraryEmptyDailiesToggle({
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
      {tagFilter && (
        <TagPill active onClick={onClearTag} size="sm" tag={tagFilter} />
      )}
      <LibraryEmptyDailiesToggle
        hiddenCount={hiddenEmptyDailyCount}
        onToggle={onToggleEmptyDailies}
        show={includeEmptyPill}
        showEmptyDailies={showEmptyDailies}
      />
    </div>
  );
}
