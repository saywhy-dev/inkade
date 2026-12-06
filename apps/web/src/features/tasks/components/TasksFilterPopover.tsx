import {
  TASK_PRIORITIES,
  type Space,
  type SpaceId,
  type TaskPriority,
  type TaskSourceEngine,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  FilterSelect,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  TagPill,
} from "@inkade/ui";
import { FilterIcon } from "@solar-icons/react/linear/filter";
import type React from "react";
import { useMemo } from "react";
import { getTaskPriorityLabelKey } from "../../shared/task-presenters.ts";

export interface TasksFilterPopoverProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly activeFilterCount: number;
  readonly priorityFilter: TaskPriority | null;
  readonly onPriorityFilterChange: (next: TaskPriority | null) => void;
  readonly sourceEngineFilter: TaskSourceEngine | null;
  readonly onSourceEngineFilterChange?: ((next: TaskSourceEngine | null) => void) | undefined;
  readonly spaceFilter: SpaceId | null;
  readonly onSpaceFilterChange: (next: SpaceId | null) => void;
  readonly spaces: readonly Space[];
  readonly availableTags: ReadonlyArray<readonly [string, number]>;
  readonly tagFilter: string;
  readonly onTagFilterChange: (updater: string | ((prev: string) => string)) => void;
}

export function TasksFilterPopover({
  open,
  onOpenChange,
  activeFilterCount,
  priorityFilter,
  onPriorityFilterChange,
  sourceEngineFilter,
  onSourceEngineFilterChange,
  spaceFilter,
  onSpaceFilterChange,
  spaces,
  availableTags,
  tagFilter,
  onTagFilterChange,
}: TasksFilterPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const priorityOptions = useMemo(
    () =>
      TASK_PRIORITIES.map((priority) => ({
        value: priority,
        label: t(getTaskPriorityLabelKey(priority, false)),
      })),
    [t],
  );
  const engineOptions = useMemo(
    () => [
      { value: "outline" as const, label: t("tasks.sourceOutline") },
      { value: "markdown" as const, label: t("tasks.sourceMarkdown") },
    ],
    [t],
  );
  const spaceOptions = useMemo(
    () =>
      spaces
        .filter((s) => s.archivedAt === null)
        .map((s) => ({ value: s.id, label: s.name })),
    [spaces],
  );

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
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
            <span className="text-xs font-semibold text-foreground">{t("tasks.filterButton")}</span>
            {activeFilterCount > 0 && (
              <button
                className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground"
                onClick={() => {
                  onPriorityFilterChange(null);
                  onSourceEngineFilterChange?.(null);
                  onSpaceFilterChange(null);
                  onTagFilterChange("");
                }}
                type="button"
              >
                {t("tasks.clearFilters")}
              </button>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">{t("tasks.priorityLabel")}</span>
            <FilterSelect<TaskPriority>
              allLabel={t("tasks.filterPriorityAll")}
              onValueChange={onPriorityFilterChange}
              options={priorityOptions}
              size="sm"
              value={priorityFilter}
            />
          </div>

          {onSourceEngineFilterChange && (
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">{t("tasks.filterSourceHeading")}</span>
              <FilterSelect<TaskSourceEngine>
                allLabel={t("tasks.sourceAll")}
                onValueChange={onSourceEngineFilterChange}
                options={engineOptions}
                size="sm"
                value={sourceEngineFilter}
              />
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">{t("tasks.filterSpaceHeading")}</span>
            <FilterSelect<SpaceId>
              allLabel={t("tasks.filterSpaceAll")}
              onValueChange={onSpaceFilterChange}
              options={spaceOptions}
              size="sm"
              value={spaceFilter}
            />
          </div>

          {availableTags.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">{t("tasks.filterTagsHeading")}</span>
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
  );
}
