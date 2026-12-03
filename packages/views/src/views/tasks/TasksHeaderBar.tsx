import type { WorkspaceCanvasWidth } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import {
  CalendarClockIcon,
  Columns3Icon,
  ListIcon,
  PlusIcon,
} from "lucide-react";
import type React from "react";
import { ViewDisplayPopover } from "../../components/ViewDisplayPopover.tsx";
import type { TasksBoardGroupMode } from "../TasksBoardView.tsx";
import type { TaskGroupFilter, TaskKpiGroup, TasksStats, TasksWorkspaceMode } from "./types.ts";

export interface TasksHeaderBarProps {
  readonly boardGroupBy: TasksBoardGroupMode;
  readonly canvasWidth: WorkspaceCanvasWidth;
  readonly groupFilter: TaskGroupFilter;
  readonly isPending: boolean;
  readonly isReadOnly: boolean;
  readonly isWideMode: boolean;
  readonly kpiGroups: readonly TaskKpiGroup[];
  readonly onBoardGroupByChange: (next: TasksBoardGroupMode) => void;
  readonly onCanvasWidthChange: (next: WorkspaceCanvasWidth) => void;
  readonly onGroupFilterChange: (next: TaskGroupFilter) => void;
  readonly onShowCompletedInAllChange: (next: boolean) => void;
  readonly onToggleQuickAdd: () => void;
  readonly onViewModeChange: (next: TasksWorkspaceMode) => void;
  readonly quickAddExpanded: boolean;
  readonly showCompletedInAll: boolean;
  readonly stats: TasksStats;
  readonly viewMode: TasksWorkspaceMode;
}

export function TasksHeaderBar({
  boardGroupBy,
  canvasWidth,
  groupFilter,
  isPending: _isPending,
  isReadOnly,
  isWideMode,
  kpiGroups,
  onBoardGroupByChange,
  onCanvasWidthChange,
  onGroupFilterChange,
  onShowCompletedInAllChange,
  onToggleQuickAdd,
  onViewModeChange,
  quickAddExpanded,
  showCompletedInAll,
  stats,
  viewMode,
}: TasksHeaderBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <header
      className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background px-4 py-2.5 lg:px-6"
      data-testid="tasks-header"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h1 className="shrink-0 text-base font-semibold tracking-tight text-foreground">
          {t("tasks.title")}
        </h1>
        <span aria-hidden="true" className="hidden h-3.5 w-px bg-border sm:inline-block" />
        <div
          aria-label={t("tasks.groupAll")}
          className="flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto pr-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent)] sm:flex-wrap sm:pr-0 sm:[mask-image:none]"
          role="group"
        >
          {kpiGroups.map((grp) => {
            const active = groupFilter === grp.key;
            return (
              <button
                aria-pressed={active}
                className={cn(
                  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors duration-[var(--duration-micro)]",
                  active
                    ? "bg-surface-active font-semibold text-foreground"
                    : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                )}
                key={grp.key}
                onClick={() => onGroupFilterChange(grp.key)}
                type="button"
              >
                <span>{grp.label}</span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "font-mono text-[11px] leading-tight tabular-nums",
                    active
                      ? "text-foreground"
                      : grp.tone === "warning" && grp.count > 0
                        ? "text-warning-foreground"
                        : grp.tone === "primary" && grp.count > 0
                          ? "text-primary"
                          : "text-muted-foreground",
                  )}
                >
                  {grp.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {isWideMode && !isReadOnly && (
          <Button
            aria-expanded={quickAddExpanded}
            aria-label={t("tasks.quickAddToggleAria")}
            onClick={onToggleQuickAdd}
            size="xs"
            title={t("tasks.quickSyntaxHint")}
            variant={quickAddExpanded ? "secondary" : "outline"}
          >
            <PlusIcon className="size-3.5" />
            <span>{t("tasks.quickAddSubmit")}</span>
          </Button>
        )}

        <span
          className="hidden text-xs font-medium text-muted-foreground tabular-nums sm:inline"
          title={t("agentControl.tasksCompletionTitle")}
        >
          {stats.completed}/{stats.total} · {stats.completionPercent}%
        </span>

        <SegmentedControl aria-label={t("tasks.viewSwitcherAria")} size="sm">
          <SegmentedControlItem
            data-checked={viewMode === "list" ? "" : undefined}
            onClick={() => onViewModeChange("list")}
          >
            <ListIcon className="size-3.5" />
            <span>{t("tasks.viewList")}</span>
          </SegmentedControlItem>
          <SegmentedControlItem
            data-checked={viewMode === "board" ? "" : undefined}
            onClick={() => onViewModeChange("board")}
          >
            <Columns3Icon className="size-3.5" />
            <span>{t("tasks.viewBoard")}</span>
          </SegmentedControlItem>
          <SegmentedControlItem
            data-checked={viewMode === "agenda" ? "" : undefined}
            onClick={() => onViewModeChange("agenda")}
          >
            <CalendarClockIcon className="size-3.5" />
            <span>{t("tasks.viewAgenda")}</span>
          </SegmentedControlItem>
        </SegmentedControl>

        <ViewDisplayPopover
          canvasWidth={canvasWidth}
          compact
          groupByOptions={
            viewMode === "board"
              ? [
                  { value: "schedule", label: t("tasks.boardGroupSchedule") },
                  { value: "priority", label: t("tasks.boardGroupPriority") },
                ]
              : undefined
          }
          groupByValue={viewMode === "board" ? boardGroupBy : undefined}
          layoutOptions={[
            { value: "list", label: t("tasks.viewList") },
            { value: "board", label: t("tasks.viewBoard") },
            { value: "agenda", label: t("tasks.viewAgenda") },
          ]}
          layoutValue={viewMode}
          onCanvasWidthChange={onCanvasWidthChange}
          onGroupByChange={
            viewMode === "board"
              ? (next) => onBoardGroupByChange(next as TasksBoardGroupMode)
              : undefined
          }
          onLayoutChange={(next) => onViewModeChange(next as TasksWorkspaceMode)}
          toggles={[
            {
              key: "showCompletedInAll",
              label: t("tasks.bucketCompleted"),
              checked: showCompletedInAll,
              onCheckedChange: onShowCompletedInAllChange,
            },
          ]}
        />
      </div>
    </header>
  );
}
