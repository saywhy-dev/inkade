import { queryOptions, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import type {
  CalendarEventInstance,
  CalendarSubscription,
  DocumentId,
  ListCalendarEventsQuery,
  OutlineNode,
  WhoAmIResponse,
} from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  matchesEntityTypePattern,
  TOKEN_PERMISSIONS,
} from "@inkade/core/pure";
import type { SessionBootResponse } from "@inkade/core/contracts";
import type { DailyOutlineResponse, InkadeClient } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient, useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  executeReplicaFirstQuery,
  requireInkadeClient,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "../replica/replica-fallback.ts";
import { readReplicaDailyOutline, readReplicaOutlineNodes } from "../replica/replica-readers.ts";
import { applyBaseOptions, type BaseQueryOptions } from "./query-helpers.ts";

export const outlineTaskQueryOptions = {
  dailyOutline: (client: InkadeClient, date: string) =>
    queryOptions({
      queryKey: inkadeQueryKeys.dailyOutline(date),
      queryFn: () => client.documents.getDaily(date),
    }),

  outlineNodes: (client: InkadeClient, documentId: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.outlineNodes(documentId),
      queryFn: () => client.outlineNodes.list(documentId),
    }),

  calendarSubscriptions: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.calendarSubscriptions(),
      queryFn: () => client.calendar.listSubscriptions(),
    }),

  calendarEvents: (client: InkadeClient, params: ListCalendarEventsQuery) =>
    queryOptions({
      queryKey: inkadeQueryKeys.calendarEvents(params),
      queryFn: () => client.calendar.listEvents(params),
    }),
};

export function useInkadeOutlineNodes(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly OutlineNode[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = documentId
    ? inkadeQueryKeys.outlineNodes(documentId)
    : [...inkadeQueryKeys.outlineNodesPrefix(), null];
  const enabled = Boolean(documentId) && (options?.enabled ?? true);
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) =>
      documentId ? readReplicaOutlineNodes(replicaStore, documentId) : Promise.resolve([]),
    shouldSeed: (nodes, hasBootstrap) => hasBootstrap || nodes.length > 0,
  });

  return useQuery<readonly OutlineNode[]>({
    queryKey,
    queryFn: () => {
      if (!documentId) {
        return Promise.reject(new Error("documentId is required"));
      }
      return executeReplicaFirstQuery<readonly OutlineNode[]>({
        syncCtx,
        entityType: "outline_node",
        fetchRemote: () => requireInkadeClient(client).outlineNodes.list(documentId),
        readReplica: (replicaStore) => readReplicaOutlineNodes(replicaStore, documentId),
      });
    },
    ...applyBaseOptions(
      options,
      Boolean(documentId),
      resolveReplicaFirstStaleTime(isReplicaFresh, "outline_node"),
    ),
  });
}

function readCachedWhoAmI(queryClient: QueryClient): WhoAmIResponse | undefined {
  const fromWhoAmI = queryClient.getQueryData<WhoAmIResponse>(inkadeQueryKeys.whoami());
  if (fromWhoAmI) return fromWhoAmI;
  const sessionBoot = queryClient.getQueryData<SessionBootResponse>(inkadeQueryKeys.sessionBoot());
  if (sessionBoot && sessionBoot.authenticated) {
    return sessionBoot.whoami;
  }
  return undefined;
}

function shouldUsePureGetForDaily(whoami: WhoAmIResponse | undefined): boolean {
  if (!whoami) return false;
  const permission = whoami.scope?.permission ?? whoami.effectiveSummary?.permission;
  if (permission === TOKEN_PERMISSIONS.byKey.Read) {
    return true;
  }
  const allowedEntityTypes =
    whoami.scope?.allowedEntityTypes ?? whoami.effectiveSummary?.allowedEntityTypes;
  if (allowedEntityTypes) {
    const canAccessDocument = allowedEntityTypes.some((pattern) =>
      matchesEntityTypePattern(CORE_ENTITY_TYPES.byKey.Document, pattern),
    );
    if (!canAccessDocument) {
      return true;
    }
  }
  return false;
}

export function useInkadeDailyOutline(
  date: string,
  options?: BaseQueryOptions,
): UseQueryResult<DailyOutlineResponse> {
  const queryClient = useQueryClient();
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = inkadeQueryKeys.dailyOutline(date);
  const enabled = Boolean(date) && (options?.enabled ?? true);
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) =>
      date ? readReplicaDailyOutline(replicaStore, date) : Promise.resolve(null),
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeReplicaFirstQuery<DailyOutlineResponse>({
        syncCtx,
        entityType: "document",
        fetchRemote: async () => {
          const api = requireInkadeClient(client);
          if (
            typeof api.documents.readDaily !== "function" ||
            typeof api.documents.ensureDaily !== "function"
          ) {
            return api.documents.getDaily(date);
          }
          let cachedWhoami = readCachedWhoAmI(queryClient);
          if (
            !cachedWhoami &&
            queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.whoami() }) &&
            typeof api.auth?.whoami === "function"
          ) {
            try {
              await queryClient.ensureQueryData({
                queryKey: inkadeQueryKeys.whoami(),
                queryFn: () => api.auth.whoami(),
              });
            } catch (error) {
              console.warn("[outline-tasks] whoami preflight skipped before daily fetch", error);
              return api.documents.readDaily(date);
            }
            cachedWhoami = readCachedWhoAmI(queryClient);
          }
          return shouldUsePureGetForDaily(cachedWhoami)
            ? api.documents.readDaily(date)
            : api.documents.ensureDaily(date);
        },
        readReplica: (replicaStore) => readReplicaDailyOutline(replicaStore, date),
        emptyErrorMessage: `Daily outline ${date} is not available offline`,
      }),
    ...applyBaseOptions(
      options,
      Boolean(date),
      resolveReplicaFirstStaleTime(isReplicaFresh, "document"),
    ),
  });
}

export function useInkadeCalendarSubscriptions(
  options?: BaseQueryOptions,
): UseQueryResult<readonly CalendarSubscription[]> {
  const client = useInkadeClient();
  return useQuery({
    ...outlineTaskQueryOptions.calendarSubscriptions(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeCalendarEvents(
  params: ListCalendarEventsQuery,
  options?: BaseQueryOptions,
): UseQueryResult<readonly CalendarEventInstance[]> {
  const client = useInkadeClient();
  return useQuery({
    ...outlineTaskQueryOptions.calendarEvents(client, params),
    ...applyBaseOptions(options, Boolean(params.start && params.end)),
  });
}
