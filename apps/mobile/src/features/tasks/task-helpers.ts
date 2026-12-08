import {
  classifyTaskDateTone,
  formatLocalIsoDate,
  getTaskEffectiveDate,
  getTaskProjectionRowKey,
  groupProjectionTasks,
  isTaskOverdue,
  parseLocalIsoDate,
  shiftLocalCalendarDate,
  type DocumentId,
  type GroupProjectionTasksOptions,
  type OutlineNodeId,
  type TaskDateVisualTone,
  type TaskPriority,
  type TaskProjectionSectionKey,
  type TaskTargetId,
  type WorkspaceTaskItem,
} from "@inkade/core";

export {
  classifyTaskDateTone,
  getTaskEffectiveDate,
  getTaskProjectionRowKey,
  getTaskProjectionRowKey as getMobileTaskRowKey,
  groupProjectionTasks,
  isTaskOverdue,
  type TaskDateVisualTone,
};

export type MobileTaskSectionKey = TaskProjectionSectionKey;

export type MobileTaskSectionTitleKey =
  | "mobile.library.tasksToday"
  | "mobile.library.tasksUpcoming"
  | "mobile.library.tasksNoDate"
  | "mobile.library.tasksCompleted";

export interface MobileTaskSection {
  readonly key: MobileTaskSectionKey;
  readonly titleKey: MobileTaskSectionTitleKey;
  readonly items: readonly WorkspaceTaskItem[];
}

export type MobileTaskListRow =
  | {
      readonly kind: "header";
      readonly key: string;
      readonly sectionKey: MobileTaskSectionKey;
      readonly titleKey: MobileTaskSectionTitleKey;
      readonly count: number;
    }
  | {
      readonly kind: "task";
      readonly key: string;
      readonly sectionKey: MobileTaskSectionKey;
      readonly item: WorkspaceTaskItem;
    };

export type MobileTaskPatchTarget =
  | {
      readonly engine: "markdown";
      readonly documentId: DocumentId;
      readonly selector: {
        readonly blockKey: string;
        readonly title: string;
        readonly lineIndex?: number | undefined;
      };
      readonly taskId?: TaskTargetId | undefined;
    }
  | {
      readonly engine: "outline";
      readonly documentId: DocumentId;
      readonly nodeId: OutlineNodeId;
      readonly dailyDate: string | null;
    };

export type TaskPriorityShortKey =
  | "tasks.priorityShortP1"
  | "tasks.priorityShortP2"
  | "tasks.priorityShortP3"
  | "tasks.priorityShortP4";

const SECTION_TITLE_KEYS: Readonly<Record<MobileTaskSectionKey, MobileTaskSectionTitleKey>> = {
  today: "mobile.library.tasksToday",
  upcoming: "mobile.library.tasksUpcoming",
  no_date: "mobile.library.tasksNoDate",
  completed: "mobile.library.tasksCompleted",
};

const PRIORITY_SHORT_KEYS: Readonly<Record<TaskPriority, TaskPriorityShortKey | null>> = {
  p1: "tasks.priorityShortP1",
  p2: "tasks.priorityShortP2",
  p3: "tasks.priorityShortP3",
  p4: "tasks.priorityShortP4",
  none: null,
};

/**
 * Computes tomorrow's local `YYYY-MM-DD` ISO date relative to `todayIso` (or today).
 */
export function computeTomorrowIsoDate(todayIso?: string): string {
  const baseDate = todayIso ? (parseLocalIsoDate(todayIso) ?? new Date()) : new Date();
  return formatLocalIsoDate(shiftLocalCalendarDate(baseDate, 1));
}

export type TaskRowMicroIndicatorKind = "note" | "checklist" | "linked_doc";

/**
 * Resolves up to 2 subtle 12px trailing micro-indicators for a Things 3-style task row.
 */
export function resolveTaskRowMicroIndicators(
  task: WorkspaceTaskItem,
  options: { readonly hasPriorityMeta?: boolean | undefined } = {},
): readonly TaskRowMicroIndicatorKind[] {
  const indicators: TaskRowMicroIndicatorKind[] = [];
  const hasNote =
    (typeof task.node.noteMarkdown === "string" && task.node.noteMarkdown.trim().length > 0) ||
    (typeof task.node.noteText === "string" && task.node.noteText.trim().length > 0);
  if (hasNote) indicators.push("note");
  if (task.subtasks && task.subtasks.length > 0) indicators.push("checklist");
  if (options.hasPriorityMeta && task.document.id) indicators.push("linked_doc");
  return indicators.slice(0, 2);
}

/**
 * Maps a task's optional priority to its symmetric `@inkade/i18n` short label key.
 */
export function resolveTaskPriorityLabelKey(
  priority: TaskPriority | null | undefined,
): TaskPriorityShortKey | null {
  if (!priority) return null;
  return PRIORITY_SHORT_KEYS[priority] ?? null;
}

/**
 * Builds the mutation dispatch target so markdown tasks route through `useLocalFirstMarkdownTaskPatch`
 * and outline tasks route through `useLocalFirstOutlineBatch`.
 */
export function buildTaskPatchTarget(task: WorkspaceTaskItem): MobileTaskPatchTarget {
  if (task.sourceEngine === "markdown") {
    const title = (task.node.contentMarkdown || task.node.contentText).trim();
    const blockKey = task.blockKey ?? task.node.id;
    return {
      engine: "markdown",
      documentId: task.document.id,
      selector: {
        blockKey,
        title,
        ...(typeof task.lineIndex === "number" ? { lineIndex: task.lineIndex } : {}),
      },
      ...(task.taskId ? { taskId: task.taskId } : {}),
    };
  }

  return {
    engine: "outline",
    documentId: task.document.id,
    nodeId: task.node.id,
    dailyDate: task.document.dailyDate,
  };
}

export type GroupMobileTasksOptions = Pick<
  GroupProjectionTasksOptions,
  "todayIso" | "spaceId" | "includeCompleted"
>;

/**
 * Buckets workspace tasks into Today (including overdue), Upcoming, No Date, and Completed
 * using `@inkade/core`'s canonical `groupProjectionTasks`.
 */
export function groupMobileTasks(
  tasks: readonly WorkspaceTaskItem[],
  options?: GroupMobileTasksOptions,
): readonly MobileTaskSection[] {
  return groupProjectionTasks(tasks, options).map((section) => ({
    key: section.key,
    titleKey: SECTION_TITLE_KEYS[section.key],
    items: section.items,
  }));
}

/**
 * Flattens grouped task sections into a single virtualized list array for `LegendList`.
 */
export function flattenTaskSections(
  sections: readonly MobileTaskSection[],
): readonly MobileTaskListRow[] {
  const rows: MobileTaskListRow[] = [];
  for (const section of sections) {
    rows.push({
      kind: "header",
      key: `section:${section.key}`,
      sectionKey: section.key,
      titleKey: section.titleKey,
      count: section.items.length,
    });
    for (const item of section.items) {
      rows.push({
        kind: "task",
        key: getTaskProjectionRowKey(item),
        sectionKey: section.key,
        item,
      });
    }
  }
  return rows;
}
