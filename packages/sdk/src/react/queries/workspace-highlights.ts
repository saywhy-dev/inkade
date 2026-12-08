import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  normalizeTagKey,
  type DocumentKind,
  type HighlightColor,
  type HighlightStatus,
  type SpaceId,
  type WorkspaceHighlightItem,
  type WorkspaceHighlightsPageResponse,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useMemo } from "react";
import type { InkadeClient } from "../../client.ts";
import { inkadeQueryKeys, type WorkspaceHighlightsListFilter } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  executeQueryWithReplicaFallback,
  requireInkadeClient,
  usePrimeQueryFromReplica,
} from "../replica/replica-fallback.ts";
import {
  hasBootstrappedReplica,
  readReplicaDocuments,
  readReplicaHighlights,
} from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import { applyBaseOptions, type BaseQueryOptions } from "./query-helpers.ts";

export const DEFAULT_WORKSPACE_HIGHLIGHTS_LIMIT = 100;

export interface WorkspaceHighlightsQueryParams {
  readonly spaceId?: SpaceId | null | undefined;
  readonly tag?: string | null | undefined;
  readonly color?: HighlightColor | null | undefined;
  readonly status?: HighlightStatus | "all" | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export function normalizeWorkspaceHighlightsFilter(
  params: WorkspaceHighlightsQueryParams = {},
): WorkspaceHighlightsListFilter {
  const trimmedQuery = params.query?.trim();
  const trimmedTag = params.tag?.trim();
  return {
    ...(params.spaceId ? { spaceId: params.spaceId } : {}),
    ...(trimmedTag ? { tag: trimmedTag } : {}),
    ...(params.color ? { color: params.color } : {}),
    ...(params.status && params.status !== "all" ? { status: params.status } : {}),
    ...(params.kind ? { kind: params.kind } : {}),
    ...(trimmedQuery ? { query: trimmedQuery } : {}),
    ...(params.limit !== undefined ? { limit: params.limit } : {}),
    ...(params.offset !== undefined ? { offset: params.offset } : {}),
  };
}

/**
 * Joins local replica highlights with their parent documents and applies workspace-wide filters
 * matching `GET /api/v1/highlights` semantics when offline.
 */
export async function readReplicaWorkspaceHighlights(
  replicaStore: LocalReplicaStore,
  filter: WorkspaceHighlightsListFilter = {},
): Promise<WorkspaceHighlightsPageResponse | null> {
  const [meta, docs, highlights] = await Promise.all([
    replicaStore.getMeta(),
    readReplicaDocuments(replicaStore, {}),
    readReplicaHighlights(replicaStore),
  ]);
  if (!hasBootstrappedReplica(meta) && highlights.length === 0) {
    return null;
  }

  const docById = new Map(docs.map((doc) => [doc.id, doc]));
  const q = filter.query?.trim().toLowerCase() ?? "";
  const normTag = filter.tag ? normalizeTagKey(filter.tag) : null;
  const filtered: WorkspaceHighlightItem[] = [];

  for (const hl of highlights) {
    const doc = docById.get(hl.documentId);
    if (!doc) continue;
    if (filter.spaceId && doc.spaceId !== filter.spaceId) continue;
    if (filter.color && hl.color !== filter.color) continue;
    if (filter.status && hl.status !== filter.status) continue;
    if (filter.kind && doc.kind !== filter.kind) continue;
    if (normTag && !doc.tags.some((t) => normalizeTagKey(t) === normTag)) continue;
    if (
      q &&
      !hl.quote.toLowerCase().includes(q) &&
      !hl.noteMarkdown.toLowerCase().includes(q) &&
      !doc.title.toLowerCase().includes(q)
    ) {
      continue;
    }
    filtered.push({
      ...hl,
      documentTitle: doc.title,
      documentKind: doc.kind,
      spaceId: doc.spaceId,
      documentTags: doc.tags,
    });
  }

  const limit = Math.max(1, Math.floor(filter.limit ?? DEFAULT_WORKSPACE_HIGHLIGHTS_LIMIT));
  const offset = Math.max(0, Math.floor(filter.offset ?? 0));
  const sliced = filtered.slice(offset, offset + limit);
  return {
    highlights: sliced,
    total: filtered.length,
    hasMore: offset + sliced.length < filtered.length,
  };
}

export const workspaceHighlightsQueryOptions = {
  workspaceHighlights: (client: InkadeClient, params: WorkspaceHighlightsQueryParams = {}) => {
    const filter = normalizeWorkspaceHighlightsFilter(params);
    return queryOptions({
      queryKey: inkadeQueryKeys.workspaceHighlights(filter),
      queryFn: () => client.highlights.listAll(filter),
    });
  },
};

/**
 * Shared cross-platform workspace highlights feed hook backed by `GET /api/v1/highlights`
 * with seamless `LocalReplicaStore` offline fallback and 0ms replica priming.
 */
export function useInkadeWorkspaceHighlights(
  params: WorkspaceHighlightsQueryParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<WorkspaceHighlightsPageResponse> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const filter = useMemo(
    () =>
      normalizeWorkspaceHighlightsFilter({
        spaceId: params.spaceId,
        tag: params.tag,
        color: params.color,
        status: params.status,
        kind: params.kind,
        query: params.query,
        limit: params.limit ?? DEFAULT_WORKSPACE_HIGHLIGHTS_LIMIT,
        offset: params.offset,
      }),
    [
      params.color,
      params.kind,
      params.limit,
      params.offset,
      params.query,
      params.spaceId,
      params.status,
      params.tag,
    ],
  );
  const queryKey = inkadeQueryKeys.workspaceHighlights(filter);
  const enabled = options?.enabled ?? true;

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaWorkspaceHighlights(replicaStore, filter),
    shouldSeed: (data, hasBootstrap) => hasBootstrap || data.highlights.length > 0,
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeQueryWithReplicaFallback<WorkspaceHighlightsPageResponse>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).highlights.listAll(filter),
        readReplica: (replicaStore) => readReplicaWorkspaceHighlights(replicaStore, filter),
        emptyErrorMessage: "Highlights are not available offline yet",
      }),
    ...applyBaseOptions(options),
  });
}
