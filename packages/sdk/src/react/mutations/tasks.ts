import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  type CreateFocusSessionInput,
  type FocusSessionId,
  type FocusSessionRecord,
  type TaskAssignmentRecord,
  type TaskId,
  type TaskRecord,
  type TaskReminderId,
  type TaskReminderRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import type {
  AssignTaskInput,
  BatchUpdateTasksBodyInput,
  BatchUpdateTasksResponse,
  CancelTaskDelegateBodyInput,
  CompleteFocusSessionBodyInput,
  CreateTaskBodyInput,
  CreateTaskReminderBodyInput,
  DelegateTaskBodyInput,
  DelegateTaskResponse,
  ReleaseDelegateBodyInput,
  RescheduleTaskBodyInput,
  UnassignTaskBodyInput,
  UpdateTaskBodyInput,
} from "@inkade/core/contracts";
import type { InkadeClient } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient } from "../provider.tsx";
import {
  applyOptimisticCreateToTaskCaches,
  applyOptimisticDeleteToTaskCaches,
  applyOptimisticPatchToTaskCaches,
  buildOptimisticTaskMutationCallbacks,
  invalidateCalendarEventsCaches,
  reconcileCreatedTaskInCaches,
  reconcileUpdatedTasksInCaches,
  type TaskCacheSnapshot,
} from "../replica/task-cache-optimism.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface UpdateTaskMutationVariables {
  readonly taskId: TaskId;
  readonly input: UpdateTaskBodyInput;
}

export interface DeleteTaskMutationVariables {
  readonly taskId: TaskId;
  readonly hard?: boolean | undefined;
}

export interface CompleteTaskMutationVariables {
  readonly taskId: TaskId;
  readonly completed?: boolean | undefined;
}

export interface ReorderTaskMutationVariables {
  readonly taskId: TaskId;
  readonly orderKey: string;
  readonly parentTaskId?: TaskId | null | undefined;
}

export interface DelegateTaskMutationVariables {
  readonly taskId: TaskId;
  readonly input: DelegateTaskBodyInput;
}

export interface ReleaseTaskDelegateVariables {
  readonly taskId: TaskId;
  readonly input?: ReleaseDelegateBodyInput | undefined;
}

export interface CancelTaskDelegateVariables {
  readonly taskId: TaskId;
  readonly input?: CancelTaskDelegateBodyInput | undefined;
}

export interface CreateTaskReminderVariables {
  readonly taskId: TaskId;
  readonly input: CreateTaskReminderBodyInput;
}

export interface DeleteTaskReminderVariables {
  readonly reminderId: TaskReminderId;
  readonly taskId: TaskId | null;
}

export interface StopFocusSessionVariables {
  readonly sessionId: FocusSessionId;
  readonly taskId?: TaskId | undefined;
  readonly input: CompleteFocusSessionBodyInput;
}

export interface AssignTaskMutationVariables {
  readonly taskId: TaskId;
  readonly input: AssignTaskInput;
}

export interface UnassignTaskMutationVariables {
  readonly taskId: TaskId;
  readonly input?: UnassignTaskBodyInput | undefined;
}

function useOptimisticTaskMutation<TData, TVariables>(
  config: {
    readonly mutationFn: (client: InkadeClient, variables: TVariables) => Promise<TData>;
    readonly applyOptimistic: (
      queryClient: QueryClient,
      variables: TVariables,
    ) => { readonly snapshot: TaskCacheSnapshot; readonly tempId?: TaskId | undefined };
    readonly onSuccessInvalidate: (args: {
      readonly data: TData;
      readonly variables: TVariables;
      readonly queryClient: QueryClient;
      readonly tempId?: TaskId | undefined;
    }) => readonly unknown[] | Promise<void>;
  },
  options?: InkadeMutationOptions<TData, TVariables>,
): UseMutationResult<TData, Error, TVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useMutation({
    ...buildOptimisticTaskMutationCallbacks<TData, TVariables>({
      queryClient,
      applyOptimistic: (variables) => config.applyOptimistic(queryClient, variables),
      onSuccessInternal: async ({ data, variables, tempId }) => {
        const pending = config.onSuccessInvalidate({ data, variables, queryClient, tempId });
        if (Array.isArray(pending)) {
          await Promise.all(pending);
        } else {
          await pending;
        }
      },
      options,
    }),
    mutationFn: (variables) => config.mutationFn(client, variables),
  });
}

