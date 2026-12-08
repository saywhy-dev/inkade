import {
  asDocumentId,
  buildHighlightSegments,
  formatHighlightSegmentsAsMarkdown,
  mergeUnifiedSearchHits,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type SpaceId,
  type UnifiedSearchHitInput,
  type UnifiedSearchResultItem,
} from "@inkade/core";
import type { MobileOfflineSearchResult } from "../../storage/sync-sqlite-store.ts";

export type SearchKindFilter = "all" | DocumentKind;

export interface MobileSearchResultItem {
  readonly id: DocumentId;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly excerpt: string;
  readonly snippetMarkdown: string;
  readonly spaceId: SpaceId | null;
  readonly tags: readonly string[];
  readonly updatedAt: string | null;
  readonly source: "local" | "remote" | "both";
  readonly score: number;
}

export interface MergeSearchResultsInput {
  readonly localHits: readonly MobileOfflineSearchResult[];
  readonly remoteDocs: readonly DocumentSummary[];
  readonly query: string;
  readonly kindFilter?: SearchKindFilter | undefined;
}

/**
 * Extracts and normalizes an incoming `?q=` search query route parameter from Expo Router.
 */
export function parseSearchQueryParam(raw: string | readonly string[] | undefined): string {
  const first = typeof raw === "string" ? raw : raw?.[0];
  return typeof first === "string" ? first.trim() : "";
}

/**
 * Highlights query matches inside a plain-text excerpt using Inkade `==mark==` inline syntax
 * via `@inkade/core` `buildHighlightSegments` (zero dynamic `RegExp`, zero HTML injection).
 */
export function highlightQueryInSnippet(text: string, query: string): string {
  const cleanText = text.replace(/\s+/g, " ").trim();
  if (!cleanText) return "";
  return formatHighlightSegmentsAsMarkdown(buildHighlightSegments(cleanText, query));
}

/**
 * Adapts a native SQLite FTS5 `MobileOfflineSearchResult` to `@inkade/core` `UnifiedSearchHitInput`.
 */
export function offlineSearchHitToUnifiedInput(
  hit: MobileOfflineSearchResult,
): UnifiedSearchHitInput {
  return {
    id: asDocumentId(hit.id),
    title: hit.title,
    kind: hit.kind,
    excerpt: hit.excerpt,
    spaceId: hit.spaceId,
    tags: hit.tags,
    updatedAt: hit.updatedAt,
    score: hit.score,
  };
}

/**
 * Projects a `@inkade/core` `UnifiedSearchResultItem` into `MobileSearchResultItem`
 * with `==mark==` snippet formatting ready for `NativeInlineMarkdown`.
 */
export function toMobileSearchResultItem(
  item: UnifiedSearchResultItem,
): MobileSearchResultItem {
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    excerpt: item.excerpt,
    snippetMarkdown: formatHighlightSegmentsAsMarkdown(item.snippetSegments),
    spaceId: item.spaceId,
    tags: item.tags,
    updatedAt: item.updatedAt,
    source: item.source,
    score: item.score,
  };
}

/**
 * Merges 0ms local SQLite FTS5 results with live online `DocumentSummary` results via
 * `@inkade/core` `mergeUnifiedSearchHits`.
 */
export function mergeSearchResults({
  localHits,
  remoteDocs,
  query,
  kindFilter = "all",
}: MergeSearchResultsInput): readonly MobileSearchResultItem[] {
  const merged = mergeUnifiedSearchHits({
    localHits: localHits.map(offlineSearchHitToUnifiedInput),
    remoteHits: remoteDocs.map((doc) => ({
      id: doc.id,
      title: doc.title,
      kind: doc.kind,
      excerpt: doc.excerpt,
      spaceId: doc.spaceId,
      tags: doc.tags,
      updatedAt: doc.updatedAt,
      trashedAt: doc.trashedAt,
      visibility: doc.visibility,
      score: 0,
    })),
    query,
    kindFilter,
  });

  return merged.map(toMobileSearchResultItem);
}
