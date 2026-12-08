import {
  buildOutlineChildrenMap,
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
  shiftLocalCalendarDate,
  type DocumentSummary,
  type OutlineNode,
  type OutlineNodeId,
  type TaskPriority,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { SyncEnginePhase } from "@inkade/sync-engine";
import type { MobileHeaderSyncStatus } from "../../components/native/index.ts";

export {
  build12WeekHeatmapGrid,
  buildResurfacingCandidates,
  extractLocalIsoDate,
  selectResurfacingBatch,
  type DailyHeatmapDocInput,
  type DailyHeatmapGrid,
  type HeatmapDayCell,
  type HeatmapIntensityLevel,
  type HeatmapWeekColumn,
  type ResurfacingBatchResult,
  type ResurfacingCandidate,
} from "./daily-activity-helpers.ts";

export interface DailyStripDay {
  readonly isoDate: string;
  readonly dayOfMonth: number;
  readonly weekdayIndex: number;
  readonly isSelected: boolean;
  readonly isToday: boolean;
}

export interface DailyCalendarCell {
  readonly isoDate: string;
  readonly dayOfMonth: number;
  readonly inCurrentMonth: boolean;
  readonly isSelected: boolean;
  readonly isToday: boolean;
}

export interface FlattenedDailyOutlineRow {
  readonly node: OutlineNode;
  readonly depth: number;
  readonly visualDepth: number;
  readonly hasChildren: boolean;
  readonly childCount: number;
}

const PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = {
  p1: 0,
  p2: 1,
  p3: 2,
  p4: 3,
  none: 4,
};

/**
 * Builds a 7-day horizontal date strip centered on `selectedIsoDate` (offsets `-3..+3`).
 */
export function buildSevenDayStrip(
  selectedIsoDate: string,
  todayIsoDate: string,
): readonly DailyStripDay[] {
  const centerDate = parseIsoToLocalCalendarDate(selectedIsoDate);
  const normalizedSelected = formatLocalIsoDate(centerDate);
  const days: DailyStripDay[] = [];

  for (let offset = -3; offset <= 3; offset += 1) {
    const date = shiftLocalCalendarDate(centerDate, offset);
    const isoDate = formatLocalIsoDate(date);
    days.push({
      isoDate,
      dayOfMonth: date.getDate(),
      weekdayIndex: date.getDay(),
      isSelected: isoDate === normalizedSelected,
      isToday: isoDate === todayIsoDate,
    });
  }

  return days;
}

/**
 * Shifts `(year, monthIndex0)` cleanly across year boundaries.
 */
export function shiftCalendarMonth(
  year: number,
  monthIndex0: number,
  deltaMonths: number,
): { readonly year: number; readonly monthIndex0: number } {
  const shifted = new Date(year, monthIndex0 + deltaMonths, 1);
  return {
    year: shifted.getFullYear(),
    monthIndex0: shifted.getMonth(),
  };
}

/**
 * Builds an exact-row (28, 35, or 42-cell) Sunday-first month calendar grid for the native date
 * picker sheet, emitting only the week rows actually spanned by the target month.
 */
export function buildMonthCalendarGrid(
  year: number,
  monthIndex0: number,
  selectedIsoDate: string,
  todayIsoDate: string,
): readonly DailyCalendarCell[] {
  const firstOfMonth = new Date(year, monthIndex0, 1);
  const startOffset = firstOfMonth.getDay();
  const daysInMonth = new Date(year, monthIndex0 + 1, 0).getDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  const gridStart = new Date(year, monthIndex0, 1 - startOffset);
  const cells: DailyCalendarCell[] = [];

  for (let index = 0; index < totalCells; index += 1) {
    const date = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + index,
    );
    const isoDate = formatLocalIsoDate(date);
    cells.push({
      isoDate,
      dayOfMonth: date.getDate(),
      inCurrentMonth: date.getMonth() === monthIndex0 && date.getFullYear() === year,
      isSelected: isoDate === selectedIsoDate,
      isToday: isoDate === todayIsoDate,
    });
  }

  return cells;
}

const ZH_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const EN_WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const EN_MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
const EN_MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function isZhLocale(locale: string): boolean {
  return locale.trim().toLowerCase().startsWith("zh");
}

