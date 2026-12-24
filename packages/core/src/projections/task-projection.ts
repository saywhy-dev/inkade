import { todayLocalDateString } from "../dates.ts";
import { defineLiteralSet } from "../domain-literals.ts";
import type { ProjectId, SpaceId, WorkflowStateId } from "../ids.ts";
import { extractInlineTags } from "../markdown/links.ts";
import type { TaskBucket, TaskPriority } from "../task-schemas.ts";
import { classifyTaskBucket, isTaskCompleted } from "../task-timing-pure.ts";
import type { TaskRecord, TaskSourceKind, WorkflowStateCategory } from "../types/index.ts";
import { WORKFLOW_STATE_CATEGORIES } from "../types/workflow.ts";

export const TASK_PROJECTION_SECTION_KEYS = /*#__PURE__*/ defineLiteralSet([
  "today",
  "upcoming",
  "no_date",
  "completed",
]);
export type TaskProjectionSectionKey = (typeof TASK_PROJECTION_SECTION_KEYS.values)[number];
export type TaskDateVisualTone = "overdue" | "today" | "upcoming" | "none";

export type TaskProjectionItem = TaskRecord & {
  readonly statusCategory?: WorkflowStateCategory | undefined;
  readonly assignedBindingCount?: number | undefined;
};

export interface TaskProjectionSection {
  readonly key: TaskProjectionSectionKey;
  readonly items: readonly TaskProjectionItem[];
}

export interface GroupProjectionTasksOptions {
  readonly todayIso?: string | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly statusId?: WorkflowStateId | null | undefined;
  readonly includeCompleted?: boolean | undefined;
  readonly priority?: TaskPriority | null | undefined;
  readonly sourceKind?: TaskSourceKind | null | undefined;
  readonly query?: string | undefined;
}

export interface TaskProjectionStats {
  readonly open: number;
  readonly completed: number;
  readonly total: number;
  readonly completionPercent: number;
  readonly today: number;
  readonly overdue: number;
  readonly anytime: number;
  readonly ade: number;
}

const PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = {
  p1: 1,
  p2: 2,
  p3: 3,
  p4: 4,
  none: 9,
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

function isTaskItemDone(task: TaskProjectionItem): boolean {
  return (
    isTaskCompleted(task) ||
    task.statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Completed ||
    task.statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Canceled
  );
}

/** Derives the canonical row key (`TaskId`) for a first-class task entity. */
export function getTaskProjectionRowKey(task: Pick<TaskRecord, "id">): string {
  return task.id;
}

/**
 * Resolves a task's effective calendar date (`YYYY-MM-DD`) used across Web and Mobile bucketing.
 * Prefers explicit `scheduledDate`, falling back to explicit `dueDate`.
 */
export function getTaskEffectiveDate(
  task: Pick<TaskRecord, "scheduledDate" | "dueDate">,
): string | null {
  const scheduled = task.scheduledDate;
  if (typeof scheduled === "string" && scheduled.trim().length > 0) {
    return scheduled.trim();
  }
  const due = task.dueDate;
  if (typeof due === "string" && due.trim().length > 0) {
    return due.trim();
  }
  return null;
}

/** Returns true when an incomplete, non-trashed task's effective date is strictly before `todayIso`. */
export function isTaskOverdue(task: TaskProjectionItem, todayIso: string): boolean {
  if (task.trashedAt) return false;
  if (isTaskItemDone(task)) return false;
  const effectiveDate = getTaskEffectiveDate(task);
  return effectiveDate !== null && effectiveDate < todayIso;
}

/** Classifies a task's effective calendar date into a consistent visual tone. */
export function classifyTaskDateTone(
  effectiveDate: string | null,
  todayIso: string,
  isDone: boolean,
): TaskDateVisualTone {
  if (!effectiveDate) return "none";
  if (!isDone && effectiveDate < todayIso) return "overdue";
  if (effectiveDate === todayIso) return "today";
  return "upcoming";
}

function matchesTaskFilters(
  task: TaskProjectionItem,
  options: {
    readonly spaceSet: ReadonlySet<SpaceId> | null;
    readonly projectId: ProjectId | null;
    readonly statusId: WorkflowStateId | null;
    readonly priority: TaskPriority | null;
    readonly sourceKind: TaskSourceKind | null;
    readonly query: string;
  },
): boolean {
  if (task.trashedAt) return false;
  if (options.spaceSet && !options.spaceSet.has(task.spaceId)) return false;
  if (options.projectId && task.projectId !== options.projectId) return false;
  if (options.statusId && task.statusId !== options.statusId) return false;
  if (options.priority !== null && task.priority !== options.priority) return false;
  if (options.sourceKind !== null && task.sourceKind !== options.sourceKind) return false;
  if (options.query) {
    const inlineTags = extractInlineTags(task.descriptionMarkdown).join(" ");
    const haystack =
      `${task.title} ${task.descriptionMarkdown} ${task.tags.join(" ")} ${inlineTags}`.toLowerCase();
    if (!haystack.includes(options.query)) return false;
  }
  return true;
}

function sortByPriorityAndUpdated(a: TaskProjectionItem, b: TaskProjectionItem): number {
  const prioCmp = getPriorityRank(a.priority) - getPriorityRank(b.priority);
  if (prioCmp !== 0) return prioCmp;
  const updCmp = compareLexicalDesc(a.updatedAt, b.updatedAt);
  if (updCmp !== 0) return updCmp;
  return compareLexicalAsc(getTaskProjectionRowKey(a), getTaskProjectionRowKey(b));
}

function resolveSpaceFilterSet(
  matchingSpaceIds: ReadonlySet<SpaceId> | null | undefined,
  spaceId: SpaceId | null | undefined,
): ReadonlySet<SpaceId> | null {
  if (matchingSpaceIds) return matchingSpaceIds;
  if (spaceId) return new Set<SpaceId>([spaceId]);
  return null;
}

function compareTodayTasks(a: TaskProjectionItem, b: TaskProjectionItem, todayIso: string): number {
  const overdueA = isTaskOverdue(a, todayIso) ? 0 : 1;
  const overdueB = isTaskOverdue(b, todayIso) ? 0 : 1;
  if (overdueA !== overdueB) return overdueA - overdueB;
  const dateCmp = compareLexicalAsc(
    getTaskEffectiveDate(a) ?? todayIso,
    getTaskEffectiveDate(b) ?? todayIso,
  );
  return dateCmp !== 0 ? dateCmp : sortByPriorityAndUpdated(a, b);
}

function compareUpcomingTasks(a: TaskProjectionItem, b: TaskProjectionItem): number {
  const dateCmp = compareLexicalAsc(
    getTaskEffectiveDate(a) ?? "",
    getTaskEffectiveDate(b) ?? "",
  );
  return dateCmp !== 0 ? dateCmp : sortByPriorityAndUpdated(a, b);
}

function compareCompletedTasks(a: TaskProjectionItem, b: TaskProjectionItem): number {
  const doneCmp = compareLexicalDesc(
    a.completedAt ?? a.canceledAt ?? a.updatedAt,
    b.completedAt ?? b.canceledAt ?? b.updatedAt,
  );
  if (doneCmp !== 0) return doneCmp;
  return compareLexicalAsc(getTaskProjectionRowKey(a), getTaskProjectionRowKey(b));
}

/**
 * Groups workspace tasks into canonical sections (`today`, `upcoming`, `no_date`, `completed`)
 * with deterministic overdue, date, priority, and timestamp ordering.
 */
export function groupProjectionTasks(
  tasks: readonly TaskProjectionItem[],
  options: GroupProjectionTasksOptions = {},
): readonly TaskProjectionSection[] {
  const todayIso = options.todayIso ?? todayLocalDateString();
  const includeCompleted = options.includeCompleted ?? true;
  const filterCtx = {
    spaceSet: resolveSpaceFilterSet(options.matchingSpaceIds, options.spaceId),
    projectId: options.projectId ?? null,
    statusId: options.statusId ?? null,
    priority: options.priority ?? null,
    sourceKind: options.sourceKind ?? null,
    query: options.query?.trim().toLowerCase() ?? "",
  };

  const buckets: Record<TaskProjectionSectionKey, TaskProjectionItem[]> = {
    today: [],
    upcoming: [],
    no_date: [],
    completed: [],
  };

  for (const task of tasks) {
    if (!matchesTaskFilters(task, filterCtx)) continue;
    if (isTaskItemDone(task)) {
      if (includeCompleted) buckets.completed.push(task);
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

  buckets.today.sort((a, b) => compareTodayTasks(a, b, todayIso));
  buckets.upcoming.sort(compareUpcomingTasks);
  buckets.no_date.sort(sortByPriorityAndUpdated);
  buckets.completed.sort(compareCompletedTasks);

  return TASK_PROJECTION_SECTION_KEYS.values.filter((key) => buckets[key].length > 0).map((key) => ({
    key,
    items: buckets[key],
  }));
}

/** Groups tasks into the 7 enterprise timeline buckets (`overdue..completed`). */
export function groupProjectionTasksByBucket(
  tasks: readonly TaskProjectionItem[],
  todayIso: string,
): Readonly<Record<TaskBucket, readonly TaskProjectionItem[]>> {
  const buckets: Record<TaskBucket, TaskProjectionItem[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    week: [],
    upcoming: [],
    anytime: [],
    completed: [],
  };
  for (const item of tasks) {
    if (item.trashedAt) continue;
    const bucket = isTaskItemDone(item)
      ? "completed"
      : classifyTaskBucket(
          {
            completedAt: item.completedAt,
            canceledAt: item.canceledAt,
            scheduledDate: item.scheduledDate,
            dueDate: item.dueDate,
          },
          todayIso,
        );
    buckets[bucket].push(item);
  }
  return buckets;
}

/** Computes aggregate KPI counters for a task list relative to `todayIso`. */
export function computeTaskProjectionStats(
  tasks: readonly TaskProjectionItem[],
  todayIso: string,
): TaskProjectionStats {
  let open = 0;
  let completed = 0;
  let today = 0;
  let overdue = 0;
  let anytime = 0;
  let ade = 0;
  let total = 0;
  for (const item of tasks) {
    if (item.trashedAt) continue;
    total += 1;
    const effectiveDate = getTaskEffectiveDate(item);
    if (isTaskItemDone(item)) {
      completed += 1;
    } else {
      open += 1;
      if (effectiveDate === todayIso) today += 1;
      if (effectiveDate === null) anytime += 1;
      if (isTaskOverdue(item, todayIso)) overdue += 1;
    }
    if ((item.assignedBindingCount ?? 0) > 0) {
      ade += 1;
    }
  }
  const completionPercent = total > 0 ? Math.round((completed / total) * 100) : 0;
  return { open, completed, total, completionPercent, today, overdue, anytime, ade };
}
