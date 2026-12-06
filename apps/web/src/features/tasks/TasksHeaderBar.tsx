import type { WorkspaceCanvasWidth } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  INKADE_MEDIA_QUERIES,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { CalendarMarkIcon } from "@solar-icons/react/linear/calendar-mark";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { Columns3Icon } from "@solar-icons/react/linear/columns-3";
import { ListIcon } from "@solar-icons/react/linear/list";
import type React from "react";
import { useMediaQuery } from "usehooks-ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import type {
  TaskGroupFilter,
  TaskKpiGroup,
  TasksBoardGroupMode,
  TasksWorkspaceMode,
} from "./types.ts";

export interface TasksHeaderBarProps {
  readonly boardGroupBy: TasksBoardGroupMode;
  readonly canvasWidth: WorkspaceCanvasWidth;
  readonly groupFilter: TaskGroupFilter;
  readonly isReadOnly: boolean;
  readonly kpiGroups: readonly TaskKpiGroup[];
  readonly onBoardGroupByChange: (next: TasksBoardGroupMode) => void;
  readonly onCanvasWidthChange: (next: WorkspaceCanvasWidth) => void;
  readonly onGroupFilterChange: (next: TaskGroupFilter) => void;
  readonly onShowCompletedInAllChange: (next: boolean) => void;
  readonly onShowCardDetailsChange?: ((next: boolean) => void) | undefined;
  readonly onToggleQuickAdd: () => void;
  readonly onViewModeChange: (next: TasksWorkspaceMode) => void;
  readonly quickAddExpanded: boolean;
  readonly showCompletedInAll: boolean;
  readonly showCardDetails?: boolean | undefined;
  readonly viewMode: TasksWorkspaceMode;
}

function isTasksBoardGroupMode(value: string): value is TasksBoardGroupMode {
  return value === "schedule" || value === "priority";
}

export function TasksHeaderBar({
  boardGroupBy,
  canvasWidth,
  groupFilter,
  isReadOnly,
  kpiGroups,
  onBoardGroupByChange,
  onCanvasWidthChange,
  onGroupFilterChange,
  onShowCompletedInAllChange,
  onShowCardDetailsChange,
  onToggleQuickAdd,
  onViewModeChange,
  quickAddExpanded,
  showCompletedInAll,
  showCardDetails = false,
  viewMode,
}: TasksHeaderBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.md);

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
                    ? "text-warning-text"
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
      <ViewHeaderBar
        actions={
          <div className="flex items-center gap-1.5">
            {!isReadOnly && (
              <Button
                aria-expanded={quickAddExpanded}
                aria-label={`${quickAddExpanded ? t("common.close") : t("tasks.quickAddSubmit")} — ${t("tasks.quickAddToggleAria")}`}
                className="min-w-[4.25rem] justify-center"
                onClick={onToggleQuickAdd}
                size="sm"
                title={t("tasks.quickSyntaxHint")}
                variant={quickAddExpanded ? "secondary" : "outline"}
              >
                {quickAddExpanded ? <CloseIcon className="size-3.5" /> : <AddIcon className="size-3.5" />}
                <span>{quickAddExpanded ? t("common.close") : t("tasks.quickAddSubmit")}</span>
              </Button>
            )}

            <SegmentedControl aria-label={t("tasks.viewSwitcherAria")} size="sm">
              <SegmentedControlItem
                aria-label={t("tasks.viewList")}
                onClick={() => onViewModeChange("list")}
                pressed={viewMode === "list"}
                title={t("tasks.viewList")}
              >
                <ListIcon className="size-3.5" />
                <span className="hidden sm:inline">{t("tasks.viewList")}</span>
              </SegmentedControlItem>
              <SegmentedControlItem
                aria-label={t("tasks.viewBoard")}
                onClick={() => onViewModeChange("board")}
                pressed={viewMode === "board"}
                title={t("tasks.viewBoard")}
              >
                <Columns3Icon className="size-3.5" />
                <span className="hidden sm:inline">{t("tasks.viewBoard")}</span>
              </SegmentedControlItem>
              <SegmentedControlItem
                aria-label={t("tasks.viewAgenda")}
                onClick={() => onViewModeChange("agenda")}
                pressed={viewMode === "agenda"}
                title={t("tasks.viewAgenda")}
              >
                <CalendarMarkIcon className="size-3.5" />
                <span className="hidden sm:inline">{t("tasks.viewAgenda")}</span>
              </SegmentedControlItem>
            </SegmentedControl>

            <ViewDisplayPopover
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
              onGroupByChange={
                viewMode === "board"
                  ? (next) => {
                      if (isTasksBoardGroupMode(next)) onBoardGroupByChange(next);
                    }
                  : undefined
              }
              toggles={[
                {
                  key: "showCompletedInAll",
                  label: t("tasks.bucketCompleted"),
                  checked: showCompletedInAll,
                  onCheckedChange: onShowCompletedInAllChange,
                },
                ...(onShowCardDetailsChange
                  ? [
                      {
                        key: "showCardDetails",
                        label: t("tasks.showCardDetailsToggle"),
                        checked: showCardDetails,
                        onCheckedChange: onShowCardDetailsChange,
                      },
                    ]
                  : []),
              ]}
              widthControl={
                viewMode === "list"
                  ? {
                      kind: "canvas",
                      value: canvasWidth,
                      onChange: onCanvasWidthChange,
                    }
                  : { kind: "none" }
              }
            />
          </div>
        }
        testId="tasks-header"
        title={
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="shrink-0 whitespace-nowrap text-sm font-semibold tracking-tight text-foreground">
              {t("tasks.title")}
            </h1>
            {isDesktop && (
              <>
                <span aria-hidden="true" className="h-3.5 w-px bg-border" />
                <div className="flex min-w-0 items-center">{renderKpiTabs()}</div>
              </>
            )}
          </div>
        }
      />
      {!isDesktop && (
        <div className="flex w-full shrink-0 items-center border-b border-[var(--inkade-divider)] bg-background px-3">
          {renderKpiTabs()}
        </div>
      )}
    </>
  );
}
