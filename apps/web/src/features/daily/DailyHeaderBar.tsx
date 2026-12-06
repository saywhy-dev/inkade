import {
  Button,
  ListTreeIcon,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { AltArrowLeftIcon } from "@solar-icons/react/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { Columns3Icon } from "@solar-icons/react/linear/columns-3";
import { DocumentTextIcon } from "@solar-icons/react/linear/document-text";
import { PanelRightOpenIcon } from "@solar-icons/react/linear/panel-right-open";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { shiftDailyDate } from "../shell/dates.ts";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { DailyDateNavPopover } from "./DailyDateNavPopover.tsx";
import { DailyHeaderMenu, type DailyToggleActionDescriptor } from "./DailyHeaderMenu.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyHeaderBar({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
  const {
    t,
    activeDate,
    todayStr,
    isToday,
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
    composerOpen,
    setComposerOpen,
    dailyDoc,
    goDate,
  } = state;

  const dailyToggleActions: readonly DailyToggleActionDescriptor[] = [
    {
      key: "focusRail",
      popoverLabel: t("daily.focusRailToggleAria"),
      menuLabel: t("daily.focusRailToggleAria"),
      checked: focusRailOpen,
      onCheckedChange: (checked) => setFocusRailOpen(checked),
      onToggle: () => setFocusRailOpen((prev) => !prev),
      icon: <PanelRightOpenIcon />,
    },
    {
      key: "streamMode",
      popoverLabel: t("daily.streamModeContinuous"),
      menuLabel: streamMode ? t("daily.streamModeContinuous") : t("daily.streamModeSingle"),
      checked: streamMode,
      onCheckedChange: (checked) => setStreamMode(checked),
      onToggle: () => setStreamMode((prev) => !prev),
      icon: <DocumentTextIcon />,
    },
  ];

  const viewModes = [
    { key: "outline", label: t("daily.viewModeOutline"), icon: <ListTreeIcon /> },
    { key: "kanban", label: t("daily.viewModeKanban"), icon: <Columns3Icon /> },
    { key: "tasks", label: t("daily.viewModeTasks"), icon: <CheckSquareIcon /> },
  ] as const;

  return (
    <ViewHeaderBar
      actions={
        <div className="flex items-center gap-0.5 @[27rem]/header:gap-1">
          <div className="flex items-center gap-0.5">
            <Button
              aria-label={t("daily.prevDay")}
              onClick={() => goDate(shiftDailyDate(activeDate, -1))}
              size="icon-sm"
              variant="ghost"
            >
              <AltArrowLeftIcon />
            </Button>
            <Button
              className="hidden @[27rem]/header:inline-flex"
              onClick={() => goDate(todayStr)}
              size="sm"
              variant={isToday ? "secondary" : "ghost"}
            >
              {t("daily.todayButton")}
            </Button>
            <Button
              aria-label={t("daily.nextDay")}
              onClick={() => goDate(shiftDailyDate(activeDate, 1))}
              size="icon-sm"
              variant="ghost"
            >
              <AltArrowRightIcon />
            </Button>
          </div>

          {dailyDoc && (
            <Button
              aria-label={
                composerOpen ? t("daily.composeAdeHideAction") : t("daily.composeAdeAction")
              }
              aria-pressed={composerOpen}
              className="hidden @[31rem]/header:inline-flex"
              data-testid="daily-open-composer-btn"
              onClick={() => setComposerOpen((prev) => !prev)}
              size="sm"
              title={composerOpen ? t("daily.composeAdeHideAction") : t("daily.composeAdeAction")}
              variant={composerOpen ? "secondary" : "ghost"}
            >
              <SparklesIcon className="size-3.5" />
              <span className="hidden @[62rem]/header:inline">
                {composerOpen ? t("daily.composeAdeHideAction") : t("daily.composeAdeAction")}
              </span>
            </Button>
          )}

          <SegmentedControl size="sm">
            {viewModes.map((mode) => (
              <SegmentedControlItem
                aria-label={mode.label}
                key={mode.key}
                onClick={() => setViewMode(mode.key)}
                pressed={viewMode === mode.key}
                title={mode.label}
              >
                {mode.icon}
                <span className="hidden @[52rem]/header:inline">{mode.label}</span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>

          <div className="hidden @[29rem]/header:inline-flex">
            <ViewDisplayPopover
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
              onGroupByChange={
                viewMode === "kanban"
                  ? (next) => setKanbanGroupBy(next as "status" | "priority" | "branch")
                  : undefined
              }
              toggles={dailyToggleActions.map((item) => ({
                key: item.key,
                label: item.popoverLabel,
                checked: item.checked,
                onCheckedChange: item.onCheckedChange,
              }))}
              widthControl={
                viewMode === "kanban"
                  ? { kind: "none" }
                  : {
                      kind: "reader-measure",
                      value: readerMeasure,
                      onChange: (next) => updatePreferences({ reader: { measure: next } }),
                    }
              }
            />
          </div>

          <Button
            aria-label={t("daily.focusRailToggleAria")}
            aria-pressed={focusRailOpen}
            className="hidden @[27rem]/header:inline-flex"
            onClick={() => setFocusRailOpen((prev) => !prev)}
            size="icon-sm"
            title={t("daily.focusRailToggleAria")}
            variant={focusRailOpen ? "secondary" : "ghost"}
          >
            <PanelRightOpenIcon />
          </Button>

          <DailyHeaderMenu dailyToggleActions={dailyToggleActions} state={state} />
        </div>
      }
      testId="daily-header"
      title={<DailyDateNavPopover state={state} />}
    />
  );
}
