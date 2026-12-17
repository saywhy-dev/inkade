import { keepPreviousData, queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  FocusSessionRecord,
  TaskAssignmentRecord,
  TaskId,
  TaskRecord,
  TaskReminderRecord,
} from "@inkade/core";
import type { InkadeClient, ListTasksParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  executeReplicaFirstQuery,
  requireInkadeClient,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "../replica/replica-fallback.ts";
import {
  readReplicaTask,
  readReplicaTasks,
  readReplicaTaskSubtasks,
} from "../replica/replica-tasks.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyBaseOptions,
  nullableIdQuery,
  pickDefinedTaskFilter,
  type BaseQueryOptions,
} from "./query-helpers.ts";

export const taskQueryOptions = {
  tasks: (client: InkadeClient, params: ListTasksParams = {}) =>
    queryOptions({
      queryKey: inkadeQueryKeys.tasks(pickDefinedTaskFilter(params)),
      queryFn: () => client.tasks.list(params),
    }),

  task: (client: InkadeClient, taskId: TaskId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.task(taskId),
      queryFn: () => client.tasks.get(taskId),
    }),

  taskSubtasks: (client: InkadeClient, taskId: TaskId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.taskSubtasks(taskId),
      queryFn: () => client.tasks.listSubtasks(taskId),
    }),

  taskReminders: (client: InkadeClient, taskId: TaskId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.taskReminders(taskId),
      queryFn: () => client.tasks.listReminders(taskId),
    }),

  taskFocusSessions: (client: InkadeClient, taskId: TaskId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.taskFocusSessions(taskId),
      queryFn: () => client.tasks.listFocusSessions(taskId),
    }),

  taskAssignments: (client: InkadeClient, taskId: TaskId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.taskAssignments(taskId),
      queryFn: () => client.tasks.listAssignments(taskId),
    }),
};

export function useInkadeTasks(
  params: ListTasksParams = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly TaskRecord[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const filter = pickDefinedTaskFilter(params);
  const queryKey = inkadeQueryKeys.tasks(filter);
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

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
      executeReplicaFirstQuery<readonly TaskRecord[]>({
        syncCtx,
        entityType: "task",
        fetchRemote: () => requireInkadeClient(client).tasks.list(params),
        readReplica: (replicaStore) => readReplicaTasks(replicaStore, params),
        emptyErrorMessage: "Tasks are not yet available in the offline replica",
      }),
    placeholderData: keepPreviousData,
    ...applyBaseOptions(
      options,
      true,
      resolveReplicaFirstStaleTime(isReplicaFresh, "task"),
    ),
  });
}

export function useInkadeTask(
  taskId: TaskId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<TaskRecord> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = taskId
    ? inkadeQueryKeys.task(taskId)
    : [...inkadeQueryKeys.taskPrefix(), null];
  const enabled = Boolean(taskId) && (options?.enabled ?? true);
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) =>
      taskId ? readReplicaTask(replicaStore, taskId) : Promise.resolve(null),
  });

  return useQuery<TaskRecord>({
    queryKey,
    queryFn: () => {
      if (!taskId) {
        return Promise.reject(new Error("taskId is required"));
      }
      return executeReplicaFirstQuery<TaskRecord>({
        syncCtx,
        entityType: "task",
        fetchRemote: () => requireInkadeClient(client).tasks.get(taskId),
        readReplica: (replicaStore) => readReplicaTask(replicaStore, taskId),
        emptyErrorMessage: `Task ${taskId} is not available offline`,
      });
    },
    ...applyBaseOptions(
      options,
      Boolean(taskId),
      resolveReplicaFirstStaleTime(isReplicaFresh, "task"),
    ),
  });
}

export function useInkadeTaskSubtasks(
  taskId: TaskId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly TaskRecord[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const queryKey = taskId
    ? inkadeQueryKeys.taskSubtasks(taskId)
    : ["inkade", "task-subtasks", null];
  const enabled = Boolean(taskId) && (options?.enabled ?? true);
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica({
    queryKey,
    enabled,
    syncCtx,
    readReplica: (replicaStore) =>
      taskId ? readReplicaTaskSubtasks(replicaStore, taskId) : Promise.resolve([]),
    shouldSeed: (tasks, hasBootstrap) => hasBootstrap || tasks.length > 0,
  });

  return useQuery<readonly TaskRecord[]>({
    queryKey,
    queryFn: () => {
      if (!taskId) {
        return Promise.reject(new Error("taskId is required"));
      }
      return executeReplicaFirstQuery<readonly TaskRecord[]>({
        syncCtx,
        entityType: "task",
        fetchRemote: () => requireInkadeClient(client).tasks.listSubtasks(taskId),
        readReplica: (replicaStore) => readReplicaTaskSubtasks(replicaStore, taskId),
      });
    },
    ...applyBaseOptions(
      options,
      Boolean(taskId),
      resolveReplicaFirstStaleTime(isReplicaFresh, "task"),
    ),
  });
}

export function useInkadeTaskReminders(
  taskId: TaskId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly TaskReminderRecord[]> {
  const client = useInkadeClient();
  return useQuery<readonly TaskReminderRecord[]>(
    nullableIdQuery<readonly TaskReminderRecord[], TaskId>(
      taskId,
      ["inkade", "task-reminders"],
      "taskId is required",
      (id) => taskQueryOptions.taskReminders(client, id),
      options,
    ),
  );
}

export function useInkadeFocusSessions(
  taskId: TaskId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly FocusSessionRecord[]> {
  const client = useInkadeClient();
  return useQuery<readonly FocusSessionRecord[]>(
    nullableIdQuery<readonly FocusSessionRecord[], TaskId>(
      taskId,
      ["inkade", "task-focus-sessions"],
      "taskId is required",
      (id) => taskQueryOptions.taskFocusSessions(client, id),
      options,
    ),
  );
}

export function useInkadeTaskAssignments(
  taskId: TaskId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly TaskAssignmentRecord[]> {
  const client = useInkadeClient();
  return useQuery<readonly TaskAssignmentRecord[]>(
    nullableIdQuery<readonly TaskAssignmentRecord[], TaskId>(
      taskId,
      ["inkade", "task-assignments"],
      "taskId is required",
      (id) => taskQueryOptions.taskAssignments(client, id),
      options,
    ),
  );
}
