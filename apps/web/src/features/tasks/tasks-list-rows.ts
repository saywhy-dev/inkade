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

export function buildTasksVirtualRows({
  filteredTasks,
  bucketedGroups,
  groupFilter,
  statusFilter,
  showCompletedInAll,
  t,
}: BuildTasksVirtualRowsOptions): readonly TasksFlatVirtualRow[] {
  const rows: TasksFlatVirtualRow[] = [];

  if (groupFilter === "today") {
    const eveningTasks: WorkspaceTaskItem[] = [];
    const regularTodayTasks: WorkspaceTaskItem[] = [];
    for (const item of filteredTasks) {
      if (item.node.scheduledSlot === "evening") {
        eveningTasks.push(item);
      } else {
        regularTodayTasks.push(item);
      }
    }

    if (eveningTasks.length > 0) {
      if (regularTodayTasks.length > 0) {
        rows.push({
          kind: "header",
          key: "header:today-anytime",
          icon: "sun",
          heading: t("tasks.todayAnytimeHeading"),
          count: regularTodayTasks.length,
        });
        for (const item of regularTodayTasks) {
          rows.push({ kind: "task", key: `task:${item.node.id}`, item });
        }
      }
      rows.push({
        kind: "header",
        key: "header:today-evening",
        icon: "moon",
        heading: t("tasks.todayEveningHeading"),
        count: eveningTasks.length,
      });
      for (const item of eveningTasks) {
        rows.push({ kind: "task", key: `task:${item.node.id}`, item });
      }
      return rows;
    }
  }

  if (groupFilter === "all" && statusFilter !== "completed") {
    const sections: ReadonlyArray<{
      readonly key: TaskBucket;
      readonly heading: string;
      readonly icon: TaskSectionIconKey;
      readonly items: readonly WorkspaceTaskItem[];
      readonly toneClass?: string | undefined;
    }> = [
      {
        key: "overdue",
        heading: t("tasks.bucketOverdue"),
        icon: "alert",
        items: bucketedGroups.overdue,
        toneClass: "text-warning-text",
      },
      {
        key: "today",
        heading: t("tasks.bucketToday"),
        icon: "sun",
        items: bucketedGroups.today,
      },
      {
        key: "tomorrow",
        heading: t("tasks.bucketTomorrow"),
        icon: "calendar",
        items: bucketedGroups.tomorrow,
      },
      {
        key: "week",
        heading: t("tasks.bucketWeek"),
        icon: "clock",
        items: bucketedGroups.week,
      },
      {
        key: "upcoming",
        heading: t("tasks.bucketUpcoming"),
        icon: "calendar",
        items: bucketedGroups.upcoming,
      },
      {
        key: "anytime",
        heading: t("tasks.bucketAnytime"),
        icon: "inbox",
        items: bucketedGroups.anytime,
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
      for (const item of sec.items) {
        rows.push({ kind: "task", key: `task:${item.node.id}`, item });
      }
    }

    if (statusFilter === "all" && bucketedGroups.completed.length > 0) {
      rows.push({
        kind: "completed-toggle",
        key: "completed-toggle",
        count: bucketedGroups.completed.length,
        expanded: showCompletedInAll,
      });
      if (showCompletedInAll) {
        for (const item of bucketedGroups.completed) {
          rows.push({ kind: "task", key: `task:${item.node.id}`, item });
        }
      }
    }
    return rows;
  }

  for (const item of filteredTasks) {
    rows.push({ kind: "task", key: `task:${item.node.id}`, item });
  }
  return rows;
}