export function useCreateTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, CreateTaskBodyInput>,
): UseMutationResult<TaskRecord, Error, CreateTaskBodyInput> {
  return useOptimisticTaskMutation(
    {
      mutationFn: (client, input) => client.tasks.create(input),
      applyOptimistic: (queryClient, input) => {
        const tempId = createClientDeterministicId(ID_PREFIXES.task);
        return {
          snapshot: applyOptimisticCreateToTaskCaches(
            queryClient,
            tempId,
            input,
            new Date().toISOString(),
          ),
          tempId,
        };
      },
      onSuccessInvalidate: ({ data, queryClient, tempId }) => {
        reconcileCreatedTaskInCaches(queryClient, tempId, data);
        return [
          ...inkadeInvalidations.taskChanged(queryClient, data.id),
          invalidateCalendarEventsCaches(queryClient),
        ];
      },
    },
    options,
  );
}

export function useUpdateTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, UpdateTaskMutationVariables>,
): UseMutationResult<TaskRecord, Error, UpdateTaskMutationVariables> {
  return useOptimisticTaskMutation(
    {
      mutationFn: (client, { taskId, input }) => client.tasks.update(taskId, input),
      applyOptimistic: (queryClient, { taskId, input }) => {
        const { tags, ...rest } = input;
        const patch: UpdateTaskInput = {
          ...rest,
          ...(tags !== undefined ? { tags: [...tags] } : {}),
        };
        return {
          snapshot: applyOptimisticPatchToTaskCaches(
            queryClient,
            [{ taskId, patch }],
            new Date().toISOString(),
          ),
        };
      },
      onSuccessInvalidate: ({ data, queryClient }) => {
        reconcileUpdatedTasksInCaches(queryClient, [data]);
        return [
          ...inkadeInvalidations.taskChanged(queryClient, data.id),
          invalidateCalendarEventsCaches(queryClient),
        ];
      },
    },
    options,
  );
}

export function useDeleteTaskMutation(
  options?: InkadeMutationOptions<
    { readonly deleted: boolean; readonly id: TaskId },
    DeleteTaskMutationVariables
  >,
): UseMutationResult<
  { readonly deleted: boolean; readonly id: TaskId },
  Error,
  DeleteTaskMutationVariables
> {
  return useOptimisticTaskMutation(
    {
      mutationFn: (client, { taskId, hard }) => client.tasks.delete(taskId, { hard }),
      applyOptimistic: (queryClient, { taskId }) => ({
        snapshot: applyOptimisticDeleteToTaskCaches(queryClient, taskId),
      }),
      onSuccessInvalidate: ({ variables, queryClient }) => {
        queryClient.removeQueries({ queryKey: inkadeQueryKeys.task(variables.taskId), exact: true });
        return [
          ...inkadeInvalidations.taskChanged(queryClient, variables.taskId),
          invalidateCalendarEventsCaches(queryClient),
        ];
      },
    },
    options,
  );
}

