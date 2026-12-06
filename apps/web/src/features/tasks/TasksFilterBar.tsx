import {
  asSpaceId,
  type SavedView,
  type SavedViewId,
  type Space,
  type SpaceId,
  TASK_PRIORITIES,
  type TaskPriority,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  INKADE_MEDIA_QUERIES,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  TagPill,
} from "@inkade/ui";
import { getTaskPriorityLabelKey } from "../kanban/task-styles.ts";
import { BookmarkIcon } from "@solar-icons/react/linear/bookmark";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { FilterIcon } from "@solar-icons/react/linear/filter";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import type React from "react";
import { useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import type { TaskGroupFilter, TaskSourceEngineFilter, TaskStatusFilter } from "./types.ts";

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
  readonly onPriorityFilterChange: (next: string) => void;
  readonly onSearchQueryChange: (next: string) => void;
  readonly onSelectSavedView?: ((view: SavedView | null) => void) | undefined;
  readonly onSourceEngineFilterChange?: ((next: TaskSourceEngineFilter) => void) | undefined;
  readonly onSpaceFilterChange: (next: SpaceId | "__all__") => void;
  readonly onStatusFilterChange: (next: TaskStatusFilter) => void;
  readonly onTagFilterChange: (updater: string | ((prev: string) => string)) => void;
  readonly priorityFilter: string;
  readonly savedViews?: readonly SavedView[] | undefined;
  readonly sourceEngineFilter?: TaskSourceEngineFilter | undefined;
  readonly searchQuery: string;
  readonly spaceFilter: SpaceId | "__all__";
  readonly spaces: readonly Space[];
  readonly statusFilter: TaskStatusFilter;
  readonly tagFilter: string;
}

