import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useEffect } from "react";
import type {
  DocumentKind,
  DocumentTemplate,
  InboxFeedQuery,
  InboxFeedResponse,
  SavedView,
  Space,
  SpaceId,
  SpaceSummaryResponse,
  StorageBucketsResponse,
  UserPreferencesRecord,
  WorkspaceSummary,
  WorkspaceTagEntry,
  WorkspaceTagImpactResponse,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { BootstrapResponse, InkadeClient, WhoAmIScopeResponse } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  executeReplicaFirstQuery,
  requireInkadeClient,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "../replica/replica-fallback.ts";
import { watchInboxFeedViewerSync } from "../replica/replica-inbox-feed-sync.ts";
import {
  readReplicaSavedViews,
  readReplicaSpaces,
  readReplicaTemplates,
  readReplicaWorkspaceTags,
} from "../replica/replica-readers.ts";
import { readReplicaWorkspaceSummary } from "../replica/replica-summary.ts";
import {
  applyBaseOptions,
  nullableIdQuery,
  pickDefinedFields,
  type BaseQueryOptions,
} from "./query-helpers.ts";

const INBOX_FEED_QUERY_KEYS = [
  "limit",
  "cursor",
  "includeRead",
  "kind",
] as const satisfies readonly (keyof InboxFeedQuery)[];

function pickDefinedInboxFeedQuery(query: InboxFeedQuery = {}): InboxFeedQuery {
  return pickDefinedFields(query, INBOX_FEED_QUERY_KEYS);
}

export const workspaceQueryOptions = {
  bootstrap: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.bootstrap(),
      queryFn: () => client.bootstrap.status(),
    }),

  whoami: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.whoami(),
      queryFn: () => client.auth.whoami(),
    }),

  spaces: (client: InkadeClient, includeArchived = false) =>
    queryOptions({
      queryKey: inkadeQueryKeys.spaces(includeArchived),
      queryFn: () => client.spaces.list({ includeArchived }),
    }),

  space: (client: InkadeClient, spaceId: SpaceId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.space(spaceId),
      queryFn: () => client.spaces.get(spaceId),
    }),

  spaceSummary: (client: InkadeClient, spaceId: SpaceId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.spaceSummary(spaceId),
      queryFn: () => client.spaces.getSummary(spaceId),
    }),

  tags: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.tags(),
      queryFn: () => client.tags.list(),
    }),

  tagImpact: (client: InkadeClient, tag: string) =>
    queryOptions({
      queryKey: [...inkadeQueryKeys.tags(), "impact", tag] as const,
      queryFn: () => client.tags.impact(tag),
    }),

  inboxFeed: (client: InkadeClient, query: InboxFeedQuery = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.inboxFeed(pickDefinedInboxFeedQuery(query)),
      queryFn: () => client.inbox.feed(query),
    }),

  workspaceSummary: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.workspaceSummary(),
      queryFn: () => client.workspace.summary(),
    }),

  storageBuckets: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.storageBuckets(),
      queryFn: () => client.workspace.storageBuckets(),
    }),

  templates: (client: InkadeClient, kind?: DocumentKind) =>
    queryOptions({
      queryKey: inkadeQueryKeys.templates(kind),
      queryFn: () => client.templates.list(kind),
    }),

  savedViews: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.savedViews(),
      queryFn: () => client.savedViews.list(),
    }),

  preferences: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.preferences(),
      queryFn: () => client.preferences.get(),
    }),
};

export function useInkadeBootstrap(options?: BaseQueryOptions): UseQueryResult<BootstrapResponse> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.bootstrap(client), ...applyBaseOptions(options) });
}

function useInboxFeedViewerSync(): void {
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const replicaStore = syncCtx?.replicaStore ?? null;
  useEffect(() => {
    if (!replicaStore) return;
    watchInboxFeedViewerSync(queryClient, replicaStore, { online: true });
  }, [queryClient, replicaStore]);
}

export function useInkadeWhoami(options?: BaseQueryOptions): UseQueryResult<WhoAmIScopeResponse> {
  const client = useInkadeClient();
  useInboxFeedViewerSync();
  return useQuery({ ...workspaceQueryOptions.whoami(client), ...applyBaseOptions(options) });
}

function useReplicaBackedQuery<T>(params: {
  readonly queryKey: readonly unknown[];
  readonly entityType?: string | undefined;
  readonly options?: BaseQueryOptions | undefined;
  readonly fetchRemote: (client: InkadeClient) => Promise<T>;
  readonly readReplica: (replicaStore: LocalReplicaStore) => Promise<T | null>;
  readonly shouldSeed?: ((data: T, hasBootstrap: boolean) => boolean) | undefined;
  readonly emptyErrorMessage?: string | undefined;
}): UseQueryResult<T> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const enabled = params.options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey: params.queryKey,
    enabled,
    syncCtx,
    readReplica: params.readReplica,
    shouldSeed: params.shouldSeed,
  });

  return useQuery({
    queryKey: params.queryKey,
    queryFn: () =>
      executeReplicaFirstQuery<T>({
        syncCtx,
        entityType: params.entityType,
        fetchRemote: () => params.fetchRemote(requireInkadeClient(client)),
        readReplica: params.readReplica,
        emptyErrorMessage: params.emptyErrorMessage,
      }),
    ...applyBaseOptions(
      params.options,
      true,
      resolveReplicaFirstStaleTime(isReplicaFresh, params.entityType),
    ),
  });
}