export function useCompleteTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, CompleteTaskMutationVariables>,
): UseMutationResult<TaskRecord, Error, CompleteTaskMutationVariables> {
  return useOptimisticTaskMutation(
    {
      mutationFn: (client, { taskId, completed }) => client.tasks.complete(taskId, completed),
      applyOptimistic: (queryClient, { taskId, completed }) => ({
        snapshot: applyOptimisticPatchToTaskCaches(
          queryClient,
          [{ taskId, patch: { completed: completed ?? true } }],
          new Date().toISOString(),
        ),
      }),
      onSuccessInvalidate: ({ data, queryClient }) => {
        reconcileUpdatedTasksInCaches(queryClient, [data]);
        return [
          ...inkadeInvalidations.taskChanged(queryClient, data.id),
          invalidateCalendarEventsCaches(queryClient),
        ];
      },
    },
    options,
  );
}

export function useReorderTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, ReorderTaskMutationVariables>,
): UseMutationResult<TaskRecord, Error, ReorderTaskMutationVariables> {
  return useOptimisticTaskMutation(
    {
      mutationFn: (client, { taskId, orderKey, parentTaskId }) =>
        client.tasks.reorder(taskId, {
          orderKey,
          ...(parentTaskId !== undefined ? { parentTaskId } : {}),
        }),
      applyOptimistic: (queryClient, { taskId, orderKey, parentTaskId }) => ({
        snapshot: applyOptimisticPatchToTaskCaches(
          queryClient,
          [
            {
              taskId,
              patch: {
                orderKey,
                ...(parentTaskId !== undefined ? { parentTaskId } : {}),
              },
            },
          ],
          new Date().toISOString(),
        ),
      }),
      onSuccessInvalidate: ({ data, queryClient }) => {
        reconcileUpdatedTasksInCaches(queryClient, [data]);
        return [
          ...inkadeInvalidations.taskChanged(queryClient, data.id),
          invalidateCalendarEventsCaches(queryClient),
        ];
      },
    },
    options,
  );
}

export function useBatchUpdateTasksMutation(
  options?: InkadeMutationOptions<BatchUpdateTasksResponse, BatchUpdateTasksBodyInput>,
): UseMutationResult<BatchUpdateTasksResponse, Error, BatchUpdateTasksBodyInput> {
  return useOptimisticTaskMutation(
    {
      mutationFn: (client, input) => client.tasks.batchUpdate(input),
      applyOptimistic: (queryClient, input) => {
        const { taskIds, ...patch } = input;
        return {
          snapshot: applyOptimisticPatchToTaskCaches(
            queryClient,
            taskIds.map((taskId) => ({ taskId, patch })),
            new Date().toISOString(),
          ),
        };
      },
      onSuccessInvalidate: ({ data, queryClient }) => {
        reconcileUpdatedTasksInCaches(queryClient, data.updated);
        return [
          ...inkadeInvalidations.taskChanged(queryClient),
          invalidateCalendarEventsCaches(queryClient),
        ];
      },
    },
    options,
  );
}

export function useRescheduleTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, RescheduleTaskBodyInput>,
): UseMutationResult<TaskRecord, Error, RescheduleTaskBodyInput> {
  return useOptimisticTaskMutation(
    {
      mutationFn: (client, input) => client.tasks.reschedule(input),
      applyOptimistic: (queryClient, variables) => {
        const { taskId, ...schedulePatch } = variables;
        return {
          snapshot: applyOptimisticPatchToTaskCaches(
            queryClient,
            [{ taskId, patch: schedulePatch }],
            new Date().toISOString(),
          ),
        };
      },
      onSuccessInvalidate: ({ data, queryClient }) => {
        reconcileUpdatedTasksInCaches(queryClient, [data]);
        return [
          ...inkadeInvalidations.taskChanged(queryClient, data.id),
          invalidateCalendarEventsCaches(queryClient),
        ];
      },
    },
    options,
  );
}

export function useDelegateTaskMutation(
  options?: InkadeMutationOptions<DelegateTaskResponse, DelegateTaskMutationVariables>,
): UseMutationResult<DelegateTaskResponse, Error, DelegateTaskMutationVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, input }) => client.tasks.delegate(taskId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.task(data.task.id), data.task);
        return [
          ...inkadeInvalidations.taskChanged(queryClient, data.task.id),
          ...inkadeInvalidations.threadBindingChanged(queryClient),
        ];
      },
    },
    options,
  );
}