export function TasksFilterBar({
  activeFilterCount,
  activeSavedViewId = null,
  availableTags,
  createSavedViewPending = false,
  filterPopoverOpen,
  groupFilter = "all",
  isReadOnly = false,
  onClearAllFilters,
  onCreateSavedView,
  onDeleteSavedView,
  onFilterPopoverOpenChange,
  onGroupFilterChange,
  onPriorityFilterChange,
  onSearchQueryChange,
  onSelectSavedView,
  onSourceEngineFilterChange,
  onSpaceFilterChange,
  onStatusFilterChange,
  onTagFilterChange,
  priorityFilter,
  savedViews = [],
  sourceEngineFilter = "all",
  searchQuery,
  spaceFilter,
  spaces,
  statusFilter,
  tagFilter,
}: TasksFilterBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isSmUp = useMediaQuery(INKADE_MEDIA_QUERIES.sm);
  const [savePopoverOpen, setSavePopoverOpen] = useState(false);
  const [saveNameDraft, setSaveNameDraft] = useState("");

  const hasActiveChips =
    groupFilter !== "all" ||
    statusFilter !== "all" ||
    priorityFilter !== "__all__" ||
    sourceEngineFilter !== "all" ||
    spaceFilter !== "__all__" ||
    Boolean(tagFilter) ||
    Boolean(searchQuery.trim());

  return (
    <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 basis-full flex-nowrap items-center gap-1.5 sm:basis-auto sm:flex-1">
        <Input
          className="min-w-0 flex-1 sm:w-auto sm:min-w-[200px] sm:max-w-xs"
          onChange={(e) => onSearchQueryChange(e.target.value)}
          placeholder={
            isSmUp ? t("tasks.searchPlaceholder") : t("tasks.searchPlaceholderCompact")
          }
          size="sm"
          startAddon={<MagnifierIcon />}
          value={searchQuery}
        />

        <Popover onOpenChange={onFilterPopoverOpenChange} open={filterPopoverOpen}>
          <PopoverTrigger
            render={
              <Button
                className="shrink-0"
                data-testid="tasks-filter-trigger"
                size="sm"
                variant={activeFilterCount > 0 ? "secondary" : "outline"}
              />
            }
          >
            <FilterIcon className="size-3.5" />
            <span>{t("tasks.filterButton")}</span>
            {activeFilterCount > 0 && (
              <span className="rounded bg-primary/15 px-1 font-mono text-[10px] font-semibold text-primary tabular-nums">
                {activeFilterCount}
              </span>
            )}
          </PopoverTrigger>
          <PopoverPopup align="start" className="w-72" viewportClassName="p-3">
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-foreground">
                  {t("tasks.filterButton")}
                </span>
                {activeFilterCount > 0 && (
                  <button
                    className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      onPriorityFilterChange("__all__");
                      onSourceEngineFilterChange?.("all");
                      onSpaceFilterChange("__all__");
                      onTagFilterChange("");
                    }}
                    type="button"
                  >
                    {t("tasks.clearFilters")}
                  </button>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {t("tasks.priorityLabel")}
                </span>
                <Select
                  onValueChange={(val) => onPriorityFilterChange(val ?? "__all__")}
                  value={priorityFilter}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>
                      {priorityFilter === "__all__"
                        ? t("tasks.filterPriorityAll")
                        : t(getTaskPriorityLabelKey(priorityFilter as TaskPriority, false))}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="__all__">{t("tasks.filterPriorityAll")}</SelectItem>
                    {TASK_PRIORITIES.map((priority) => (
                      <SelectItem key={priority} value={priority}>
                        {t(getTaskPriorityLabelKey(priority, false))}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              {onSourceEngineFilterChange && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {t("tasks.filterSourceHeading")}
                  </span>
                  <Select<TaskSourceEngineFilter>
                    onValueChange={(val) =>
                      onSourceEngineFilterChange(val ?? "all")
                    }
                    value={sourceEngineFilter}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue>
                        {sourceEngineFilter === "all"
                          ? t("tasks.sourceAll")
                          : sourceEngineFilter === "markdown"
                            ? t("tasks.sourceMarkdown")
                            : t("tasks.sourceOutline")}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="all">{t("tasks.sourceAll")}</SelectItem>
                      <SelectItem value="outline">{t("tasks.sourceOutline")}</SelectItem>
                      <SelectItem value="markdown">{t("tasks.sourceMarkdown")}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {t("tasks.filterSpaceHeading")}
                </span>
                <Select<SpaceId | "__all__">
                  onValueChange={(val) =>
                    onSpaceFilterChange(!val || val === "__all__" ? "__all__" : asSpaceId(val))
                  }
                  value={spaceFilter}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>
                      {spaceFilter === "__all__"
                        ? t("tasks.filterSpaceAll")
                        : (spaces.find((s) => s.id === spaceFilter)?.name ??
                          t("tasks.filterSpaceAll"))}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="__all__">{t("tasks.filterSpaceAll")}</SelectItem>
                    {spaces
                      .filter((s) => s.archivedAt === null)
                      .map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                  </SelectPopup>
                </Select>
              </div>

              {availableTags.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {t("tasks.filterTagsHeading")}
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {availableTags.map(([tag]) => (
                      <TagPill
                        active={tagFilter === tag}
                        key={tag}
                        onClick={() => onTagFilterChange((prev) => (prev === tag ? "" : tag))}
                        size="sm"
                        tag={tag}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          </PopoverPopup>
        </Popover>

        {(onSelectSavedView || !isReadOnly) && (savedViews.length > 0 || onCreateSavedView) && (
          <div className="flex shrink-0 items-center gap-1" data-testid="tasks-saved-views-bar">
            {savedViews.length > 0 && onSelectSavedView && (
              <div className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none]">
                <Button
                  aria-pressed={activeSavedViewId === null}
                  onClick={() => onSelectSavedView(null)}
                  size="xs"
                  type="button"
                  variant={activeSavedViewId === null ? "secondary" : "ghost"}
                >
                  {t("tasks.savedViewsAll")}
                </Button>
                {savedViews.map((sv) => {
                  const selected = activeSavedViewId === sv.id;
                  return (
                    <div
                      className={cn(
                        "inline-flex items-center rounded-md border text-xs transition-colors",
                        selected
                          ? "border-primary/40 bg-primary/10 text-primary"
                          : "border-border/70 bg-card text-muted-foreground hover:text-foreground",
                      )}
                      key={sv.id}
                    >
                      <button
                        aria-pressed={selected}
                        className="inline-flex cursor-pointer items-center gap-1 px-2 py-1 text-xs font-medium"
                        onClick={() => onSelectSavedView(sv)}
                        type="button"
                      >
                        <BookmarkIcon className="size-3" />
                        <span className="max-w-28 truncate">{sv.name}</span>
                      </button>
                      {!isReadOnly && onDeleteSavedView && (
                        <button
                          aria-label={t("tasks.deleteSavedViewAria", { name: sv.name })}
                          className="inline-flex cursor-pointer items-center pr-1.5 text-current/70 hover:text-destructive-text"
                          onClick={() => onDeleteSavedView(sv.id)}
                          type="button"
                        >
                          <CloseIcon className="size-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {!isReadOnly && onCreateSavedView && (
              <Popover onOpenChange={setSavePopoverOpen} open={savePopoverOpen}>
                <PopoverTrigger
                  render={
                    <Button
                      aria-label={t("tasks.savedViewsLabel")}
                      data-testid="tasks-save-view-trigger"
                      size="xs"
                      type="button"
                      variant="outline"
                    />
                  }
                >
                  <BookmarkIcon className="size-3.5" />
                  <span className="hidden lg:inline">{t("tasks.saveViewBtn")}</span>
                </PopoverTrigger>
                <PopoverPopup align="start" className="w-64" viewportClassName="p-3">
                  <form
                    className="flex flex-col gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = saveNameDraft.trim();
                      if (!clean || createSavedViewPending) return;
                      void onCreateSavedView(clean)
                        .then(() => {
                          setSaveNameDraft("");
                          setSavePopoverOpen(false);
                        })
                        .catch(() => {});
                    }}
                  >
                    <Input
                      autoFocus
                      onChange={(e) => setSaveNameDraft(e.target.value)}
                      placeholder={t("tasks.saveViewNamePlaceholder")}
                      size="sm"
                      value={saveNameDraft}
                    />
                    <Button
                      disabled={!saveNameDraft.trim() || createSavedViewPending}
                      loading={createSavedViewPending}
                      size="xs"
                      type="submit"
                      variant="default"
                    >
                      {t("tasks.saveViewConfirm")}
                    </Button>
                  </form>
                </PopoverPopup>
              </Popover>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0 sm:ml-auto">
        <SegmentedControl size="sm">
          {(["all", "open", "completed"] as const).map((status) => (
            <SegmentedControlItem
              className="text-xs sm:text-xs"
              key={status}
              onClick={() => onStatusFilterChange(status)}
              pressed={statusFilter === status}
            >
              {status === "all"
                ? t("tasks.statusAll")
                : status === "open"
                  ? t("tasks.statusOpen")
                  : t("tasks.statusCompleted")}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
    </div>

    {hasActiveChips && (
      <div
        className="flex flex-wrap items-center gap-1.5"
        data-testid="tasks-active-filter-chips"
      >
        {groupFilter !== "all" && onGroupFilterChange && (
          <button
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] text-foreground hover:bg-muted"
            onClick={() => onGroupFilterChange("all")}
            type="button"
          >
            <span>{t("tasks.filterChipGroup", { group: groupFilter })}</span>
            <CloseIcon className="size-3 text-muted-foreground" />
          </button>
        )}
        {statusFilter !== "all" && (
          <button
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] text-foreground hover:bg-muted"
            onClick={() => onStatusFilterChange("all")}
            type="button"
          >
            <span>{t("tasks.filterChipStatus", { status: statusFilter })}</span>
            <CloseIcon className="size-3 text-muted-foreground" />
          </button>
        )}
        {priorityFilter !== "__all__" && (
          <button
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] text-foreground hover:bg-muted"
            onClick={() => onPriorityFilterChange("__all__")}
            type="button"
          >
            <span>
              {t("tasks.filterChipPriority", {
                priority: t(getTaskPriorityLabelKey(priorityFilter as TaskPriority, true)),
              })}
            </span>
            <CloseIcon className="size-3 text-muted-foreground" />
          </button>
        )}
        {sourceEngineFilter !== "all" && onSourceEngineFilterChange && (
          <button
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] text-foreground hover:bg-muted"
            onClick={() => onSourceEngineFilterChange("all")}
            type="button"
          >
            <span>
              {t("tasks.filterChipEngine", {
                engine:
                  sourceEngineFilter === "markdown"
                    ? t("tasks.sourceMarkdown")
                    : t("tasks.sourceOutline"),
              })}
            </span>
            <CloseIcon className="size-3 text-muted-foreground" />
          </button>
        )}
        {spaceFilter !== "__all__" && (
          <button
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] text-foreground hover:bg-muted"
            onClick={() => onSpaceFilterChange("__all__")}
            type="button"
          >
            <span>
              {t("tasks.filterChipSpace", {
                name: spaces.find((s) => s.id === spaceFilter)?.name ?? spaceFilter,
              })}
            </span>
            <CloseIcon className="size-3 text-muted-foreground" />
          </button>
        )}
        {tagFilter && (
          <TagPill
            active
            onClick={() => onTagFilterChange("")}
            size="sm"
            tag={t("tasks.filterChipTag", { tag: tagFilter }).replace(/^#/, "")}
          />
        )}
        {searchQuery.trim() && (
          <button
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] text-foreground hover:bg-muted"
            onClick={() => onSearchQueryChange("")}
            type="button"
          >
            <span>{t("tasks.filterChipQuery", { query: searchQuery.trim() })}</span>
            <CloseIcon className="size-3 text-muted-foreground" />
          </button>
        )}
        {onClearAllFilters && (
          <Button
            onClick={onClearAllFilters}
            size="xs"
            type="button"
            variant="ghost"
          >
            {t("tasks.clearFilters")}
          </Button>
        )}
      </div>
    )}
    </div>
  );
}
