import type { WorkspaceCanvasWidth } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { CalendarMarkIcon } from "@solar-icons/react/linear/calendar-mark";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { Columns3Icon } from "@solar-icons/react/linear/columns-3";
import { ListIcon } from "@solar-icons/react/linear/list";
import type React from "react";
import { PageHeaderSlot } from "../../components/PageHeaderSlot.tsx";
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
  isWideMode: _isWideMode,
  kpiGroups,
  onBoardGroupByChange,
  onCanvasWidthChange,
  onGroupFilterChange,
  onShowCompletedInAllChange,
  onToggleQuickAdd,
  onViewModeChange,
  quickAddExpanded,
  showCompletedInAll,
  stats: _stats,
  viewMode,
}: TasksHeaderBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const renderKpiTabs = (): React.ReactElement => (
    <div
      aria-label={t("tasks.groupAll")}
      className="flex w-full min-w-0 flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:w-auto"
      role="group"
    >
      {kpiGroups.map((grp) => {
        const active = groupFilter === grp.key;
        return (
          <button
            aria-pressed={active}
            className={cn(
              "-mb-px inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap border-b-2 px-2 text-xs transition-colors duration-[var(--duration-micro)] md:h-11 md:px-1.5",
              active
                ? "border-foreground font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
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
  );

  return (
    <>
      <PageHeaderSlot
        actions={
          <div className="flex items-center gap-1.5">
            {!isReadOnly && (
              <Button
                aria-expanded={quickAddExpanded}
                aria-label={t("tasks.quickAddToggleAria")}
                className="min-w-[4.25rem] justify-center"
                onClick={onToggleQuickAdd}
                size="sm"
                title={t("tasks.quickSyntaxHint")}
                variant={quickAddExpanded ? "secondary" : "outline"}
              >
                {quickAddExpanded ? (
                  <CloseIcon className="size-3.5" />
                ) : (
                  <AddIcon className="size-3.5" />
                )}
                <span>{quickAddExpanded ? t("common.close") : t("tasks.quickAddSubmit")}</span>
              </Button>
            )}

          <SegmentedControl aria-label={t("tasks.viewSwitcherAria")} size="sm">
            <SegmentedControlItem
              aria-label={t("tasks.viewList")}
              data-checked={viewMode === "list" ? "" : undefined}
              onClick={() => onViewModeChange("list")}
              title={t("tasks.viewList")}
            >
              <ListIcon className="size-3.5" />
              <span className="hidden sm:inline">{t("tasks.viewList")}</span>
            </SegmentedControlItem>
            <SegmentedControlItem
              aria-label={t("tasks.viewBoard")}
              data-checked={viewMode === "board" ? "" : undefined}
              onClick={() => onViewModeChange("board")}
              title={t("tasks.viewBoard")}
            >
              <Columns3Icon className="size-3.5" />
              <span className="hidden sm:inline">{t("tasks.viewBoard")}</span>
            </SegmentedControlItem>
            <SegmentedControlItem
              aria-label={t("tasks.viewAgenda")}
              data-checked={viewMode === "agenda" ? "" : undefined}
              onClick={() => onViewModeChange("agenda")}
              title={t("tasks.viewAgenda")}
            >
              <CalendarMarkIcon className="size-3.5" />
              <span className="hidden sm:inline">{t("tasks.viewAgenda")}</span>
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
      }
        testId="tasks-header"
        title={
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="shrink-0 whitespace-nowrap text-sm font-semibold tracking-tight text-foreground">
              {t("tasks.title")}
            </h1>
            <span aria-hidden="true" className="hidden h-3.5 w-px bg-border md:inline-block" />
            <div className="hidden min-w-0 items-center md:flex">
              {renderKpiTabs()}
            </div>
          </div>
        }
      />
      <div className="flex w-full shrink-0 items-center border-b border-border/60 bg-background px-3 md:hidden">
        {renderKpiTabs()}
      </div>
    </>
  );
}
