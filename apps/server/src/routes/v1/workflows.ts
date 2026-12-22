import type { Hono } from "hono";
import {
  asProjectId,
  asSpaceId,
  createWorkflowStateInputSchema,
  deleteWorkflowStateInputSchema,
  ID_PREFIXES,
  InkadeError,
  isPrefixedId,
  listWorkflowStatesQuerySchema,
  updateWorkflowStateInputSchema,
  WORKFLOW_SCOPE_TYPES,
  workflowStateIdParamSchema,
} from "@inkade/core";
import {
  WORKFLOW_STATES_CREATE_ENDPOINT,
  WORKFLOW_STATES_DELETE_ENDPOINT,
  WORKFLOW_STATES_GET_ENDPOINT,
  WORKFLOW_STATES_LIST_ENDPOINT,
  WORKFLOW_STATES_REORDER_ENDPOINT,
  WORKFLOW_STATES_UPDATE_ENDPOINT,
} from "@inkade/core/contracts";
import { reorderWorkflowStatesBodySchema } from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
  v1Subpath,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

function createWorkflowRouteCommands(services: InkadeServices) {
  const { workflowState } = services;

  return {
    create: restWriteCommand<
      Parameters<InkadeServices["workflowState"]["createState"]>[1],
      { readonly state: Awaited<ReturnType<InkadeServices["workflowState"]["createState"]>> }
    >({
      kind: "workflow_state.create",
      auditAction: "create_workflow_state",
      mutatesSync: true,
      write: async (principal, input) => ({ state: await workflowState.createState(principal, input) }),
    }),

    reorder: restWriteCommand<
      { readonly stateIds: Parameters<InkadeServices["workflowState"]["reorderStates"]>[1] },
      { readonly states: Awaited<ReturnType<InkadeServices["workflowState"]["reorderStates"]>> }
    >({
      kind: "workflow_state.reorder",
      auditAction: "reorder_workflow_states",
      mutatesSync: true,
      write: async (principal, input) => ({
        states: await workflowState.reorderStates(principal, input.stateIds),
      }),
    }),

    update: restWriteCommand<
      { readonly stateId: Parameters<InkadeServices["workflowState"]["updateState"]>[1] } & Parameters<
        InkadeServices["workflowState"]["updateState"]
      >[2],
      { readonly state: Awaited<ReturnType<InkadeServices["workflowState"]["updateState"]>> }
    >({
      kind: "workflow_state.update",
      auditAction: "update_workflow_state",
      mutatesSync: true,
      write: async (principal, input) => {
        const { stateId, ...patch } = input;
        return { state: await workflowState.updateState(principal, stateId, patch) };
      },
    }),

    remove: restWriteCommand<
      {
        readonly stateId: Parameters<InkadeServices["workflowState"]["deleteState"]>[1];
        readonly fallbackStateId: Parameters<InkadeServices["workflowState"]["deleteState"]>[2];
      },
      Awaited<ReturnType<InkadeServices["workflowState"]["deleteState"]>>
    >({
      kind: "workflow_state.delete",
      auditAction: "delete_workflow_state",
      mutatesSync: true,
      write: (principal, input) =>
        workflowState.deleteState(principal, input.stateId, input.fallbackStateId),
    }),
  };
}

export function registerWorkflowRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createWorkflowRouteCommands(services);
  const { commandPipeline } = services;

  router.get(
    v1Subpath(WORKFLOW_STATES_LIST_ENDPOINT),
    validateContractQuery(WORKFLOW_STATES_LIST_ENDPOINT, listWorkflowStatesQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const isSpace = query.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space;
      const prefix = isSpace ? ID_PREFIXES.space : ID_PREFIXES.project;
      if (query.scopeId !== undefined && !isPrefixedId(prefix, query.scopeId)) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          isSpace ? "Invalid space scopeId" : "Invalid project scopeId",
        );
      }
      const scopeId =
        query.scopeId === undefined
          ? undefined
          : isSpace
            ? asSpaceId(query.scopeId)
            : asProjectId(query.scopeId);
      const states = await services.workflowState.listStates(c.get("principal"), {
        scopeType: query.scopeType,
        scopeId,
      });
      return contractJson(c, WORKFLOW_STATES_LIST_ENDPOINT, { states });
    },
  );

  router.post(
    v1Subpath(WORKFLOW_STATES_CREATE_ENDPOINT),
    validateContractJson(WORKFLOW_STATES_CREATE_ENDPOINT, createWorkflowStateInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.create,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, WORKFLOW_STATES_CREATE_ENDPOINT, result, 201);
    },
  );

  router.post(
    v1Subpath(WORKFLOW_STATES_REORDER_ENDPOINT),
    validateContractJson(WORKFLOW_STATES_REORDER_ENDPOINT, reorderWorkflowStatesBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.reorder,
        c.get("principal"),
        { stateIds: c.req.valid("json").stateIds },
        c.get("execCtx"),
      );
      return contractJson(c, WORKFLOW_STATES_REORDER_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(WORKFLOW_STATES_GET_ENDPOINT),
    validateContractParam(WORKFLOW_STATES_GET_ENDPOINT, workflowStateIdParamSchema),
    async (c) => {
      const stateId = c.req.valid("param").id;
      try {
        const state = await services.workflowState.getState(c.get("principal"), stateId);
        return contractJson(c, WORKFLOW_STATES_GET_ENDPOINT, { state });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Workflow state "${stateId}" not found`);
      }
    },
  );

  router.patch(
    v1Subpath(WORKFLOW_STATES_UPDATE_ENDPOINT),
    validateContractParam(WORKFLOW_STATES_UPDATE_ENDPOINT, workflowStateIdParamSchema),
    validateContractJson(WORKFLOW_STATES_UPDATE_ENDPOINT, updateWorkflowStateInputSchema),
    async (c) => {
      const stateId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.update,
          c.get("principal"),
          {
            stateId,
            ...c.req.valid("json"),
          },
          c.get("execCtx"),
        );
        return contractJson(c, WORKFLOW_STATES_UPDATE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Workflow state "${stateId}" not found`);
      }
    },
  );

  router.delete(
    v1Subpath(WORKFLOW_STATES_DELETE_ENDPOINT),
    validateContractParam(WORKFLOW_STATES_DELETE_ENDPOINT, workflowStateIdParamSchema),
    validateContractJson(WORKFLOW_STATES_DELETE_ENDPOINT, deleteWorkflowStateInputSchema),
    async (c) => {
      const stateId = c.req.valid("param").id;
      const { fallbackStateId } = c.req.valid("json");
      try {
        const result = await commandPipeline.run(
          commands.remove,
          c.get("principal"),
          { stateId, fallbackStateId },
          c.get("execCtx"),
        );
        return contractJson(c, WORKFLOW_STATES_DELETE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Workflow state "${stateId}" not found`);
      }
    },
  );
}
