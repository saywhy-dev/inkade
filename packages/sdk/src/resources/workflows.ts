import type { WorkflowStateId, WorkflowStateRecord } from "@inkade/core";
import {
  WORKFLOW_STATES_CREATE_ENDPOINT,
  WORKFLOW_STATES_DELETE_ENDPOINT,
  WORKFLOW_STATES_GET_ENDPOINT,
  WORKFLOW_STATES_LIST_ENDPOINT,
  WORKFLOW_STATES_REORDER_ENDPOINT,
  WORKFLOW_STATES_UPDATE_ENDPOINT,
  type CreateWorkflowStateBodyInput,
  type DeleteWorkflowStateBodyInput,
  type DeleteWorkflowStateResponse as CoreDeleteWorkflowStateResponse,
  type UpdateWorkflowStateBodyInput,
  type WorkflowStatesListQuery,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type ListWorkflowStatesParams = WorkflowStatesListQuery;
export type DeleteWorkflowStateResponse = CoreDeleteWorkflowStateResponse;

export interface WorkflowsResource {
  listStates(params?: ListWorkflowStatesParams): Promise<readonly WorkflowStateRecord[]>;
  getState(stateId: WorkflowStateId): Promise<WorkflowStateRecord>;
  createState(input: CreateWorkflowStateBodyInput): Promise<WorkflowStateRecord>;
  updateState(stateId: WorkflowStateId, input: UpdateWorkflowStateBodyInput): Promise<WorkflowStateRecord>;
  reorderStates(stateIds: readonly WorkflowStateId[]): Promise<readonly WorkflowStateRecord[]>;
  deleteState(
    stateId: WorkflowStateId,
    input: DeleteWorkflowStateBodyInput,
  ): Promise<DeleteWorkflowStateResponse>;
}

export function createWorkflowsResource(transport: InkadeHttpTransport): WorkflowsResource {
  return {
    async listStates(params = {}) {
      const res = await transport.requestContract(WORKFLOW_STATES_LIST_ENDPOINT, {
        query: params,
      });
      return res.states;
    },

    async getState(stateId) {
      const res = await transport.requestContract(WORKFLOW_STATES_GET_ENDPOINT, {
        params: { id: stateId },
      });
      return res.state;
    },

    async createState(input) {
      const res = await transport.requestContract(WORKFLOW_STATES_CREATE_ENDPOINT, {
        body: input,
      });
      return res.state;
    },

    async updateState(stateId, input) {
      const res = await transport.requestContract(WORKFLOW_STATES_UPDATE_ENDPOINT, {
        params: { id: stateId },
        body: input,
      });
      return res.state;
    },

    async reorderStates(stateIds) {
      const res = await transport.requestContract(WORKFLOW_STATES_REORDER_ENDPOINT, {
        body: { stateIds },
      });
      return res.states;
    },

    deleteState(stateId, input) {
      return transport.requestContract(WORKFLOW_STATES_DELETE_ENDPOINT, {
        params: { id: stateId },
        body: input,
      });
    },
  };
}
