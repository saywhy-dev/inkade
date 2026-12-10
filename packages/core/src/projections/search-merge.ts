import { isSystemInternalDocument } from "../document-text.ts";
import { asDocumentId, type DocumentId, type OutlineNodeId, type SpaceId } from "../ids.ts";
import { stripLeadingDuplicateExcerptTitle } from "../markdown/inline-tokenizer.ts";
import type { DocumentKind, DocumentVisibility } from "../types/index.ts";

export type UnifiedSearchSource = "local" | "remote" | "both";

export interface HighlightSegment {
  readonly text: string;
  readonly highlighted: boolean;
}

export interface UnifiedSearchHitInput {
  readonly id?: DocumentId | string | undefined;
  readonly documentId?: DocumentId | string | undefined;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly excerpt?: string | undefined;
  readonly snippet?: string | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly score?: number | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly nodeId?: OutlineNodeId | null | undefined;
}

export interface UnifiedSearchResultItem {
  readonly id: DocumentId;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly excerpt: string;
  readonly titleSegments: readonly HighlightSegment[];
  readonly snippetSegments: readonly HighlightSegment[];
  readonly spaceId: SpaceId | null;
  readonly tags: readonly string[];
  readonly updatedAt: string | null;
  readonly source: UnifiedSearchSource;
  readonly score: number;
  readonly nodeId: OutlineNodeId | null;
}

export interface MergeUnifiedSearchHitsInput {
  readonly localHits: readonly UnifiedSearchHitInput[];
  readonly remoteHits: readonly UnifiedSearchHitInput[];
  readonly query: string;
  readonly kindFilter?: "all" | DocumentKind | undefined;
  readonly spaceIdFilter?: SpaceId | null | undefined;
  readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
  readonly limit?: number | undefined;
}

function extractQueryTerms(query: string): readonly string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const rawTerm of query.trim().split(/\s+/)) {
    const clean = rawTerm.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    terms.push(lower);
  }
  return terms.sort((a, b) => b.length - a.length);
}

function pushSegment(segments: HighlightSegment[], text: string, highlighted: boolean): void {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last && last.highlighted === highlighted) {
    segments[segments.length - 1] = { text: `${last.text}${text}`, highlighted };
    return;
  }
  segments.push({ text, highlighted });
}

function buildCharIndexLowerMap(text: string): {
  readonly lowered: string;
  readonly indexMap: readonly number[];
} {
  let lowered = "";
  const indexMap: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const lowerCh = text.charAt(i).toLowerCase();
    for (let k = 0; k < lowerCh.length; k += 1) {
      indexMap.push(i);
    }
    lowered += lowerCh;
  }
  indexMap.push(text.length);
  return { lowered, indexMap };
}

/**
 * Splits `text` into pure, XSS-free highlight segments matching whitespace-separated `query` terms
 * case-insensitively without constructing dynamic `RegExp` instances or HTML strings.
 * Preserves lossless concatenation: `segments.map(s => s.text).join("") === text`.
 */
export function buildHighlightSegments(text: string, query: string): readonly HighlightSegment[] {
  if (!text) return [];
  const lowerTerms = extractQueryTerms(query);
  if (lowerTerms.length === 0) {
    return [{ text, highlighted: false }];
  }

  const directLower = text.toLowerCase();
  const useIndexMap = directLower.length !== text.length;
  const mapping = useIndexMap ? buildCharIndexLowerMap(text) : null;
  const lowered = mapping ? mapping.lowered : directLower;
  const mapIndex = (pos: number): number => (mapping ? (mapping.indexMap[pos] ?? text.length) : pos);

  const segments: HighlightSegment[] = [];
  let cursor = 0;

  while (cursor < lowered.length) {
    let bestPos = -1;
    let bestLen = 0;

    for (const term of lowerTerms) {
      const pos = lowered.indexOf(term, cursor);
      if (pos === -1) continue;
      if (bestPos === -1 || pos < bestPos || (pos === bestPos && term.length > bestLen)) {
        bestPos = pos;
        bestLen = term.length;
      }
    }

    if (bestPos === -1) {
      pushSegment(segments, text.slice(mapIndex(cursor)), false);
      break;
    }
    if (bestPos > cursor) {
      pushSegment(segments, text.slice(mapIndex(cursor), mapIndex(bestPos)), false);
    }
    pushSegment(segments, text.slice(mapIndex(bestPos), mapIndex(bestPos + bestLen)), true);
    cursor = bestPos + bestLen;
  }

  return segments;
}

/** Formats pure highlight segments into Inkade `==mark==` inline syntax without HTML injection. */
export function formatHighlightSegmentsAsMarkdown(segments: readonly HighlightSegment[]): string {
  return segments.map((seg) => (seg.highlighted ? `==${seg.text}==` : seg.text)).join("");
}

function resolveHitDocumentId(hit: UnifiedSearchHitInput): DocumentId | null {
  const raw = hit.documentId ?? hit.id;
  if (typeof raw !== "string" || !raw.trim()) return null;
  return asDocumentId(raw);
}

