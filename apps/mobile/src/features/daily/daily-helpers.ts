import {
  buildOutlineChildrenMap,
  DOCUMENT_KINDS,
  type DocumentId,
  type DocumentSummary,
  type OutlineNode,
  type OutlineNodeId,
  type TaskPriority,
} from "@inkade/core";
import type { SyncEnginePhase } from "@inkade/sync-engine";
import type { MobileHeaderSyncStatus } from "../../components/native/index.ts";
import { isTaskRecordDone, type TaskProjectionItem } from "../tasks/task-helpers.ts";

export {
  build12WeekHeatmapGrid,
  buildResurfacingCandidates,
  selectResurfacingBatch,
  type DailyHeatmapDocInput,
  type DailyHeatmapGrid,
  type HeatmapDayCell,
  type HeatmapIntensityLevel,
  type HeatmapWeekColumn,
  type ResurfacingBatchResult,
  type ResurfacingCandidate,
} from "./daily-activity-helpers.ts";

export {
  buildMonthCalendarGrid,
  buildSevenDayStrip,
  formatDailyHeaderDate,
  formatMonthYearLabel,
  formatShortCalendarDate,
  formatWeekdayShort,
  resolveDailyTaskDateBadge,
  shiftCalendarMonth,
  type DailyCalendarCell,
  type DailyStripDay,
  type DailyTaskDateBadge,
} from "./daily-date-helpers.ts";

export interface FlattenedDailyOutlineRow {
  readonly node: OutlineNode;
  readonly depth: number;
  readonly visualDepth: number;
  readonly hasChildren: boolean;
  readonly childCount: number;
}

export interface DailyFocusProgress {
  readonly completed: number;
  readonly total: number;
  readonly ratio: number;
}

const PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = {
  p1: 0,
  p2: 1,
  p3: 2,
  p4: 3,
  none: 4,
};

function resolveTaskPriorityRank(priority: TaskPriority | null | undefined): number {
  return priority ? PRIORITY_RANK[priority] : PRIORITY_RANK.none;
}

function resolveTaskTargetDate(item: TaskProjectionItem): string | null {
  return item.scheduledDate ?? item.dueDate ?? null;
}

