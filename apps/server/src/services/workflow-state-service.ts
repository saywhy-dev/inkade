import {
  asProjectId,
  asSpaceId,
  createWorkflowStateInputSchema,
  deleteWorkflowStateInputSchema,
  InkadeError,
  updateWorkflowStateInputSchema,
  WORKFLOW_SCOPE_TYPES,
  type CreateWorkflowStateInput,
  type Space,
  type UpdateWorkflowStateInput,
  type WorkflowScopeType,
  type WorkflowStateId,
  type WorkflowStateRecord,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  loadAuthorizedProject,
} from "./scope-guard.ts";

/** State list filters, derived from the kernel store so no legacy port type leaks out. */
type ListWorkflowStatesOptions = NonNullable<
  Parameters<InkadeDbKernel["work"]["listWorkflowStates"]>[1]
>;

export interface WorkflowStateServiceDeps {
  readonly kernel: InkadeDbKernel;
}

export interface DeleteWorkflowStateResult {
  readonly deleted: true;
  readonly id: WorkflowStateId;
  readonly fallbackStateId: WorkflowStateId;
  readonly reassignedCount: number;
  readonly migratedTasks: number;
}

export class WorkflowStateService {
  constructor(private readonly deps: WorkflowStateServiceDeps) {}

  private async isStateVisible(
    principal: Principal,
    state: WorkflowStateRecord,
    allSpaces: readonly Space[],
  ): Promise<boolean> {
    if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) {
      return allSpaces.some((s) =>
        hasScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: s.id },
          allSpaces,
        ),
      );
    }
    if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && state.scopeId) {
      return hasScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: asSpaceId(state.scopeId) },
        allSpaces,
      );
    }
    if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && state.scopeId) {
      const project = await this.deps.kernel.work.getProjectById(
        principal.workspaceId,
        asProjectId(state.scopeId),
      );
      if (!project || project.archivedAt !== null) return false;
      return hasScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId: project.spaceId },
        allSpaces,
      );
    }
    return false;
  }

  private async assertScopeWriteAuthorized(
    principal: Principal,
    scopeType: WorkflowScopeType,
    scopeId: string | null | undefined,
    allSpaces: readonly Space[],
  ): Promise<void> {
    assertNonEmptyWritePrincipal(principal, "mutate workflow state");
    if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) {
      assertAdminPrincipal(principal, allSpaces);
      return;
    }
    if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) {
      if (!scopeId || !allSpaces.some((s) => s.id === scopeId)) {
        throw new InkadeError("NOT_FOUND", `Space "${scopeId ?? ""}" not found`);
      }
      assertScope(
        principal.scope,
        "write",
        { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: asSpaceId(scopeId) },
        allSpaces,
      );
      return;
    }
    if (!scopeId) {
      throw new InkadeError("VALIDATION_ERROR", "scopeId is required for project workflow state");
    }
    await loadAuthorizedProject(
      this.deps.kernel,
      principal,
      asProjectId(scopeId),
      "write",
    );
  }

  async listStates(
    principal: Principal,
    options?: ListWorkflowStatesOptions,
  ): Promise<readonly WorkflowStateRecord[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    let states = await this.deps.kernel.work.listWorkflowStates(
      principal.workspaceId,
      options,
    );
    if (states.length === 0 && !options?.scopeType && !options?.category) {
      states = await this.deps.kernel.work.ensureWorkspaceDefaultStates(
        principal.workspaceId,
      );
    }
    const visible: WorkflowStateRecord[] = [];
    for (const state of states) {
      if (await this.isStateVisible(principal, state, allSpaces)) {
        visible.push(state);
      }
    }
    return visible;
  }

  async getState(
    principal: Principal,
    stateId: WorkflowStateId,
  ): Promise<WorkflowStateRecord> {
    const state = await this.deps.kernel.work.getWorkflowStateById(
      principal.workspaceId,
      stateId,
    );
    if (!state) {
      throw new InkadeError("NOT_FOUND", `Workflow state "${stateId}" not found`);
    }
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    if (!(await this.isStateVisible(principal, state, allSpaces))) {
      throw new InkadeError("NOT_FOUND", `Workflow state "${stateId}" not found`);
    }
    return state;
  }

  async createState(
    principal: Principal,
    rawInput: CreateWorkflowStateInput,
  ): Promise<WorkflowStateRecord> {
    const parsed = createWorkflowStateInputSchema.parse(rawInput);
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    await this.assertScopeWriteAuthorized(
      principal,
      parsed.scopeType,
      parsed.scopeId,
      allSpaces,
    );
    return this.deps.kernel.withTx(() =>
      this.deps.kernel.work.createWorkflowState(principal.workspaceId, parsed),
    );
  }

  async updateState(
    principal: Principal,
    stateId: WorkflowStateId,
    rawInput: UpdateWorkflowStateInput,
  ): Promise<WorkflowStateRecord> {
    const parsed = updateWorkflowStateInputSchema.parse(rawInput);
    const existing = await this.getState(principal, stateId);
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    await this.assertScopeWriteAuthorized(
      principal,
      existing.scopeType,
      existing.scopeId,
      allSpaces,
    );
    return this.deps.kernel.withTx(() =>
      this.deps.kernel.work.updateWorkflowState(
        principal.workspaceId,
        stateId,
        parsed,
      ),
    );
  }

  async reorderStates(
    principal: Principal,
    stateIds: readonly WorkflowStateId[],
  ): Promise<readonly WorkflowStateRecord[]> {
    if (stateIds.length === 0) {
      throw new InkadeError("VALIDATION_ERROR", "stateIds must not be empty");
    }
    const seen = new Set<WorkflowStateId>();
    const loaded: WorkflowStateRecord[] = [];
    for (const id of stateIds) {
      if (seen.has(id)) {
        throw new InkadeError("VALIDATION_ERROR", `Duplicate workflow state ID "${id}"`);
      }
      seen.add(id);
      loaded.push(await this.getState(principal, id));
    }

    const first = loaded[0];
    if (!first) {
      return [];
    }
    for (const item of loaded) {
      if (item.scopeType !== first.scopeType || item.scopeId !== first.scopeId) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "All reordered workflow states must belong to the same scope",
        );
      }
    }

    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    await this.assertScopeWriteAuthorized(
      principal,
      first.scopeType,
      first.scopeId,
      allSpaces,
    );

    const scopeSiblings = await this.deps.kernel.work.listWorkflowStates(
      principal.workspaceId,
      { scopeType: first.scopeType, scopeId: first.scopeId },
    );
    const remaining = scopeSiblings
      .filter((s) => !seen.has(s.id))
      .sort((a, b) => a.position - b.position);
    const finalSequence = [...loaded, ...remaining];

    return this.deps.kernel.withTx(async () => {
      // Shift away from [0..N] to avoid colliding with idx_ws_pos unique index.
      for (let i = 0; i < finalSequence.length; i++) {
        const state = finalSequence[i];
        if (!state) continue;
        await this.deps.kernel.work.updateWorkflowState(
          principal.workspaceId,
          state.id,
          { position: 9000 + i },
        );
      }
      const updated: WorkflowStateRecord[] = [];
      for (let i = 0; i < finalSequence.length; i++) {
        const state = finalSequence[i];
        if (!state) continue;
        updated.push(
          await this.deps.kernel.work.updateWorkflowState(
            principal.workspaceId,
            state.id,
            { position: i },
          ),
        );
      }
      return updated;
    });
  }

  async deleteState(
    principal: Principal,
    stateId: WorkflowStateId,
    fallbackStateId: WorkflowStateId,
  ): Promise<DeleteWorkflowStateResult> {
    const parsed = deleteWorkflowStateInputSchema.parse({ fallbackStateId });
    if (stateId === parsed.fallbackStateId) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "fallbackStateId cannot equal deleted stateId",
      );
    }
    const existing = await this.getState(principal, stateId);
    await this.getState(principal, parsed.fallbackStateId);
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    await this.assertScopeWriteAuthorized(
      principal,
      existing.scopeType,
      existing.scopeId,
      allSpaces,
    );

    const { migratedTasks } = await this.deps.kernel.withTx(() =>
      this.deps.kernel.work.deleteWithFallback(
        principal.workspaceId,
        stateId,
        parsed.fallbackStateId,
      ),
    );
    return {
      deleted: true,
      id: stateId,
      fallbackStateId: parsed.fallbackStateId,
      reassignedCount: migratedTasks,
      migratedTasks,
    };
  }
}
