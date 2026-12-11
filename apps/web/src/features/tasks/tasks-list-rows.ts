import type { TaskBucket, WorkspaceTaskItem } from "@inkade/core";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import type {
  TaskGroupFilter,
  TaskSectionIconKey,
  TaskStatusFilter,
  TasksBucketedGroups,
  TasksFlatVirtualRow,
} from "./types.ts";

export interface BuildTasksVirtualRowsOptions {
  readonly filteredTasks: readonly WorkspaceTaskItem[];
  readonly bucketedGroups: TasksBucketedGroups;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
  readonly showCompletedInAll: boolean;
  readonly t: SharedI18nTranslateFn;
}

function appendTaskRows(rows: TasksFlatVirtualRow[], items: readonly WorkspaceTaskItem[]): void {
  for (const item of items) {
    rows.push({ kind: "task", key: `task:${item.node.id}`, item });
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
  filteredTasks: readonly WorkspaceTaskItem[],
  t: SharedI18nTranslateFn,
): readonly TasksFlatVirtualRow[] | null {
  const eveningTasks: WorkspaceTaskItem[] = [];
  const regularTodayTasks: WorkspaceTaskItem[] = [];
  for (const item of filteredTasks) {
    if (item.node.scheduledSlot === "evening") eveningTasks.push(item);
    else regularTodayTasks.push(item);
  }
  if (eveningTasks.length === 0) return null;

  const rows: TasksFlatVirtualRow[] = [];
  if (regularTodayTasks.length > 0) {
    rows.push({
      kind: "header",
      key: "header:today-anytime",
      icon: "sun",
      heading: t("tasks.todayAnytimeHeading"),
      count: regularTodayTasks.length,
    });
    appendTaskRows(rows, regularTodayTasks);
    appendGroupAddRow(rows, "today", { keySuffix: "today-anytime" });
  }
  rows.push({
    kind: "header",
    key: "header:today-evening",
    icon: "moon",
    heading: t("tasks.todayEveningHeading"),
    count: eveningTasks.length,
  });
  appendTaskRows(rows, eveningTasks);
  appendGroupAddRow(rows, "today", { keySuffix: "today-evening", scheduledSlot: "evening" });
  return rows;
}

function buildBucketedAllRows(
  bucketedGroups: TasksBucketedGroups,
  statusFilter: TaskStatusFilter,
  showCompletedInAll: boolean,
  t: SharedI18nTranslateFn,
): readonly TasksFlatVirtualRow[] {
  const rows: TasksFlatVirtualRow[] = [];
  const sections: ReadonlyArray<{
    readonly key: TaskBucket;
    readonly heading: string;
    readonly icon: TaskSectionIconKey;
    readonly items: readonly WorkspaceTaskItem[];
    readonly toneClass?: string | undefined;
  }> = [
    { key: "overdue", heading: t("tasks.bucketOverdue"), icon: "alert", items: bucketedGroups.overdue, toneClass: "text-warning-text" },
    { key: "today", heading: t("tasks.bucketToday"), icon: "sun", items: bucketedGroups.today },
    { key: "tomorrow", heading: t("tasks.bucketTomorrow"), icon: "calendar", items: bucketedGroups.tomorrow },
    { key: "week", heading: t("tasks.bucketWeek"), icon: "clock", items: bucketedGroups.week },
    { key: "upcoming", heading: t("tasks.bucketUpcoming"), icon: "calendar", items: bucketedGroups.upcoming },
    { key: "anytime", heading: t("tasks.bucketAnytime"), icon: "inbox", items: bucketedGroups.anytime },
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
    appendTaskRows(rows, sec.items);
    appendGroupAddRow(rows, sec.key);
  }

  if (statusFilter === "all" && bucketedGroups.completed.length > 0) {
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
  t,
}: BuildTasksVirtualRowsOptions): readonly TasksFlatVirtualRow[] {
  if (groupFilter === "today") {
    const todayRows = buildTodaySlotRows(filteredTasks, t);
    if (todayRows) return todayRows;
  }
  if (groupFilter === "all" && statusFilter !== "completed") {
    return buildBucketedAllRows(bucketedGroups, statusFilter, showCompletedInAll, t);
  }
  const rows: TasksFlatVirtualRow[] = [];
  appendTaskRows(rows, filteredTasks);
  return rows;
}
