import { isSystemInternalDocument } from "../document-text.ts";
import { CORE_ENTITY_TYPES, SEMANTIC_SEARCH_MODES } from "../domain-constants-pure.ts";
import { asDocumentId, type DocumentId, type OutlineNodeId, type ProjectId, type SpaceId } from "../ids-pure.ts";
import { stripLeadingDuplicateExcerptTitle } from "../markdown/inline-tokenizer.ts";
import type { DocumentKind, DocumentVisibility, OpenEntityType, SemanticSearchMode } from "../types/index.ts";

export type UnifiedSearchSource = "local" | "remote" | "both";

export const SEARCH_MATCH_TIERS = {
  exactTitle: 0,
  prefixTitle: 1,
  substringTitle: 2,
  bodyOrKeyword: 3,
  semantic: 4,
} as const;

export type SearchMatchTier = (typeof SEARCH_MATCH_TIERS)[keyof typeof SEARCH_MATCH_TIERS];

export interface RankableSearchHit {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly id?: DocumentId | string | undefined;
  readonly documentId?: DocumentId | string | null | undefined;
  readonly title: string;
  readonly score?: number | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly source?: UnifiedSearchSource | undefined;
  readonly matchSource?: SemanticSearchMode | undefined;
}

export interface HighlightSegment {
  readonly text: string;
  readonly highlighted: boolean;
}

export interface UnifiedSearchHitInput {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly entitySubtype?: string | null | undefined;
  readonly id?: DocumentId | string | undefined;
  readonly documentId?: DocumentId | string | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly title: string;
  readonly kind?: DocumentKind | null | undefined;
  readonly excerpt?: string | undefined;
  readonly snippet?: string | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly score?: number | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly matchSource?: SemanticSearchMode | undefined;
}

export interface UnifiedSearchResultItem {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly entitySubtype: string | null;
  readonly id: string;
  readonly documentId: DocumentId | null;
  readonly projectId: ProjectId | null;
  readonly title: string;
  readonly kind: DocumentKind | null;
  readonly excerpt: string;
  readonly titleSegments: readonly HighlightSegment[];
  readonly snippetSegments: readonly HighlightSegment[];
  readonly spaceId: SpaceId | null;
  readonly tags: readonly string[];
  readonly updatedAt: string | null;
  readonly source: UnifiedSearchSource;
  readonly score: number;
  readonly nodeId: OutlineNodeId | null;
  readonly matchSource?: SemanticSearchMode | undefined;
}

export interface MergeUnifiedSearchHitsInput {
  readonly localHits: readonly UnifiedSearchHitInput[];
  readonly remoteHits: readonly UnifiedSearchHitInput[];
  readonly query: string;
  readonly entityTypeFilter?: "all" | OpenEntityType | undefined;
  readonly kindFilter?: "all" | DocumentKind | undefined;
  readonly projectIdFilter?: ProjectId | null | undefined;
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

function resolveHitKey(
  hit: UnifiedSearchHitInput,
): { readonly key: string; readonly entityType: OpenEntityType; readonly entityId: string } | null {
  const entityType: OpenEntityType = hit.entityType ?? "document";
  const raw =
    hit.entityId ??
    (entityType === CORE_ENTITY_TYPES.byKey.Document ? hit.documentId : undefined) ??
    hit.id;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const entityId = raw.trim();
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
  };
}