/**
 * Formats an ISO calendar date (`YYYY-MM-DD`) into a concise localized header title.
 * Uses deterministic formatting for `zh*` locales (`12月8日 · 周二`) so Android Hermes
 * builds without full ICU never fall back to English date strings.
 */
export function formatDailyHeaderDate(isoDate: string, locale: string): string {
  const date = parseIsoToLocalCalendarDate(isoDate);
  if (isZhLocale(locale)) {
    const weekday = ZH_WEEKDAYS[date.getDay()] ?? ZH_WEEKDAYS[0];
    return `${date.getMonth() + 1}月${date.getDate()}日 · ${weekday}`;
  }
  const fallbackMonth = EN_MONTHS_SHORT[date.getMonth()] ?? EN_MONTHS_SHORT[0];
  const fallbackWeekday = EN_WEEKDAYS_SHORT[date.getDay()] ?? EN_WEEKDAYS_SHORT[0];
  return `${fallbackMonth} ${date.getDate()} · ${fallbackWeekday}`;
}

/**
 * Formats a localized weekday header (`周日..周六` for `zh*`, `Sun..Sat` for `en*`)
 * deterministically without depending on Hermes ICU weekday data.
 */
export function formatWeekdayShort(weekdayIndex: number, locale: string): string {
  const safeIndex = ((weekdayIndex % 7) + 7) % 7;
  if (isZhLocale(locale)) {
    return ZH_WEEKDAYS[safeIndex] ?? ZH_WEEKDAYS[0];
  }
  return EN_WEEKDAYS_SHORT[safeIndex] ?? EN_WEEKDAYS_SHORT[0];
}

/**
 * Formats `(year, monthIndex0)` for the month picker header deterministically
 * (`2026年12月` for `zh*`, `December 2026` for `en*`).
 */
export function formatMonthYearLabel(
  year: number,
  monthIndex0: number,
  locale: string,
): string {
  const safeMonth0 = ((monthIndex0 % 12) + 12) % 12;
  if (isZhLocale(locale)) {
    return `${year}年${safeMonth0 + 1}月`;
  }
  return `${EN_MONTHS_LONG[safeMonth0] ?? EN_MONTHS_LONG[0]} ${year}`;
}

/**
 * Formats an ISO date (`YYYY-MM-DD`) into a short localized month-day string (`12月5日` / `Dec 5`)
 * deterministically without depending on Hermes ICU data.
 */
export function formatShortCalendarDate(isoDate: string, locale: string): string {
  const date = parseIsoToLocalCalendarDate(isoDate);
  if (isZhLocale(locale)) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  const month = EN_MONTHS_SHORT[date.getMonth()] ?? EN_MONTHS_SHORT[0];
  return `${month} ${date.getDate()}`;
}

export interface DailyTaskDateBadge {
  readonly text: string;
  readonly tone: "todayFlag" | "muted";
}

/**
 * Resolves the Things 3 bare right-aligned task date text (`今日`, overdue date, `明天`, or short date).
 * Completed tasks suppress urgency flags so finished rows stay visually calm.
 */
export function resolveDailyTaskDateBadge(input: {
  readonly dueDate?: string | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly todayDate: string;
  readonly isChecked: boolean;
  readonly locale: string;
  readonly labels: {
    readonly today: string;
    readonly yesterday: string;
    readonly tomorrow: string;
  };
}): DailyTaskDateBadge | null {
  if (input.isChecked) return null;
  const taskDate = input.dueDate ?? input.scheduledDate ?? null;
  if (!taskDate) return null;

  const todayRef = parseIsoToLocalCalendarDate(input.todayDate);
  const yesterdayIso = formatLocalIsoDate(shiftLocalCalendarDate(todayRef, -1));
  const tomorrowIso = formatLocalIsoDate(shiftLocalCalendarDate(todayRef, 1));

  if (taskDate < input.todayDate) {
    return {
      text:
        taskDate === yesterdayIso
          ? input.labels.yesterday
          : formatShortCalendarDate(taskDate, input.locale),
      tone: "todayFlag",
    };
  }
  if (taskDate === input.todayDate) {
    return {
      text: input.labels.today,
      tone: "todayFlag",
    };
  }
  if (taskDate === tomorrowIso) {
    return {
      text: input.labels.tomorrow,
      tone: "muted",
    };
  }
  return {
    text: formatShortCalendarDate(taskDate, input.locale),
    tone: "muted",
  };
}

