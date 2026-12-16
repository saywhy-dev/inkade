import { isSystemInternalDocument, resolveDocumentDisplayTitle } from "../document-text.ts";
import type { DocumentId } from "../ids.ts";
import { stripLeadingDuplicateExcerptTitle } from "../markdown/inline-tokenizer.ts";
import type { DocumentSummary, RelatedDocumentHit } from "../types/index.ts";
import { fnv1a32 } from "../utils/hash.ts";
import { extractLocalIsoDate } from "./daily-activity-grid.ts";

export {
  buildDailyActivityGrid,
  extractLocalIsoDate,
  type BuildDailyActivityGridOptions,
  type DailyActivityCell,
  type DailyActivityFallbackDoc,
  type DailyActivityGrid,
  type DailyActivitySourceEntry,
  type DailyActivityWeekColumn,
  type DailyActivityWeekStart,
  type DailyHeatmapIntensityLevel,
} from "./daily-activity-grid.ts";

export type ResurfacingReason = "related" | "thematic" | "aged" | "pinned" | "tagged" | "random";

export type ResurfacingDocCandidate = Pick<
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
  readonly visibility?: DocumentSummary["visibility"];
  readonly spaceId?: DocumentSummary["spaceId"];
  readonly contentText?: string | undefined;
};

export interface DailyResurfacingCandidate {
  readonly documentId: DocumentId;
  readonly title: string;
  readonly excerpt: string;
  readonly createdAtIso: string;
  readonly ageDays: number;
  readonly reason: ResurfacingReason;
  readonly score: number;
  readonly isRelated: boolean;
  readonly isSameDay: boolean;
}

export interface SelectResurfacingCandidatesOptions {
  readonly dateKey: string;
  readonly docs: readonly ResurfacingDocCandidate[];
  readonly relatedHits?: readonly RelatedDocumentHit[] | undefined;
  readonly excludeIds?: ReadonlySet<DocumentId | string> | undefined;
  readonly excludeDocumentId?: DocumentId | undefined;
  readonly themeHints?: readonly string[] | undefined;
  readonly seedOffset?: number | undefined;
  readonly limit?: number | undefined;
  readonly nowMs?: number | undefined;
  readonly untitledLabel?: string | undefined;
  readonly requireMeaningfulBody?: boolean | undefined;
  readonly preferHistorical?: boolean | undefined;
}

const MS_PER_DAY = 86_400_000;

function classifyResurfacingReason(
  isRelated: boolean,
  thematicMatches: number,
  pinned: boolean,
  ageDays: number,
  hasTags: boolean,
): ResurfacingReason {
  if (isRelated) return "related";
  if (thematicMatches > 0) return "thematic";
  if (pinned) return "pinned";
  if (ageDays >= 3) return "aged";
  if (hasTags) return "tagged";
  return "random";
}

function scoreResurfacingCandidate(
  documentId: DocumentId,
  doc: ResurfacingDocCandidate | undefined,
  hit: RelatedDocumentHit | undefined,
  ctx: {
    readonly dateKey: string;
    readonly refMs: number;
    readonly seedOffset: number;
    readonly untitledLabel: string;
    readonly normalizedHints: readonly string[];
  },
): DailyResurfacingCandidate {
  const title = doc
    ? resolveDocumentDisplayTitle(doc, ctx.untitledLabel)
    : hit?.title.trim() || ctx.untitledLabel;
  const excerpt = stripLeadingDuplicateExcerptTitle(doc?.excerpt || hit?.excerpt || "", title);
  const tags = doc?.tags ?? hit?.tags ?? [];
  const updatedIso = doc?.updatedAt ?? hit?.updatedAt ?? `${ctx.dateKey}T00:00:00Z`;
  const createdDateIso =
    extractLocalIsoDate(doc?.dailyDate) ??
    extractLocalIsoDate(doc?.createdAt) ??
    extractLocalIsoDate(updatedIso);
  const updatedDateIso = extractLocalIsoDate(updatedIso);
  const updatedMs = Date.parse(updatedIso);
  const ageDays = Number.isFinite(updatedMs)
    ? Math.max(0, Math.floor((ctx.refMs - updatedMs) / MS_PER_DAY))
    : 0;
  const haystack = `${title} ${tags.join(" ")} ${excerpt}`.toLowerCase();
  const thematicMatches = ctx.normalizedHints.filter((hint) => haystack.includes(hint)).length;
  const isRelated = hit !== undefined;
  const similarity =
    isRelated && Number.isFinite(hit.similarity) ? Math.max(0, Math.min(1, hit.similarity)) : 0;
  const score =
    (isRelated ? 0.8 + similarity * 0.4 : 0) +
    (thematicMatches > 0 ? Math.min(0.6, 0.35 + thematicMatches * 0.1) : 0) +
    (ageDays >= 3 ? 0.25 : 0) +
    (doc?.pinned ? 0.15 : 0) +
    (tags.length > 0 ? 0.1 : 0) +
    (fnv1a32(`${ctx.dateKey}:${ctx.seedOffset}:${documentId}`) % 1000) / 1000;

  return {
    documentId,
    title,
    excerpt,
    createdAtIso: createdDateIso ?? ctx.dateKey,
    ageDays,
    reason: classifyResurfacingReason(
      isRelated,
      thematicMatches,
      doc?.pinned === true,
      ageDays,
      tags.length > 0,
    ),
    score,
    isRelated,
    isSameDay: createdDateIso === ctx.dateKey || updatedDateIso === ctx.dateKey,
  };
}

