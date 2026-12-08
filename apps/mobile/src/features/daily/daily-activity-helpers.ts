import {
  formatLocalIsoDate,
  isValidDailyDate,
  parseIsoToLocalCalendarDate,
  resolveDocumentDisplayTitle,
  shiftLocalCalendarDate,
  stripLeadingDuplicateExcerptTitle,
  type DocumentId,
  type DocumentSummary,
  type RelatedDocumentHit,
} from "@inkade/core";

export type HeatmapIntensityLevel = 0 | 1 | 2 | 3 | 4;

export interface DailyHeatmapDocInput {
  readonly dailyDate?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly trashedAt?: string | null | undefined;
}

export interface HeatmapDayCell {
  readonly isoDate: string;
  readonly count: number;
  readonly level: HeatmapIntensityLevel;
  readonly isToday: boolean;
  readonly isFuture: boolean;
  readonly dayOfWeek: number;
}

export interface HeatmapWeekColumn {
  readonly weekIndex: number;
  readonly days: readonly HeatmapDayCell[];
}

export interface DailyHeatmapGrid {
  readonly weeks: readonly HeatmapWeekColumn[];
  readonly activeDays: number;
  readonly maxCount: number;
  readonly startDate: string;
  readonly endDate: string;
}

export interface ResurfacingCandidate {
  readonly documentId: DocumentId;
  readonly title: string;
  readonly excerpt: string;
  readonly createdAtIso: string;
}

export interface ResurfacingBatchResult {
  readonly visible: readonly ResurfacingCandidate[];
  readonly totalEligible: number;
  readonly canShuffle: boolean;
}

const HEATMAP_WEEKS_COUNT = 12;
const DAYS_PER_WEEK = 7;

/**
 * Extracts a local `YYYY-MM-DD` calendar date from either a plain ISO date string or an ISO timestamp.
 */
export function extractLocalIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isValidDailyDate(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return formatLocalIsoDate(parsed);
}

function resolveHeatmapLevel(count: number): HeatmapIntensityLevel {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count === 2) return 2;
  if (count <= 4) return 3;
  return 4;
}

/**
 * Builds a Flomo-inspired 12-week x 7-day Sunday-first activity heatmap ending on the week
 * containing `todayIso`, counting non-trashed synced document creation/update/daily activity.
 */
export function build12WeekHeatmapGrid(
  docs: readonly DailyHeatmapDocInput[],
  todayIso: string,
): DailyHeatmapGrid {
  const todayDate = parseIsoToLocalCalendarDate(todayIso);
  const normalizedToday = formatLocalIsoDate(todayDate);
  const currentWeekSunday = shiftLocalCalendarDate(todayDate, -todayDate.getDay());
  const gridStart = shiftLocalCalendarDate(currentWeekSunday, -(HEATMAP_WEEKS_COUNT - 1) * DAYS_PER_WEEK);

  const countsByDate = new Map<string, number>();
  for (const doc of docs) {
    if (doc.trashedAt !== null && doc.trashedAt !== undefined) continue;
    const docDates = new Set<string>();
    const daily = extractLocalIsoDate(doc.dailyDate);
    if (daily) docDates.add(daily);
    const created = extractLocalIsoDate(doc.createdAt);
    if (created) docDates.add(created);
    const updated = extractLocalIsoDate(doc.updatedAt);
    if (updated) docDates.add(updated);

    for (const dateKey of docDates) {
      countsByDate.set(dateKey, (countsByDate.get(dateKey) ?? 0) + 1);
    }
  }

  const weeks: HeatmapWeekColumn[] = [];
  let activeDays = 0;
  let maxCount = 0;

  for (let weekIndex = 0; weekIndex < HEATMAP_WEEKS_COUNT; weekIndex += 1) {
    const days: HeatmapDayCell[] = [];
    for (let dayOfWeek = 0; dayOfWeek < DAYS_PER_WEEK; dayOfWeek += 1) {
      const offset = weekIndex * DAYS_PER_WEEK + dayOfWeek;
      const date = shiftLocalCalendarDate(gridStart, offset);
      const isoDate = formatLocalIsoDate(date);
      const isFuture = isoDate > normalizedToday;
      const count = isFuture ? 0 : (countsByDate.get(isoDate) ?? 0);
      if (count > 0) {
        activeDays += 1;
        if (count > maxCount) maxCount = count;
      }
      days.push({
        isoDate,
        count,
        level: resolveHeatmapLevel(count),
        isToday: isoDate === normalizedToday,
        isFuture,
        dayOfWeek,
      });
    }
    weeks.push({ weekIndex, days });
  }

  const startDate = weeks[0]?.days[0]?.isoDate ?? normalizedToday;
  const lastWeek = weeks[weeks.length - 1];
  const endDate = lastWeek?.days[lastWeek.days.length - 1]?.isoDate ?? normalizedToday;

  return {
    weeks,
    activeDays,
    maxCount,
    startDate,
    endDate,
  };
}

/**
 * Builds the calm Daily Resurfacing candidate pool from semantic related hits + older synced notes,
 * resolving each candidate's original creation date (`YYYY-MM-DD`), stripping duplicate leading
 * titles from excerpts, and preferring genuinely older historical notes over same-day notes
 * (falling back to same-day notes only when zero older historical notes exist).
 */
