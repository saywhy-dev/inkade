import type { Hono } from "hono";
import { z } from "zod";
import {
  asProjectId,
  asSpaceId,
  createWorkflowStateInputSchema,
  deleteWorkflowStateInputSchema,
  listWorkflowStatesQuerySchema,
  updateWorkflowStateInputSchema,
  workflowStateIdParamSchema,
  workflowStateIdSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

const reorderWorkflowStatesBodySchema = z.object({
  stateIds: z.array(workflowStateIdSchema).min(1).max(200),
});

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
    "/workflow-states",
    zValidate("query", listWorkflowStatesQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const states = await services.workflowState.listStates(c.get("principal"), {
        ...(query.scopeType !== undefined ? { scopeType: query.scopeType } : {}),
        ...(query.scopeId !== undefined
          ? {
              scopeId:
                query.scopeType === "space"
                  ? asSpaceId(query.scopeId)
                  : asProjectId(query.scopeId),
            }
          : {}),
      });
      return c.json({ states });
    },
  );

  router.post(
    "/workflow-states",
    zValidate("json", createWorkflowStateInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.create,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );

  router.post(
    "/workflow-states/reorder",
    zValidate("json", reorderWorkflowStatesBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.reorder,
        c.get("principal"),
        { stateIds: c.req.valid("json").stateIds },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.get(
    "/workflow-states/:id",
    zValidate("param", workflowStateIdParamSchema),
    async (c) => {
      const stateId = c.req.valid("param").id;
      try {
        const state = await services.workflowState.getState(c.get("principal"), stateId);
        return c.json({ state });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Workflow state "${stateId}" not found`);
      }
    },
  );

  router.patch(
    "/workflow-states/:id",
    zValidate("param", workflowStateIdParamSchema),
    zValidate("json", updateWorkflowStateInputSchema),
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
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Workflow state "${stateId}" not found`);
      }
    },
  );

  router.delete(
    "/workflow-states/:id",
    zValidate("param", workflowStateIdParamSchema),
    zValidate("json", deleteWorkflowStateInputSchema),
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
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Workflow state "${stateId}" not found`);
      }
    },
  );
}
