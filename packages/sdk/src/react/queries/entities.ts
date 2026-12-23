import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { COMMENT_STATUS_FILTERS, type CommentStatusFilter } from "@inkade/core/pure";
import type {
  EntityAttachmentRecord,
  EntityCommentId,
  EntityCommentListItem,
  EntityCommentRecord,
  EntityCommentThread,
  EntityLinkRecord,
  EntityPropertySchema,
  EntityTagRecord,
  OpenEntityType,
  ResolvedHierarchicalGuidance,
} from "@inkade/core";
import type {
  DiscoverSchemaInput,
  DiscoverSchemaResponse,
  InkadeClient,
  QueryEntitiesInput,
  QueryEntitiesResponse,
  ResolveGuidanceInput,
} from "../../client.ts";
import {
  inkadeQueryKeys,
  type EntityAttachmentsListFilter,
  type EntityCommentsListFilter,
  type EntityLinksListFilter,
  type PropertySchemasListFilter,
} from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  executeReplicaFirstQuery,
  requireInkadeClient,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "../replica/replica-fallback.ts";
import {
  readReplicaEntityComments,
  readReplicaEntityLinks,
  readReplicaEntityTags,
  readReplicaPropertySchemas,
} from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import { applyBaseOptions, nullableIdQuery, type BaseQueryOptions } from "./query-helpers.ts";

export const entityQueryOptions = {
  entityComments: (client: InkadeClient, filter: EntityCommentsListFilter = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.entityComments(filter),
      queryFn: () => client.comments.list(filter),
    }),

  entityComment: (client: InkadeClient, commentId: EntityCommentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.entityComment(commentId),
      queryFn: () => client.comments.get(commentId),
    }),

  entityCommentThreads: (
    client: InkadeClient,
    targetType: OpenEntityType,
    targetId: string,
    status: CommentStatusFilter = COMMENT_STATUS_FILTERS.byKey.All,
  ) =>
    queryOptions({
      queryKey: inkadeQueryKeys.entityCommentThreads(targetType, targetId, status),
      queryFn: () => client.comments.listThreads(targetType, targetId, status),
    }),

  entityLinks: (client: InkadeClient, filter: EntityLinksListFilter = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.entityLinks(filter),
      queryFn: () => client.links.list(filter),
    }),

  entityTags: (client: InkadeClient, targetType: OpenEntityType, targetId: string) =>
    queryOptions({
      queryKey: inkadeQueryKeys.entityTags(targetType, targetId),
      queryFn: () => client.entityTags.list({ entityType: targetType, entityId: targetId }),
    }),

  entityAttachments: (client: InkadeClient, filter: EntityAttachmentsListFilter = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.entityAttachments(filter),
      queryFn: () => client.entityAttachments.list(filter),
    }),

  propertySchemas: (client: InkadeClient, filter: PropertySchemasListFilter = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.propertySchemas(filter),
      queryFn: () => client.propertySchemas.list(filter),
    }),

  entitiesQuery: (client: InkadeClient, input: QueryEntitiesInput) =>
    queryOptions({
      queryKey: inkadeQueryKeys.entitiesQuery(input),
      queryFn: () => client.entities.query(input),
    }),

  schemaDiscovery: (client: InkadeClient, input: DiscoverSchemaInput = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.schemaDiscovery(input),
      queryFn: () => client.entities.discoverSchema(input),
    }),

  guidance: (client: InkadeClient, input: ResolveGuidanceInput = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.guidance(input),
      queryFn: () => client.guidance.resolve(input),
    }),
};

export function useInkadeEntityComments(
  filter: EntityCommentsListFilter = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly EntityCommentListItem[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = inkadeQueryKeys.entityComments(filter);
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);
  const replicaFilter = {
    ...(filter.targetType !== undefined ? { targetType: filter.targetType } : {}),
    ...(filter.targetId !== undefined ? { targetId: filter.targetId } : {}),
    ...(filter.spaceId !== undefined ? { spaceId: filter.spaceId } : {}),
    ...(filter.anchorKind !== undefined ? { anchorKind: filter.anchorKind } : {}),
    ...(filter.status !== undefined ? { status: filter.status } : {}),
    ...(filter.limit !== undefined ? { limit: filter.limit } : {}),
    ...(filter.offset !== undefined ? { offset: filter.offset } : {}),
  };

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaEntityComments(replicaStore, replicaFilter),
    shouldSeed: (items, hasBootstrap) => hasBootstrap || items.length > 0,
  });

  return useQuery<readonly EntityCommentListItem[]>({
    queryKey,
    queryFn: () =>
      executeReplicaFirstQuery<readonly EntityCommentListItem[]>({
        syncCtx,
        entityType: "entity_comment",
        fetchRemote: () => requireInkadeClient(client).comments.list(filter),
        readReplica: (replicaStore) => readReplicaEntityComments(replicaStore, replicaFilter),
      }),
    ...applyBaseOptions(
      options,
      true,
      resolveReplicaFirstStaleTime(isReplicaFresh, "entity_comment"),
    ),
  });
}