export function useInkadeSpaces(
  options?: BaseQueryOptions & { readonly includeArchived?: boolean | undefined },
): UseQueryResult<readonly Space[]> {
  const includeArchived = options?.includeArchived ?? false;
  return useReplicaBackedQuery<readonly Space[]>({
    queryKey: inkadeQueryKeys.spaces(includeArchived),
    entityType: "space",
    options,
    fetchRemote: (client) => client.spaces.list({ includeArchived }),
    readReplica: (replicaStore) => readReplicaSpaces(replicaStore, { includeArchived }),
    shouldSeed: (spaces, hasBootstrap) => hasBootstrap || spaces.length > 0,
  });
}

export function useInkadeWorkspaceSummary(
  options?: BaseQueryOptions,
): UseQueryResult<WorkspaceSummary> {
  return useReplicaBackedQuery<WorkspaceSummary>({
    queryKey: inkadeQueryKeys.workspaceSummary(),
    options,
    fetchRemote: (client) => client.workspace.summary(),
    readReplica: (replicaStore) => readReplicaWorkspaceSummary(replicaStore),
    emptyErrorMessage: "Workspace summary is not yet available offline",
  });
}

export function useInkadeSavedViews(options?: BaseQueryOptions): UseQueryResult<readonly SavedView[]> {
  return useReplicaBackedQuery<readonly SavedView[]>({
    queryKey: inkadeQueryKeys.savedViews(),
    entityType: "saved_view",
    options,
    fetchRemote: (client) => client.savedViews.list(),
    readReplica: (replicaStore) => readReplicaSavedViews(replicaStore),
    shouldSeed: (views, hasBootstrap) => hasBootstrap || views.length > 0,
  });
}

export function useInkadeTemplates(
  kind?: DocumentKind,
  options?: BaseQueryOptions,
): UseQueryResult<readonly DocumentTemplate[]> {
  return useReplicaBackedQuery<readonly DocumentTemplate[]>({
    queryKey: inkadeQueryKeys.templates(kind),
    entityType: "document_template",
    options,
    fetchRemote: (client) => client.templates.list(kind),
    readReplica: (replicaStore) => readReplicaTemplates(replicaStore, kind),
    shouldSeed: (templates, hasBootstrap) => hasBootstrap || templates.length > 0,
  });
}

export function useInkadeStorageBuckets(
  options?: BaseQueryOptions,
): UseQueryResult<StorageBucketsResponse> {
  const client = useInkadeClient();
  return useQuery({
    ...workspaceQueryOptions.storageBuckets(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadePreferences(
  options?: BaseQueryOptions,
): UseQueryResult<UserPreferencesRecord> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.preferences(client), ...applyBaseOptions(options) });
}

export function useInkadeTags(
  options?: BaseQueryOptions,
): UseQueryResult<readonly WorkspaceTagEntry[]> {
  return useReplicaBackedQuery<readonly WorkspaceTagEntry[]>({
    queryKey: inkadeQueryKeys.tags(),
    entityType: "workspace_tag",
    options,
    fetchRemote: (client) => client.tags.list(),
    readReplica: (replicaStore) => readReplicaWorkspaceTags(replicaStore),
    shouldSeed: (tags, hasBootstrap) => hasBootstrap || tags.length > 0,
  });
}

export function useInkadeTagImpact(
  tag: string | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<WorkspaceTagImpactResponse> {
  const client = useInkadeClient();
  const cleanTag = tag ? tag.trim() : "";
  return useQuery({
    ...workspaceQueryOptions.tagImpact(client, cleanTag),
    ...applyBaseOptions(options, Boolean(cleanTag)),
  });
}

export function useInkadeSpaceSummary(
  spaceId: SpaceId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<SpaceSummaryResponse> {
  const client = useInkadeClient();
  return useQuery<SpaceSummaryResponse>(
    nullableIdQuery<SpaceSummaryResponse, SpaceId>(
      spaceId,
      inkadeQueryKeys.spaceSummaryPrefix(),
      "spaceId is required",
      (id) => workspaceQueryOptions.spaceSummary(client, id),
      options,
    ),
  );
}

export function useInkadeInboxFeed(
  query: InboxFeedQuery = {},
  options?: BaseQueryOptions,
): UseQueryResult<InboxFeedResponse> {
  const client = useInkadeClient();
  useInboxFeedViewerSync();
  return useQuery({
    ...workspaceQueryOptions.inboxFeed(client, query),
    ...applyBaseOptions(options),
  });
}
