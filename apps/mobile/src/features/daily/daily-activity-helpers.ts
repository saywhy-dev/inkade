import {
  buildDailyActivityGrid,
  extractLocalIsoDate,
  selectResurfacingCandidates,
  type DailyActivityCell,
  type DailyActivityFallbackDoc,
  type DailyActivityGrid,
  type DailyActivityWeekColumn,
  type DailyHeatmapIntensityLevel,
  type DocumentId,
  type DocumentSummary,
  type RelatedDocumentHit,
} from "@inkade/core";

export { buildDailyActivityGrid, extractLocalIsoDate, selectResurfacingCandidates };

export type HeatmapIntensityLevel = DailyHeatmapIntensityLevel;
export type DailyHeatmapDocInput = DailyActivityFallbackDoc;
export type HeatmapDayCell = DailyActivityCell;
export type HeatmapWeekColumn = DailyActivityWeekColumn;
export type DailyHeatmapGrid = DailyActivityGrid;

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

/**
 * Builds a 12-week x 7-day Sunday-first activity heatmap via `@inkade/core`'s `buildDailyActivityGrid`.
 */
export function build12WeekHeatmapGrid(
  docs: readonly DailyHeatmapDocInput[],
  todayIso: string,
): DailyHeatmapGrid {
  return buildDailyActivityGrid({
    todayIso,
    fallbackDocs: docs,
    weeksCount: 12,
    weekStartsOn: 0,
  });
}

/**
 * Builds the calm Daily Resurfacing candidate pool via `@inkade/core`'s `selectResurfacingCandidates`,
 * prioritizing semantic related hits first and ordering historical fallback notes chronologically.
 */
export function buildResurfacingCandidates(input: {
  readonly relatedHits: readonly RelatedDocumentHit[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly excludeDocumentId?: DocumentId | undefined;
  readonly todayIso: string;
  readonly untitledLabel: string;
}): readonly ResurfacingCandidate[] {
  const ranked = selectResurfacingCandidates({
    dateKey: input.todayIso,
    docs: input.workspaceDocs,
    relatedHits: input.relatedHits,
    excludeDocumentId: input.excludeDocumentId,
    untitledLabel: input.untitledLabel,
    preferHistorical: true,
  });

  const docById = new Map<DocumentId, DocumentSummary>(input.workspaceDocs.map((d) => [d.id, d]));
  const relatedOrder = new Map<DocumentId, number>();
  input.relatedHits.forEach((hit, idx) => {
    if (!relatedOrder.has(hit.documentId)) relatedOrder.set(hit.documentId, idx);
  });

  const ordered = [...ranked].sort((a, b) => {
    const relA = relatedOrder.get(a.documentId);
    const relB = relatedOrder.get(b.documentId);
    if (relA !== undefined && relB !== undefined) return relA - relB;
    if (relA !== undefined) return -1;
    if (relB !== undefined) return 1;
    const createdA = docById.get(a.documentId)?.createdAt ?? a.createdAtIso;
    const createdB = docById.get(b.documentId)?.createdAt ?? b.createdAtIso;
    return createdA.localeCompare(createdB);
  });

  return ordered.map((candidate) => ({
    documentId: candidate.documentId,
    title: candidate.title,
    excerpt: candidate.excerpt,
    createdAtIso: candidate.createdAtIso,
  }));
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
    if (options.keptIds.has(item.documentId)) kept.push(item);
    else rotatable.push(item);
  }

  const pinned = kept.slice(0, maxItems);
  const remainingSlots = Math.max(0, maxItems - pinned.length);

  if (remainingSlots === 0 || rotatable.length === 0) {
    return { visible: pinned, totalEligible: eligible.length, canShuffle: false };
  }

  const safeStep = Math.max(0, Math.floor(options.shuffleStep));
  const startOffset =
    rotatable.length > remainingSlots ? (safeStep * remainingSlots) % rotatable.length : 0;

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
