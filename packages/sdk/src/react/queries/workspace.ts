import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  DocumentKind,
  DocumentTemplate,
  InboxFeedQuery,
  InboxFeedResponse,
  SavedView,
  Space,
  SpaceId,
  SpacePropertySchema,
  SpaceSummaryResponse,
  StorageBucketsResponse,
  TemplateId,
  UserPreferencesRecord,
  WorkspaceSummary,
  WorkspaceTagEntry,
} from "@inkade/core";
import type { BootstrapResponse, InkadeClient, WhoAmIScopeResponse } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  executeQueryWithReplicaFallback,
  requireInkadeClient,
  usePrimeQueryFromReplica,
} from "../replica/replica-fallback.ts";
import {
  readReplicaSavedViews,
  readReplicaSpaces,
  readReplicaTemplates,
} from "../replica/replica-readers.ts";
import { readReplicaWorkspaceSummary } from "../replica/replica-summary.ts";
import {
  applyBaseOptions,
  nullableIdQuery,
  nullableStringKey,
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

  inboxFeed: (client: InkadeClient, query: InboxFeedQuery = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.inboxFeed(pickDefinedInboxFeedQuery(query)),
      queryFn: () => client.inbox.feed(query),
    }),

  spaceSchemas: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.spaceSchemas(),
      queryFn: () => client.spaces.listSchemas(),
    }),

  spaceSchema: (client: InkadeClient, spaceId: SpaceId, templateId?: TemplateId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.spaceSchema(spaceId, templateId),
      queryFn: () => client.spaces.getSchema(spaceId, templateId ? { templateId } : undefined),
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

export function useInkadeWhoami(options?: BaseQueryOptions): UseQueryResult<WhoAmIScopeResponse> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.whoami(client), ...applyBaseOptions(options) });
}

export function useInkadeSpaces(
  options?: BaseQueryOptions & { readonly includeArchived?: boolean | undefined },
): UseQueryResult<readonly Space[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const includeArchived = options?.includeArchived ?? false;
  const queryKey = inkadeQueryKeys.spaces(includeArchived);
  const enabled = options?.enabled ?? true;

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaSpaces(replicaStore, { includeArchived }),
    shouldSeed: (spaces, hasBootstrap) => hasBootstrap || spaces.length > 0,
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeQueryWithReplicaFallback<readonly Space[]>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).spaces.list({ includeArchived }),
        readReplica: (replicaStore) => readReplicaSpaces(replicaStore, { includeArchived }),
      }),
    ...applyBaseOptions(options),
  });
}

export function useInkadeSpaceSchemas(
  options?: BaseQueryOptions,
): UseQueryResult<readonly SpacePropertySchema[]> {
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.spaceSchemas(client), ...applyBaseOptions(options) });
}

export function useInkadeSpaceSchema(
  spaceId: SpaceId | undefined,
  templateId?: TemplateId,
  options?: BaseQueryOptions,
): UseQueryResult<SpacePropertySchema | null> {
  const client = useInkadeClient();
  return useQuery({
    queryKey: spaceId
      ? inkadeQueryKeys.spaceSchema(spaceId, templateId)
      : nullableStringKey(inkadeQueryKeys.spaceSchemaPrefix(), { templateId }),
    queryFn: () => {
      if (!spaceId) return null;
      return client.spaces.getSchema(spaceId, templateId ? { templateId } : undefined);
    },
    ...applyBaseOptions(options, Boolean(spaceId)),
  });
}

export function useInkadeWorkspaceSummary(
  options?: BaseQueryOptions,
): UseQueryResult<WorkspaceSummary> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = inkadeQueryKeys.workspaceSummary();
  const enabled = options?.enabled ?? true;

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaWorkspaceSummary(replicaStore),
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeQueryWithReplicaFallback<WorkspaceSummary>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).workspace.summary(),
        readReplica: (replicaStore) => readReplicaWorkspaceSummary(replicaStore),
        emptyErrorMessage: "Workspace summary is not yet available offline",
      }),
    ...applyBaseOptions(options),
  });
}

export function useInkadeSavedViews(options?: BaseQueryOptions): UseQueryResult<readonly SavedView[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = inkadeQueryKeys.savedViews();
  const enabled = options?.enabled ?? true;

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaSavedViews(replicaStore),
    shouldSeed: (views, hasBootstrap) => hasBootstrap || views.length > 0,
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeQueryWithReplicaFallback<readonly SavedView[]>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).savedViews.list(),
        readReplica: (replicaStore) => readReplicaSavedViews(replicaStore),
      }),
    ...applyBaseOptions(options),
  });
}

export function useInkadeTemplates(
  kind?: DocumentKind,
  options?: BaseQueryOptions,
): UseQueryResult<readonly DocumentTemplate[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = inkadeQueryKeys.templates(kind);
  const enabled = options?.enabled ?? true;

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaTemplates(replicaStore, kind),
    shouldSeed: (templates, hasBootstrap) => hasBootstrap || templates.length > 0,
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeQueryWithReplicaFallback<readonly DocumentTemplate[]>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).templates.list(kind),
        readReplica: (replicaStore) => readReplicaTemplates(replicaStore, kind),
      }),
    ...applyBaseOptions(options),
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
  const client = useInkadeClient();
  return useQuery({ ...workspaceQueryOptions.tags(client), ...applyBaseOptions(options) });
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
  return useQuery({
    ...workspaceQueryOptions.inboxFeed(client, query),
    ...applyBaseOptions(options),
  });
}
