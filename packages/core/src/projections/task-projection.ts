import { todayLocalDateString } from "../dates.ts";
import type { SpaceId } from "../ids.ts";
import { extractInlineTags } from "../markdown/links.ts";
import type { TaskBucket, TaskPriority } from "../task-schemas.ts";
import { classifyTaskBucket } from "../tasks.ts";
import type { TaskSourceEngine, WorkspaceTaskItem } from "../types/index.ts";

export const TASK_PROJECTION_SECTION_KEYS = ["today", "upcoming", "no_date", "completed"] as const;
export type TaskProjectionSectionKey = (typeof TASK_PROJECTION_SECTION_KEYS)[number];
export type TaskDateVisualTone = "overdue" | "today" | "upcoming" | "none";

export interface TaskProjectionSection {
  readonly key: TaskProjectionSectionKey;
  readonly items: readonly WorkspaceTaskItem[];
}

export interface GroupProjectionTasksOptions {
  readonly todayIso?: string | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
  readonly includeCompleted?: boolean | undefined;
  readonly priority?: TaskPriority | null | undefined;
  readonly sourceEngine?: TaskSourceEngine | null | undefined;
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

/** Derives a stable row key across both outline and markdown-backed tasks. */
export function getTaskProjectionRowKey(task: WorkspaceTaskItem): string {
  return task.taskId ?? `${task.document.id}:${task.node.id}`;
}

/**
 * Resolves a task's effective calendar date (`YYYY-MM-DD`) used across Web and Mobile bucketing.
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

/** Returns true when an incomplete, non-rolled-over task's effective date is strictly before `todayIso`. */
export function isTaskOverdue(task: WorkspaceTaskItem, todayIso: string): boolean {
  if (task.node.checked === true) return false;
  if (task.node.rolledOverToDocId) return false;
  const effectiveDate = getTaskEffectiveDate(task);
  return effectiveDate !== null && effectiveDate < todayIso;
}

/** Classifies a task's effective calendar date into a consistent visual tone. */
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

function matchesTaskFilters(
  task: WorkspaceTaskItem,
  options: {
    readonly spaceSet: ReadonlySet<SpaceId> | null;
    readonly priority: TaskPriority | null;
    readonly sourceEngine: TaskSourceEngine | null;
    readonly query: string;
  },
): boolean {
  if (options.spaceSet && !options.spaceSet.has(task.document.spaceId)) {
    return false;
  }
  if (options.priority !== null && (task.node.priority ?? "none") !== options.priority) {
    return false;
  }
  if (options.sourceEngine !== null) {
    const engine: TaskSourceEngine = task.sourceEngine ?? "outline";
    if (engine !== options.sourceEngine) return false;
  }
  if (options.query) {
    const inlineTags = extractInlineTags(task.node.contentMarkdown).join(" ");
    const haystack =
      `${task.node.contentText} ${task.node.contentMarkdown} ${task.document.title} ${task.document.tags.join(" ")} ${inlineTags}`.toLowerCase();
    if (!haystack.includes(options.query)) return false;
  }
  return true;
}

function sortByPriorityAndUpdated(a: WorkspaceTaskItem, b: WorkspaceTaskItem): number {
  const prioCmp = getPriorityRank(a.node.priority) - getPriorityRank(b.node.priority);
  if (prioCmp !== 0) return prioCmp;
  const updCmp = compareLexicalDesc(a.node.updatedAt, b.node.updatedAt);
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

/**
 * Groups workspace tasks into canonical sections (`today`, `upcoming`, `no_date`, `completed`)
 * with deterministic overdue, date, priority, and timestamp ordering.
 */
export function groupProjectionTasks(
  tasks: readonly WorkspaceTaskItem[],
  options: GroupProjectionTasksOptions = {},
): readonly TaskProjectionSection[] {
  const todayIso = options.todayIso ?? todayLocalDateString();
  const includeCompleted = options.includeCompleted ?? true;
  const spaceSet = resolveSpaceFilterSet(options.matchingSpaceIds, options.spaceId);
  const filterCtx = {
    spaceSet,
    priority: options.priority ?? null,
    sourceEngine: options.sourceEngine ?? null,
    query: options.query?.trim().toLowerCase() ?? "",
  };

  const buckets: Record<TaskProjectionSectionKey, WorkspaceTaskItem[]> = {
    today: [],
    upcoming: [],
    no_date: [],
    completed: [],
  };

  for (const task of tasks) {
    if (!matchesTaskFilters(task, filterCtx)) continue;
    if (task.node.checked === true) {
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

  buckets.today.sort((a, b) => {
    const overdueA = isTaskOverdue(a, todayIso) ? 0 : 1;
    const overdueB = isTaskOverdue(b, todayIso) ? 0 : 1;
    if (overdueA !== overdueB) return overdueA - overdueB;
    const dateCmp = compareLexicalAsc(
      getTaskEffectiveDate(a) ?? todayIso,
      getTaskEffectiveDate(b) ?? todayIso,
    );
    return dateCmp !== 0 ? dateCmp : sortByPriorityAndUpdated(a, b);
  });

  buckets.upcoming.sort((a, b) => {
    const dateCmp = compareLexicalAsc(
      getTaskEffectiveDate(a) ?? "",
      getTaskEffectiveDate(b) ?? "",
    );
    return dateCmp !== 0 ? dateCmp : sortByPriorityAndUpdated(a, b);
  });

  buckets.no_date.sort(sortByPriorityAndUpdated);

  buckets.completed.sort((a, b) => {
    const doneCmp = compareLexicalDesc(
      a.node.completedAt ?? a.node.updatedAt,
      b.node.completedAt ?? b.node.updatedAt,
    );
    if (doneCmp !== 0) return doneCmp;
    return compareLexicalAsc(getTaskProjectionRowKey(a), getTaskProjectionRowKey(b));
  });

  return TASK_PROJECTION_SECTION_KEYS.filter((key) => buckets[key].length > 0).map((key) => ({
    key,
    items: buckets[key],
  }));
}

/** Groups tasks into the 7 enterprise timeline buckets (`overdue..completed`). */
export function groupProjectionTasksByBucket(
  tasks: readonly WorkspaceTaskItem[],
  todayIso: string,
): Readonly<Record<TaskBucket, readonly WorkspaceTaskItem[]>> {
  const buckets: Record<TaskBucket, WorkspaceTaskItem[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    week: [],
    upcoming: [],
    anytime: [],
    completed: [],
  };
  for (const item of tasks) {
    const bucket = classifyTaskBucket(
      {
        checked: item.node.checked,
        scheduledDate: item.node.scheduledDate ?? null,
        dueDate: item.node.dueDate ?? null,
      },
      todayIso,
    );
    buckets[bucket].push(item);
  }
  return buckets;
}

/** Computes aggregate KPI counters for a task list relative to `todayIso`. */
export function computeTaskProjectionStats(
  tasks: readonly WorkspaceTaskItem[],
  todayIso: string,
): TaskProjectionStats {
  let open = 0;
  let completed = 0;
  let today = 0;
  let overdue = 0;
  let anytime = 0;
  let ade = 0;
  for (const item of tasks) {
    const effectiveDate = getTaskEffectiveDate(item);
    if (item.node.checked === false) {
      open += 1;
      if (effectiveDate === todayIso) today += 1;
      if (effectiveDate === null) anytime += 1;
      if (isTaskOverdue(item, todayIso)) overdue += 1;
    } else if (item.node.checked === true) {
      completed += 1;
    }
    if (item.bindings.length > 0) ade += 1;
  }
  const total = tasks.length;
  const completionPercent = total > 0 ? Math.round((completed / total) * 100) : 0;
  return { open, completed, total, completionPercent, today, overdue, anytime, ade };
}
