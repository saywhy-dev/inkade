import type { UseMutationResult } from "@tanstack/react-query";
import type { WorkflowStateId, WorkflowStateRecord } from "@inkade/core";
import type {
  CreateWorkflowStateBodyInput,
  DeleteWorkflowStateBodyInput,
  DeleteWorkflowStateResponse,
  UpdateWorkflowStateBodyInput,
} from "@inkade/core/contracts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface UpdateWorkflowStateVariables {
  readonly stateId: WorkflowStateId;
  readonly input: UpdateWorkflowStateBodyInput;
}

export interface DeleteWorkflowStateVariables {
  readonly stateId: WorkflowStateId;
  readonly input: DeleteWorkflowStateBodyInput;
}

export function useCreateWorkflowStateMutation(
  options?: InkadeMutationOptions<WorkflowStateRecord, CreateWorkflowStateBodyInput>,
): UseMutationResult<WorkflowStateRecord, Error, CreateWorkflowStateBodyInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.workflows.createState(input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.workflowState(data.id), data);
        return inkadeInvalidations.workflowStateChanged(queryClient);
      },
    },
    options,
  );
}

export function useUpdateWorkflowStateMutation(
  options?: InkadeMutationOptions<WorkflowStateRecord, UpdateWorkflowStateVariables>,
): UseMutationResult<WorkflowStateRecord, Error, UpdateWorkflowStateVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { stateId, input }) => client.workflows.updateState(stateId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.workflowState(data.id), data);
        return inkadeInvalidations.workflowStateChanged(queryClient);
      },
    },
    options,
  );
}

export function useReorderWorkflowStatesMutation(
  options?: InkadeMutationOptions<readonly WorkflowStateRecord[], readonly WorkflowStateId[]>,
): UseMutationResult<readonly WorkflowStateRecord[], Error, readonly WorkflowStateId[]> {
  return useInkadeMutation(
    {
      mutationFn: (client, stateIds) => client.workflows.reorderStates(stateIds),
      onSuccessInvalidate: ({ queryClient }) =>
        inkadeInvalidations.workflowStateChanged(queryClient),
    },
    options,
  );
}

export function useDeleteWorkflowStateMutation(
  options?: InkadeMutationOptions<DeleteWorkflowStateResponse, DeleteWorkflowStateVariables>,
): UseMutationResult<DeleteWorkflowStateResponse, Error, DeleteWorkflowStateVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { stateId, input }) => client.workflows.deleteState(stateId, input),
      onSuccessInvalidate: ({ queryClient }) =>
        inkadeInvalidations.workflowStateChanged(queryClient),
    },
    options,
  );
}
