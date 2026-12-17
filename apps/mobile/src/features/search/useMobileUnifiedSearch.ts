import {
  tagMatchesHierarchyFilter,
  type DocumentKind,
  type OpenEntityType,
  type ProjectId,
  type SpaceId,
  type UnifiedSearchHitInput,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  readReplicaProjects,
  readReplicaTasks,
  useInkadeUnifiedSearch,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useCallback, useMemo, useState } from "react";
import { getActiveMobileSyncStores } from "../../api/client.ts";
import { useDebouncedSearchQuery } from "../../lib/debounced-search-query.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { queryMobileOfflineSearch, type MobileSharedSyncStores } from "../../storage/sync-sqlite-store.ts";
import {
  offlineSearchHitToUnifiedInput,
  resolveSearchFilterTarget,
  toMobileSearchResultItem,
  type MobileSearchResultItem,
  type SearchKindFilter,
} from "./search-helpers.ts";

export interface UseMobileUnifiedSearchInput {
  readonly query: string;
  readonly kindFilter: SearchKindFilter;
  readonly spaceId?: SpaceId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly tag?: string | undefined;
  readonly isConnected: boolean;
  readonly isOnline: boolean;
  readonly limit?: number | undefined;
}

export interface UseMobileUnifiedSearchResult {
  readonly results: readonly MobileSearchResultItem[];
  readonly isSearching: boolean;
  readonly hasSyncedDocs: boolean;
  readonly errorMessage: string | null;
}