function isEligibleHit(hit: UnifiedSearchHitInput): boolean {
  if ((hit.entityType ?? "document") === CORE_ENTITY_TYPES.byKey.Document && isSystemInternalDocument(hit)) return false;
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

interface KeyedSearchHit {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly hit: UnifiedSearchHitInput;
}

function isSemanticOnlyHit(hit: Pick<RankableSearchHit, "matchSource" | "source">): boolean {
  return (
    hit.matchSource === SEMANTIC_SEARCH_MODES.byKey.Semantic &&
    hit.source !== "both" &&
    hit.source !== "local"
  );
}

function resolveRankableId(hit: RankableSearchHit): string {
  const entityType: OpenEntityType = hit.entityType ?? "document";
  const raw =
    hit.entityId ??
    (entityType === CORE_ENTITY_TYPES.byKey.Document ? hit.documentId : undefined) ??
    hit.id;
  if (typeof raw === "string") return raw.trim();
  return "";
}

/**
 * Classifies a search hit into a deterministic match tier relative to `query`
 * (ignoring case and surrounding whitespace):
 * exact title (0) < prefix title (1) < substring title (2) < body/keyword (3) < semantic-only (4).
 */
export function classifySearchMatchTier(
  hit: Pick<RankableSearchHit, "title" | "matchSource" | "source">,
  query: string,
): SearchMatchTier {
  const normalizedQuery = query.trim().toLowerCase();
  const semanticOnly = isSemanticOnlyHit(hit);
  if (!normalizedQuery) {
    return semanticOnly ? SEARCH_MATCH_TIERS.semantic : SEARCH_MATCH_TIERS.bodyOrKeyword;
  }
  const normalizedTitle = hit.title.trim().toLowerCase();
  if (normalizedTitle === normalizedQuery) return SEARCH_MATCH_TIERS.exactTitle;
  if (normalizedTitle.startsWith(normalizedQuery)) return SEARCH_MATCH_TIERS.prefixTitle;
  if (normalizedTitle.includes(normalizedQuery)) return SEARCH_MATCH_TIERS.substringTitle;
  return semanticOnly ? SEARCH_MATCH_TIERS.semantic : SEARCH_MATCH_TIERS.bodyOrKeyword;
}

/**
 * Comparator enforcing exact-title-first ordering and preventing async semantic-only
 * recommendations from outranking or reordering keyword/hybrid hits in the same tier.
 */
export function compareSearchHitsExactTitleFirst(
  a: RankableSearchHit,
  b: RankableSearchHit,
  query: string,
): number {
  const tierDiff = classifySearchMatchTier(a, query) - classifySearchMatchTier(b, query);
  if (tierDiff !== 0) return tierDiff;
  const semDiff = (isSemanticOnlyHit(a) ? 1 : 0) - (isSemanticOnlyHit(b) ? 1 : 0);
  if (semDiff !== 0) return semDiff;
  const scoreA = normalizeScore(a.score);
  const scoreB = normalizeScore(b.score);
  if (scoreA !== scoreB) return scoreB - scoreA;
  const updCmp = compareLexicalDesc(a.updatedAt ?? "", b.updatedAt ?? "");
  if (updCmp !== 0) return updCmp;
  return compareLexicalAsc(resolveRankableId(a), resolveRankableId(b));
}

/** Returns a new array sorted by `compareSearchHitsExactTitleFirst` without mutating `hits`. */
export function sortSearchHitsExactTitleFirst<T extends RankableSearchHit>(
  hits: readonly T[],
  query: string,
): readonly T[] {
  if (hits.length <= 1) return hits;
  return [...hits].sort((a, b) => compareSearchHitsExactTitleFirst(a, b, query));
}

/**
 * Deduplicates search hits by `(entityType, entityId)`, keeping the higher-priority hit
 * (non-semantic-only preferred on equal scores) while preserving first-seen slot order.
 */
export function dedupeSearchHits<T extends RankableSearchHit>(hits: readonly T[]): readonly T[] {
  if (hits.length <= 1) return hits;
  const indexByKey = new Map<string, number>();
  const result: T[] = [];
  for (const hit of hits) {
    const entityType: OpenEntityType = hit.entityType ?? "document";
    const entityId = resolveRankableId(hit);
    if (!entityId) {
      result.push(hit);
      continue;
    }
    const key = `${entityType}:${entityId}`;
    const prevIdx = indexByKey.get(key);
    if (prevIdx === undefined) {
      indexByKey.set(key, result.length);
      result.push(hit);
      continue;
    }
    const prev = result[prevIdx];
    if (!prev) continue;
    const prevSem = isSemanticOnlyHit(prev) ? 1 : 0;
    const curSem = isSemanticOnlyHit(hit) ? 1 : 0;
    const shouldReplace =
      curSem < prevSem ||
      (curSem === prevSem && normalizeScore(hit.score) > normalizeScore(prev.score));
    if (shouldReplace) {
      result[prevIdx] = hit;
    }
  }
  return result;
}

function indexBestHits(
  hits: readonly UnifiedSearchHitInput[],
): Map<string, KeyedSearchHit> {
  const indexed = new Map<string, KeyedSearchHit>();
  for (const hit of hits) {
    if (!isEligibleHit(hit)) continue;
    const resolved = resolveHitKey(hit);
    if (!resolved) continue;
    const prev = indexed.get(resolved.key);
    if (!prev) {
      indexed.set(resolved.key, {
        entityType: resolved.entityType,
        entityId: resolved.entityId,
        hit,
      });
      continue;
    }
    const prevSem = isSemanticOnlyHit(prev.hit) ? 1 : 0;
    const curSem = isSemanticOnlyHit(hit) ? 1 : 0;
    if (curSem < prevSem || (curSem === prevSem && normalizeScore(hit.score) > normalizeScore(prev.hit.score))) {
      indexed.set(resolved.key, {
        entityType: resolved.entityType,
        entityId: resolved.entityId,
        hit,
      });
    }
  }
  return indexed;
}

function resolveMergedScoreAndSource(
  local: UnifiedSearchHitInput | undefined,
  remote: UnifiedSearchHitInput | undefined,
): { readonly source: UnifiedSearchSource; readonly score: number } {
  if (local && remote) {
    return {
      source: "both",
      score: computeFusedScore(normalizeScore(local.score), normalizeScore(remote.score)),
    };
  }
  if (local) {
    return { source: "local", score: normalizeScore(local.score) };
  }
  return { source: "remote", score: normalizeScore(remote?.score) };
}

function passesMergedHitFilters(
  entityType: OpenEntityType,
  local: UnifiedSearchHitInput | undefined,
  remote: UnifiedSearchHitInput | undefined,
  input: MergeUnifiedSearchHitsInput,
  spaceSet: ReadonlySet<SpaceId> | null,
): {
  readonly kind: DocumentKind | null;
  readonly spaceId: SpaceId | null;
  readonly projectId: ProjectId | null;
} | null {
  const entityTypeFilter = input.entityTypeFilter ?? "all";
  if (entityTypeFilter !== "all" && entityType !== entityTypeFilter) return null;

  const kind = remote?.kind ?? local?.kind ?? null;
  const kindFilter = input.kindFilter ?? "all";
  if (kindFilter !== "all" && (entityType !== CORE_ENTITY_TYPES.byKey.Document || kind !== kindFilter)) return null;

  const spaceId = remote?.spaceId ?? local?.spaceId ?? null;
  if (spaceSet && (!spaceId || !spaceSet.has(spaceId))) return null;

  const projectId = remote?.projectId ?? local?.projectId ?? null;
  if (input.projectIdFilter && projectId !== input.projectIdFilter) return null;

  return { kind, spaceId, projectId };
}

function mergeKeyedHitEntry(
  localEntry: KeyedSearchHit | undefined,
  remoteEntry: KeyedSearchHit | undefined,
  input: MergeUnifiedSearchHitsInput,
  spaceSet: ReadonlySet<SpaceId> | null,
): UnifiedSearchResultItem | null {
  const primaryEntry = remoteEntry ?? localEntry;
  if (!primaryEntry) return null;

  const local = localEntry?.hit;
  const remote = remoteEntry?.hit;
  const { entityType, entityId } = primaryEntry;
  const passed = passesMergedHitFilters(entityType, local, remote, input, spaceSet);
  if (!passed) return null;

  const rawDocId =
    remote?.documentId ??
    local?.documentId ??
    (entityType === CORE_ENTITY_TYPES.byKey.Document ? entityId : null);
  const title = (remote?.title || local?.title || "").trim();
  const rawExcerpt =
    remote?.snippet || local?.snippet || local?.excerpt || remote?.excerpt || "";
  const excerpt = normalizeSnippetText(rawExcerpt, title);
  const remoteTags = remote?.tags;
  const tags = remoteTags && remoteTags.length > 0 ? remoteTags : (local?.tags ?? []);
  const { source, score } = resolveMergedScoreAndSource(local, remote);
  const matchSource = remote?.matchSource ?? local?.matchSource;

  return {
    entityType,
    entityId,
    entitySubtype: remote?.entitySubtype ?? local?.entitySubtype ?? null,
    id: entityId,
    documentId: rawDocId ? asDocumentId(rawDocId) : null,
    projectId: passed.projectId,
    title,
    kind: passed.kind,
    excerpt,
    titleSegments: buildHighlightSegments(title, input.query),
    snippetSegments: buildHighlightSegments(excerpt, input.query),
    spaceId: passed.spaceId,
    tags,
    updatedAt: remote?.updatedAt ?? local?.updatedAt ?? null,
    source,
    score,
    nodeId: remote?.nodeId ?? local?.nodeId ?? null,
    ...(matchSource !== undefined ? { matchSource } : {}),
  };
}

/**
 * Merges local offline FTS hits and remote server search hits across all entity types
 * (`document`, `task`, `project`, etc.), deduplicating by `(entityType, entityId)`,
 * combining metadata and relevance scores on overlap, ranking exact-title matches first
 * ahead of prefix/substring/FTS/semantic hits, and attaching XSS-free highlight segments.
 */
export function mergeUnifiedSearchHits(
  input: MergeUnifiedSearchHitsInput,
): readonly UnifiedSearchResultItem[] {
  const spaceSet = resolveSearchSpaceFilter(input.matchingSpaceIds, input.spaceIdFilter);
  const localByKey = indexBestHits(input.localHits);
  const remoteByKey = indexBestHits(input.remoteHits);
  const allKeys = new Set<string>([...localByKey.keys(), ...remoteByKey.keys()]);
  const merged: UnifiedSearchResultItem[] = [];

  for (const key of allKeys) {
    const item = mergeKeyedHitEntry(localByKey.get(key), remoteByKey.get(key), input, spaceSet);
    if (item) merged.push(item);
  }

  merged.sort((a, b) => compareSearchHitsExactTitleFirst(a, b, input.query));

  return input.limit !== undefined
    ? merged.slice(0, Math.max(0, Math.floor(input.limit)))
    : merged;
}
