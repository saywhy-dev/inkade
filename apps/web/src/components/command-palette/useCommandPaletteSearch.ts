import {
  asDocumentId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  SEMANTIC_SEARCH_MODES,
  type DocumentKind,
  type DocumentSummary,
  type HighlightSegment,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInstantHybridSearch,
  useSyncEngineSelector,
  type UseInstantHybridSearchResult,
} from "@inkade/client-runtime";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useWebSyncActions } from "../../features/sync/index.ts";
import type { CommandPaletteSearchHit, CommandSearchMode } from "./command-palette-types.tsx";

export interface UseCommandPaletteSearchParams {
  readonly open: boolean;
  readonly isCommandMode: boolean;
  readonly searchMode: CommandSearchMode;
  readonly query: string;
  readonly spaceId: SpaceId | undefined;
  readonly kind: DocumentKind | undefined;
  readonly tag: string | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly hasStructuredFilter?: boolean | undefined;
}

function renderSnippetFromSegments(
  segments: readonly HighlightSegment[],
  fallback: string,
): string {
  if (segments.length === 0) return fallback;
  return segments.map((seg) => (seg.highlighted ? `<mark>${seg.text}</mark>` : seg.text)).join("");
}

const selectSyncOnline = (state: { readonly online: boolean } | null): boolean =>
  state?.online !== false;

function mapInstantItemsToPaletteHits(
  items: UseInstantHybridSearchResult["items"],
  remoteHits: UseInstantHybridSearchResult["remoteHits"],
): readonly CommandPaletteSearchHit[] {
  const remoteByEntityKey = new Map<string, UseInstantHybridSearchResult["remoteHits"][number]>();
  for (const hit of remoteHits) {
    const key = `${hit.entityType}:${hit.entityId}`;
    if (!remoteByEntityKey.has(key)) {
      remoteByEntityKey.set(key, hit);
    }
  }
  return items.map((item): CommandPaletteSearchHit => {
    const remote = remoteByEntityKey.get(`${item.entityType}:${item.entityId}`);
    const documentId =
      item.documentId ??
      (item.entityType === CORE_ENTITY_TYPES.byKey.Document || item.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode
        ? asDocumentId(item.entityId)
        : null);
    return {
      entityType: item.nodeId ? "outline_node" : (remote?.entityType ?? item.entityType),
      entityId: remote?.entityId ?? item.nodeId ?? item.entityId,
      documentId,
      nodeId: item.nodeId,
      ...(item.projectId !== undefined ? { projectId: item.projectId } : {}),
      spaceId: item.spaceId ?? remote?.spaceId ?? asSpaceId("spc_inbox"),
      kind: item.kind,
      title: item.title,
      snippet: remote?.snippet ?? renderSnippetFromSegments(item.snippetSegments, item.excerpt),
      tags: item.tags,
      score: item.score,
      updatedAt: item.updatedAt ?? remote?.updatedAt ?? "",
      matchSource: item.matchSource ?? remote?.matchSource ?? "keyword",
    };
  });
}

function mapDocumentSummariesToPaletteHits(
  documents: readonly DocumentSummary[],
): readonly CommandPaletteSearchHit[] {
  return documents.map((doc): CommandPaletteSearchHit => ({
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: doc.id,
    documentId: doc.id,
    nodeId: null,
    spaceId: doc.spaceId,
    kind: doc.kind,
    title: doc.title,
    snippet: doc.excerpt ?? "",
    tags: doc.tags,
    score: 1,
    updatedAt: doc.updatedAt,
    matchSource: SEMANTIC_SEARCH_MODES.byKey.Keyword,
  }));
}

export function useCommandPaletteSearch({
  open,
  isCommandMode,
  searchMode,
  query,
  spaceId,
  kind,
  tag,
  unreadOnly,
  hasStructuredFilter = false,
}: UseCommandPaletteSearchParams) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const webSync = useWebSyncActions();
  const isOnline = useSyncEngineSelector(selectSyncOnline);

  const trimmedQuery = query.trim();
  const active = open && !isCommandMode && trimmedQuery.length > 0;
  const structuredOnlyActive =
    open && !isCommandMode && trimmedQuery.length === 0 && hasStructuredFilter && isOnline;
  const isLocalStorageDegraded = Boolean(webSync?.isLocalStorageDegraded);
  const localSearchIndex = !isLocalStorageDegraded ? (webSync?.runtime.searchIndex ?? null) : null;
  const replicaStore = !isLocalStorageDegraded ? (webSync?.runtime.replicaStore ?? null) : null;

  const handleSemanticFallback = useCallback(
    (fallbackError: unknown) => {
      inkadeNotifier.error(t("command.modeHybrid"), fallbackError);
    },
    [t],
  );

  const instant = useInstantHybridSearch(
    {
      query,
      ...(spaceId ? { spaceId } : {}),
      kind: kind ?? "all",
      ...(tag ? { tag } : {}),
      limit: 20,
    },
    {
      enabled: active,
      remoteMode: searchMode,
      debounceMs: 150,
      enableRemote: isOnline,
      isOnline,
      searchIndex: localSearchIndex,
      replicaStore,
      onSemanticFallback: handleSemanticFallback,
    },
  );

  const structuredListParams = useMemo(
    () => ({
      ...(spaceId ? { spaceId } : {}),
      ...(kind ? { kind } : {}),
      ...(tag ? { tag } : {}),
      ...(unreadOnly ? { unreadOnly: true } : {}),
      limit: 100,
    }),
    [kind, spaceId, tag, unreadOnly],
  );

  const structuredListQuery = useQuery({
    queryKey: [...inkadeQueryKeys.documentsPrefix(), "cmdk-structured", structuredListParams],
    enabled: structuredOnlyActive,
    queryFn: () => client.documents.listPage(structuredListParams),
    staleTime: 15_000,
  });

  const instantHits = useMemo<readonly CommandPaletteSearchHit[]>(
    () => mapInstantItemsToPaletteHits(instant.items, instant.remoteHits),
    [instant.items, instant.remoteHits],
  );

  const structuredHits = useMemo<readonly CommandPaletteSearchHit[]>(
    () => mapDocumentSummariesToPaletteHits(structuredListQuery.data?.documents ?? []),
    [structuredListQuery.data],
  );

  const hits = structuredOnlyActive ? structuredHits : instantHits;

  const semanticFallbackError = useMemo(() => {
    if (!active || (searchMode !== SEMANTIC_SEARCH_MODES.byKey.Hybrid && searchMode !== SEMANTIC_SEARCH_MODES.byKey.Semantic)) return null;
    if (!instant.semanticFallbackError) return null;
    return instant.semanticFallbackError instanceof Error
      ? instant.semanticFallbackError.message
      : t("common.unknownError");
  }, [active, instant.semanticFallbackError, searchMode, t]);

  return {
    searchQuery: {
      data: hits,
      isFetching: structuredOnlyActive ? structuredListQuery.isFetching : instant.isFetching,
      isLocalLoading: structuredOnlyActive ? false : instant.isLocalLoading,
      isRemoteLoading: structuredOnlyActive ? structuredListQuery.isFetching : instant.isRemoteLoading,
    },
    semanticFallbackError,
    activeSearchIdentity: instant.activeSearchIdentity,
  };
}
