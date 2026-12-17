import {
  asDocumentId,
  asSpaceId,
  normalizeTagKey,
  type DocumentKind,
  type DocumentSummary,
  type HighlightSegment,
  type SpaceId,
  type UnifiedSearchHitInput,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeUnifiedSearch,
  useSyncEngineSelector,
  type LocalUnifiedSearchFn,
} from "@inkade/sdk/react";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useWebSyncActions } from "../../features/sync/index.ts";
import { runCommandPaletteSearch, type CommandPaletteSearchOutcome } from "./command-filters.ts";
import type { CommandPaletteSearchHit, CommandSearchMode } from "./command-palette-types.tsx";

export interface UseCommandPaletteSearchParams {
  readonly open: boolean;
  readonly isCommandMode: boolean;
  readonly searchMode: CommandSearchMode;
  readonly query: string;
  readonly spaceId: SpaceId | undefined;
  readonly kind: DocumentKind | undefined;
  readonly tag: string | undefined;
}

function renderSnippetFromSegments(
  segments: readonly HighlightSegment[],
  fallback: string,
): string {
  if (segments.length === 0) return fallback;
  return segments.map((seg) => (seg.highlighted ? `<mark>${seg.text}</mark>` : seg.text)).join("");
}

interface HybridCommandPaletteResult extends CommandPaletteSearchOutcome {
  readonly requestQuery: string;
  readonly requestSpaceId: SpaceId | undefined;
  readonly requestKind: DocumentKind | undefined;
  readonly requestTag: string | undefined;
}

type WebSyncRuntime = NonNullable<ReturnType<typeof useWebSyncActions>>["runtime"];
type UnifiedKeywordResult = ReturnType<typeof useInkadeUnifiedSearch>;
const selectSyncIsOffline = (state: { readonly online: boolean } | null): boolean =>
  state?.online === false;

async function executeLocalPaletteSearch(
  q: string,
  ctx: Parameters<LocalUnifiedSearchFn>[1],
  localSearchIndex: WebSyncRuntime["searchIndex"] | null,
  replicaStore: WebSyncRuntime["replicaStore"] | null,
): Promise<UnifiedSearchHitInput[]> {
  if (!localSearchIndex) return [];
  const localHits = await localSearchIndex.search(q, {
    ...(ctx.spaceId !== undefined ? { spaceIds: [ctx.spaceId] } : {}),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
    limit: ctx.limit ?? 20,
  });
  const normalizedTag = ctx.tag ? normalizeTagKey(ctx.tag) : null;
  const mapped: UnifiedSearchHitInput[] = [];
  for (const hit of localHits) {
    const entity = replicaStore
      ? await replicaStore.getEntity<DocumentSummary>("document", hit.id)
      : null;
    const doc = entity?.data && typeof entity.data.kind === "string" ? entity.data : null;
    if (doc?.trashedAt) continue;
    const docKind = doc?.kind ?? "article";
    const docTags = doc?.tags ?? [];
    if (ctx.kind !== undefined && docKind !== ctx.kind) continue;
    if (normalizedTag !== null && !docTags.some((item) => normalizeTagKey(item) === normalizedTag)) continue;
    mapped.push({
      documentId: asDocumentId(hit.id),
      title: doc?.title ?? "",
      kind: docKind,
      excerpt: doc?.excerpt ?? "",
      spaceId: hit.spaceId,
      tags: docTags,
      updatedAt: doc?.updatedAt ?? hit.updatedAt,
      score: hit.score,
    });
  }
  return mapped;
}

function mapKeywordItemsToPaletteHits(
  items: UnifiedKeywordResult["items"],
  remoteHits: UnifiedKeywordResult["remoteHits"],
): readonly CommandPaletteSearchHit[] {
  const remoteById = new Map(
    remoteHits
      .filter((hit) => hit.documentId !== null)
      .map((hit) => [hit.documentId!, hit]),
  );
  return items.map((item): CommandPaletteSearchHit => {
    const docId = asDocumentId(item.id);
    const remote = remoteById.get(docId);
    return {
      entityType: item.nodeId ? "outline_node" : (remote?.entityType ?? "document"),
      entityId: remote?.entityId ?? item.nodeId ?? item.id,
      documentId: docId,
      nodeId: item.nodeId,
      spaceId: item.spaceId ?? remote?.spaceId ?? asSpaceId("spc_inbox"),
      kind: item.kind,
      title: item.title,
      snippet: remote?.snippet ?? renderSnippetFromSegments(item.snippetSegments, item.excerpt),
      tags: item.tags,
      score: item.score,
      updatedAt: item.updatedAt ?? remote?.updatedAt ?? "",
      matchSource: "keyword",
    };
  });
}

