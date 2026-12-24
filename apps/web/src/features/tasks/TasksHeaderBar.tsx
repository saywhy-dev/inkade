import { TASKS_GROUP_FILTERS, TASKS_VIEW_MODES, type SavedView, type SavedViewId, type WorkspaceCanvasWidth } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  FilterChip,
  INKADE_MEDIA_QUERIES,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { BookmarkPlusIcon, CalendarMarkIcon, Columns3Icon, ListIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMediaQuery } from "usehooks-ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewDisplayPopover, type ViewDisplayToggleItem } from "../shell/ViewDisplayPopover.tsx";
import { TasksSavedViewsControl } from "./components/TasksSavedViewsControl.tsx";
import type {
  ExtendedTasksBoardGroupMode,
  TaskGroupFilter,
  TaskKpiGroup,
  TasksWorkspaceMode,
} from "./types.ts";

export interface TasksHeaderBarProps {
  readonly boardGroupBy: ExtendedTasksBoardGroupMode;
  readonly canvasWidth: WorkspaceCanvasWidth;
  readonly embeddedInSpaceHub?: boolean | undefined;
  readonly groupFilter: TaskGroupFilter;
  readonly isReadOnly: boolean;
  readonly kpiGroups: readonly TaskKpiGroup[];
  readonly filterSlot?: React.ReactNode | undefined;
  readonly onBoardGroupByChange: (next: ExtendedTasksBoardGroupMode) => void;
  readonly onCanvasWidthChange: (next: WorkspaceCanvasWidth) => void;
  readonly onGroupFilterChange: (next: TaskGroupFilter) => void;
  readonly onShowCompletedInAllChange: (next: boolean) => void;
  readonly onShowCardDetailsChange?: ((next: boolean) => void) | undefined;
  readonly onOpenQuickAdd: () => void;
  readonly onViewModeChange: (next: TasksWorkspaceMode) => void;
  readonly taskSavedViews: readonly SavedView[];
  readonly activeSavedViewId: SavedViewId | null;
  readonly isSavedViewDirty?: boolean | undefined;
  readonly savedViewUpdatePending?: boolean | undefined;
  readonly savedViewDeletePending: boolean;
  readonly onApplySavedView: (view: SavedView) => void;
  readonly onUpdateSavedView?: ((view: SavedView) => Promise<unknown> | void) | undefined;
  readonly onResetSavedView?: ((view: SavedView) => void) | undefined;
  readonly onDeleteSavedView: (viewId: SavedViewId) => Promise<unknown> | void;
  readonly onCreateSavedView: () => void;
  readonly showCompletedInAll: boolean;
  readonly showCardDetails?: boolean | undefined;
  readonly viewMode: TasksWorkspaceMode;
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
          <FilterChip
            active={active}
            className="h-7 px-2 text-xs"
            count={grp.count}
            countClassName={cn("leading-tight", resolveKpiCountToneClass(active, grp))}
            key={grp.key}
            onClick={() => onGroupFilterChange(grp.key)}
            shape="rounded"
            size="sm"
            variant="neutral"
          >
            {grp.label}
          </FilterChip>
        );
      })}
    </div>
  );
}