function isEligibleHit(hit: UnifiedSearchHitInput): boolean {
  if (isSystemInternalDocument(hit)) return false;
  if (typeof hit.trashedAt === "string" && hit.trashedAt.length > 0) return false;
  return true;
}

function normalizeScore(score: number | undefined): number {
  if (typeof score !== "number" || !Number.isFinite(score)) return 0;
  return Math.max(0, score);
}

function computeFusedScore(localScore: number, remoteScore: number): number {
  const high = Math.max(localScore, remoteScore);
  const low = Math.min(localScore, remoteScore);
  const overlapBoost = low > 0 ? low * 0.5 : 0.1;
  return high + overlapBoost;
}

const FTS5_MARK_TAG_PATTERN = /<\/?mark>/gi;

/**
 * Strips the `<mark>` wrappers SQLite FTS5 `snippet()` returns. Inkade highlights are pure data
 * segments, so leaking raw tags would render literally on mobile and double-wrap on web.
 */
function stripFts5HighlightTags(raw: string): string {
  return raw.replace(FTS5_MARK_TAG_PATTERN, "");
}

function normalizeSnippetText(raw: string, title: string): string {
  const stripped = stripLeadingDuplicateExcerptTitle(stripFts5HighlightTags(raw.trim()), title);
  return stripped.replace(/\s+/g, " ").trim();
}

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

function resolveSearchSpaceFilter(
  matchingSpaceIds: ReadonlySet<SpaceId> | null | undefined,
  spaceIdFilter: SpaceId | null | undefined,
): ReadonlySet<SpaceId> | null {
  if (matchingSpaceIds) return matchingSpaceIds;
  if (spaceIdFilter) return new Set<SpaceId>([spaceIdFilter]);
  return null;
}

/**
 * Merges local offline FTS hits and remote server search hits, deduplicating by `DocumentId`,
 * combining metadata and relevance scores on overlap, filtering by kind/space, and attaching
 * XSS-free highlight segments for both titles and snippets.
 */
export function mergeUnifiedSearchHits(
  input: MergeUnifiedSearchHitsInput,
): readonly UnifiedSearchResultItem[] {
  const kindFilter = input.kindFilter ?? "all";
  const spaceSet = resolveSearchSpaceFilter(input.matchingSpaceIds, input.spaceIdFilter);

  const localById = new Map<DocumentId, UnifiedSearchHitInput>();
  for (const hit of input.localHits) {
    if (!isEligibleHit(hit)) continue;
    const docId = resolveHitDocumentId(hit);
    if (!docId) continue;
    const prev = localById.get(docId);
    if (!prev || normalizeScore(hit.score) > normalizeScore(prev.score)) {
      localById.set(docId, hit);
    }
  }

  const remoteById = new Map<DocumentId, UnifiedSearchHitInput>();
  for (const hit of input.remoteHits) {
    if (!isEligibleHit(hit)) continue;
    const docId = resolveHitDocumentId(hit);
    if (!docId) continue;
    const prev = remoteById.get(docId);
    if (!prev || normalizeScore(hit.score) > normalizeScore(prev.score)) {
      remoteById.set(docId, hit);
    }
  }

  const allIds = new Set<DocumentId>([...localById.keys(), ...remoteById.keys()]);
  const merged: UnifiedSearchResultItem[] = [];

  for (const docId of allIds) {
    const local = localById.get(docId);
    const remote = remoteById.get(docId);
    const primary = remote ?? local;
    if (!primary) continue;

    const kind = remote?.kind ?? local?.kind ?? primary.kind;
    if (kindFilter !== "all" && kind !== kindFilter) continue;

    const spaceId = remote?.spaceId ?? local?.spaceId ?? null;
    if (spaceSet && (!spaceId || !spaceSet.has(spaceId))) continue;

    const title = (remote?.title || local?.title || "").trim();
    const rawExcerpt =
      remote?.snippet || local?.snippet || local?.excerpt || remote?.excerpt || "";
    const excerpt = normalizeSnippetText(rawExcerpt, title);
    const tags = remote?.tags && remote.tags.length > 0 ? remote.tags : (local?.tags ?? []);
    const updatedAt = remote?.updatedAt ?? local?.updatedAt ?? null;
    const nodeId = remote?.nodeId ?? local?.nodeId ?? null;

    let source: UnifiedSearchSource = "remote";
    let score = normalizeScore(remote?.score);
    if (local && remote) {
      source = "both";
      score = computeFusedScore(normalizeScore(local.score), normalizeScore(remote.score));
    } else if (local) {
      source = "local";
      score = normalizeScore(local.score);
    }

    merged.push({
      id: docId,
      title,
      kind,
      excerpt,
      titleSegments: buildHighlightSegments(title, input.query),
      snippetSegments: buildHighlightSegments(excerpt, input.query),
      spaceId,
      tags,
      updatedAt,
      source,
      score,
      nodeId,
    });
  }

  merged.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    const updCmp = compareLexicalDesc(a.updatedAt ?? "", b.updatedAt ?? "");
    if (updCmp !== 0) return updCmp;
    return compareLexicalAsc(a.id, b.id);
  });

  return input.limit !== undefined
    ? merged.slice(0, Math.max(0, Math.floor(input.limit)))
    : merged;
}
