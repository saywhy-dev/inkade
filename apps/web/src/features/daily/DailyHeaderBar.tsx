import {
  Badge,
  Button,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  ListTreeIcon,
} from "@inkade/ui";
import { MiniCalendarHeatmap } from "./MiniCalendarHeatmap.tsx";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { AltArrowLeftIcon } from "@solar-icons/react/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { CircleDashedIcon } from "@solar-icons/react/linear/circle-dashed";
import { Columns3Icon } from "@solar-icons/react/linear/columns-3";
import { DocumentTextIcon } from "@solar-icons/react/linear/document-text";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { PanelRightCloseIcon } from "@solar-icons/react/linear/panel-right-close";
import { PanelRightOpenIcon } from "@solar-icons/react/linear/panel-right-open";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { formatDailyCompactHeading, formatDailyHeading, shiftDailyDate } from "../shell/dates.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyHeaderBar({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
  const {
    t,
    locale,
    activeDate,
    todayStr,
    relBadge,
    isToday,
    reviewedAt,
    canvasWidth,
    readerMeasure,
    updatePreferences,
    viewMode,
    setViewMode,
    kanbanGroupBy,
    setKanbanGroupBy,
    streamMode,
    setStreamMode,
    focusRailOpen,
    setFocusRailOpen,
    datePickerOpen,
    setDatePickerOpen,
    dateDraft,
    setDateDraft,
    composerOpen,
    setComposerOpen,
    summaryQuery,
    dailyDoc,
    activeNodes,
    goDate,
    openDispatch,
    toggleReviewedMutation,
  } = state;

  return (
    <ViewHeaderBar
      actions={
        <div className="flex items-center gap-1">
          <div className="flex items-center gap-0.5">
            <Button
              aria-label={t("daily.prevDay")}
              className="sm:size-7"
              onClick={() => goDate(shiftDailyDate(activeDate, -1))}
              size="icon-xs"
              variant="ghost"
            >
              <AltArrowLeftIcon />
            </Button>
            <Button
              className="sm:h-7 sm:px-2.5"
              onClick={() => goDate(todayStr)}
              size="xs"
              variant={isToday ? "secondary" : "ghost"}
            >
              {t("daily.todayButton")}
            </Button>
            <Button
              aria-label={t("daily.nextDay")}
              className="sm:size-7"
              onClick={() => goDate(shiftDailyDate(activeDate, 1))}
              size="icon-xs"
              variant="ghost"
            >
              <AltArrowRightIcon />
            </Button>
          </div>

          {dailyDoc && (
            <Button
              aria-pressed={Boolean(reviewedAt)}
              className="hidden sm:inline-flex sm:h-7 sm:px-2.5 xl:min-w-[5.25rem] xl:justify-center"
              data-testid="daily-reviewed-toggle"
              disabled={toggleReviewedMutation.isPending}
              onClick={() => toggleReviewedMutation.mutate(!reviewedAt)}
              size="xs"
              title={
                reviewedAt
                  ? t("daily.reviewedAtTooltip", { time: reviewedAt.slice(0, 16).replace("T", " ") })
                  : t("daily.markReviewedLabel")
              }
              variant={reviewedAt ? "secondary" : "ghost"}
            >
              {reviewedAt ? (
                <CheckCircleIcon className="size-3.5 text-success-foreground" />
              ) : (
                <CircleDashedIcon className="size-3.5 text-muted-foreground" />
              )}
              <span className="hidden xl:inline">
                {reviewedAt ? t("daily.headerReviewedButton") : t("daily.headerMarkReviewedButton")}
              </span>
            </Button>
          )}

          {dailyDoc && (
            <Button
              aria-label={composerOpen ? t("daily.composeAdeHideAction") : t("daily.composeAdeAction")}
              aria-pressed={composerOpen}
              className="hidden sm:inline-flex sm:h-7 sm:px-2.5"
              data-testid="daily-open-composer-btn"
              onClick={() => setComposerOpen((prev) => !prev)}
              size="xs"
              title={composerOpen ? t("daily.composeAdeHideAction") : t("daily.composeAdeAction")}
              variant={composerOpen ? "secondary" : "ghost"}
            >
              <SparklesIcon className="size-3.5" />
              <span className="hidden 2xl:inline">
                {composerOpen ? t("daily.composeAdeHideAction") : t("daily.composeAdeAction")}
              </span>
            </Button>
          )}

          <SegmentedControl size="sm">
            <SegmentedControlItem
              aria-label={t("daily.viewModeOutline")}
              data-pressed={viewMode === "outline" ? "" : undefined}
              onClick={() => setViewMode("outline")}
              title={t("daily.viewModeOutline")}
            >
              <ListTreeIcon />
              <span className="hidden xl:inline">
                {t("daily.viewModeOutline")}
              </span>
            </SegmentedControlItem>
            <SegmentedControlItem
              aria-label={t("daily.viewModeKanban")}
              data-pressed={viewMode === "kanban" ? "" : undefined}
              onClick={() => setViewMode("kanban")}
              title={t("daily.viewModeKanban")}
            >
              <Columns3Icon />
              <span className="hidden xl:inline">
                {t("daily.viewModeKanban")}
              </span>
            </SegmentedControlItem>
            <SegmentedControlItem
              aria-label={t("daily.viewModeTasks")}
              data-pressed={viewMode === "tasks" ? "" : undefined}
              onClick={() => setViewMode("tasks")}
              title={t("daily.viewModeTasks")}
            >
              <CheckSquareIcon />
              <span className="hidden xl:inline">
                {t("daily.viewModeTasks")}
              </span>
            </SegmentedControlItem>
          </SegmentedControl>

          <Button
            aria-label={t("daily.focusRailToggleAria")}
            aria-pressed={focusRailOpen}
            className="hidden sm:inline-flex sm:size-7"
            onClick={() => setFocusRailOpen((prev) => !prev)}
            size="icon-xs"
            title={t("daily.focusRailToggleAria")}
            variant={focusRailOpen ? "secondary" : "ghost"}
          >
            {focusRailOpen ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
          </Button>

          <div className="hidden sm:inline-flex">
            <ViewDisplayPopover
              canvasWidth={viewMode === "kanban" ? canvasWidth : undefined}
              compact
              groupByOptions={
                viewMode === "kanban"
                  ? [
                      { value: "status", label: t("outline.kanbanGroupByStatus") },
                      { value: "priority", label: t("tasks.boardGroupPriority") },
                      { value: "branch", label: t("outline.kanbanGroupByBranch") },
                    ]
                  : undefined
              }
              groupByValue={viewMode === "kanban" ? kanbanGroupBy : undefined}
              layoutOptions={[
                { value: "outline", label: t("daily.viewModeOutline") },
                { value: "kanban", label: t("daily.viewModeKanban") },
                { value: "tasks", label: t("daily.viewModeTasks") },
              ]}
              layoutValue={viewMode}
              onCanvasWidthChange={
                viewMode === "kanban"
                  ? (next) => updatePreferences({ layout: { workspaceCanvasWidth: next } })
                  : undefined
              }
              onGroupByChange={
                viewMode === "kanban"
                  ? (next) => setKanbanGroupBy(next as "status" | "priority" | "branch")
                  : undefined
              }
              onLayoutChange={(next) => setViewMode(next as "outline" | "kanban" | "tasks")}
              onReaderMeasureChange={
                viewMode !== "kanban"
                  ? (next) => updatePreferences({ reader: { measure: next } })
                  : undefined
              }
              readerMeasure={viewMode !== "kanban" ? readerMeasure : undefined}
              toggles={[
                {
                  key: "streamMode",
                  label: t("daily.streamModeContinuous"),
                  checked: streamMode,
                  onCheckedChange: (checked) => setStreamMode(checked),
                },
              ]}
            />
          </div>

          <Menu>
            <MenuTrigger
              render={
                <Button
                  aria-label={t("daily.moreActionsAria")}
                  className="sm:size-7"
                  size="icon-xs"
                  variant="ghost"
                />
              }
            >
              <MenuDotsIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {dailyDoc && (
                <MenuItem
                  className="sm:hidden"
                  onClick={() => toggleReviewedMutation.mutate(!reviewedAt)}
                >
                  {reviewedAt ? (
                    <CheckCircleIcon className="text-success-foreground" />
                  ) : (
                    <CircleDashedIcon />
                  )}
                  <span>
                    {reviewedAt ? t("daily.headerReviewedButton") : t("daily.headerMarkReviewedButton")}
                  </span>
                </MenuItem>
              )}
              <MenuItem onClick={() => setStreamMode((prev) => !prev)}>
                <DocumentTextIcon />
                <span>
                  {streamMode ? t("daily.streamModeContinuous") : t("daily.streamModeSingle")}
                </span>
              </MenuItem>
              {dailyDoc && (
                <MenuItem onClick={() => setComposerOpen((prev) => !prev)}>
                  <SparklesIcon />
                  <span>
                    {composerOpen ? t("daily.composeAdeHideAction") : t("daily.composeAdeAction")}
                  </span>
                </MenuItem>
              )}
              {dailyDoc && (
                <MenuItem
                  onClick={() =>
                    openDispatch({
                      documentId: dailyDoc.id,
                      documentTitle: dailyDoc.title,
                      excerpt: activeNodes
                        .slice(0, 6)
                        .map((n) => `- ${n.contentText}`)
                        .join("\n"),
                    })
                  }
                >
                  <PlaneIcon />
                  <span>{t("daily.dispatchAde")}</span>
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem onClick={() => setDatePickerOpen(true)}>
                <CalendarIcon />
                <span>{t("daily.jumpToDate")}</span>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      }
      testId="daily-header"
      title={
        <div className="flex min-w-0 items-center gap-2">
          <Popover onOpenChange={setDatePickerOpen} open={datePickerOpen}>
            <PopoverTrigger
              render={
                <button
                  aria-label={t("daily.openCalendarAria")}
                  className="group inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-left transition-colors duration-[var(--duration-micro)] hover:bg-muted/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
                  type="button"
                />
              }
            >
              <h1 className="min-w-0 truncate text-sm font-semibold tracking-tight text-foreground sm:text-base">
                <span className={focusRailOpen ? "2xl:hidden" : "sm:hidden"}>
                  {formatDailyCompactHeading(activeDate, locale)}
                </span>
                <span className={focusRailOpen ? "hidden 2xl:inline" : "hidden sm:inline"}>
                  {formatDailyHeading(activeDate, locale)}
                </span>
              </h1>
              <AltArrowDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
            </PopoverTrigger>
            <PopoverPopup align="start" className="w-[304px]" viewportClassName="gap-3 p-3.5">
              <div>
                <p className="mb-2 text-xs font-medium text-muted-foreground">
                  {t("daily.heatmapTitle")}
                </p>
                <MiniCalendarHeatmap
                  activeDate={activeDate}
                  dailyActivity={summaryQuery.data?.dailyActivity ?? []}
                  onSelectDate={(selectedDate) => {
                    setDatePickerOpen(false);
                    goDate(selectedDate);
                  }}
                  todayDate={todayStr}
                />
              </div>

              <div className="flex items-center gap-1.5 border-t border-border/60 pt-3">
                <Input
                  onChange={(e) => setDateDraft(e.target.value)}
                  size="sm"
                  type="date"
                  value={dateDraft}
                />
                <Button
                  className="shrink-0"
                  onClick={() => {
                    setDatePickerOpen(false);
                    if (dateDraft) goDate(dateDraft);
                  }}
                  size="sm"
                  variant="secondary"
                >
                  {t("daily.openDayOutline")}
                </Button>
              </div>
            </PopoverPopup>
          </Popover>

          {!isToday && relBadge && (
            <Badge
              className="hidden xl:inline-flex"
              size="sm"
              variant="secondary"
            >
              {relBadge}
            </Badge>
          )}
          {dailyDoc && (
            <span className="hidden text-xs text-muted-foreground tabular-nums 2xl:inline">
              {t("daily.nodeCountAndVersion", { count: activeNodes.length })}
            </span>
          )}
        </div>
      }
    />
  );
}