function TasksHeaderActions({
  canvasWidth,
  filterSlot,
  groupFilter,
  isReadOnly,
  onCanvasWidthChange,
  onShowCompletedInAllChange,
  onShowCardDetailsChange,
  onOpenQuickAdd,
  onViewModeChange,
  showCompletedInAll,
  showCardDetails,
  viewMode,
  taskSavedViews,
  activeSavedViewId,
  isSavedViewDirty,
  savedViewUpdatePending,
  savedViewDeletePending,
  onApplySavedView,
  onUpdateSavedView,
  onResetSavedView,
  onDeleteSavedView,
  onCreateSavedView,
}: Omit<
  TasksHeaderBarProps,
  "boardGroupBy" | "embeddedInSpaceHub" | "kpiGroups" | "onBoardGroupByChange" | "onGroupFilterChange"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const displayToggles: ViewDisplayToggleItem[] = [
    ...(viewMode === TASKS_VIEW_MODES.byKey.List && groupFilter === TASKS_GROUP_FILTERS.byKey.All
      ? [
          {
            key: "showCompletedInAll",
            label: t("tasks.bucketCompleted"),
            checked: showCompletedInAll,
            onCheckedChange: onShowCompletedInAllChange,
          },
        ]
      : []),
    ...(viewMode === TASKS_VIEW_MODES.byKey.List && onShowCardDetailsChange
      ? [
          {
            key: "showCardDetails",
            label: t("tasks.showCardDetailsToggle"),
            checked: Boolean(showCardDetails),
            onCheckedChange: onShowCardDetailsChange,
          },
        ]
      : []),
  ];

  return (
    <div className="flex items-center gap-1.5 [--inkade-touch-expand-block-pad:6px] [--inkade-touch-expand-inline-pad:4px]">
      {filterSlot}
      <TasksSavedViewsControl
        activeSavedViewId={activeSavedViewId}
        deletePending={savedViewDeletePending}
        isDirty={isSavedViewDirty}
        onApply={onApplySavedView}
        onCreate={onCreateSavedView}
        onDelete={onDeleteSavedView}
        onReset={onResetSavedView}
        onUpdate={onUpdateSavedView}
        savedViews={taskSavedViews}
        size="sm"
        updatePending={savedViewUpdatePending}
      />

      {!isReadOnly && taskSavedViews.length === 0 ? (
        <Button
          aria-label={t("common.filterSaveAsView")}
          data-testid="tasks-save-first-view-trigger"
          data-touch-expand="true"
          onClick={onCreateSavedView}
          size="icon-sm"
          title={t("common.filterSaveAsView")}
          variant="ghost"
        >
          <BookmarkPlusIcon className="size-3.5" />
        </Button>
      ) : null}

      <SegmentedControl aria-label={t("tasks.viewSwitcherAria")} size="sm">
        <SegmentedControlItem aria-label={t("tasks.viewList")} onClick={() => onViewModeChange(TASKS_VIEW_MODES.byKey.List)} pressed={viewMode === TASKS_VIEW_MODES.byKey.List} title={t("tasks.viewList")}>
          <ListIcon className="size-3.5" />
          <span className="hidden sm:inline">{t("tasks.viewList")}</span>
        </SegmentedControlItem>
        <SegmentedControlItem aria-label={t("tasks.viewBoard")} onClick={() => onViewModeChange(TASKS_VIEW_MODES.byKey.Board)} pressed={viewMode === TASKS_VIEW_MODES.byKey.Board} title={t("tasks.viewBoard")}>
          <Columns3Icon className="size-3.5" />
          <span className="hidden sm:inline">{t("tasks.viewBoard")}</span>
        </SegmentedControlItem>
        <SegmentedControlItem aria-label={t("tasks.viewAgenda")} onClick={() => onViewModeChange(TASKS_VIEW_MODES.byKey.Agenda)} pressed={viewMode === TASKS_VIEW_MODES.byKey.Agenda} title={t("tasks.viewAgenda")}>
          <CalendarMarkIcon className="size-3.5" />
          <span className="hidden sm:inline">{t("tasks.viewAgenda")}</span>
        </SegmentedControlItem>
      </SegmentedControl>

      <ViewDisplayPopover
        compact
        toggles={displayToggles}
        widthControl={
          viewMode === TASKS_VIEW_MODES.byKey.List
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
          onClick={onOpenQuickAdd}
          size="icon-sm"
          title={t("tasks.quickAddToggleAria")}
          variant="ghost"
        >
          <PlusIcon className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

export function TasksHeaderBar({
  boardGroupBy: _boardGroupBy,
  embeddedInSpaceHub = false,
  groupFilter,
  kpiGroups,
  onBoardGroupByChange: _onBoardGroupByChange,
  onGroupFilterChange,
  showCardDetails = false,
  ...actionProps
}: TasksHeaderBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const showKpiGroupTabs = actionProps.viewMode !== TASKS_VIEW_MODES.byKey.Agenda;
  const kpiTabs = showKpiGroupTabs ? (
    <TasksHeaderKpiTabs groupFilter={groupFilter} kpiGroups={kpiGroups} onGroupFilterChange={onGroupFilterChange} />
  ) : null;

  let headerTitle: React.ReactNode = (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <h1 className="shrink-0 whitespace-nowrap text-sm font-semibold tracking-tight text-foreground">
        {t("tasks.title")}
      </h1>
      {isDesktop && kpiTabs && (
        <>
          <span aria-hidden="true" className="h-3.5 w-px bg-border" />
          <div className="flex min-w-0 flex-1 items-center">{kpiTabs}</div>
        </>
      )}
    </div>
  );
  if (embeddedInSpaceHub) {
    headerTitle =
      isDesktop && kpiTabs ? (
        <div className="flex min-w-0 flex-1 items-center">{kpiTabs}</div>
      ) : null;
  }

  return (
    <>
      <ViewHeaderBar
        actions={<TasksHeaderActions {...actionProps} groupFilter={groupFilter} showCardDetails={showCardDetails} />}
        testId="tasks-header"
        title={headerTitle}
      />
      {!isDesktop && kpiTabs && (
        <div className="flex w-full min-w-0 shrink-0 items-center border-b border-[var(--inkade-divider)] bg-background px-3">
          {kpiTabs}
        </div>
      )}
    </>
  );
}
