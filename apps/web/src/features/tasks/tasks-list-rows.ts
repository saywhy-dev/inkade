import {
  SAVED_VIEW_TASK_STATUS_FILTERS,
  TASK_SCHEDULE_SLOTS,
  TASKS_GROUP_FILTERS,
  type TaskBucket,
  type TaskRecord,
  TASK_BUCKETS,
} from "@inkade/core";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import type {
  TaskGroupFilter,
  TaskSectionIconKey,
  TaskStatusFilter,
  TasksBucketedGroups,
  TasksFlatVirtualRow,
} from "./types.ts";

export interface BuildTasksVirtualRowsOptions {
  readonly filteredTasks: readonly TaskRecord[];
  readonly bucketedGroups: TasksBucketedGroups;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
  readonly showCompletedInAll: boolean;
  /** True for cross-date search/filter views: every row must show its own date. */
  readonly suppressDateDedupe?: boolean | undefined;
  readonly t: SharedI18nTranslateFn;
}

interface TaskRowGroupOptions {
  /**
   * Set only when the enclosing group heading itself uniquely determines the date
   * (Today / Tomorrow / Anytime). Never derive this by comparing adjacent rows.
   */
  readonly hideDateForWholeGroup?: boolean | undefined;
}

function appendTaskRows(
  rows: TasksFlatVirtualRow[],
  items: readonly TaskRecord[],
  group: TaskRowGroupOptions = {},
): void {
  for (const task of items) {
    rows.push({
      kind: "task",
      key: `task:${task.id}`,
      task,
      ...(group.hideDateForWholeGroup ? { hideRepeatedDate: true } : {}),
    });
  }
}

/** Appends the Linear-style inline `+ Add task` footer that closes a task group. */
function appendGroupAddRow(
  rows: TasksFlatVirtualRow[],
  bucket: TaskBucket,
  options?: { readonly keySuffix?: string | undefined; readonly scheduledSlot?: "evening" | undefined },
): void {
  const suffix = options?.keySuffix ?? bucket;
  rows.push({
    kind: "group-add",
    key: `group-add:${suffix}`,
    bucket,
    ...(options?.scheduledSlot ? { scheduledSlot: options.scheduledSlot } : {}),
  });
}

function buildTodaySlotRows(
  filteredTasks: readonly TaskRecord[],
  hideDateForWholeGroup: boolean,
  t: SharedI18nTranslateFn,
): readonly TasksFlatVirtualRow[] | null {
  const eveningTasks: TaskRecord[] = [];
  const regularTodayTasks: TaskRecord[] = [];
  for (const task of filteredTasks) {
    if (task.scheduledSlot === TASK_SCHEDULE_SLOTS.byKey.Evening) eveningTasks.push(task);
    else regularTodayTasks.push(task);
  }
  if (eveningTasks.length === 0) return null;

  const rows: TasksFlatVirtualRow[] = [];
  if (regularTodayTasks.length > 0) {
    rows.push({
      kind: "header",
      key: "header:today-anytime",
      bucket: TASK_BUCKETS.byKey.Today,
      icon: "sun",
      heading: t("tasks.todayAnytimeHeading"),
      count: regularTodayTasks.length,
    });
    appendTaskRows(rows, regularTodayTasks, {
      hideDateForWholeGroup:
        hideDateForWholeGroup && regularTodayTasks.every((task) => task.scheduledDate !== null),
    });
    appendGroupAddRow(rows, "today", { keySuffix: "today-anytime" });
  }
  rows.push({
    kind: "header",
    key: "header:today-evening",
    bucket: TASK_BUCKETS.byKey.Today,
    icon: "moon",
    heading: t("tasks.todayEveningHeading"),
    count: eveningTasks.length,
  });
  appendTaskRows(rows, eveningTasks, {
    hideDateForWholeGroup:
      hideDateForWholeGroup && eveningTasks.every((task) => task.scheduledDate !== null),
  });
  appendGroupAddRow(rows, "today", { keySuffix: "today-evening", scheduledSlot: "evening" });
  return rows;
}