export function useCommandPaletteSearch({
  open,
  isCommandMode,
  searchMode,
  query,
  spaceId,
  kind,
  tag,
}: UseCommandPaletteSearchParams) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const webSync = useWebSyncActions();
  const isOffline = useSyncEngineSelector(selectSyncIsOffline);
  const [semanticFallbackError, setSemanticFallbackError] = useState<string | null>(null);
  const notifiedSemanticFailureRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setSemanticFallbackError(null);
      notifiedSemanticFailureRef.current = false;
    }
  }, [open]);

  const active = open && !isCommandMode && query.length > 0;
  const activeSearchIdentity = `${query}\u0000${spaceId ?? ""}\u0000${kind ?? ""}\u0000${tag ?? ""}`;
  const isLocalStorageDegraded = Boolean(webSync?.isLocalStorageDegraded);
  const localSearchIndex = !isLocalStorageDegraded ? (webSync?.runtime.searchIndex ?? null) : null;
  const replicaStore = !isLocalStorageDegraded ? (webSync?.runtime.replicaStore ?? null) : null;

  const searchLocal = useCallback<LocalUnifiedSearchFn>(
    (q, ctx) => executeLocalPaletteSearch(q, ctx, localSearchIndex, replicaStore),
    [localSearchIndex, replicaStore],
  );

  const unifiedKeyword = useInkadeUnifiedSearch(
    { query, spaceId, kind: kind ?? "all", tag, limit: 20 },
    {
      enabled: active && searchMode === "keyword",
      searchLocal: localSearchIndex ? searchLocal : undefined,
    },
  );

  const hybridQuery = useQuery({
    queryKey: inkadeQueryKeys.semanticSearch(query, "hybrid", spaceId, kind, tag),
    queryFn: async ({ signal }): Promise<HybridCommandPaletteResult> => {
      const outcome = await runCommandPaletteSearch({
        client, searchMode: "hybrid", q: query, spaceId, kind, tag,
        signal,
        isOffline,
        localSearchIndex, replicaStore,
      });
      return {
        ...outcome,
        requestQuery: query,
        requestSpaceId: spaceId,
        requestKind: kind,
        requestTag: tag,
      };
    },
    enabled: active && searchMode === "hybrid",
  });

  const currentHybridResult = useMemo(() => {
    const data = hybridQuery.data;
    if (!data) return null;
    if (
      data.requestQuery !== query ||
      data.requestSpaceId !== spaceId ||
      data.requestKind !== kind ||
      data.requestTag !== tag
    ) {
      return null;
    }
    return data;
  }, [hybridQuery.data, query, spaceId, kind, tag]);

  useEffect(() => {
    if (!active || searchMode !== "hybrid") return;
    setSemanticFallbackError(null);
    notifiedSemanticFailureRef.current = false;
  }, [active, activeSearchIdentity, searchMode]);

  useEffect(() => {
    if (!active || searchMode !== "hybrid" || !currentHybridResult) return;
    const fallback = currentHybridResult.semanticFallbackError;
    if (!fallback) {
      setSemanticFallbackError(null);
      notifiedSemanticFailureRef.current = false;
      return;
    }
    setSemanticFallbackError(
      fallback instanceof Error ? fallback.message : t("common.unknownError"),
    );
    if (!notifiedSemanticFailureRef.current) {
      notifiedSemanticFailureRef.current = true;
      inkadeNotifier.error(t("command.modeHybrid"), fallback);
    }
  }, [active, currentHybridResult, searchMode, t]);

  const hits = useMemo<readonly CommandPaletteSearchHit[]>(
    () =>
      searchMode === "hybrid"
        ? (currentHybridResult?.hits ?? [])
        : mapKeywordItemsToPaletteHits(unifiedKeyword.items, unifiedKeyword.remoteHits),
    [currentHybridResult, searchMode, unifiedKeyword.items, unifiedKeyword.remoteHits],
  );

  const isFetching = searchMode === "hybrid" ? hybridQuery.isFetching : unifiedKeyword.isFetching;
  return {
    searchQuery: { data: hits, isFetching },
    semanticFallbackError: searchMode === "hybrid" ? semanticFallbackError : null,
  };
}