/**
 * Deterministically ranks resurfacing candidates by fusing semantic related hits with
 * workspace documents using FNV-1a jitter, thematic/pinned/age affinity, and historical preference.
 */
export function selectResurfacingCandidates(
  options: SelectResurfacingCandidatesOptions,
): readonly DailyResurfacingCandidate[] {
  const { dateKey, docs } = options;
  const parsedRef = Date.parse(`${dateKey}T12:00:00Z`);
  const fallbackRef = Number.isFinite(parsedRef) ? parsedRef : Date.now();
  const refMs =
    typeof options.nowMs === "number" && Number.isFinite(options.nowMs)
      ? options.nowMs
      : fallbackRef;
  const requireBody = options.requireMeaningfulBody === true;
  const preferHistorical = options.preferHistorical !== false;
  const ctx = {
    dateKey,
    refMs,
    seedOffset: options.seedOffset ?? 0,
    untitledLabel: options.untitledLabel ?? "Untitled",
    normalizedHints: (options.themeHints ?? [])
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h.length >= 2)
      .slice(0, 20),
  };

  const docById = new Map<string, ResurfacingDocCandidate>(docs.map((doc) => [doc.id, doc]));
  const relatedById = new Map<string, RelatedDocumentHit>();
  for (const hit of options.relatedHits ?? []) {
    const prev = relatedById.get(hit.documentId);
    if (!prev || hit.similarity > prev.similarity) relatedById.set(hit.documentId, hit);
  }

  const candidateIds = new Set<DocumentId>([
    ...[...relatedById.values()].map((h) => h.documentId),
    ...docs.map((d) => d.id),
  ]);
  const historical: DailyResurfacingCandidate[] = [];
  const sameDayFallback: DailyResurfacingCandidate[] = [];

  for (const documentId of candidateIds) {
    if (documentId === options.excludeDocumentId || options.excludeIds?.has(documentId)) continue;
    const doc = docById.get(documentId);
    const hit = relatedById.get(documentId);
    if (doc) {
      if (isSystemInternalDocument(doc) || doc.trashedAt !== null || doc.dailyDate === dateKey) {
        continue;
      }
      if (requireBody && (doc.contentText ?? "").trim().length < 24 && doc.excerpt.trim().length < 24) {
        continue;
      }
    } else if (hit && requireBody && hit.excerpt.trim().length < 24) {
      continue;
    }

    const candidate = scoreResurfacingCandidate(documentId, doc, hit, ctx);
    if (preferHistorical && candidate.isSameDay) {
      sameDayFallback.push(candidate);
    } else {
      historical.push(candidate);
    }
  }

  const pool = historical.length > 0 ? historical : sameDayFallback;
  pool.sort((a, b) => b.score - a.score || a.documentId.localeCompare(b.documentId));
  return options.limit !== undefined ? pool.slice(0, Math.max(0, Math.floor(options.limit))) : pool;
}
