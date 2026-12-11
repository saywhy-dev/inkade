import type { SavedView, SavedViewId, WorkspaceCanvasWidth } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  INKADE_MEDIA_QUERIES,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { BookmarkIcon, CalendarMarkIcon, Columns3Icon, ListIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMediaQuery } from "usehooks-ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import { TasksSavedViewsControl } from "./components/TasksSavedViewsControl.tsx";
import type {
  TaskGroupFilter,
  TaskKpiGroup,
  TasksBoardGroupMode,
  TasksWorkspaceMode,
} from "./types.ts";

export interface TasksHeaderBarProps {
  readonly boardGroupBy: TasksBoardGroupMode;
  readonly canvasWidth: WorkspaceCanvasWidth;
  readonly embeddedInSpaceHub?: boolean | undefined;
  readonly groupFilter: TaskGroupFilter;
  readonly isReadOnly: boolean;
  readonly kpiGroups: readonly TaskKpiGroup[];
  readonly filterSlot?: React.ReactNode | undefined;
  readonly onBoardGroupByChange: (next: TasksBoardGroupMode) => void;
  readonly onCanvasWidthChange: (next: WorkspaceCanvasWidth) => void;
  readonly onGroupFilterChange: (next: TaskGroupFilter) => void;
  readonly onShowCompletedInAllChange: (next: boolean) => void;
  readonly onShowCardDetailsChange?: ((next: boolean) => void) | undefined;
  /**
   * Inline quick-add row toggle. Retained because `TasksView` owns that row's state and the `n`
   * shortcut contract; the header `+` itself now opens the unified creation composer.
   * @deprecated use the unified Quick Capture composer (`openQuickCapture({ target: "task" })`).
   */
  readonly onToggleQuickAdd: () => void;
  readonly onViewModeChange: (next: TasksWorkspaceMode) => void;
  /** Mirrors whether the inline quick-add row is open; used only to tint the header `+`. */
  readonly quickAddExpanded: boolean;
  readonly taskSavedViews: readonly SavedView[];
  readonly activeSavedViewId: SavedViewId | null;
  readonly savedViewDeletePending: boolean;
  readonly onApplySavedView: (view: SavedView) => void;
  readonly onDeleteSavedView: (viewId: SavedViewId) => void;
  readonly onCreateSavedView: () => void;
  readonly showCompletedInAll: boolean;
  readonly showCardDetails?: boolean | undefined;
  readonly viewMode: TasksWorkspaceMode;
}

function isTasksBoardGroupMode(value: string): value is TasksBoardGroupMode {
  return value === "schedule" || value === "priority";
}

function resolveKpiCountToneClass(active: boolean, grp: TaskKpiGroup): string {
  if (active) return "text-foreground";
  if (grp.tone === "warning" && grp.count > 0) return "text-warning-text";
  if (grp.tone === "primary" && grp.count > 0) return "text-primary";
  return "text-muted-foreground";
}