function resolveTaskPriorityRank(priority: TaskPriority | null | undefined): number {
  if (!priority) return PRIORITY_RANK.none;
  return PRIORITY_RANK[priority];
}

function resolveTaskTargetDate(item: WorkspaceTaskItem): string | null {
  return item.node.scheduledDate ?? item.node.dueDate ?? item.document.dailyDate ?? null;
}

/**
 * Selects up to `limit` (default 5) open focus tasks relevant to `targetIsoDate`:
 * prioritizes overdue and due/scheduled-on-target-day items, then falls back to top active tasks.
 */
export function selectDailyFocusTasks(
  tasks: readonly WorkspaceTaskItem[],
  targetIsoDate: string,
  limit = 5,
): readonly WorkspaceTaskItem[] {
  const openTasks = tasks.filter((item) => item.node.checked !== true);
  if (openTasks.length === 0 || limit <= 0) {
    return [];
  }

  const scored = openTasks.map((item) => {
    const date = resolveTaskTargetDate(item);
    let urgencyBucket = 3;
    if (date !== null && date < targetIsoDate) {
      urgencyBucket = 0; // overdue
    } else if (date === targetIsoDate) {
      urgencyBucket = 1; // due or scheduled for selected day
    } else if (date !== null) {
      urgencyBucket = 2; // upcoming dated task
    }
    return {
      item,
      urgencyBucket,
      priorityRank: resolveTaskPriorityRank(item.node.priority),
      targetDate: date ?? "9999-12-31",
    };
  });

  const dueOrOverdue = scored.filter((entry) => entry.urgencyBucket <= 1);
  const pool = dueOrOverdue.length > 0 ? dueOrOverdue : scored;

  pool.sort((a, b) => {
    if (a.urgencyBucket !== b.urgencyBucket) return a.urgencyBucket - b.urgencyBucket;
    if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
    if (a.targetDate !== b.targetDate) return a.targetDate < b.targetDate ? -1 : 1;
    return a.item.node.orderKey < b.item.node.orderKey ? -1 : 1;
  });

  return pool.slice(0, limit).map((entry) => entry.item);
}

function isBlankOutlineNodeContent(node: OutlineNode): boolean {
  return (
    node.contentMarkdown.trim().length === 0 &&
    node.contentText.trim().length === 0 &&
    (!node.noteMarkdown || node.noteMarkdown.trim().length === 0)
  );
}

/**
 * Flattens outline nodes into an ordered display list using `@inkade/core`'s `buildOutlineChildrenMap`,
 * filtering phantom blank leaf nodes (`content.trim().length === 0 && no visible children`) so Daily
 * never renders ghost empty bullet dots, and capping visual indentation depth at `maxVisualDepth` (default 4).
 */
export function flattenDailyOutlineNodes(
  nodes: readonly OutlineNode[],
  options: {
    readonly focusRootId?: OutlineNodeId | null | undefined;
    readonly maxVisualDepth?: number | undefined;
  } = {},
): readonly FlattenedDailyOutlineRow[] {
  const focusRootId = options.focusRootId ?? null;
  const maxVisualDepth = Math.max(0, options.maxVisualDepth ?? 4);
  const childrenMap = buildOutlineChildrenMap(nodes);
  const visibleCache = new Map<OutlineNodeId, boolean>();
  const evaluating = new Set<OutlineNodeId>();

  const hasVisibleSubtree = (node: OutlineNode): boolean => {
    const cached = visibleCache.get(node.id);
    if (cached !== undefined) return cached;
    if (evaluating.has(node.id)) return false;
    evaluating.add(node.id);
    const subChildren = childrenMap.get(node.id) ?? [];
    const visible = !isBlankOutlineNodeContent(node) || subChildren.some(hasVisibleSubtree);
    evaluating.delete(node.id);
    visibleCache.set(node.id, visible);
    return visible;
  };

  const rows: FlattenedDailyOutlineRow[] = [];
  const visited = new Set<OutlineNodeId>();

  const walk = (parentId: OutlineNodeId | null, depth: number): void => {
    const children = childrenMap.get(parentId) ?? [];
    for (const node of children) {
      if (visited.has(node.id)) continue;
      if (!hasVisibleSubtree(node)) continue;
      visited.add(node.id);
      const visibleSubChildren = (childrenMap.get(node.id) ?? []).filter(hasVisibleSubtree);
      rows.push({
        node,
        depth,
        visualDepth: Math.min(depth, maxVisualDepth),
        hasChildren: visibleSubChildren.length > 0,
        childCount: visibleSubChildren.length,
      });
      if (!node.collapsed && visibleSubChildren.length > 0) {
        walk(node.id, depth + 1);
      }
    }
  };

  walk(focusRootId, 0);
  return rows;
}

