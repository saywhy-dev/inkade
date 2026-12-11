import {
  classifyTaskBucket,
  formatLocalIsoDate,
  groupProjectionTasksByBucket,
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  shiftLocalCalendarDate,
  TASK_PRIORITIES,
  type TaskPriority,
  type TaskScheduleSlot,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import { getTaskPriorityLabelKey, TASK_PRIORITY_STYLES } from "../shared/task-presenters.ts";
import { shiftDailyDate } from "../shell/dates.ts";
import type { TasksBoardGroupMode } from "./types.ts";

export interface BoardColumnDef {
  readonly id: string;
  readonly title: string;
  readonly accentClass: string;
  readonly items: readonly WorkspaceTaskItem[];
  readonly droppable: boolean;
  readonly targetScheduledDate?: string | null | undefined;
  readonly targetPriority?: TaskPriority | undefined;
}

export function buildTasksBoardColumns({
  tasks,
  groupBy,
  todayDate,
  t,
}: {
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly groupBy: TasksBoardGroupMode;
  readonly todayDate: string;
  readonly t: SharedI18nTranslateFn;
}): readonly BoardColumnDef[] {
  if (groupBy === "priority") {
    const buckets: Record<TaskPriority, WorkspaceTaskItem[]> = {
      p1: [],
      p2: [],
      p3: [],
      p4: [],
      none: [],
    };
    for (const item of tasks) {
      const p: TaskPriority = item.node.priority ?? "none";
      buckets[p].push(item);
    }
    return TASK_PRIORITIES.map((priority) => ({
      id: `priority:${priority}`,
      title: t(getTaskPriorityLabelKey(priority, false)),
      accentClass: TASK_PRIORITY_STYLES[priority].dotClass,
      items: buckets[priority],
      droppable: true,
      targetPriority: priority,
    }));
  }

  const buckets = groupProjectionTasksByBucket(tasks, todayDate);
  const upcomingCombined = [...buckets.tomorrow, ...buckets.week, ...buckets.upcoming];
  const tomorrowDate = shiftDailyDate(todayDate, 1);
  const scheduleCols: BoardColumnDef[] = [];
  if (buckets.overdue.length > 0) {
    scheduleCols.push({
      id: "schedule:overdue",
      title: t("tasks.bucketOverdue"),
      accentClass: "bg-red-500",
      items: buckets.overdue,
      droppable: false,
    });
  }
  scheduleCols.push(
    {
      id: "schedule:today",
      title: t("tasks.bucketToday"),
      accentClass: "bg-warning",
      items: buckets.today,
      droppable: true,
      targetScheduledDate: todayDate,
    },
    {
      id: "schedule:upcoming",
      title: t("tasks.boardUpcomingCombined"),
      accentClass: "bg-sky-500",
      items: upcomingCombined,
      droppable: true,
      targetScheduledDate: tomorrowDate,
    },
    {
      id: "schedule:anytime",
      title: t("tasks.bucketAnytime"),
      accentClass: "bg-muted-foreground/60",
      items: buckets.anytime,
      droppable: true,
      targetScheduledDate: null,
    },
  );
  return scheduleCols;
}

const UPCOMING_COMBINED_BUCKETS = new Set(["tomorrow", "week", "upcoming"]);

/**
 * Computes the schedule/priority patch when dropping a task card onto a Board column.
 * Dropping a task already scheduled in `tomorrow`/`week`/`upcoming` back onto the combined
 * `Tomorrow & later` column preserves its existing future date instead of overwriting it.
 */
export function computeBoardDropSchedulePatch(
  item: WorkspaceTaskItem,
  column: BoardColumnDef,
  groupBy: TasksBoardGroupMode,
  todayDate: string,
): TaskSchedulePatch | null {
  if (groupBy === "priority" && column.targetPriority) {
    if ((item.node.priority ?? "none") === column.targetPriority) return null;
    return { priority: column.targetPriority };
  }
  if (groupBy === "schedule" && column.targetScheduledDate !== undefined) {
    const currentBucket = classifyTaskBucket(
      {
        checked: item.node.checked,
        scheduledDate: item.node.scheduledDate ?? null,
        dueDate: item.node.dueDate ?? null,
      },
      todayDate,
    );
    const colBucket = column.id.replace("schedule:", "");
    if (colBucket === "upcoming" && UPCOMING_COMBINED_BUCKETS.has(currentBucket)) return null;
    if (currentBucket === colBucket) return null;
    return column.targetScheduledDate === null
      ? { scheduledDate: null, scheduledSlot: null }
      : { scheduledDate: column.targetScheduledDate };
  }
  return null;
}

export function resolveScopedQuickAddOptions(options: {
  readonly rawText: string;
  readonly todayDate: string;
  readonly defaultScheduledDate?: string | null | undefined;
  readonly defaultScheduledSlot?: TaskScheduleSlot | undefined;
  readonly defaultPriority?: TaskPriority | undefined;
}): {
  readonly rawText: string;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | undefined;
  readonly priority?: TaskPriority | undefined;
} {
  const { rawText, todayDate, defaultScheduledDate, defaultScheduledSlot, defaultPriority } = options;
  const refDate = parseIsoToLocalCalendarDate(todayDate);
  const parsed = parseQuickTaskSyntax(rawText, refDate);
  let hasExplicitDate = parsed.scheduledDate !== undefined;

  if (
    parsed.scheduledDate === todayDate &&
    (parsed.scheduledSlot !== undefined ||
      parsed.scheduledStartMin !== undefined ||
      parsed.recurrenceRule !== undefined)
  ) {
    const shiftedRef = shiftLocalCalendarDate(refDate, 1);
    const shiftedParsed = parseQuickTaskSyntax(rawText, shiftedRef);
    const hasExplicitTodayKeyword =
      /(?:^|\s)@?(?:today|今天|今日)(?=\s|$)/i.test(rawText) || /(?:今天|今日)/.test(rawText);
    if (
      shiftedParsed.scheduledDate === formatLocalIsoDate(shiftedRef) &&
      !hasExplicitTodayKeyword
    ) {
      hasExplicitDate = false;
    }
  }

  return {
    rawText,
    ...(!hasExplicitDate && defaultScheduledDate !== undefined
      ? { scheduledDate: defaultScheduledDate }
      : {}),
    ...(parsed.scheduledSlot === undefined && defaultScheduledSlot !== undefined
      ? { scheduledSlot: defaultScheduledSlot }
      : {}),
    ...(parsed.priority === undefined && defaultPriority !== undefined
      ? { priority: defaultPriority }
      : {}),
  };
}

export function resolveQuickAddColumnOptions(
  column: BoardColumnDef,
  text: string,
  todayDate: string,
): {
  readonly rawText: string;
  readonly scheduledDate?: string | null | undefined;
  readonly priority?: TaskPriority | undefined;
} {
  const { scheduledSlot: _ignored, ...rest } = resolveScopedQuickAddOptions({
    rawText: text,
    todayDate,
    defaultScheduledDate: column.targetScheduledDate,
    defaultPriority: column.targetPriority,
  });
  return rest;
}