function buildBucketedAllRows(
  bucketedGroups: TasksBucketedGroups,
  statusFilter: TaskStatusFilter,
  showCompletedInAll: boolean,
  suppressDateDedupe: boolean,
  t: SharedI18nTranslateFn,
): readonly TasksFlatVirtualRow[] {
  const rows: TasksFlatVirtualRow[] = [];
  const sections: ReadonlyArray<{
    readonly key: TaskBucket;
    readonly heading: string;
    readonly icon: TaskSectionIconKey;
    readonly items: readonly TaskRecord[];
    readonly toneClass?: string | undefined;
    readonly hideDateForWholeGroup?: boolean | undefined;
  }> = [
    { key: TASK_BUCKETS.byKey.Overdue, heading: t("tasks.bucketOverdue"), icon: "alert", items: bucketedGroups.overdue, toneClass: "text-warning-text" },
    {
      key: TASK_BUCKETS.byKey.Today,
      heading: t("tasks.bucketToday"),
      icon: "sun",
      items: bucketedGroups.today,
      hideDateForWholeGroup: bucketedGroups.today.every((task) => task.scheduledDate !== null),
    },
    {
      key: TASK_BUCKETS.byKey.Tomorrow,
      heading: t("tasks.bucketTomorrow"),
      icon: "calendar",
      items: bucketedGroups.tomorrow,
      hideDateForWholeGroup: bucketedGroups.tomorrow.every((task) => task.scheduledDate !== null),
    },
    { key: TASK_BUCKETS.byKey.Week, heading: t("tasks.bucketWeek"), icon: "clock", items: bucketedGroups.week },
    { key: TASK_BUCKETS.byKey.Upcoming, heading: t("tasks.bucketUpcoming"), icon: "calendar", items: bucketedGroups.upcoming },
    {
      key: TASK_BUCKETS.byKey.Anytime,
      heading: t("tasks.bucketAnytime"),
      icon: "inbox",
      items: bucketedGroups.anytime,
      hideDateForWholeGroup: bucketedGroups.anytime.every((task) => task.scheduledDate === null),
    },
  ];

  for (const sec of sections) {
    if (sec.items.length === 0) continue;
    rows.push({
      kind: "header",
      key: `header:${sec.key}`,
      bucket: sec.key,
      icon: sec.icon,
      heading: sec.heading,
      count: sec.items.length,
      toneClass: sec.toneClass,
    });
    appendTaskRows(rows, sec.items, {
      hideDateForWholeGroup: !suppressDateDedupe && sec.hideDateForWholeGroup,
    });
    appendGroupAddRow(rows, sec.key);
  }

  if (statusFilter === SAVED_VIEW_TASK_STATUS_FILTERS.byKey.All && bucketedGroups.completed.length > 0) {
    rows.push({
      kind: "completed-toggle",
      key: "completed-toggle",
      count: bucketedGroups.completed.length,
      expanded: showCompletedInAll,
    });
    if (showCompletedInAll) {
      appendTaskRows(rows, bucketedGroups.completed);
    }
  }
  return rows;
}

export function buildTasksVirtualRows({
  filteredTasks,
  bucketedGroups,
  groupFilter,
  statusFilter,
  showCompletedInAll,
  suppressDateDedupe = false,
  t,
}: BuildTasksVirtualRowsOptions): readonly TasksFlatVirtualRow[] {
  if (groupFilter === TASKS_GROUP_FILTERS.byKey.Today) {
    const todayRows = buildTodaySlotRows(filteredTasks, !suppressDateDedupe, t);
    if (todayRows) return todayRows;
  }
  if (groupFilter === TASKS_GROUP_FILTERS.byKey.All && statusFilter !== SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed) {
    return buildBucketedAllRows(
      bucketedGroups,
      statusFilter,
      showCompletedInAll,
      suppressDateDedupe,
      t,
    );
  }
  const rows: TasksFlatVirtualRow[] = [];
  appendTaskRows(rows, filteredTasks);
  return rows;
}
