import {
  stripTagPrefix,
  type SavedView,
  type SavedViewId,
  type Space,
  type SpaceId,
  type TaskPriority,
  type TaskSourceEngine,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  INKADE_MEDIA_QUERIES,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  TagPill,
} from "@inkade/ui";
import { CloseIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMediaQuery } from "usehooks-ts";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import { getTaskPriorityLabelKey } from "../shared/task-presenters.ts";
import { TasksFilterPopover } from "./components/TasksFilterPopover.tsx";
import { TasksSavedViewsBar } from "./components/TasksSavedViewsBar.tsx";
import type { TaskGroupFilter, TaskStatusFilter } from "./types.ts";

export interface ActiveFilterChipDescriptor {
  readonly id: string;
  readonly label: string;
  readonly onClear: () => void;
}

export interface TasksFilterBarProps {
  readonly activeFilterCount: number;
  readonly activeSavedViewId?: SavedViewId | null | undefined;
  readonly availableTags: ReadonlyArray<readonly [string, number]>;
  readonly createSavedViewPending?: boolean | undefined;
  readonly filterPopoverOpen: boolean;
  readonly groupFilter?: TaskGroupFilter | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly onClearAllFilters?: (() => void) | undefined;
  readonly onCreateSavedView?: ((name: string) => Promise<void>) | undefined;
  readonly onDeleteSavedView?: ((id: SavedViewId) => void) | undefined;
  readonly onFilterPopoverOpenChange: (open: boolean) => void;
  readonly onGroupFilterChange?: ((next: TaskGroupFilter) => void) | undefined;
  readonly onPriorityFilterChange: (next: TaskPriority | null) => void;
  readonly onSearchQueryChange: (next: string) => void;
  readonly onSelectSavedView?: ((view: SavedView | null) => void) | undefined;
  readonly onSourceEngineFilterChange?: ((next: TaskSourceEngine | null) => void) | undefined;
  readonly onSpaceFilterChange: (next: SpaceId | null) => void;
  readonly onStatusFilterChange: (next: TaskStatusFilter) => void;
  readonly onTagFilterChange: (updater: string | ((prev: string) => string)) => void;
  readonly priorityFilter: TaskPriority | null;
  readonly savedViews?: readonly SavedView[] | undefined;
  readonly sourceEngineFilter?: TaskSourceEngine | null | undefined;
  readonly searchQuery: string;
  readonly spaceFilter: SpaceId | null;
  readonly spaces: readonly Space[];
  readonly statusFilter: TaskStatusFilter;
  readonly tagFilter: string;
}

function formatGroupChipLabel(group: TaskGroupFilter, t: SharedI18nTranslateFn): string {
  switch (group) {
    case "today":
      return t("tasks.groupToday");
    case "overdue":
      return t("tasks.groupOverdue");
    case "anytime":
      return t("tasks.groupAnytime");
    case "ade":
      return t("tasks.groupAde");
    default:
      return t("tasks.groupAll");
  }
}

function formatStatusChipLabel(status: TaskStatusFilter, t: SharedI18nTranslateFn): string {
  if (status === "open") return t("tasks.statusOpen");
  if (status === "completed") return t("tasks.statusCompleted");
  return t("tasks.statusAll");
}

function buildActiveFilterChips(
  params: Pick<
    TasksFilterBarProps,
    | "groupFilter"
    | "statusFilter"
    | "priorityFilter"
    | "sourceEngineFilter"
    | "spaceFilter"
    | "spaces"
    | "searchQuery"
    | "onGroupFilterChange"
    | "onStatusFilterChange"
    | "onPriorityFilterChange"
    | "onSourceEngineFilterChange"
    | "onSpaceFilterChange"
    | "onSearchQueryChange"
  >,
  t: SharedI18nTranslateFn,
): readonly ActiveFilterChipDescriptor[] {
  const {
    groupFilter = "all",
    statusFilter,
    priorityFilter,
    sourceEngineFilter = null,
    spaceFilter,
    spaces,
    searchQuery,
    onGroupFilterChange,
    onStatusFilterChange,
    onPriorityFilterChange,
    onSourceEngineFilterChange,
    onSpaceFilterChange,
    onSearchQueryChange,
  } = params;
  return [
    ...(groupFilter !== "all" && onGroupFilterChange
      ? [{ id: "group", label: t("tasks.filterChipGroup", { group: formatGroupChipLabel(groupFilter, t) }), onClear: () => onGroupFilterChange("all") }]
      : []),
    ...(statusFilter !== "all"
      ? [{ id: "status", label: t("tasks.filterChipStatus", { status: formatStatusChipLabel(statusFilter, t) }), onClear: () => onStatusFilterChange("all") }]
      : []),
    ...(priorityFilter !== null
      ? [{ id: "priority", label: t("tasks.filterChipPriority", { priority: t(getTaskPriorityLabelKey(priorityFilter, true)) }), onClear: () => onPriorityFilterChange(null) }]
      : []),
    ...(sourceEngineFilter !== null && onSourceEngineFilterChange
      ? [{ id: "engine", label: t("tasks.filterChipEngine", { engine: sourceEngineFilter === "markdown" ? t("tasks.sourceMarkdown") : t("tasks.sourceOutline") }), onClear: () => onSourceEngineFilterChange(null) }]
      : []),
    ...(spaceFilter !== null
      ? [{ id: "space", label: t("tasks.filterChipSpace", { name: spaces.find((s) => s.id === spaceFilter)?.name ?? spaceFilter }), onClear: () => onSpaceFilterChange(null) }]
      : []),
    ...(searchQuery.trim()
      ? [{ id: "query", label: t("tasks.filterChipQuery", { query: searchQuery.trim() }), onClear: () => onSearchQueryChange("") }]
      : []),
  ];
}

