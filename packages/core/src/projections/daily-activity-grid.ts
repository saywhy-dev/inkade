import {
  formatLocalIsoDate,
  parseIsoToLocalCalendarDate,
  shiftLocalCalendarDate,
} from "../dates.ts";
import { isValidDailyDate, type DocumentId } from "../ids.ts";

export type DailyHeatmapIntensityLevel = 0 | 1 | 2 | 3 | 4;
export type DailyActivityWeekStart = 0 | 1;

export interface DailyActivitySourceEntry {
  readonly date: string;
  readonly documentId?: DocumentId | null | undefined;
  readonly nodeCount: number;
  readonly openTaskCount?: number | undefined;
  readonly completedTaskCount?: number | undefined;
}

export interface DailyActivityFallbackDoc {
  readonly dailyDate?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly trashedAt?: string | null | undefined;
}

export interface DailyActivityCell {
  readonly isoDate: string;
  readonly count: number;
  readonly openTaskCount: number;
  readonly completedTaskCount: number;
  readonly documentId: DocumentId | null;
  readonly level: DailyHeatmapIntensityLevel;
  readonly isToday: boolean;
  readonly isFuture: boolean;
  readonly dayOfWeek: number;
  readonly columnRow: number;
}

export interface DailyActivityWeekColumn {
  readonly weekIndex: number;
  readonly days: readonly DailyActivityCell[];
}

export interface DailyActivityGrid {
  readonly weeks: readonly DailyActivityWeekColumn[];
  readonly weekStartsOn: DailyActivityWeekStart;
  readonly activeDays: number;
  readonly maxCount: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly source: "dailyActivity" | "documents" | "empty";
}

export interface BuildDailyActivityGridOptions {
  readonly todayIso: string;
  readonly dailyActivity?: readonly DailyActivitySourceEntry[] | undefined;
  readonly fallbackDocs?: readonly DailyActivityFallbackDoc[] | undefined;
  readonly weeksCount?: number | undefined;
  readonly weekStartsOn?: DailyActivityWeekStart | undefined;
}

const DAYS_PER_WEEK = 7;
const DEFAULT_WEEKS_COUNT = 12;

/** Extracts a local `YYYY-MM-DD` calendar date from a plain ISO date or ISO timestamp. */
export function extractLocalIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isValidDailyDate(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : formatLocalIsoDate(parsed);
}

function resolveHeatmapLevel(count: number): DailyHeatmapIntensityLevel {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count === 2) return 2;
  if (count <= 4) return 3;
  return 4;
}

function resolveActivityMap(options: BuildDailyActivityGridOptions): {
  readonly source: DailyActivityGrid["source"];
  readonly map: Map<string, DailyActivitySourceEntry>;
} {
  const map = new Map<string, DailyActivitySourceEntry>();
  if (options.dailyActivity && options.dailyActivity.length > 0) {
    for (const entry of options.dailyActivity) {
      const dateKey = extractLocalIsoDate(entry.date);
      if (dateKey) map.set(dateKey, entry);
    }
    return { source: "dailyActivity", map };
  }
  if (!options.fallbackDocs || options.fallbackDocs.length === 0) {
    return { source: "empty", map };
  }
  const counts = new Map<string, number>();
  for (const doc of options.fallbackDocs) {
    if (doc.trashedAt !== null && doc.trashedAt !== undefined) continue;
    const dates = new Set<string>();
    for (const raw of [doc.dailyDate, doc.createdAt, doc.updatedAt]) {
      const iso = extractLocalIsoDate(raw);
      if (iso) dates.add(iso);
    }
    for (const dateKey of dates) {
      counts.set(dateKey, (counts.get(dateKey) ?? 0) + 1);
    }
  }
  for (const [date, nodeCount] of counts.entries()) {
    map.set(date, { date, nodeCount, openTaskCount: 0, completedTaskCount: 0, documentId: null });
  }
  return { source: "documents", map };
}

/**
 * Builds an N-week x 7-day activity grid supporting Sunday (`0`) or Monday (`1`) week starts,
 * preferring authoritative `dailyActivity` entries and falling back to local document dates offline.
 */
export function buildDailyActivityGrid(options: BuildDailyActivityGridOptions): DailyActivityGrid {
  const weeksCount = Math.max(1, Math.min(53, Math.floor(options.weeksCount ?? DEFAULT_WEEKS_COUNT)));
  const weekStartsOn: DailyActivityWeekStart = options.weekStartsOn === 1 ? 1 : 0;
  const todayDate = parseIsoToLocalCalendarDate(options.todayIso);
  const normalizedToday = formatLocalIsoDate(todayDate);
  const offsetFromWeekStart = (todayDate.getDay() - weekStartsOn + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  const currentWeekStart = shiftLocalCalendarDate(todayDate, -offsetFromWeekStart);
  const gridStart = shiftLocalCalendarDate(currentWeekStart, -(weeksCount - 1) * DAYS_PER_WEEK);
  const { source, map: activityByDate } = resolveActivityMap(options);

  const weeks: DailyActivityWeekColumn[] = [];
  let activeDays = 0;
  let maxCount = 0;

  for (let weekIndex = 0; weekIndex < weeksCount; weekIndex += 1) {
    const days: DailyActivityCell[] = [];
    for (let columnRow = 0; columnRow < DAYS_PER_WEEK; columnRow += 1) {
      const date = shiftLocalCalendarDate(gridStart, weekIndex * DAYS_PER_WEEK + columnRow);
      const isoDate = formatLocalIsoDate(date);
      const isFuture = isoDate > normalizedToday;
      const entry = isFuture ? undefined : activityByDate.get(isoDate);
      const count = entry ? Math.max(0, Math.floor(entry.nodeCount)) : 0;
      if (count > 0) {
        activeDays += 1;
        if (count > maxCount) maxCount = count;
      }
      days.push({
        isoDate,
        count,
        openTaskCount: entry?.openTaskCount ?? 0,
        completedTaskCount: entry?.completedTaskCount ?? 0,
        documentId: entry?.documentId ?? null,
        level: resolveHeatmapLevel(count),
        isToday: isoDate === normalizedToday,
        isFuture,
        dayOfWeek: date.getDay(),
        columnRow,
      });
    }
    weeks.push({ weekIndex, days });
  }

  const startDate = weeks[0]?.days[0]?.isoDate ?? normalizedToday;
  const lastWeek = weeks[weeks.length - 1];
  const endDate = lastWeek?.days[lastWeek.days.length - 1]?.isoDate ?? normalizedToday;
  return { weeks, weekStartsOn, activeDays, maxCount, startDate, endDate, source };
}
