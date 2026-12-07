import type {
  DocumentId,
  DocumentKind,
  DocumentSummary,
  PaginatedDocumentListResponse,
  PropertyFieldDefinition,
  SavedView,
  SortDirection,
  Space,
  SpaceId,
  SpacePropertySchema,
} from "@inkade/core";
import { inkadeQueryKeys, type ListDocumentsParams } from "@inkade/sdk";
import {
  executeQueryWithReplicaFallback,
  readReplicaDocuments,
  useInkadeClient,
  useInkadeSpaces,
  useInkadeSpaceSchemas,
  useInkadeWorkspaceSummary,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { tagMatchesFilter } from "../shell/super-command-parser.ts";
import { type DocumentSortField, sortDocuments } from "../shell/typed-properties.ts";
import { isEmptyDailyDocument } from "./document-presenters.ts";
import { LIBRARY_PAGE_SIZE } from "./types.ts";

function isDocSummaryArray(
  page: PaginatedDocumentListResponse | readonly DocumentSummary[],
): page is readonly DocumentSummary[] {
  return Array.isArray(page);
}

/** Collects a space ID and all its descendant space IDs. */
export function buildMatchingSpaceIds(
  spaces: readonly Space[],
  spaceFilterId: SpaceId | undefined,
): Set<SpaceId> | null {
  if (!spaceFilterId) return null;
  const result = new Set<SpaceId>([spaceFilterId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of spaces) {
      if (s.parentId && result.has(s.parentId) && !result.has(s.id)) {
        result.add(s.id);
        changed = true;
      }
    }
  }
  return result;
}

/** Applies client-side filtering, empty-daily collapsing, and sorting to loaded documents. */
export function filterAndSortLibraryDocs({
  allDocs,
  matchingSpaceIds,
  kindFilter,
  tagFilter,
  pinnedOnly,
  unreadOnly,
  searchText,
  showEmptyDailies,
  sortBy,
  sortDir,
  spaceNameById,
}: {
  readonly allDocs: readonly DocumentSummary[];
  readonly matchingSpaceIds: ReadonlySet<SpaceId> | null;
  readonly kindFilter: "all" | DocumentKind;
  readonly tagFilter: string | null;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
  readonly searchText: string;
  readonly showEmptyDailies: boolean;
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
  readonly spaceNameById: ReadonlyMap<SpaceId, string>;
}) {
  const q = searchText.trim().toLowerCase();
  const baseMatched = allDocs.filter(
    (d) =>
      d.trashedAt === null &&
      (!matchingSpaceIds || matchingSpaceIds.has(d.spaceId)) &&
      (kindFilter === "all" || d.kind === kindFilter) &&
      (!tagFilter || d.tags.some((item) => tagMatchesFilter(item, tagFilter))) &&
      (!pinnedOnly || d.pinned) &&
      (!unreadOnly || d.unreadAgentUpdate || d.triage?.markedUnread === true) &&
      (!q ||
        d.title.toLowerCase().includes(q) ||
        d.slug.toLowerCase().includes(q) ||
        d.excerpt.toLowerCase().includes(q) ||
        d.tags.some((tag) => tag.toLowerCase().includes(q))),
  );
  let hiddenEmptyDailyCount = 0;
  let hasEmptyDailyDocs = false;
  const hideEmpty = !showEmptyDailies && !q && !pinnedOnly && !unreadOnly && !tagFilter;
  const visibleMatched = baseMatched.filter((d) => {
    const empty = isEmptyDailyDocument(d);
    if (empty) hasEmptyDailyDocs = true;
    if (hideEmpty && empty) {
      hiddenEmptyDailyCount += 1;
      return false;
    }
    return true;
  });
  return {
    filteredDocs: sortDocuments(visibleMatched, sortBy, sortDir, {
      pinnedFirst: sortBy === "updatedAt",
      spaceNameById,
    }),
    hiddenEmptyDailyCount,
    hasEmptyDailyDocs,
  };
}

export function useLibrarySpacesMeta(
  spaceFilterId: SpaceId | undefined,
  activeSavedView: SavedView | null,
) {
  const spacesQuery = useInkadeSpaces();
  const spaceSchemasQuery = useInkadeSpaceSchemas();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const activeSpace = useMemo(
    () => (spaceFilterId ? (spaces.find((s) => s.id === spaceFilterId) ?? null) : null),
    [spaceFilterId, spaces],
  );
  const matchingSpaceIds = useMemo(
    () => buildMatchingSpaceIds(spaces, spaceFilterId),
    [spaceFilterId, spaces],
  );
  const spaceSchemas = useMemo(
    () => spaceSchemasQuery.data ?? ([] as readonly SpacePropertySchema[]),
    [spaceSchemasQuery.data],
  );
  const schemaBySpaceId = useMemo(() => {
    const map = new Map<SpaceId, SpacePropertySchema>();
    for (const s of spaceSchemas) if (s.spaceId) map.set(s.spaceId, s);
    return map;
  }, [spaceSchemas]);
  const activeSchemaFields = useMemo<readonly PropertyFieldDefinition[]>(() => {
    const targetSpaceId = spaceFilterId ?? activeSavedView?.filter.spaceId;
    return targetSpaceId ? (schemaBySpaceId.get(targetSpaceId)?.fields ?? []) : [];
  }, [activeSavedView?.filter.spaceId, schemaBySpaceId, spaceFilterId]);
  const allSchemaFields = useMemo<readonly PropertyFieldDefinition[]>(() => {
    const seen = new Set<string>();
    const out: PropertyFieldDefinition[] = [];
    for (const schema of spaceSchemas) {
      if (!schema.spaceId) continue;
      for (const field of schema.fields) {
        if (!seen.has(field.key)) {
          seen.add(field.key);
          out.push(field);
        }
      }
    }
    return out;
  }, [spaceSchemas]);
  const spaceById = useMemo(() => new Map<SpaceId, Space>(spaces.map((s) => [s.id, s])), [spaces]);
  const spaceNameById = useMemo(
    () => new Map<SpaceId, string>(spaces.map((s) => [s.id, s.name])),
    [spaces],
  );

  return {
    spaces,
    activeSpaces,
    activeSpace,
    matchingSpaceIds,
    spaceSchemas,
    schemaBySpaceId,
    activeSchemaFields,
    allSchemaFields,
    spaceById,
    spaceNameById,
  };
}

export function useLibraryDocsQuery(
  serverFilter: ListDocumentsParams,
  hasServerFilterActive: boolean,
) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const summaryQuery = useInkadeWorkspaceSummary({ enabled: hasServerFilterActive });
  const docsQuery = useInfiniteQuery<
    PaginatedDocumentListResponse | readonly DocumentSummary[],
    Error
  >({
    queryKey: [...inkadeQueryKeys.documents(serverFilter), "infinite"] as const,
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) => {
      const offset = Number(pageParam ?? 0);
      return executeQueryWithReplicaFallback<PaginatedDocumentListResponse>({
        syncCtx,
        fetchRemote: () =>
          client.documents.listPage({
            ...serverFilter,
            limit: LIBRARY_PAGE_SIZE,
            offset,
          }),
        readReplica: async (replicaStore) => {
          const [meta, allMatched] = await Promise.all([
            replicaStore.getMeta(),
            readReplicaDocuments(replicaStore, serverFilter),
          ]);
          const hasBootstrap =
            meta?.bootstrapComplete === true ||
            meta?.bootstrapPhase === "hot" ||
            meta?.bootstrapPhase === "full";
          if (!hasBootstrap && allMatched.length === 0) return null;
          const pageSlice = allMatched.slice(offset, offset + LIBRARY_PAGE_SIZE);
          return {
            documents: pageSlice,
            total: allMatched.length,
            hasMore: offset + pageSlice.length < allMatched.length,
          };
        },
        emptyErrorMessage: "Library documents are not available offline yet",
      });
    },
    getNextPageParam: (lastPage, allPages) => {
      const items = isDocSummaryArray(lastPage) ? lastPage : lastPage.documents;
      const hasMore = isDocSummaryArray(lastPage)
        ? items.length >= LIBRARY_PAGE_SIZE
        : lastPage.hasMore;
      if (!hasMore) return undefined;
      return allPages.reduce(
        (sum, page) => sum + (isDocSummaryArray(page) ? page.length : page.documents.length),
        0,
      );
    },
  });

  const allDocs = useMemo(() => {
    const deduped = new Map<DocumentId, DocumentSummary>();
    for (const page of docsQuery.data?.pages ?? []) {
      const items = isDocSummaryArray(page) ? page : page.documents;
      for (const doc of items) if (!deduped.has(doc.id)) deduped.set(doc.id, doc);
    }
    return [...deduped.values()];
  }, [docsQuery.data]);

  const allWorkspaceTags = useMemo(() => {
    const unique = new Set<string>();
    for (const entry of summaryQuery.data?.tags ?? []) {
      if (entry.tag.trim()) unique.add(entry.tag);
    }
    for (const d of allDocs) {
      if (d.trashedAt !== null) continue;
      for (const tag of d.tags) if (tag.trim()) unique.add(tag);
    }
    return [...unique].sort((a, b) => a.localeCompare(b));
  }, [allDocs, summaryQuery.data?.tags]);

  return { docsQuery, allDocs, allWorkspaceTags };
}