export function buildResurfacingCandidates(input: {
  readonly relatedHits: readonly RelatedDocumentHit[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly excludeDocumentId?: DocumentId | undefined;
  readonly todayIso: string;
  readonly untitledLabel: string;
}): readonly ResurfacingCandidate[] {
  const docById = new Map<string, DocumentSummary>();
  for (const doc of input.workspaceDocs) {
    docById.set(doc.id, doc);
  }

  const seen = new Set<string>();
  const historicalCandidates: ResurfacingCandidate[] = [];
  const sameDayFallbackCandidates: ResurfacingCandidate[] = [];

  const pushCandidate = (
    candidate: ResurfacingCandidate,
    createdDateIso: string | null,
    updatedDateIso: string | null,
  ): void => {
    const isSameDay = createdDateIso === input.todayIso || updatedDateIso === input.todayIso;
    if (isSameDay) {
      sameDayFallbackCandidates.push(candidate);
    } else {
      historicalCandidates.push(candidate);
    }
  };

  for (const hit of input.relatedHits) {
    if (hit.documentId === input.excludeDocumentId || seen.has(hit.documentId)) continue;
    const matchedDoc = docById.get(hit.documentId);
    if (matchedDoc && (matchedDoc.trashedAt !== null || matchedDoc.dailyDate === input.todayIso)) {
      continue;
    }
    seen.add(hit.documentId);
    const createdDateIso =
      extractLocalIsoDate(matchedDoc?.createdAt) ??
      extractLocalIsoDate(matchedDoc?.dailyDate) ??
      extractLocalIsoDate(hit.updatedAt);
    const updatedDateIso =
      extractLocalIsoDate(matchedDoc?.updatedAt) ?? extractLocalIsoDate(hit.updatedAt);
    const title = hit.title.trim() || input.untitledLabel;
    pushCandidate(
      {
        documentId: hit.documentId,
        title,
        excerpt: stripLeadingDuplicateExcerptTitle(hit.excerpt, title),
        createdAtIso: createdDateIso ?? input.todayIso,
      },
      createdDateIso,
      updatedDateIso,
    );
  }

  const olderWorkspaceDocs = input.workspaceDocs
    .filter((doc) => {
      if (doc.trashedAt !== null) return false;
      if (doc.id === input.excludeDocumentId || seen.has(doc.id)) return false;
      if (doc.dailyDate === input.todayIso) return false;
      return true;
    })
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  for (const doc of olderWorkspaceDocs) {
    seen.add(doc.id);
    const createdDateIso =
      extractLocalIsoDate(doc.dailyDate) ??
      extractLocalIsoDate(doc.createdAt) ??
      extractLocalIsoDate(doc.updatedAt);
    const updatedDateIso = extractLocalIsoDate(doc.updatedAt);
    const title = resolveDocumentDisplayTitle(doc, input.untitledLabel);
    pushCandidate(
      {
        documentId: doc.id,
        title,
        excerpt: stripLeadingDuplicateExcerptTitle(doc.excerpt, title),
        createdAtIso: createdDateIso ?? input.todayIso,
      },
      createdDateIso,
      updatedDateIso,
    );
  }

  return historicalCandidates.length > 0 ? historicalCandidates : sameDayFallbackCandidates;
}

/**
 * Selects a quiet batch of `<= maxItems` (default 3) resurfacing items with deterministic
 * 1-tap shuffle rotation, keeping session-kept cards pinned and omitting session-snoozed cards.
 */
export function selectResurfacingBatch(
  candidates: readonly ResurfacingCandidate[],
  options: {
    readonly shuffleStep: number;
    readonly snoozedIds: ReadonlySet<string>;
    readonly keptIds: ReadonlySet<string>;
    readonly maxItems?: number | undefined;
  },
): ResurfacingBatchResult {
  const maxItems = Math.max(1, Math.min(3, options.maxItems ?? 3));
  const eligible = candidates.filter((item) => !options.snoozedIds.has(item.documentId));

  if (eligible.length === 0) {
    return { visible: [], totalEligible: 0, canShuffle: false };
  }

  const kept: ResurfacingCandidate[] = [];
  const rotatable: ResurfacingCandidate[] = [];
  for (const item of eligible) {
    if (options.keptIds.has(item.documentId)) {
      kept.push(item);
    } else {
      rotatable.push(item);
    }
  }

  const pinned = kept.slice(0, maxItems);
  const remainingSlots = Math.max(0, maxItems - pinned.length);

  if (remainingSlots === 0 || rotatable.length === 0) {
    return {
      visible: pinned,
      totalEligible: eligible.length,
      canShuffle: false,
    };
  }

  const safeStep = Math.max(0, Math.floor(options.shuffleStep));
  const startOffset =
    rotatable.length > remainingSlots
      ? (safeStep * remainingSlots) % rotatable.length
      : 0;

  const picked: ResurfacingCandidate[] = [...pinned];
  for (let i = 0; i < Math.min(remainingSlots, rotatable.length); i += 1) {
    const item = rotatable[(startOffset + i) % rotatable.length];
    if (item) picked.push(item);
  }

  return {
    visible: picked,
    totalEligible: eligible.length,
    canShuffle: rotatable.length > remainingSlots,
  };
}
