import {
  selectResurfacingCandidates,
  type DocumentId,
  type DocumentSummary,
} from "@inkade/core";

export type SerendipityDocCandidate = Pick<
  DocumentSummary,
  | "id"
  | "title"
  | "kind"
  | "tags"
  | "excerpt"
  | "pinned"
  | "trashedAt"
  | "createdAt"
  | "updatedAt"
  | "dailyDate"
> & {
  readonly contentText?: string | undefined;
};

export type SerendipityReason = "thematic" | "aged" | "pinned" | "tagged" | "random";

export interface SerendipityPick<
  TDoc extends SerendipityDocCandidate = SerendipityDocCandidate,
> {
  readonly doc: TDoc;
  readonly ageDays: number;
  readonly reason: SerendipityReason;
}

export interface PickDailySerendipityOptions {
  readonly dateKey: string;
  readonly seedOffset?: number | undefined;
  readonly limit?: number | undefined;
  readonly excludeIds?: ReadonlySet<DocumentId | string> | undefined;
  readonly themeHints?: readonly string[] | undefined;
  readonly nowMs?: number | undefined;
}

/**
 * Deterministically selects a small batch of existing non-empty workspace notes
 * for daily serendipity review via `@inkade/core`'s shared `selectResurfacingCandidates`.
 */
export function pickDailySerendipityDocs<TDoc extends SerendipityDocCandidate>(
  docs: readonly TDoc[],
  options: PickDailySerendipityOptions,
): readonly SerendipityPick<TDoc>[] {
  const limit = Math.max(0, options.limit ?? 3);
  if (limit === 0 || docs.length === 0) return [];

  const docById = new Map<DocumentId, TDoc>(docs.map((doc) => [doc.id, doc]));
  const candidates = selectResurfacingCandidates({
    dateKey: options.dateKey,
    docs,
    excludeIds: options.excludeIds,
    themeHints: options.themeHints,
    seedOffset: options.seedOffset,
    limit,
    nowMs: options.nowMs,
    requireMeaningfulBody: true,
    preferHistorical: false,
  });

  const picks: SerendipityPick<TDoc>[] = [];
  for (const candidate of candidates) {
    const doc = docById.get(candidate.documentId);
    if (!doc) continue;
    picks.push({
      doc,
      ageDays: candidate.ageDays,
      reason: candidate.reason === "related" ? "thematic" : candidate.reason,
    });
  }
  return picks;
}