export function useInkadeEntityComment(
  commentId: EntityCommentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<EntityCommentRecord> {
  const client = useInkadeClient();
  return useQuery<EntityCommentRecord>(
    nullableIdQuery<EntityCommentRecord, EntityCommentId>(
      commentId,
      inkadeQueryKeys.entityCommentPrefix(),
      "commentId is required",
      (id) => entityQueryOptions.entityComment(client, id),
      options,
    ),
  );
}

export function useInkadeEntityCommentThreads(
  targetType: OpenEntityType | undefined,
  targetId: string | undefined,
  status: CommentStatusFilter = COMMENT_STATUS_FILTERS.byKey.All,
  options?: BaseQueryOptions,
): UseQueryResult<readonly EntityCommentThread[]> {
  const client = useInkadeClient();
  const valid = Boolean(targetType && targetId);
  return useQuery<readonly EntityCommentThread[]>({
    queryKey:
      targetType && targetId
        ? inkadeQueryKeys.entityCommentThreads(targetType, targetId, status)
        : [...inkadeQueryKeys.entityCommentThreadsPrefix(), null],
    queryFn: () => {
      if (!targetType || !targetId) {
        return Promise.reject(new Error("targetType and targetId are required"));
      }
      return client.comments.listThreads(targetType, targetId, status);
    },
    ...applyBaseOptions(options, valid),
  });
}

export function useInkadeEntityLinks(
  filter: EntityLinksListFilter = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly EntityLinkRecord[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = inkadeQueryKeys.entityLinks(filter);
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);
  const replicaFilter = {
    ...(filter.srcType !== undefined ? { srcType: filter.srcType } : {}),
    ...(filter.srcId !== undefined ? { srcId: filter.srcId } : {}),
    ...(filter.dstType !== undefined ? { dstType: filter.dstType } : {}),
    ...(filter.dstId !== undefined ? { dstId: filter.dstId } : {}),
    ...(filter.relationKind !== undefined ? { relationKind: filter.relationKind } : {}),
  };

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaEntityLinks(replicaStore, replicaFilter),
    shouldSeed: (items, hasBootstrap) => hasBootstrap || items.length > 0,
  });

  return useQuery<readonly EntityLinkRecord[]>({
    queryKey,
    queryFn: () =>
      executeReplicaFirstQuery<readonly EntityLinkRecord[]>({
        syncCtx,
        entityType: "entity_link",
        fetchRemote: () => requireInkadeClient(client).links.list(filter),
        readReplica: (replicaStore) => readReplicaEntityLinks(replicaStore, replicaFilter),
      }),
    ...applyBaseOptions(
      options,
      true,
      resolveReplicaFirstStaleTime(isReplicaFresh, "entity_link"),
    ),
  });
}

export function useInkadeEntityTags(
  targetType: OpenEntityType | undefined,
  targetId: string | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly EntityTagRecord[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const valid = Boolean(targetType && targetId);
  const queryKey =
    targetType && targetId
      ? inkadeQueryKeys.entityTags(targetType, targetId)
      : [...inkadeQueryKeys.entityTagsPrefix(), null];
  const enabled = (options?.enabled ?? true) && valid;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) =>
      targetType && targetId
        ? readReplicaEntityTags(replicaStore, { entityType: targetType, entityId: targetId })
        : Promise.resolve(null),
    shouldSeed: (items, hasBootstrap) => hasBootstrap || items.length > 0,
  });

  return useQuery<readonly EntityTagRecord[]>({
    queryKey,
    queryFn: () => {
      if (!targetType || !targetId) {
        return Promise.reject(new Error("targetType and targetId are required"));
      }
      return executeReplicaFirstQuery<readonly EntityTagRecord[]>({
        syncCtx,
        entityType: "entity_tag",
        fetchRemote: () =>
          requireInkadeClient(client).entityTags.list({
            entityType: targetType,
            entityId: targetId,
          }),
        readReplica: (replicaStore) =>
          readReplicaEntityTags(replicaStore, { entityType: targetType, entityId: targetId }),
      });
    },
    ...applyBaseOptions(
      options,
      valid,
      resolveReplicaFirstStaleTime(isReplicaFresh, "entity_tag"),
    ),
  });
}

export function useInkadeEntityAttachments(
  filter: EntityAttachmentsListFilter = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly EntityAttachmentRecord[]> {
  const client = useInkadeClient();
  return useQuery({
    ...entityQueryOptions.entityAttachments(client, filter),
    ...applyBaseOptions(options),
  });
}

export function useInkadePropertySchemas(
  filter: PropertySchemasListFilter = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly EntityPropertySchema[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = inkadeQueryKeys.propertySchemas(filter);
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaPropertySchemas(replicaStore, filter),
    shouldSeed: (items, hasBootstrap) => hasBootstrap || items.length > 0,
  });

  return useQuery<readonly EntityPropertySchema[]>({
    queryKey,
    queryFn: () =>
      executeReplicaFirstQuery<readonly EntityPropertySchema[]>({
        syncCtx,
        entityType: "entity_property_schema",
        fetchRemote: () => requireInkadeClient(client).propertySchemas.list(filter),
        readReplica: (replicaStore) => readReplicaPropertySchemas(replicaStore, filter),
      }),
    ...applyBaseOptions(
      options,
      true,
      resolveReplicaFirstStaleTime(isReplicaFresh, "entity_property_schema"),
    ),
  });
}

export function useInkadeEntitiesQuery(
  input: QueryEntitiesInput,
  options?: BaseQueryOptions,
): UseQueryResult<QueryEntitiesResponse> {
  const client = useInkadeClient();
  return useQuery({
    ...entityQueryOptions.entitiesQuery(client, input),
    ...applyBaseOptions(options),
  });
}

export function useInkadeSchemaDiscovery(
  input: DiscoverSchemaInput = {},
  options?: BaseQueryOptions,
): UseQueryResult<DiscoverSchemaResponse> {
  const client = useInkadeClient();
  return useQuery({
    ...entityQueryOptions.schemaDiscovery(client, input),
    ...applyBaseOptions(options),
  });
}

export function useInkadeGuidance(
  input: ResolveGuidanceInput = {},
  options?: BaseQueryOptions,
): UseQueryResult<ResolvedHierarchicalGuidance> {
  const client = useInkadeClient();
  return useQuery({
    ...entityQueryOptions.guidance(client, input),
    ...applyBaseOptions(options),
  });
}
