import {
  formatLocalIsoDate,
  parseLocalIsoDate,
  shiftLocalCalendarDate,
  todayLocalDateString,
  type DocumentId,
  type OutlineNodeId,
  type SpaceId,
  type TaskPriority,
  type TaskTargetId,
  type WorkspaceTaskItem,
} from "@inkade/core";

export type MobileTaskSectionKey = "today" | "upcoming" | "no_date" | "completed";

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

const SECTION_ORDER: readonly MobileTaskSectionKey[] = [
  "today",
  "upcoming",
  "no_date",
  "completed",
];

const PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = {
  p1: 1,
  p2: 2,
  p3: 3,
  p4: 4,
  none: 9,
};

const PRIORITY_SHORT_KEYS: Readonly<Record<TaskPriority, TaskPriorityShortKey | null>> = {
  p1: "tasks.priorityShortP1",
  p2: "tasks.priorityShortP2",
  p3: "tasks.priorityShortP3",
  p4: "tasks.priorityShortP4",
  none: null,
};

function compareLexicalAsc(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareLexicalDesc(a: string, b: string): number {
  if (a > b) return -1;
  if (a < b) return 1;
  return 0;
}

function getPriorityRank(priority: TaskPriority | null | undefined): number {
  if (!priority) return 9;
  return PRIORITY_RANK[priority] ?? 9;
}

/**
 * Computes tomorrow's local `YYYY-MM-DD` ISO date relative to `todayIso` (or today).
 */
export function computeTomorrowIsoDate(todayIso?: string): string {
  const baseDate = todayIso ? (parseLocalIsoDate(todayIso) ?? new Date()) : new Date();
  return formatLocalIsoDate(shiftLocalCalendarDate(baseDate, 1));
}

/**
 * Resolves a task's effective calendar date (`YYYY-MM-DD`) used for mobile section bucketing.
 * Respects explicit `scheduledDate: null` (Anytime) while still surfacing explicit `dueDate`.
 */
export function getTaskEffectiveDate(task: WorkspaceTaskItem): string | null {
  const scheduled = task.node.scheduledDate;
  if (typeof scheduled === "string" && scheduled.trim().length > 0) {
    return scheduled.trim();
  }
  const due = task.node.dueDate;
  if (typeof due === "string" && due.trim().length > 0) {
    return due.trim();
  }
  if (scheduled === undefined && task.document.dailyDate) {
    return task.document.dailyDate;
  }
  return null;
}

/**
 * Returns true when an incomplete task's effective scheduled/due date is strictly before `todayIso`.
 */
export function isTaskOverdue(task: WorkspaceTaskItem, todayIso: string): boolean {
  if (task.node.checked === true) return false;
  const effectiveDate = getTaskEffectiveDate(task);
  return effectiveDate !== null && effectiveDate < todayIso;
}

export type TaskDateVisualTone = "overdue" | "today" | "upcoming" | "none";

/**
 * Classifies a task's effective calendar date into a consistent visual tone shared by
 * list rows and the Task Detail sheet (`overdue` -> destructive, `today`/`upcoming` -> warning).
 */
export function classifyTaskDateTone(
  effectiveDate: string | null,
  todayIso: string,
  isCompleted: boolean,
): TaskDateVisualTone {
  if (!effectiveDate) return "none";
  if (!isCompleted && effectiveDate < todayIso) return "overdue";
  if (effectiveDate === todayIso) return "today";
  return "upcoming";
}

export type TaskRowMicroIndicatorKind = "note" | "checklist" | "linked_doc";

/**
 * Resolves up to 2 subtle 12px trailing micro-indicators for a Things 3-style task row:
 * - `"note"` when the task carries markdown/plain notes
 * - `"checklist"` when the task has nested subtasks
 * - `"linked_doc"` when a priority chip occupies the metadata slot instead of the document title
 */
export function resolveTaskRowMicroIndicators(
  task: WorkspaceTaskItem,
  options: { readonly hasPriorityMeta?: boolean | undefined } = {},
): readonly TaskRowMicroIndicatorKind[] {
  const indicators: TaskRowMicroIndicatorKind[] = [];
  const hasNote =
    (typeof task.node.noteMarkdown === "string" && task.node.noteMarkdown.trim().length > 0) ||
    (typeof task.node.noteText === "string" && task.node.noteText.trim().length > 0);
  if (hasNote) {
    indicators.push("note");
  }
  if (task.subtasks && task.subtasks.length > 0) {
    indicators.push("checklist");
  }
  if (options.hasPriorityMeta && task.document.id) {
    indicators.push("linked_doc");
  }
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
 * Derives a stable row key across both outline and markdown-backed tasks.
 */
export function getMobileTaskRowKey(task: WorkspaceTaskItem): string {
  return task.taskId ?? `${task.document.id}:${task.node.id}`;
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

export interface GroupMobileTasksOptions {
  readonly todayIso?: string | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly includeCompleted?: boolean | undefined;
}

/**
 * Buckets workspace tasks into Today (including overdue), Upcoming, No Date, and Completed
 * sections with deterministic priority and date ordering.
 */
export function groupMobileTasks(
  tasks: readonly WorkspaceTaskItem[],
  options?: GroupMobileTasksOptions,
): readonly MobileTaskSection[] {
  const todayIso = options?.todayIso ?? todayLocalDateString();
  const spaceId = options?.spaceId ?? null;
  const includeCompleted = options?.includeCompleted ?? true;

  const buckets: Record<MobileTaskSectionKey, WorkspaceTaskItem[]> = {
    today: [],
    upcoming: [],
    no_date: [],
    completed: [],
  };

  for (const task of tasks) {
    if (spaceId && task.document.spaceId !== spaceId) {
      continue;
    }
    if (task.node.checked === true) {
      if (includeCompleted) {
        buckets.completed.push(task);
      }
      continue;
    }
    const effectiveDate = getTaskEffectiveDate(task);
    if (!effectiveDate) {
      buckets.no_date.push(task);
    } else if (effectiveDate <= todayIso) {
      buckets.today.push(task);
    } else {
      buckets.upcoming.push(task);
    }
  }

  buckets.today.sort((a, b) => {
    const overdueA = isTaskOverdue(a, todayIso) ? 0 : 1;
    const overdueB = isTaskOverdue(b, todayIso) ? 0 : 1;
    if (overdueA !== overdueB) return overdueA - overdueB;
    const dateA = getTaskEffectiveDate(a) ?? todayIso;
    const dateB = getTaskEffectiveDate(b) ?? todayIso;
    const dateCmp = compareLexicalAsc(dateA, dateB);
    if (dateCmp !== 0) return dateCmp;
    const prioCmp = getPriorityRank(a.node.priority) - getPriorityRank(b.node.priority);
    if (prioCmp !== 0) return prioCmp;
    const updCmp = compareLexicalDesc(a.node.updatedAt, b.node.updatedAt);
    if (updCmp !== 0) return updCmp;
    return compareLexicalAsc(getMobileTaskRowKey(a), getMobileTaskRowKey(b));
  });

  buckets.upcoming.sort((a, b) => {
    const dateA = getTaskEffectiveDate(a) ?? "";
    const dateB = getTaskEffectiveDate(b) ?? "";
    const dateCmp = compareLexicalAsc(dateA, dateB);
    if (dateCmp !== 0) return dateCmp;
    const prioCmp = getPriorityRank(a.node.priority) - getPriorityRank(b.node.priority);
    if (prioCmp !== 0) return prioCmp;
    const updCmp = compareLexicalDesc(a.node.updatedAt, b.node.updatedAt);
    if (updCmp !== 0) return updCmp;
    return compareLexicalAsc(getMobileTaskRowKey(a), getMobileTaskRowKey(b));
  });

  buckets.no_date.sort((a, b) => {
    const prioCmp = getPriorityRank(a.node.priority) - getPriorityRank(b.node.priority);
    if (prioCmp !== 0) return prioCmp;
    const updCmp = compareLexicalDesc(a.node.updatedAt, b.node.updatedAt);
    if (updCmp !== 0) return updCmp;
    return compareLexicalAsc(getMobileTaskRowKey(a), getMobileTaskRowKey(b));
  });

  buckets.completed.sort((a, b) => {
    const doneA = a.node.completedAt ?? a.node.updatedAt;
    const doneB = b.node.completedAt ?? b.node.updatedAt;
    const doneCmp = compareLexicalDesc(doneA, doneB);
    if (doneCmp !== 0) return doneCmp;
    return compareLexicalAsc(getMobileTaskRowKey(a), getMobileTaskRowKey(b));
  });

  const sections: MobileTaskSection[] = [];
  for (const key of SECTION_ORDER) {
    const items = buckets[key];
    if (items.length > 0) {
      sections.push({
        key,
        titleKey: SECTION_TITLE_KEYS[key],
        items,
      });
    }
  }
  return sections;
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
        key: getMobileTaskRowKey(item),
        sectionKey: section.key,
        item,
      });
    }
  }
  return rows;
}
