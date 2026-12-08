import { keepPreviousData, queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  CalendarEventInstance,
  CalendarSubscription,
  DocumentId,
  ListCalendarEventsQuery,
  OutlineNode,
  WorkspaceTaskItem,
} from "@inkade/core";
import type { DailyOutlineResponse, InkadeClient, ListTasksParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  executeQueryWithReplicaFallback,
  requireInkadeClient,
  usePrimeQueryFromReplica,
} from "../replica/replica-fallback.ts";
import { readReplicaDailyOutline, readReplicaOutlineNodes } from "../replica/replica-readers.ts";
import { readReplicaTasks } from "../replica/replica-tasks.ts";
import {
  applyBaseOptions,
  pickDefinedTaskFilter,
  type BaseQueryOptions,
} from "./query-helpers.ts";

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

  tasks: (client: InkadeClient, params: ListTasksParams = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.tasks(pickDefinedTaskFilter(params)),
      queryFn: () => client.tasks.list(params),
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
      return executeQueryWithReplicaFallback<readonly OutlineNode[]>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).outlineNodes.list(documentId),
        readReplica: (replicaStore) => readReplicaOutlineNodes(replicaStore, documentId),
      });
    },
    ...applyBaseOptions(options, Boolean(documentId)),
  });
}

export function useInkadeDailyOutline(
  date: string,
  options?: BaseQueryOptions,
): UseQueryResult<DailyOutlineResponse> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = inkadeQueryKeys.dailyOutline(date);
  const enabled = Boolean(date) && (options?.enabled ?? true);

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
      executeQueryWithReplicaFallback<DailyOutlineResponse>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).documents.getDaily(date),
        readReplica: (replicaStore) => readReplicaDailyOutline(replicaStore, date),
        emptyErrorMessage: `Daily outline ${date} is not available offline`,
      }),
    placeholderData: keepPreviousData,
    ...applyBaseOptions(options, Boolean(date)),
  });
}

export function useInkadeTasks(
  params: ListTasksParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly WorkspaceTaskItem[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const filter = pickDefinedTaskFilter(params);
  const queryKey = inkadeQueryKeys.tasks(filter);
  const enabled = options?.enabled ?? true;

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) => readReplicaTasks(replicaStore, params),
    shouldSeed: (tasks, hasBootstrap) => hasBootstrap || tasks.length > 0,
  });

  return useQuery({
    queryKey,
    queryFn: () =>
      executeQueryWithReplicaFallback<readonly WorkspaceTaskItem[]>({
        syncCtx,
        fetchRemote: () => requireInkadeClient(client).tasks.list(params),
        readReplica: (replicaStore) => readReplicaTasks(replicaStore, params),
        emptyErrorMessage: "Tasks are not yet available in the offline replica",
      }),
    placeholderData: keepPreviousData,
    ...applyBaseOptions(options),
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
