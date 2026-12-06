import type { TaskPriority, TaskScheduleSlot } from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import {
  Badge,
  Checkbox,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Skeleton,
} from "@inkade/ui";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { MoonIcon } from "@solar-icons/react/linear/moon";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import { SunIcon } from "@solar-icons/react/linear/sun";
import type React from "react";
import { useMemo } from "react";
import { formatTaskDurationLabel } from "../shared/formatters.ts";
import {
  getTaskRecurrenceLabelKey,
  TASK_PRIORITY_STYLES,
} from "../shared/task-presenters.ts";
import { TaskSchedulePopover } from "../tasks/TaskSchedulePopover.tsx";
import { buildVisibleScheduleGroups, getDailyScheduleSlotLabelKey } from "./selectors.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function renderSlotIcon(slot: TaskScheduleSlot): React.ReactElement | null {
  switch (slot) {
    case "morning":
      return <SunIcon className="size-3 text-amber-500" />;
    case "afternoon":
      return <ClockCircleIcon className="size-3 text-sky-500" />;
    case "evening":
      return <MoonIcon className="size-3 text-indigo-500" />;
    default:
      return null;
  }
}

export function DailyFocusTasksSection({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
  const {
    t,
    navigation,
    isReadOnly,
    activeDate,
    todayStr,
    dailyQuery,
    setViewMode,
    setHighlightedNodeId,
    focusRailTasks,
    scheduleBuckets,
    totalPlannedMinutes,
    schedulePopoverTaskId,
    setSchedulePopoverTaskId,
    updateNodeMutation,
    updateTaskScheduleMutation,
  } = state;

  const hasScheduledBlocks =
    scheduleBuckets.morning.length > 0 ||
    scheduleBuckets.afternoon.length > 0 ||
    scheduleBuckets.evening.length > 0;

  const visibleScheduleGroups = useMemo(
    () => buildVisibleScheduleGroups(scheduleBuckets, hasScheduledBlocks, 10),
    [hasScheduledBlocks, scheduleBuckets],
  );

  return (
    <Collapsible className="flex flex-col gap-3 pb-3.5" defaultOpen>
      <div className="flex flex-col gap-2">
        <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between gap-2 text-xs font-medium text-foreground">
          <span className="inline-flex items-center gap-1">
            <AltArrowDownIcon className="size-3.5 -rotate-90 text-muted-foreground transition-transform duration-[var(--duration-micro)] group-data-[panel-open]:rotate-0" />
            <span>{t("daily.focusOpenTasksLabel")}</span>
          </span>
          <div className="flex items-center gap-1.5">
            {totalPlannedMinutes > 0 && (
              <Badge className="font-mono tabular-nums" size="sm" variant="secondary">
                {t("daily.scheduleTotalMinutes", { minutes: totalPlannedMinutes })}
              </Badge>
            )}
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {focusRailTasks.length}
            </span>
          </div>
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-2">
          {dailyQuery.isPending ? (
            <div className="flex flex-col gap-1.5">
              {["w-4/5", "w-2/3", "w-3/4"].map((wClass, idx) => (
                <div className="flex items-start gap-2 px-2 py-1.5" key={idx}>
                  <Skeleton className="mt-0.5 size-3.5 shrink-0 rounded-sm" />
                  <Skeleton className={`h-3.5 ${wClass}`} />
                </div>
              ))}
            </div>
          ) : focusRailTasks.length === 0 ? (
            <p className="text-xs text-muted-foreground/80">{t("daily.focusOpenTasksEmpty")}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {visibleScheduleGroups.map((group) => (
                <div className="flex flex-col gap-1" key={group.slot}>
                  {hasScheduledBlocks && (
                    <div className="flex items-center gap-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {renderSlotIcon(group.slot)}
                      <span>{t(getDailyScheduleSlotLabelKey(group.slot))}</span>
                    </div>
                  )}
                  {group.entries.map((railEntry) => {
                    const task = railEntry.node;
                    const activeSlot: TaskScheduleSlot | null = task.scheduledSlot ?? null;
                    const activeDuration = task.durationMin ?? null;
                    const priority: TaskPriority = task.priority ?? "none";
                    const priorityStyle = TASK_PRIORITY_STYLES[priority];
                    const hasExplicitSchedule = activeSlot !== null || activeDuration !== null;

                    return (
                      <div
                        className="group relative flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent/70"
                        key={task.id}
                      >
                        <div className="mt-0.5 shrink-0">
                          <Checkbox
                            aria-label={t("daily.completeTaskAria", {
                              title: task.contentText || t("common.untitled"),
                            })}
                            checked={false}
                            onCheckedChange={(checked) =>
                              updateNodeMutation.mutate({
                                nodeId: task.id,
                                patch: { checked: Boolean(checked) },
                              })
                            }
                          />
                        </div>
                        <button
                          className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 text-left text-xs leading-snug text-foreground/90 hover:text-primary"
                          onClick={() => {
                            if (railEntry.isExternal) {
                              navigation.openDocument(task.documentId);
                            } else {
                              setHighlightedNodeId(task.id);
                              setViewMode("outline");
                            }
                          }}
                          title={t("daily.jumpToNode")}
                          type="button"
                        >
                          {priority !== "none" && (
                            <span
                              aria-hidden="true"
                              className={cn(
                                "mt-1.5 size-1.5 shrink-0 rounded-full",
                                priorityStyle.dotClass,
                              )}
                            />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2">
                              <InkadeInlineMarkdown
                                interactive={false}
                                text={task.contentMarkdown || task.contentText}
                              />
                            </span>
                            {(railEntry.isExternal || task.recurrenceRule) && (
                              <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                                {task.recurrenceRule && (
                                  <span className="inline-flex items-center gap-0.5">
                                    <RepeatIcon className="size-2.5" />
                                    <span>{t(getTaskRecurrenceLabelKey(task.recurrenceRule))}</span>
                                  </span>
                                )}
                                {railEntry.isExternal && (
                                  <span className="truncate">
                                    {railEntry.documentTitle.trim() || t("common.untitled")}
                                  </span>
                                )}
                              </span>
                            )}
                          </span>
                        </button>
                        {!isReadOnly && (
                          <TaskSchedulePopover
                            align="end"
                            onOpenChange={(open: boolean) =>
                              setSchedulePopoverTaskId(open ? task.id : null)
                            }
                            onUpdate={(patch) =>
                              updateTaskScheduleMutation.mutate({
                                nodeId: task.id,
                                patch,
                              })
                            }
                            open={schedulePopoverTaskId === task.id}
                            pending={
                              updateTaskScheduleMutation.isPending &&
                              updateTaskScheduleMutation.variables?.nodeId === task.id
                            }
                            todayDate={todayStr}
                            trigger={
                              <button
                                aria-label={t("daily.schedulePickAria")}
                                className={cn(
                                  "inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[10px] transition-opacity",
                                  hasExplicitSchedule
                                    ? "bg-muted text-foreground"
                                    : "text-muted-foreground opacity-0 group-hover:opacity-100",
                                )}
                                title={t("daily.schedulePickAria")}
                                type="button"
                              >
                                <ClockCircleIcon className="size-2.5" />
                                {activeDuration !== null && activeDuration > 0 && (
                                  <span>{formatTaskDurationLabel(activeDuration, t)}</span>
                                )}
                              </button>
                            }
                            value={{
                              scheduledDate: task.scheduledDate ?? activeDate,
                              scheduledStartMin: task.scheduledStartMin ?? null,
                              scheduledSlot: activeSlot,
                              durationMin: activeDuration,
                              priority: task.priority ?? null,
                              recurrenceRule: task.recurrenceRule ?? null,
                              dueDate: task.dueDate ?? null,
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