function TasksActiveFilterChips({
  filterChips,
  cleanTagFilter,
  onClearTag,
  onClearAllFilters,
}: {
  readonly filterChips: readonly ActiveFilterChipDescriptor[];
  readonly cleanTagFilter: string;
  readonly onClearTag: () => void;
  readonly onClearAllFilters?: (() => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (filterChips.length === 0 && !cleanTagFilter) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="tasks-active-filter-chips">
      {filterChips.map((chip) => (
        <button
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] text-foreground hover:bg-muted"
          data-touch-expand="true"
          key={chip.id}
          onClick={chip.onClear}
          type="button"
        >
          <span>{chip.label}</span>
          <CloseIcon className="size-3 text-muted-foreground" />
        </button>
      ))}
      {cleanTagFilter && (
        <span title={t("tasks.filterChipTag", { tag: cleanTagFilter })}>
          <TagPill active onClick={onClearTag} size="sm" tag={cleanTagFilter} />
        </span>
      )}
      {onClearAllFilters && (
        <Button onClick={onClearAllFilters} size="xs" type="button" variant="ghost">
          {t("tasks.clearFilters")}
        </Button>
      )}
    </div>
  );
}

export function TasksFilterBar(props: TasksFilterBarProps): React.ReactElement {
  const {
    activeFilterCount, activeSavedViewId = null, availableTags, createSavedViewPending = false,
    filterPopoverOpen, isReadOnly = false, onClearAllFilters, onCreateSavedView, onDeleteSavedView,
    onFilterPopoverOpenChange, onPriorityFilterChange, onSearchQueryChange, onSelectSavedView,
    onSourceEngineFilterChange, onSpaceFilterChange, onStatusFilterChange, onTagFilterChange,
    priorityFilter, savedViews = [], sourceEngineFilter = null, searchQuery, spaceFilter, spaces,
    statusFilter, tagFilter,
  } = props;
  const { t } = useInkadeTranslation();
  const isSmUp = useMediaQuery(INKADE_MEDIA_QUERIES.sm);

  const filterChips = buildActiveFilterChips(props, t);
  const cleanTagFilter = tagFilter ? stripTagPrefix(tagFilter) : "";

  return (
    <div className="flex shrink-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 basis-full flex-nowrap items-center gap-1.5 sm:basis-auto sm:flex-1">
          <Input
            className="min-w-0 flex-1 sm:w-auto sm:min-w-[200px] sm:max-w-xs"
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder={isSmUp ? t("tasks.searchPlaceholder") : t("tasks.searchPlaceholderCompact")}
            size="sm"
            startAddon={<SearchIcon />}
            value={searchQuery}
          />
          <TasksFilterPopover
            activeFilterCount={activeFilterCount} availableTags={availableTags}
            onOpenChange={onFilterPopoverOpenChange} onPriorityFilterChange={onPriorityFilterChange}
            onSourceEngineFilterChange={onSourceEngineFilterChange} onSpaceFilterChange={onSpaceFilterChange}
            onTagFilterChange={onTagFilterChange} open={filterPopoverOpen} priorityFilter={priorityFilter}
            sourceEngineFilter={sourceEngineFilter} spaceFilter={spaceFilter} spaces={spaces} tagFilter={tagFilter}
          />
          <TasksSavedViewsBar
            activeSavedViewId={activeSavedViewId} createSavedViewPending={createSavedViewPending}
            isReadOnly={isReadOnly} onCreateSavedView={onCreateSavedView} onDeleteSavedView={onDeleteSavedView}
            onSelectSavedView={onSelectSavedView} savedViews={savedViews}
          />
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:ml-auto">
          <SegmentedControl size="sm">
            {(["all", "open", "completed"] as const).map((status) => (
              <SegmentedControlItem
                className="text-xs sm:text-xs"
                key={status}
                onClick={() => onStatusFilterChange(status)}
                pressed={statusFilter === status}
              >
                {formatStatusChipLabel(status, t)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      </div>

      <TasksActiveFilterChips
        cleanTagFilter={cleanTagFilter}
        filterChips={filterChips}
        onClearAllFilters={onClearAllFilters}
        onClearTag={() => onTagFilterChange("")}
      />
    </div>
  );
}