/** Selects up to `limit` (default 5) open focus tasks relevant to `targetIsoDate`. */
export function selectDailyFocusTasks(
  tasks: readonly TaskProjectionItem[],
  targetIsoDate: string,
  limit = 5,
): readonly TaskProjectionItem[] {
  const openTasks = tasks.filter((item) => item.trashedAt === null && !isTaskRecordDone(item));
  if (openTasks.length === 0 || limit <= 0) return [];

  const scored = openTasks.map((item) => {
    const date = resolveTaskTargetDate(item);
    let urgencyBucket = 3;
    if (date !== null && date < targetIsoDate) urgencyBucket = 0;
    else if (date === targetIsoDate) urgencyBucket = 1;
    else if (date !== null) urgencyBucket = 2;
    return {
      item,
      urgencyBucket,
      priorityRank: resolveTaskPriorityRank(item.priority),
      targetDate: date ?? "9999-12-31",
    };
  });

  const dueOrOverdue = scored.filter((entry) => entry.urgencyBucket <= 1);
  const pool = dueOrOverdue.length > 0 ? dueOrOverdue : scored;
  pool.sort((a, b) => {
    if (a.urgencyBucket !== b.urgencyBucket) return a.urgencyBucket - b.urgencyBucket;
    if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
    if (a.targetDate !== b.targetDate) return a.targetDate < b.targetDate ? -1 : 1;
    return a.item.orderKey < b.item.orderKey ? -1 : 1;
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
 * filtering phantom blank leaf nodes and capping visual indentation depth at `maxVisualDepth`.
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
    for (const node of childrenMap.get(parentId) ?? []) {
      if (visited.has(node.id) || !hasVisibleSubtree(node)) continue;
      visited.add(node.id);
      const visibleSubChildren = (childrenMap.get(node.id) ?? []).filter(hasVisibleSubtree);
      rows.push({
        node,
        depth,
        visualDepth: Math.min(depth, maxVisualDepth),
        hasChildren: visibleSubChildren.length > 0,
        childCount: visibleSubChildren.length,
      });
      if (!node.collapsed && visibleSubChildren.length > 0) walk(node.id, depth + 1);
    }
  };

  walk(focusRootId, 0);
  return rows;
}

/** Collects the set of `YYYY-MM-DD` dates that have at least one non-trashed daily document. */
export function collectPopulatedDailyDates(
  docs: readonly Pick<DocumentSummary, "dailyDate" | "trashedAt">[],
): Set<string> {
  const populated = new Set<string>();
  for (const doc of docs) {
    if (doc.trashedAt === null && doc.dailyDate) populated.add(doc.dailyDate);
  }
  return populated;
}

export interface DailyRolloverSourceDoc {
  readonly id: DocumentId;
  readonly dailyDate: string;
}

/** Finds the most recent non-trashed daily outline document strictly preceding `targetIsoDate`. */
export function findPreviousDailyOutlineDoc(
  docs: readonly Pick<DocumentSummary, "id" | "kind" | "dailyDate" | "trashedAt">[],
  targetIsoDate: string,
): DailyRolloverSourceDoc | null {
  let best: DailyRolloverSourceDoc | null = null;
  for (const doc of docs) {
    if (doc.trashedAt !== null || doc.kind !== DOCUMENT_KINDS.byKey.Outline || !doc.dailyDate) continue;
    if (doc.dailyDate >= targetIsoDate) continue;
    if (!best || doc.dailyDate > best.dailyDate) {
      best = { id: doc.id, dailyDate: doc.dailyDate };
    }
  }
  return best;
}

/** Selects unrolled, incomplete outline todo nodes eligible for rollover to Today. */
export function selectRolloverTodoNodes(nodes: readonly OutlineNode[]): readonly OutlineNode[] {
  return nodes.filter(
    (node) => node.deletedAt === null && node.checked === false && !node.rolledOverToDocId,
  );
}

const DAILY_ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;

/**
 * Appends a single `[[YYYY-MM-DD]]` origin backlink when manually carrying an outline todo
 * forward to Today, without duplicating an existing marker.
 */
export function appendDailyOriginBacklink(
  markdown: string,
  sourceDate: string | null | undefined,
): string {
  if (typeof sourceDate !== "string") return markdown;
  const match = DAILY_ISO_DATE_PREFIX_RE.exec(sourceDate.trim());
  const isoDate = match?.[1];
  if (!isoDate) return markdown;
  const token = `[[${isoDate}]]`;
  if (markdown.includes(token)) return markdown;
  const trimmed = markdown.trimEnd();
  if (!trimmed) return token;
  return `${trimmed} (${token})`;
}

/** Computes completed-vs-total progress for today's focus tasks ring. */
export function computeDailyFocusProgress(
  tasks: readonly TaskProjectionItem[],
  targetIsoDate: string,
  optimisticDoneIds: ReadonlySet<string> = new Set(),
): DailyFocusProgress {
  let datedTotal = 0;
  let datedCompleted = 0;

  for (const item of tasks) {
    if (item.trashedAt !== null) continue;
    const targetDate = resolveTaskTargetDate(item);
    if (targetDate === null) continue;
    const taskKey = item.id;
    const itemDone = isTaskRecordDone(item);
    const isChecked = itemDone || optimisticDoneIds.has(taskKey);

    if (targetDate === targetIsoDate) {
      datedTotal += 1;
      if (isChecked) datedCompleted += 1;
    } else if (targetDate < targetIsoDate && !itemDone) {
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
  if (fallback.length === 0) return { completed: 0, total: 0, ratio: 0 };
  let fallbackCompleted = 0;
  for (const item of fallback) {
    if (optimisticDoneIds.has(item.id)) fallbackCompleted += 1;
  }
  return {
    completed: fallbackCompleted,
    total: fallback.length,
    ratio: Math.min(1, Math.max(0, fallbackCompleted / fallback.length)),
  };
}

/** Maps mobile connectivity and `SyncEngine` state into the `MobileHeader` sync dot status. */
export function resolveMobileSyncDotStatus(input: {
  readonly isOnline: boolean;
  readonly syncPhase?: SyncEnginePhase | null | undefined;
  readonly conflictCount: number;
  readonly isSyncingQueue: boolean;
}): MobileHeaderSyncStatus {
  if (input.conflictCount > 0) return "conflicts";
  if (!input.isOnline || input.syncPhase === "offline") return "offline";
  if (
    input.isSyncingQueue ||
    input.syncPhase === "syncing" ||
    input.syncPhase === "bootstrapping"
  ) {
    return "syncing";
  }
  return "synced";
}
