import {
  classifyTaskBucket,
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  shiftLocalCalendarDate,
  TASK_PRIORITIES,
  type TaskPriority,
  type WorkspaceTaskItem,
} from "@inkade/core";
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

  const overdue: WorkspaceTaskItem[] = [];
  const anytime: WorkspaceTaskItem[] = [];
  const today: WorkspaceTaskItem[] = [];
  const upcomingCombined: WorkspaceTaskItem[] = [];

  for (const item of tasks) {
    const bucket = classifyTaskBucket(
      {
        checked: item.node.checked,
        scheduledDate: item.node.scheduledDate ?? null,
        dueDate: item.node.dueDate ?? null,
      },
      todayDate,
    );
    if (bucket === "overdue") overdue.push(item);
    else if (bucket === "anytime") anytime.push(item);
    else if (bucket === "today") today.push(item);
    else if (bucket === "tomorrow" || bucket === "week" || bucket === "upcoming") {
      upcomingCombined.push(item);
    }
  }

  const tomorrowDate = shiftDailyDate(todayDate, 1);
  const scheduleCols: BoardColumnDef[] = [];
  if (overdue.length > 0) {
    scheduleCols.push({
      id: "schedule:overdue",
      title: t("tasks.bucketOverdue"),
      accentClass: "bg-red-500",
      items: overdue,
      droppable: false,
    });
  }
  scheduleCols.push(
    {
      id: "schedule:today",
      title: t("tasks.bucketToday"),
      accentClass: "bg-warning",
      items: today,
      droppable: true,
      targetScheduledDate: todayDate,
    },
    {
      id: "schedule:upcoming",
      title: t("tasks.bucketUpcoming"),
      accentClass: "bg-sky-500",
      items: upcomingCombined,
      droppable: true,
      targetScheduledDate: tomorrowDate,
    },
    {
      id: "schedule:anytime",
      title: t("tasks.bucketAnytime"),
      accentClass: "bg-muted-foreground/60",
      items: anytime,
      droppable: true,
      targetScheduledDate: null,
    },
  );
  return scheduleCols;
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
  const refDate = parseIsoToLocalCalendarDate(todayDate);
  const parsed = parseQuickTaskSyntax(text, refDate);
  let hasExplicitDate = parsed.scheduledDate !== undefined;

  if (
    parsed.scheduledDate === todayDate &&
    (parsed.scheduledSlot !== undefined ||
      parsed.scheduledStartMin !== undefined ||
      parsed.recurrenceRule !== undefined)
  ) {
    const shiftedRef = shiftLocalCalendarDate(refDate, 1);
    const shiftedParsed = parseQuickTaskSyntax(text, shiftedRef);
    const hasExplicitTodayKeyword =
      /(?:^|\s)@?(?:today|今天|今日)(?=\s|$)/i.test(text) || /(?:今天|今日)/.test(text);
    if (
      shiftedParsed.scheduledDate === formatLocalIsoDate(shiftedRef) &&
      !hasExplicitTodayKeyword
    ) {
      hasExplicitDate = false;
    }
  }

  return {
    rawText: text,
    ...(!hasExplicitDate && column.targetScheduledDate !== undefined
      ? { scheduledDate: column.targetScheduledDate }
      : {}),
    ...(parsed.priority === undefined && column.targetPriority !== undefined
      ? { priority: column.targetPriority }
      : {}),
  };
}
