import {
  asDocumentId,
  asOutlineNodeId,
  buildHighlightSegments,
  CORE_ENTITY_TYPES,
  formatHighlightSegmentsAsMarkdown,
  mergeUnifiedSearchHits,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type OpenEntityType,
  type OutlineNodeId,
  type ProjectId,
  type SpaceId,
  type UnifiedSearchHitInput,
  type UnifiedSearchResultItem,
} from "@inkade/core";
import type { MobileOfflineSearchResult } from "../../storage/sync-sqlite-store.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileProjectRoutePath,
  buildMobileTaskRoutePath,
} from "../../shell/deep-link-mapper.ts";

export type SearchKindFilter = "all" | DocumentKind | "task" | "project";

export interface MobileSearchResultItem {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly id: string;
  readonly documentId: DocumentId | null;
  readonly projectId: ProjectId | null;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly title: string;
  readonly kind: DocumentKind | null;
  readonly excerpt: string;
  readonly snippetMarkdown: string;
  readonly spaceId: SpaceId | null;
  readonly tags: readonly string[];
  readonly updatedAt: string | null;
  readonly source: "local" | "remote" | "both";
  readonly score: number;
}

export function resolveSearchFilterTarget(kindFilter: SearchKindFilter): {
  readonly entityType?: OpenEntityType | undefined;
  readonly kind?: DocumentKind | "all" | undefined;
} {
  if (kindFilter === "task" || kindFilter === "project") {
    return { entityType: kindFilter, kind: "all" };
  }
  if (kindFilter === "all") {
    return { entityType: undefined, kind: "all" };
  }
  return { entityType: CORE_ENTITY_TYPES.byKey.Document, kind: kindFilter };
}

export function resolveSearchResultRoute(
  item: Pick<
    MobileSearchResultItem,
    "entityType" | "entityId" | "documentId" | "projectId" | "nodeId"
  >,
): string {
  if (item.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return buildMobileTaskRoutePath(item.entityId);
  }
  if (item.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    return buildMobileProjectRoutePath(item.projectId ?? item.entityId);
  }
  const docId = item.documentId ?? item.entityId;
  const nodeId =
    item.nodeId ?? (item.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode ? item.entityId : undefined);
  return buildMobileDocumentRoutePath(docId, nodeId ? { nodeId } : undefined);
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
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: hit.id,
    id: asDocumentId(hit.id),
    documentId: asDocumentId(hit.id),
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
  const resolvedNodeId =
    item.nodeId ?? (item.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode ? asOutlineNodeId(item.entityId) : null);
  return {
    entityType: item.entityType,
    entityId: item.entityId,
    id: item.id,
    documentId: item.documentId,
    projectId: item.projectId,
    nodeId: resolvedNodeId,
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
  const filterTarget = resolveSearchFilterTarget(kindFilter);
  const merged = mergeUnifiedSearchHits({
    localHits: localHits.map(offlineSearchHitToUnifiedInput),
    remoteHits: remoteDocs.map((doc) => ({
      entityType: "document" as const,
      entityId: doc.id,
      id: doc.id,
      documentId: doc.id,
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
    ...(filterTarget.entityType ? { entityTypeFilter: filterTarget.entityType } : {}),
    kindFilter: filterTarget.kind ?? "all",
  });

  return merged.map(toMobileSearchResultItem);
}
