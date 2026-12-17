import type { UseMutationResult } from "@tanstack/react-query";
import type {
  BatchUpdateTasksInput,
  CancelTaskDelegationInput,
  CompleteFocusSessionInput,
  CreateFocusSessionInput,
  CreateTaskInput,
  CreateTaskReminderInput,
  DelegateTaskInput,
  FocusSessionId,
  FocusSessionRecord,
  RescheduleTaskInput,
  TaskAssignmentId,
  TaskAssignmentRecord,
  TaskId,
  TaskRecord,
  TaskReminderId,
  TaskReminderRecord,
  UpdateTaskInput,
} from "@inkade/core";
import type {
  AssignTaskInput,
  BatchUpdateTasksResponse,
  DelegateTaskResponse,
} from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface UpdateTaskMutationVariables {
  readonly taskId: TaskId;
  readonly input: UpdateTaskInput;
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
  readonly input: DelegateTaskInput;
}

export interface ReleaseTaskDelegateVariables {
  readonly taskId: TaskId;
  readonly input?: {
    readonly reason?: string | undefined;
    readonly expectedVersion?: number | undefined;
  } | undefined;
}

export interface CancelTaskDelegateVariables {
  readonly taskId: TaskId;
  readonly input?: CancelTaskDelegationInput | undefined;
}

export interface CreateTaskReminderVariables {
  readonly taskId: TaskId;
  readonly input: CreateTaskReminderInput;
}

export interface DeleteTaskReminderVariables {
  readonly reminderId: TaskReminderId;
  readonly taskId?: TaskId | undefined;
}

export interface StopFocusSessionVariables {
  readonly sessionId: FocusSessionId;
  readonly taskId?: TaskId | undefined;
  readonly input: CompleteFocusSessionInput;
}

export interface AssignTaskMutationVariables {
  readonly taskId: TaskId;
  readonly input: AssignTaskInput;
}

export interface UnassignTaskMutationVariables {
  readonly taskId: TaskId;
  readonly input?: {
    readonly assignmentId?: TaskAssignmentId | undefined;
    readonly reason?: string | undefined;
  } | undefined;
}

export function useCreateTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, CreateTaskInput>,
): UseMutationResult<TaskRecord, Error, CreateTaskInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.tasks.create(input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.task(data.id), data);
        return inkadeInvalidations.taskChanged(queryClient, data.id);
      },
    },
    options,
  );
}

export function useUpdateTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, UpdateTaskMutationVariables>,
): UseMutationResult<TaskRecord, Error, UpdateTaskMutationVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, input }) => client.tasks.update(taskId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.task(data.id), data);
        return inkadeInvalidations.taskChanged(queryClient, data.id);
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
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, hard }) => client.tasks.delete(taskId, { hard }),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.taskChanged(queryClient, variables.taskId),
    },
    options,
  );
}

export function useCompleteTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, CompleteTaskMutationVariables>,
): UseMutationResult<TaskRecord, Error, CompleteTaskMutationVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, completed }) => client.tasks.complete(taskId, completed),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.task(data.id), data);
        return inkadeInvalidations.taskChanged(queryClient, data.id);
      },
    },
    options,
  );
}

export function useReorderTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, ReorderTaskMutationVariables>,
): UseMutationResult<TaskRecord, Error, ReorderTaskMutationVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { taskId, orderKey, parentTaskId }) =>
        client.tasks.reorder(taskId, {
          orderKey,
          ...(parentTaskId !== undefined ? { parentTaskId } : {}),
        }),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.task(data.id), data);
        return inkadeInvalidations.taskChanged(queryClient, data.id);
      },
    },
    options,
  );
}

export function useBatchUpdateTasksMutation(
  options?: InkadeMutationOptions<BatchUpdateTasksResponse, BatchUpdateTasksInput>,
): UseMutationResult<BatchUpdateTasksResponse, Error, BatchUpdateTasksInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.tasks.batchUpdate(input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        for (const task of data.updated) {
          queryClient.setQueryData(inkadeQueryKeys.task(task.id), task);
        }
        return inkadeInvalidations.taskChanged(queryClient);
      },
    },
    options,
  );
}

export function useRescheduleTaskMutation(
  options?: InkadeMutationOptions<TaskRecord, RescheduleTaskInput>,
): UseMutationResult<TaskRecord, Error, RescheduleTaskInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.tasks.reschedule(input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.task(data.id), data);
        return inkadeInvalidations.taskChanged(queryClient, data.id);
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
        client.tasks.deleteReminder(reminderId, taskId),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.taskChanged(queryClient, variables.taskId),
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