export interface DailyFocusProgress {
  readonly completed: number;
  readonly total: number;
  readonly ratio: number;
}

/**
 * Collects the set of `YYYY-MM-DD` dates that have at least one non-trashed daily document,
 * driving the 7-day strip presence dots with zero extra network fetches.
 */
export function collectPopulatedDailyDates(
  docs: readonly Pick<DocumentSummary, "dailyDate" | "trashedAt">[],
): Set<string> {
  const populated = new Set<string>();
  for (const doc of docs) {
    if (doc.trashedAt === null && doc.dailyDate) {
      populated.add(doc.dailyDate);
    }
  }
  return populated;
}

/**
 * Computes completed-vs-total progress for today's focus tasks ring, counting overdue + target-day
 * tasks (plus completed tasks dated for `targetIsoDate`) and honoring immediate optimistic checks.
 */
export function computeDailyFocusProgress(
  tasks: readonly WorkspaceTaskItem[],
  targetIsoDate: string,
  optimisticDoneIds: ReadonlySet<string> = new Set(),
): DailyFocusProgress {
  let datedTotal = 0;
  let datedCompleted = 0;

  for (const item of tasks) {
    const targetDate = resolveTaskTargetDate(item);
    if (targetDate === null) continue;
    const taskKey = item.taskId ?? item.node.id;
    const isChecked = item.node.checked === true || optimisticDoneIds.has(taskKey);

    if (targetDate === targetIsoDate) {
      datedTotal += 1;
      if (isChecked) datedCompleted += 1;
    } else if (targetDate < targetIsoDate && item.node.checked !== true) {
      datedTotal += 1;
      if (optimisticDoneIds.has(taskKey)) datedCompleted += 1;
    }
  }

  if (datedTotal > 0) {
    return {
      completed: datedCompleted,
      total: datedTotal,
      ratio: Math.min(1, Math.max(0, datedCompleted / datedTotal)),
    };
  }

  const fallback = selectDailyFocusTasks(tasks, targetIsoDate, 5);
  if (fallback.length === 0) {
    return { completed: 0, total: 0, ratio: 0 };
  }
  let fallbackCompleted = 0;
  for (const item of fallback) {
    const taskKey = item.taskId ?? item.node.id;
    if (optimisticDoneIds.has(taskKey)) {
      fallbackCompleted += 1;
    }
  }
  return {
    completed: fallbackCompleted,
    total: fallback.length,
    ratio: Math.min(1, Math.max(0, fallbackCompleted / fallback.length)),
  };
}

/**
 * Maps mobile connectivity and `SyncEngine` state into the `MobileHeader` sync dot status.
 */
export function resolveMobileSyncDotStatus(input: {
  readonly isOnline: boolean;
  readonly syncPhase?: SyncEnginePhase | null | undefined;
  readonly conflictCount: number;
  readonly isSyncingQueue: boolean;
}): MobileHeaderSyncStatus {
  if (input.conflictCount > 0) {
    return "conflicts";
  }
  if (!input.isOnline || input.syncPhase === "offline") {
    return "offline";
  }
  if (
    input.isSyncingQueue ||
    input.syncPhase === "syncing" ||
    input.syncPhase === "bootstrapping"
  ) {
    return "syncing";
  }
  return "synced";
}
