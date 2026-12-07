import {
  buildOutlineChildrenMap,
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
  shiftLocalCalendarDate,
  type OutlineNode,
  type OutlineNodeId,
  type TaskPriority,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { SyncEnginePhase } from "@inkade/sync-engine";
import type { MobileHeaderSyncStatus } from "../../components/native/index.ts";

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
 * Builds a 6-week (42-cell) Sunday-first month calendar grid for the native date picker sheet.
 */
export function buildMonthCalendarGrid(
  year: number,
  monthIndex0: number,
  selectedIsoDate: string,
  todayIsoDate: string,
): readonly DailyCalendarCell[] {
  const firstOfMonth = new Date(year, monthIndex0, 1);
  const startOffset = firstOfMonth.getDay();
  const gridStart = new Date(year, monthIndex0, 1 - startOffset);
  const cells: DailyCalendarCell[] = [];

  for (let index = 0; index < 42; index += 1) {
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

/**
 * Formats an ISO calendar date (`YYYY-MM-DD`) into a concise localized header title.
 */
export function formatDailyHeaderDate(isoDate: string, locale: string): string {
  const date = parseIsoToLocalCalendarDate(isoDate);
  try {
    return new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      weekday: "short",
    }).format(date);
  } catch {
    return isoDate;
  }
}

/**
 * Formats a localized single/short weekday header using a fixed Sunday-anchored reference week.
 */
export function formatWeekdayShort(weekdayIndex: number, locale: string): string {
  const safeIndex = ((weekdayIndex % 7) + 7) % 7;
  // 2026-01-04 is a Sunday in local calendar math
  const refDate = new Date(2026, 0, 4 + safeIndex);
  try {
    return new Intl.DateTimeFormat(locale, { weekday: "narrow" }).format(refDate);
  } catch {
    return String(safeIndex + 1);
  }
}

/**
 * Formats `(year, monthIndex0)` for the month picker header.
 */
export function formatMonthYearLabel(
  year: number,
  monthIndex0: number,
  locale: string,
): string {
  const refDate = new Date(year, monthIndex0, 1);
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "long",
    }).format(refDate);
  } catch {
    return `${year}-${String(monthIndex0 + 1).padStart(2, "0")}`;
  }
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

/**
 * Flattens outline nodes into an ordered display list using `@inkade/core`'s `buildOutlineChildrenMap`,
 * capping visual indentation depth at `maxVisualDepth` (default 4) for readable mobile layouts.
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
  const rows: FlattenedDailyOutlineRow[] = [];
  const visited = new Set<OutlineNodeId>();

  const walk = (parentId: OutlineNodeId | null, depth: number): void => {
    const children = childrenMap.get(parentId) ?? [];
    for (const node of children) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const subChildren = childrenMap.get(node.id) ?? [];
      rows.push({
        node,
        depth,
        visualDepth: Math.min(depth, maxVisualDepth),
        hasChildren: subChildren.length > 0,
        childCount: subChildren.length,
      });
      if (!node.collapsed && subChildren.length > 0) {
        walk(node.id, depth + 1);
      }
    }
  };

  walk(focusRootId, 0);
  return rows;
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