interface LocalSearchContext {
  readonly entityType?: OpenEntityType | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tag?: string | undefined;
  readonly limit?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

async function searchLocalDocuments(
  stores: MobileSharedSyncStores,
  query: string,
  ctx: LocalSearchContext,
  fallbackLimit: number,
): Promise<readonly UnifiedSearchHitInput[]> {
  const effectiveLimit = ctx.limit ?? fallbackLimit;
  const fetchLimit = ctx.kind || ctx.tag ? Math.max(effectiveLimit * 3, 60) : effectiveLimit;
  const hits = await queryMobileOfflineSearch(stores, query, {
    limit: fetchLimit,
    ...(ctx.spaceId ? { spaceIds: [ctx.spaceId] } : {}),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  });
  const tagFilter = ctx.tag?.trim();
  const filtered = hits.filter((hit) => {
    if (ctx.spaceId && hit.spaceId !== ctx.spaceId) return false;
    if (ctx.kind && hit.kind !== ctx.kind) return false;
    if (tagFilter && !hit.tags.some((item) => tagMatchesHierarchyFilter(item, tagFilter))) {
      return false;
    }
    return true;
  });
  return filtered.slice(0, effectiveLimit).map(offlineSearchHitToUnifiedInput);
}

async function searchLocalTasks(
  replicaStores: readonly LocalReplicaStore[],
  query: string,
  ctx: LocalSearchContext,
  fallbackLimit: number,
): Promise<readonly UnifiedSearchHitInput[]> {
  const effectiveLimit = ctx.limit ?? fallbackLimit;
  const byId = new Map<string, UnifiedSearchHitInput>();
  for (const replicaStore of replicaStores) {
    const tasks = await readReplicaTasks(replicaStore, {
      q: query,
      includeCompleted: true,
      ...(ctx.spaceId ? { spaceId: ctx.spaceId } : {}),
      ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
      ...(ctx.tag ? { tag: ctx.tag } : {}),
      limit: effectiveLimit,
    });
    for (const task of tasks ?? []) {
      if (byId.has(task.id)) continue;
      byId.set(task.id, {
        entityType: "task",
        entityId: task.id,
        projectId: task.projectId,
        title: task.title,
        excerpt: task.descriptionText,
        spaceId: task.spaceId,
        tags: task.tags,
        updatedAt: task.updatedAt,
        score: 1,
      });
    }
  }
  return [...byId.values()].slice(0, effectiveLimit);
}

async function searchLocalProjects(
  replicaStores: readonly LocalReplicaStore[],
  query: string,
  ctx: LocalSearchContext,
  fallbackLimit: number,
): Promise<readonly UnifiedSearchHitInput[]> {
  const effectiveLimit = ctx.limit ?? fallbackLimit;
  const needle = query.trim().toLowerCase();
  const byId = new Map<string, UnifiedSearchHitInput>();
  for (const replicaStore of replicaStores) {
    const projects = await readReplicaProjects(replicaStore, {
      ...(ctx.spaceId ? { spaceId: ctx.spaceId } : {}),
      includeArchived: false,
    });
    for (const project of projects) {
      if (byId.has(project.id)) continue;
      if (ctx.projectId && project.id !== ctx.projectId) continue;
      const hay = `${project.name} ${project.keyPrefix} ${project.slug} ${project.summary}`.toLowerCase();
      if (!hay.includes(needle)) continue;
      byId.set(project.id, {
        entityType: "project",
        entityId: project.id,
        projectId: project.id,
        title: project.name,
        excerpt: project.summary,
        spaceId: project.spaceId,
        tags: [],
        updatedAt: project.updatedAt,
        score: 1,
      });
    }
  }
  return [...byId.values()].slice(0, effectiveLimit);
}

async function hasSyncedLocalEntries(
  replicaStores: readonly LocalReplicaStore[],
  entityType: OpenEntityType | undefined,
): Promise<boolean> {
  const typesToCheck: readonly OpenEntityType[] = entityType
    ? [entityType]
    : ["document", "task", "project"];
  for (const store of replicaStores) {
    for (const type of typesToCheck) {
      const list = await store.listEntities(type);
      if (list.length > 0) return true;
    }
  }
  return false;
}

/**
 * Fuses server `/api/v1/search` and local native SQLite FTS5 (`queryMobileOfflineSearch`) +
 * local replica tasks/projects via `@inkade/sdk/react` `useInkadeUnifiedSearch` + `@inkade/core`
 * `mergeUnifiedSearchHits`.
 */
export function useMobileUnifiedSearch({
  query,
  kindFilter,
  spaceId,
  projectId,
  tag,
  isConnected,
  isOnline,
  limit = 30,
}: UseMobileUnifiedSearchInput): UseMobileUnifiedSearchResult {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const rawQuery = query.trim();
  const trimmedQuery = useDebouncedSearchQuery(query);
  const isDebouncing = rawQuery.length > 0 && trimmedQuery !== rawQuery;
  const [hasSyncedDocs, setHasSyncedDocs] = useState(true);
  const contextReplicaStore = syncCtx?.replicaStore ?? null;

  const searchLocal = useCallback(
    async (
      q: string,
      ctx: LocalSearchContext,
    ): Promise<readonly UnifiedSearchHitInput[]> => {
      if (ctx.signal?.aborted) return [];
      const stores = await getActiveMobileSyncStores();
      if (ctx.signal?.aborted) return [];

      const replicaStores: LocalReplicaStore[] = [stores.replicaStore];
      if (contextReplicaStore && contextReplicaStore !== stores.replicaStore) {
        replicaStores.push(contextReplicaStore);
      }

      const wantDocs = (ctx.entityType === undefined || ctx.entityType === "document") && !ctx.projectId;
      const wantTasks = (ctx.entityType === undefined || ctx.entityType === "task") && !ctx.kind;
      const wantProjects =
        (ctx.entityType === undefined || ctx.entityType === "project") && !ctx.kind && !ctx.tag;

      const [docHits, taskHits, projectHits] = await Promise.all([
        wantDocs ? searchLocalDocuments(stores, q, ctx, limit) : Promise.resolve([]),
        wantTasks ? searchLocalTasks(replicaStores, q, ctx, limit) : Promise.resolve([]),
        wantProjects ? searchLocalProjects(replicaStores, q, ctx, limit) : Promise.resolve([]),
      ]);

      const combined = [...docHits, ...taskHits, ...projectHits];
      if (combined.length > 0) {
        setHasSyncedDocs(true);
      } else {
        setHasSyncedDocs(await hasSyncedLocalEntries(replicaStores, ctx.entityType));
      }
      return combined;
    },
    [contextReplicaStore, limit],
  );

  const filterTarget = resolveSearchFilterTarget(kindFilter);
  const normalizedTag = tag?.trim() || undefined;
  const unified = useInkadeUnifiedSearch(
    {
      query: trimmedQuery,
      ...(filterTarget.entityType ? { entityType: filterTarget.entityType } : {}),
      ...(spaceId ? { spaceId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(normalizedTag ? { tag: normalizedTag } : {}),
      kind: filterTarget.kind ?? "all",
      limit,
    },
    {
      enabled: trimmedQuery.length > 0,
      enableRemote: isConnected && isOnline,
      searchLocal,
    },
  );

  const results = useMemo(
    () => unified.items.map(toMobileSearchResultItem),
    [unified.items],
  );

  const isSearching =
    rawQuery.length > 0 &&
    results.length === 0 &&
    (isDebouncing || unified.isLocalLoading || (isOnline && unified.isRemoteLoading));

  const errorMessage =
    unified.isError && unified.error ? formatErrorMessage(unified.error, t) : null;

  return {
    results,
    isSearching,
    hasSyncedDocs,
    errorMessage,
  };
}
