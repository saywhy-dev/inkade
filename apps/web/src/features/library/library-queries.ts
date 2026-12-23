import {
  buildMatchingSpaceIds,
  projectLibraryDocuments,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type EntityPropertySchema,
  type PaginatedDocumentListResponse,
  type PropertyFieldDefinition,
  type SavedView,
  type SortDirection,
  type Space,
  type SpaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { inkadeQueryKeys, type ListDocumentsParams } from "@inkade/sdk";
import {
  executeReplicaFirstQuery,
  fetchServerDocumentPageBridgingReplicaCursor,
  readReplicaDocumentPage,
  resolveReplicaFirstStaleTime,
  useInkadePropertySchemas,
  useInkadeSpaces,
  useInkadeWorkspaceSummary,
  useOptionalSyncEngine,
  useRealtimeReplicaFresh,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import { LIBRARY_PAGE_SIZE } from "./types.ts";
function isDocSummaryArray(
  page: PaginatedDocumentListResponse | readonly DocumentSummary[],
): page is readonly DocumentSummary[] {
  return Array.isArray(page);
}

/** Applies shared core library filtering, empty-daily collapsing, and sorting to loaded documents. */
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
  const projected = projectLibraryDocuments(allDocs, {
    matchingSpaceIds,
    kind: kindFilter,
    tag: tagFilter,
    pinnedOnly,
    unreadOnly,
    query: searchText,
    showEmptyDailies,
    sortBy,
    sortDir,
    pinnedFirst: sortBy === "updatedAt",
    spaceNameById,
  });
  return {
    filteredDocs: projected.documents,
    hiddenEmptyDailyCount: projected.hiddenEmptyDailyCount,
    hasEmptyDailyDocs: projected.hasEmptyDailyDocs,
  };
}

export function useLibrarySpacesMeta(
  spaceFilterId: SpaceId | undefined,
  activeSavedView: SavedView | null,
) {
  const spacesQuery = useInkadeSpaces();
  const spaceSchemasQuery = useInkadePropertySchemas({ entityType: CORE_ENTITY_TYPES.byKey.Document });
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
    () => spaceSchemasQuery.data ?? ([] as readonly EntityPropertySchema[]),
    [spaceSchemasQuery.data],
  );
  const schemaBySpaceId = useMemo(() => {
    const map = new Map<SpaceId, EntityPropertySchema>();
    for (const s of spaceSchemas) {
      const targetSpaceId =
        s.spaceId ?? (s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId ? (s.scopeId as SpaceId) : null);
      if (targetSpaceId) map.set(targetSpaceId, s);
    }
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
      if (!schema.spaceId && schema.scopeType !== PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && schema.scopeType !== PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace) continue;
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
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);
  const summaryQuery = useInkadeWorkspaceSummary({ enabled: hasServerFilterActive });
  const docsQuery = useInfiniteQuery<
    PaginatedDocumentListResponse | readonly DocumentSummary[],
    Error
  >({
    queryKey: inkadeQueryKeys.infiniteDocuments(serverFilter),
    initialPageParam: null,
    placeholderData: keepPreviousData,
    staleTime: resolveReplicaFirstStaleTime(isReplicaFresh, "document"),
    queryFn: ({ pageParam }) => {
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : undefined;
      return executeReplicaFirstQuery<PaginatedDocumentListResponse>({
        syncCtx,
        entityType: "document",
        fetchRemote: () =>
          fetchServerDocumentPageBridgingReplicaCursor(
            client,
            serverFilter,
            cursor,
            LIBRARY_PAGE_SIZE,
          ),
        readReplica: (replicaStore) =>
          readReplicaDocumentPage(
            replicaStore,
            serverFilter,
            cursor,
            LIBRARY_PAGE_SIZE,
            syncCtx?.engine?.getState().bootstrapComplete === true,
          ),
        emptyErrorMessage: t("inbox.offlineLibraryUnavailable"),
      });
    },
    getNextPageParam: (lastPage) => {
      if (isDocSummaryArray(lastPage)) return undefined;
      return lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined;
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
