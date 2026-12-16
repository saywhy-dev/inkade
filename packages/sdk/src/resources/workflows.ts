import type {
  CreateWorkflowStateInput,
  DeleteWorkflowStateInput,
  UpdateWorkflowStateInput,
  WorkflowScopeType,
  WorkflowStateId,
  WorkflowStateRecord,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface ListWorkflowStatesParams {
  readonly scopeType?: WorkflowScopeType | undefined;
  readonly scopeId?: string | undefined;
}

export interface DeleteWorkflowStateResponse {
  readonly deleted: boolean;
  readonly id: WorkflowStateId;
  readonly fallbackStateId: WorkflowStateId;
  readonly reassignedCount?: number | undefined;
}

export interface WorkflowsResource {
  listStates(params?: ListWorkflowStatesParams): Promise<readonly WorkflowStateRecord[]>;
  getState(stateId: WorkflowStateId): Promise<WorkflowStateRecord>;
  createState(input: CreateWorkflowStateInput): Promise<WorkflowStateRecord>;
  updateState(stateId: WorkflowStateId, input: UpdateWorkflowStateInput): Promise<WorkflowStateRecord>;
  reorderStates(stateIds: readonly WorkflowStateId[]): Promise<readonly WorkflowStateRecord[]>;
  deleteState(
    stateId: WorkflowStateId,
    input: DeleteWorkflowStateInput,
  ): Promise<DeleteWorkflowStateResponse>;
}

export function createWorkflowsResource(transport: InkadeHttpTransport): WorkflowsResource {
  return {
    async listStates(params = {}) {
      const query = buildQuery({
        scopeType: params.scopeType,
        scopeId: params.scopeId,
      });
      const res = await transport.requestJson<{ readonly states: readonly WorkflowStateRecord[] }>(
        `/api/v1/workflow-states${query}`,
      );
      return res.states;
    },

    async getState(stateId) {
      const res = await transport.requestJson<{ readonly state: WorkflowStateRecord }>(
        `/api/v1/workflow-states/${encodeURIComponent(stateId)}`,
      );
      return res.state;
    },

    async createState(input) {
      const res = await transport.requestJson<{ readonly state: WorkflowStateRecord }>(
        "/api/v1/workflow-states",
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.state;
    },

    async updateState(stateId, input) {
      const res = await transport.requestJson<{ readonly state: WorkflowStateRecord }>(
        `/api/v1/workflow-states/${encodeURIComponent(stateId)}`,
        { method: "PATCH", body: JSON.stringify(input) },
      );
      return res.state;
    },

    async reorderStates(stateIds) {
      const res = await transport.requestJson<{ readonly states: readonly WorkflowStateRecord[] }>(
        "/api/v1/workflow-states/reorder",
        { method: "POST", body: JSON.stringify({ stateIds }) },
      );
      return res.states;
    },

    deleteState(stateId, input) {
      return transport.requestJson<DeleteWorkflowStateResponse>(
        `/api/v1/workflow-states/${encodeURIComponent(stateId)}`,
        {
          method: "DELETE",
          body: JSON.stringify(input),
        },
      );
    },
  };
}