function TasksHeaderKpiTabs({
  kpiGroups,
  groupFilter,
  onGroupFilterChange,
}: {
  readonly kpiGroups: readonly TaskKpiGroup[];
  readonly groupFilter: TaskGroupFilter;
  readonly onGroupFilterChange: (next: TaskGroupFilter) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      aria-label={t("tasks.groupAll")}
      className="inkade-scroll-fade-x flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto pr-5 [--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:2px] md:w-auto"
      role="group"
    >
      {kpiGroups.map((grp) => {
        const active = groupFilter === grp.key;
        return (
          <button
            aria-pressed={active}
            className={cn(
              "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs transition-colors duration-[var(--duration-micro)]",
              active
                ? "bg-secondary font-medium text-foreground"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
            data-touch-expand="true"
            key={grp.key}
            onClick={() => onGroupFilterChange(grp.key)}
            type="button"
          >
            <span>{grp.label}</span>
            <span aria-hidden="true" className={cn("font-mono text-[11px] leading-tight tabular-nums", resolveKpiCountToneClass(active, grp))}>
              {grp.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function TasksHeaderActions({
  boardGroupBy,
  canvasWidth,
  filterSlot,
  isReadOnly,
  onBoardGroupByChange,
  onCanvasWidthChange,
  onShowCompletedInAllChange,
  onShowCardDetailsChange,
  onViewModeChange,
  quickAddExpanded,
  showCompletedInAll,
  showCardDetails,
  viewMode,
  taskSavedViews,
  activeSavedViewId,
  savedViewDeletePending,
  onApplySavedView,
  onDeleteSavedView,
  onCreateSavedView,
}: Omit<TasksHeaderBarProps, "embeddedInSpaceHub" | "groupFilter" | "kpiGroups" | "onGroupFilterChange">): React.ReactElement {
  const { t } = useInkadeTranslation();
  // Single creation entry: the header `+` preselects Task in the unified composer instead of
  // toggling a second inline form. The compact `n` shortcut keeps the inline row for power users.
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  return (
    <div className="flex items-center gap-1.5 [--inkade-touch-expand-block-pad:6px] [--inkade-touch-expand-inline-pad:4px]">
      {filterSlot}
      <TasksSavedViewsControl
        activeSavedViewId={activeSavedViewId}
        deletePending={savedViewDeletePending}
        onApply={onApplySavedView}
        onCreate={onCreateSavedView}
        onDelete={onDeleteSavedView}
        savedViews={taskSavedViews}
      />

      <SegmentedControl aria-label={t("tasks.viewSwitcherAria")} size="sm">
        <SegmentedControlItem aria-label={t("tasks.viewList")} onClick={() => onViewModeChange("list")} pressed={viewMode === "list"} title={t("tasks.viewList")}>
          <ListIcon className="size-3.5" />
          <span className="hidden sm:inline">{t("tasks.viewList")}</span>
        </SegmentedControlItem>
        <SegmentedControlItem aria-label={t("tasks.viewBoard")} onClick={() => onViewModeChange("board")} pressed={viewMode === "board"} title={t("tasks.viewBoard")}>
          <Columns3Icon className="size-3.5" />
          <span className="hidden sm:inline">{t("tasks.viewBoard")}</span>
        </SegmentedControlItem>
        <SegmentedControlItem aria-label={t("tasks.viewAgenda")} onClick={() => onViewModeChange("agenda")} pressed={viewMode === "agenda"} title={t("tasks.viewAgenda")}>
          <CalendarMarkIcon className="size-3.5" />
          <span className="hidden sm:inline">{t("tasks.viewAgenda")}</span>
        </SegmentedControlItem>
      </SegmentedControl>

      <ViewDisplayPopover
        compact
        footerActions={
          isReadOnly
            ? undefined
            : [
                {
                  key: "save-task-view",
                  label: t("common.filterSaveAsView"),
                  icon: <BookmarkIcon className="size-3.5" />,
                  onClick: onCreateSavedView,
                },
              ]
        }
        groupByOptions={
          viewMode === "board"
            ? [
                { value: "schedule", label: t("tasks.boardGroupSchedule") },
                { value: "priority", label: t("tasks.boardGroupPriority") },
              ]
            : undefined
        }
        groupByValue={viewMode === "board" ? boardGroupBy : undefined}
        onGroupByChange={
          viewMode === "board"
            ? (next) => {
                if (isTasksBoardGroupMode(next)) onBoardGroupByChange(next);
              }
            : undefined
        }
        toggles={[
          { key: "showCompletedInAll", label: t("tasks.bucketCompleted"), checked: showCompletedInAll, onCheckedChange: onShowCompletedInAllChange },
          ...(onShowCardDetailsChange
            ? [{ key: "showCardDetails", label: t("tasks.showCardDetailsToggle"), checked: Boolean(showCardDetails), onCheckedChange: onShowCardDetailsChange }]
            : []),
        ]}
        widthControl={
          viewMode === "list"
            ? { kind: "canvas", value: canvasWidth, onChange: onCanvasWidthChange }
            : { kind: "none" }
        }
      />

      {!isReadOnly && (
        <Button
          aria-label={t("tasks.quickAddToggleAria")}
          className="hidden md:inline-flex"
          data-testid="tasks-header-new-task"
          data-touch-expand="true"
          onClick={() => openQuickCapture({ target: "task" })}
          size="icon-sm"
          title={t("tasks.quickAddToggleAria")}
          variant={quickAddExpanded ? "secondary" : "ghost"}
        >
          <PlusIcon className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

export function TasksHeaderBar({
  embeddedInSpaceHub = false,
  groupFilter,
  kpiGroups,
  onGroupFilterChange,
  showCardDetails = false,
  ...actionProps
}: TasksHeaderBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const kpiTabs = (
    <TasksHeaderKpiTabs groupFilter={groupFilter} kpiGroups={kpiGroups} onGroupFilterChange={onGroupFilterChange} />
  );

  let headerTitle: React.ReactNode = (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <h1 className="shrink-0 whitespace-nowrap text-sm font-semibold tracking-tight text-foreground">
        {t("tasks.title")}
      </h1>
      {isDesktop && (
        <>
          <span aria-hidden="true" className="h-3.5 w-px bg-border" />
          <div className="flex min-w-0 flex-1 items-center">{kpiTabs}</div>
        </>
      )}
    </div>
  );
  if (embeddedInSpaceHub) {
    headerTitle = isDesktop ? (
      <div className="flex min-w-0 flex-1 items-center">{kpiTabs}</div>
    ) : null;
  }

  return (
    <>
      <ViewHeaderBar
        actions={<TasksHeaderActions {...actionProps} showCardDetails={showCardDetails} />}
        testId="tasks-header"
        title={headerTitle}
      />
      {!isDesktop && (
        <div className="flex w-full min-w-0 shrink-0 items-center border-b border-[var(--inkade-divider)] bg-background px-3">
          {kpiTabs}
        </div>
      )}
    </>
  );
}
