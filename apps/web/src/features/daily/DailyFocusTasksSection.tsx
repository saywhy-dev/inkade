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
  StatusDot,
} from "@inkade/ui";
import { ChevronDownIcon, ClockIcon, MoonIcon, RepeatIcon, SunIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { formatTaskDurationLabel } from "../shared/formatters.ts";
import { getTaskPriorityStyle, getTaskRecurrenceLabelKey } from "../shared/task-presenters.ts";
import { TaskSchedulePopover } from "../tasks/TaskSchedulePopover.tsx";
import {
  buildVisibleScheduleGroups,
  type DailyFocusRailTaskEntry,
  type DailyScheduleBucketKey,
  getDailyScheduleSlotLabelKey,
} from "./selectors.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";
import { TASK_PRIORITIES } from "@inkade/core";

function renderSlotIcon(slot: DailyScheduleBucketKey): React.ReactElement | null {
  switch (slot) {
    case "morning":
      return <SunIcon className="size-3 text-amber-500" />;
    case "afternoon":
      return <ClockIcon className="size-3 text-sky-500" />;
    case "evening":
      return <MoonIcon className="size-3 text-indigo-500" />;
    default:
      return null;
  }
}

function DailyFocusRailTaskRow({
  railEntry,
  state,
}: {
  readonly railEntry: DailyFocusRailTaskEntry;
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
  const {
    t,
    navigation,
    isReadOnly,
    activeDate,
    todayStr,
    openTaskDetail,
    schedulePopoverTaskId,
    setSchedulePopoverTaskId,
    toggleFocusTaskMutation,
    updateTaskScheduleMutation,
  } = state;
  const { task } = railEntry;
  const activeSlot: TaskScheduleSlot | null = task.scheduledSlot;
  const activeDuration = task.durationMin;
  const priority: TaskPriority = task.priority;
  const priorityStyle = getTaskPriorityStyle(priority);
  const hasExplicitSchedule = activeSlot !== null || activeDuration !== null;

  return (
    <div className="group relative flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent/70">
      <div className="flex h-5 shrink-0 items-center">
        <Checkbox
          aria-label={t("daily.completeTaskAria", { title: task.title || t("common.untitled") })}
          checked={false}
          disabled={isReadOnly}
          onCheckedChange={(checked) =>
            toggleFocusTaskMutation.mutate({ task, nextCompleted: Boolean(checked) })
          }
        />
      </div>
      <button
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 text-left text-xs leading-snug text-foreground/90 hover:text-primary"
        data-testid={`daily-focus-rail-task-${task.id}`}
        onClick={() =>
          openTaskDetail ? openTaskDetail(task.id) : navigation.openTasks({ taskId: task.id })
        }
        title={t("daily.openTaskDetailAria")}
        type="button"
      >
        {priority !== TASK_PRIORITIES.byKey.None && (
          <StatusDot className={cn("mt-1.5", priorityStyle.dotClass)} size="xs" />
        )}
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2">
            <InkadeInlineMarkdown interactive={false} text={task.title} />
          </span>
          {task.recurrenceRule && (
            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-0.5">
                <RepeatIcon className="size-2.5" />
                <span>{t(getTaskRecurrenceLabelKey(task.recurrenceRule))}</span>
              </span>
            </span>
          )}
        </span>
      </button>
      {!isReadOnly && (
        <TaskSchedulePopover
          align="end"
          onOpenChange={(open: boolean) => setSchedulePopoverTaskId(open ? task.id : null)}
          onUpdate={(patch) =>
            updateTaskScheduleMutation.mutate({ taskId: task.id, patch, baseVersion: task.version })
          }
          open={schedulePopoverTaskId === task.id}
          pending={
            updateTaskScheduleMutation.isPending &&
            updateTaskScheduleMutation.variables?.taskId === task.id
          }
          todayDate={todayStr}
          trigger={
            <button
              aria-label={t("daily.schedulePickAria")}
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-[11px] tabular-nums transition-opacity",
                hasExplicitSchedule
                  ? "bg-muted text-foreground"
                  : "pointer-events-none absolute top-1.5 right-1.5 z-10 bg-popover/95 text-muted-foreground opacity-0 shadow-xs backdrop-blur-xs group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
              )}
              title={t("daily.schedulePickAria")}
              type="button"
            >
              <ClockIcon className="size-2.5" />
              {activeDuration !== null && activeDuration > 0 && (
                <span>{formatTaskDurationLabel(activeDuration, t)}</span>
              )}
            </button>
          }
          value={{
            scheduledDate: task.scheduledDate ?? activeDate,
            scheduledStartMin: task.scheduledStartMin,
            scheduledSlot: activeSlot,
            durationMin: activeDuration,
            priority: task.priority,
            recurrenceRule: task.recurrenceRule,
            dueDate: task.dueDate,
          }}
        />
      )}
    </div>
  );
}

export function DailyFocusTasksSection({ state }: { readonly state: DailyWorkspaceState }): React.ReactElement {
  const { t, dailyQuery, focusRailTasks, scheduleBuckets, totalPlannedMinutes } = state;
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
            <ChevronDownIcon className="size-3.5 -rotate-90 text-muted-foreground transition-transform duration-[var(--duration-quick)] ease-[var(--ease-out-strong)] group-data-[panel-open]:rotate-0" />
            <span>{t("daily.focusOpenTasksLabel")}</span>
          </span>
          <div className="flex items-center gap-1.5">
            {totalPlannedMinutes > 0 && (
              <Badge className="tabular-nums" size="sm" variant="secondary">
                {t("daily.scheduleTotalMinutes", { minutes: totalPlannedMinutes })}
              </Badge>
            )}
            <span className="text-[11px] text-muted-foreground tabular-nums">{focusRailTasks.length}</span>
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
            <p className="text-xs text-muted-foreground">{t("daily.focusOpenTasksEmpty")}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {visibleScheduleGroups.map((group) => (
                <div className="flex flex-col gap-1" key={group.slot}>
                  {hasScheduledBlocks && (
                    <div className="flex items-center gap-1 px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {renderSlotIcon(group.slot)}
                      <span>{t(getDailyScheduleSlotLabelKey(group.slot))}</span>
                    </div>
                  )}
                  {group.entries.map((railEntry) => (
                    <DailyFocusRailTaskRow key={railEntry.task.id} railEntry={railEntry} state={state} />
                  ))}
                </div>
              ))}
            </div>
          )}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
