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

const reorderWorkflowStatesBodySchema = z.object({
  stateIds: z.array(workflowStateIdSchema).min(1).max(200),
});

export function registerWorkflowRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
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
      const state = await services.workflowState.createState(
        c.get("principal"),
        c.req.valid("json"),
      );
      return c.json({ state }, 201);
    },
  );

  router.post(
    "/workflow-states/reorder",
    zValidate("json", reorderWorkflowStatesBodySchema),
    async (c) => {
      const states = await services.workflowState.reorderStates(
        c.get("principal"),
        c.req.valid("json").stateIds,
      );
      return c.json({ states });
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
        const state = await services.workflowState.updateState(
          c.get("principal"),
          stateId,
          c.req.valid("json"),
        );
        return c.json({ state });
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
        const result = await services.workflowState.deleteState(
          c.get("principal"),
          stateId,
          fallbackStateId,
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Workflow state "${stateId}" not found`);
      }
    },
  );
}
