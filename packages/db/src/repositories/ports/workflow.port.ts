import type {
  CreateWorkflowStateInput,
  ProjectId,
  SpaceId,
  UpdateWorkflowStateInput,
  WorkflowScopeType,
  WorkflowStateCategory,
  WorkflowStateId,
  WorkflowStateRecord,
  WorkspaceId,
} from "@inkade/core";

export interface ListWorkflowStatesOptions {
  readonly scopeType?: WorkflowScopeType | undefined;
  readonly scopeId?: SpaceId | ProjectId | null | undefined;
  readonly category?: WorkflowStateCategory | undefined;
}

export interface WorkflowStateRepo {
  listWorkflowStates(
    workspaceId: WorkspaceId,
    options?: ListWorkflowStatesOptions,
  ): Promise<readonly WorkflowStateRecord[]>;
  getWorkflowStateById(
    workspaceId: WorkspaceId,
    stateId: WorkflowStateId,
  ): Promise<WorkflowStateRecord | null>;
  getDefaultWorkflowState(
    workspaceId: WorkspaceId,
    options?: {
      readonly spaceId?: SpaceId | null | undefined;
      readonly projectId?: ProjectId | null | undefined;
      readonly category?: WorkflowStateCategory | undefined;
    },
  ): Promise<WorkflowStateRecord | null>;
  ensureWorkspaceDefaultStates(workspaceId: WorkspaceId): Promise<readonly WorkflowStateRecord[]>;
  createWorkflowState(
    workspaceId: WorkspaceId,
    input: CreateWorkflowStateInput,
    options?: { readonly id?: WorkflowStateId | undefined },
  ): Promise<WorkflowStateRecord>;
  updateWorkflowState(
    workspaceId: WorkspaceId,
    stateId: WorkflowStateId,
    input: UpdateWorkflowStateInput,
  ): Promise<WorkflowStateRecord>;
  deleteWithFallback(
    workspaceId: WorkspaceId,
    stateId: WorkflowStateId,
    fallbackStateId: WorkflowStateId,
  ): Promise<{ readonly migratedTasks: number }>;
}