export function useReleaseTaskDelegateMutation(
  options?: InkadeMutationOptions<TaskRecord, ReleaseTaskDelegateVariables>,
): UseMutationResult<TaskRecord, Error, ReleaseTaskDelegateVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, input }) => client.tasks.releaseDelegate(taskId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.task(data.id), data);
        return [
          ...inkadeInvalidations.taskChanged(queryClient, data.id),
          ...inkadeInvalidations.threadBindingChanged(queryClient),
        ];
      },
    },
    options,
  );
}

export function useCancelTaskDelegateMutation(
  options?: InkadeMutationOptions<TaskRecord, CancelTaskDelegateVariables>,
): UseMutationResult<TaskRecord, Error, CancelTaskDelegateVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, input }) => client.tasks.cancelDelegate(taskId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.task(data.id), data);
        return [
          ...inkadeInvalidations.taskChanged(queryClient, data.id),
          ...inkadeInvalidations.threadBindingChanged(queryClient),
          ...inkadeInvalidations.wakeChanged(queryClient),
        ];
      },
    },
    options,
  );
}

export function useCreateTaskReminderMutation(
  options?: InkadeMutationOptions<TaskReminderRecord, CreateTaskReminderVariables>,
): UseMutationResult<TaskReminderRecord, Error, CreateTaskReminderVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, input }) => client.tasks.createReminder(taskId, input),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.taskChanged(queryClient, variables.taskId),
    },
    options,
  );
}

export function useDeleteTaskReminderMutation(
  options?: InkadeMutationOptions<void, DeleteTaskReminderVariables>,
): UseMutationResult<void, Error, DeleteTaskReminderVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { reminderId, taskId }) =>
        client.tasks.deleteReminder(reminderId, taskId ?? undefined),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.taskChanged(queryClient, variables.taskId ?? undefined),
    },
    options,
  );
}

export function useStartFocusSessionMutation(
  options?: InkadeMutationOptions<FocusSessionRecord, CreateFocusSessionInput>,
): UseMutationResult<FocusSessionRecord, Error, CreateFocusSessionInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.tasks.startFocusSession(input),
      onSuccessInvalidate: ({ data, queryClient }) =>
        inkadeInvalidations.taskChanged(queryClient, data.taskId),
    },
    options,
  );
}

export function useStopFocusSessionMutation(
  options?: InkadeMutationOptions<FocusSessionRecord, StopFocusSessionVariables>,
): UseMutationResult<FocusSessionRecord, Error, StopFocusSessionVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { sessionId, input }) =>
        client.tasks.stopFocusSession(sessionId, input),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        inkadeInvalidations.taskChanged(queryClient, variables.taskId ?? data.taskId),
    },
    options,
  );
}

export function useAssignTaskMutation(
  options?: InkadeMutationOptions<TaskAssignmentRecord, AssignTaskMutationVariables>,
): UseMutationResult<TaskAssignmentRecord, Error, AssignTaskMutationVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, input }) => client.tasks.assign(taskId, input),
      onSuccessInvalidate: ({ variables, queryClient }) => [
        ...inkadeInvalidations.taskChanged(queryClient, variables.taskId),
        ...inkadeInvalidations.threadBindingChanged(queryClient),
      ],
    },
    options,
  );
}

export function useUnassignTaskMutation(
  options?: InkadeMutationOptions<void, UnassignTaskMutationVariables>,
): UseMutationResult<void, Error, UnassignTaskMutationVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, input }) => client.tasks.unassign(taskId, input),
      onSuccessInvalidate: ({ variables, queryClient }) => [
        ...inkadeInvalidations.taskChanged(queryClient, variables.taskId),
        ...inkadeInvalidations.threadBindingChanged(queryClient),
      ],
    },
    options,
  );
}
