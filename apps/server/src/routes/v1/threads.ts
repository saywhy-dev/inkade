import type { Hono } from "hono";
import { z } from "zod";
import {
  ackWakeEventInputSchema,
  adeThreadStatusSchema,
  agentActivityItemSchema,
  approveThreadBindingInputSchema,
  claimThreadBindingInputSchema,
  createThreadBindingInputSchema,
  getThreadBindingQuerySchema,
  heartbeatBridgeSessionInputSchema,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  isoTimestampSchema,
  listBridgeSessionsQuerySchema,
  listThreadBindingsQuerySchema,
  pollWakeEventsInputSchema,
  steerThreadBindingInputSchema,
  threadBindingIdParamSchema,
  updateThreadBindingInputSchema,
  waitWakeEventsQuerySchema,
  wakeEventIdParamSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

const appendThreadActivityBodySchema = agentActivityItemSchema.extend({
  id: agentActivityItemSchema.shape.id.optional(),
  createdAt: agentActivityItemSchema.shape.createdAt.optional(),
});

const releaseThreadBindingBodySchema = z.object({
  status: adeThreadStatusSchema.optional(),
  lastSummary: z.string().nullable().optional(),
  releasedAt: isoTimestampSchema.optional(),
});

const cancelThreadBindingBodySchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
  lastSummary: z.string().trim().min(1).max(1000).optional(),
  force: z.boolean().optional(),
});

export function registerThreadRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/thread-bindings", zValidate("query", listThreadBindingsQuerySchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "list_bound_threads",
      principal: c.get("principal"),
      input: c.req.valid("query"),
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.get(
    "/thread-bindings/:id",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("query", getThreadBindingQuerySchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await dispatcher.dispatch({
          op: "get_thread_binding",
          principal: c.get("principal"),
          input: {
            bindingId,
            consumeSteering: Boolean(c.req.valid("query").consumeSteering),
          },
          ctx: c.get("execCtx"),
        });
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    "/thread-bindings",
    zValidate("json", createThreadBindingInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "bind_thread",
        principal: c.get("principal"),
        input: c.req.valid("json"),
        ctx: c.get("execCtx"),
      });
      return c.json(result, 201);
    },
  );

  router.patch(
    "/thread-bindings/:id",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", updateThreadBindingInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "update_thread_binding",
        principal: c.get("principal"),
        input: {
          bindingId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.delete(
    "/thread-bindings/:id",
    zValidate("param", threadBindingIdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      await services.threadBinding.deleteBinding(c.get("principal"), id);
      return c.json({ deleted: true, id });
    },
  );

  router.post(
    "/thread-bindings/request-decision",
    zValidate("json", INKADE_TOOL_DEFINITIONS_BY_NAME.request_human_decision.inputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "request_human_decision",
        principal: c.get("principal"),
        input: c.req.valid("json"),
        ctx: c.get("execCtx"),
      });
      return c.json(result, 201);
    },
  );

  router.post(
    "/thread-bindings/:id/claim",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", claimThreadBindingInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "claim_thread_binding",
        principal: c.get("principal"),
        input: {
          bindingId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.post(
    "/thread-bindings/:id/approve",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", approveThreadBindingInputSchema),
    async (c) => {
      const binding = await services.threadBinding.approveBinding(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json({ binding });
    },
  );

  router.post(
    "/thread-bindings/:id/steer",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", steerThreadBindingInputSchema),
    async (c) => {
      const binding = await services.threadBinding.steerBinding(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json({ binding });
    },
  );

  router.post(
    "/thread-bindings/:id/activities",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", appendThreadActivityBodySchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const binding = await services.threadBinding.appendActivity(
          c.get("principal"),
          bindingId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ binding });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    "/thread-bindings/:id/release",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", releaseThreadBindingBodySchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const binding = await services.threadBinding.releaseBinding(
          c.get("principal"),
          bindingId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ binding });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    "/thread-bindings/:id/cancel",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", cancelThreadBindingBodySchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      const body = c.req.valid("json");
      try {
        const binding = await services.threadBinding.requestCancel(
          c.get("principal"),
          bindingId,
          {
            ...(body.reason ?? body.lastSummary
              ? { reason: body.reason ?? body.lastSummary }
              : {}),
            ...(body.force !== undefined ? { force: body.force } : {}),
          },
          c.get("execCtx"),
        );
        return c.json({ binding });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    "/wake/sessions/heartbeat",
    zValidate("json", heartbeatBridgeSessionInputSchema),
    async (c) => {
      const result = await services.wake.heartbeatBridgeSession(
        c.get("principal"),
        c.req.valid("json"),
      );
      return c.json({ session: result.session }, result.created ? 201 : 200);
    },
  );

  router.get(
    "/wake/sessions",
    zValidate("query", listBridgeSessionsQuerySchema),
    async (c) => {
      const sessions = await services.wake.listBridgeSessions(
        c.get("principal"),
        c.req.valid("query"),
      );
      return c.json({ sessions });
    },
  );

  router.post(
    "/wake/poll",
    zValidate("json", pollWakeEventsInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "poll_wake_events",
        principal: c.get("principal"),
        input: c.req.valid("json"),
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.get(
    "/wake/wait",
    zValidate("query", waitWakeEventsQuerySchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "poll_wake_events",
        principal: c.get("principal"),
        input: c.req.valid("query"),
        ctx: c.get("execCtx"),
        signal: c.req.raw.signal,
      });
      return c.json(result);
    },
  );

  router.post(
    "/wake/:id/ack",
    zValidate("param", wakeEventIdParamSchema),
    zValidate("json", ackWakeEventInputSchema),
    async (c) => {
      const wake = await services.wake.ackWakeEvent(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ wake });
    },
  );
}
