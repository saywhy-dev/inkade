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
  patchThreadBindingInputSchema,
  steerThreadBindingInputSchema,
  threadBindingIdParamSchema,
  waitWakeEventsQuerySchema,
  wakeEventIdParamSchema,
  type AdeThreadBinding,
  type PatchThreadBindingInput,
  type PollWakeEventsInput,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv, Principal } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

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

/**
 * Thread bindings, wake delivery and bridge heartbeats. None of these rows append
 * `sync_changelog` entries, so the pipeline records the audited decision without a `sync.poke`.
 */
function createThreadRouteCommands(services: InkadeServices) {
  const { threadBinding, wake } = services;

  return {
    get: restWriteCommand<
      {
        readonly bindingId: Parameters<InkadeServices["threadBinding"]["getBinding"]>[1];
        readonly consumeSteering?: boolean | undefined;
      },
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.get",
      auditAction: "get_thread_binding",
      // Reading a binding is a pure read; only steering consumption writes.
      mutating: (input) => input.consumeSteering === true,
      write: async (principal, input, execCtx) => ({
        binding: await threadBinding.getBinding(
          principal,
          input.bindingId,
          { consumeSteering: input.consumeSteering },
          execCtx,
        ),
      }),
    }),

    bind: restWriteCommand<
      Parameters<InkadeServices["threadBinding"]["upsertBinding"]>[1],
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.bind",
      auditAction: "bind_thread",
      write: async (principal, input, execCtx) => ({
        binding: await threadBinding.upsertBinding(principal, input, execCtx),
      }),
    }),

    update: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"] } & PatchThreadBindingInput,
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.update",
      auditAction: "update_thread_binding",
      write: async (principal, input, execCtx) => {
        const { bindingId, ...patch } = input;
        const safePatch = patchThreadBindingInputSchema.parse(patch);
        return { binding: await threadBinding.updateBinding(principal, bindingId, safePatch, execCtx) };
      },
    }),

    retry: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"] },
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.retry",
      auditAction: "retry_thread_binding",
      write: async (principal, input, execCtx) => ({
        binding: await threadBinding.retryBinding(principal, input.bindingId, execCtx),
      }),
    }),

    undoApproval: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"] },
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.undo_approval",
      auditAction: "undo_thread_approval",
      write: async (principal, input, execCtx) => ({
        binding: await threadBinding.undoApproval(principal, input.bindingId, execCtx),
      }),
    }),

    complete: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"] },
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.complete",
      auditAction: "complete_thread_binding",
      write: async (principal, input, execCtx) => ({
        binding: await threadBinding.completeBinding(principal, input.bindingId, execCtx),
      }),
    }),

    archive: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"] },
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.archive",
      auditAction: "archive_thread_binding",
      write: async (principal, input, execCtx) => ({
        binding: await threadBinding.archiveBinding(principal, input.bindingId, execCtx),
      }),
    }),

    remove: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"] },
      { readonly deleted: true; readonly id: AdeThreadBinding["id"] }
    >({
      kind: "thread.binding.delete",
      auditAction: "delete_thread_binding",
      write: async (principal, input, execCtx) => {
        await threadBinding.deleteBinding(principal, input.bindingId, execCtx);
        return { deleted: true, id: input.bindingId };
      },
    }),

    requestDecision: restWriteCommand<
      Parameters<InkadeServices["threadBinding"]["requestHumanDecision"]>[1],
      Awaited<ReturnType<InkadeServices["threadBinding"]["requestHumanDecision"]>>
    >({
      kind: "thread.binding.request_decision",
      auditAction: "request_human_decision",
      write: (principal, input, execCtx) =>
        threadBinding.requestHumanDecision(principal, input, execCtx),
    }),

    claim: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"] } & Parameters<
        InkadeServices["threadBinding"]["claimBinding"]
      >[2],
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.claim",
      auditAction: "claim_thread_binding",
      write: async (principal, input, execCtx) => {
        const { bindingId, ...claimInput } = input;
        return {
          binding: await threadBinding.claimBinding(principal, bindingId, claimInput, execCtx),
        };
      },
    }),

    approve: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"] } & Parameters<
        InkadeServices["threadBinding"]["approveBinding"]
      >[2],
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.approve",
      auditAction: "approve_thread_binding",
      write: async (principal, input, execCtx) => {
        const { bindingId, ...approval } = input;
        return { binding: await threadBinding.approveBinding(principal, bindingId, approval, execCtx) };
      },
    }),

    steer: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"] } & Parameters<
        InkadeServices["threadBinding"]["steerBinding"]
      >[2],
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.steer",
      auditAction: "steer_thread_binding",
      write: async (principal, input, execCtx) => {
        const { bindingId, ...steering } = input;
        return { binding: await threadBinding.steerBinding(principal, bindingId, steering, execCtx) };
      },
    }),

    appendActivity: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"]; readonly item: Parameters<
        InkadeServices["threadBinding"]["appendActivity"]
      >[2] },
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.append_activity",
      auditAction: "append_thread_activity",
      write: async (principal, input, execCtx) => ({
        binding: await threadBinding.appendActivity(
          principal,
          input.bindingId,
          input.item,
          execCtx,
        ),
      }),
    }),

    release: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"]; readonly input: Parameters<
        InkadeServices["threadBinding"]["releaseBinding"]
      >[2] },
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.release",
      auditAction: "release_thread_binding",
      write: async (principal, input, execCtx) => ({
        binding: await threadBinding.releaseBinding(
          principal,
          input.bindingId,
          input.input,
          execCtx,
        ),
      }),
    }),

    cancel: restWriteCommand<
      { readonly bindingId: AdeThreadBinding["id"]; readonly input: Parameters<
        InkadeServices["threadBinding"]["requestCancel"]
      >[2] },
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.cancel",
      auditAction: "cancel_thread_binding",
      write: async (principal, input, execCtx) => ({
        binding: await threadBinding.requestCancel(
          principal,
          input.bindingId,
          input.input,
          execCtx,
        ),
      }),
    }),

    heartbeat: restWriteCommand<
      Parameters<InkadeServices["wake"]["heartbeatBridgeSession"]>[1],
      Awaited<ReturnType<InkadeServices["wake"]["heartbeatBridgeSession"]>>
    >({
      kind: "wake.heartbeat",
      auditAction: "heartbeat_bridge_session",
      write: (principal, input, execCtx) => wake.heartbeatBridgeSession(principal, input, execCtx),
    }),

    pollWake: restWriteCommand<
      {
        readonly input: PollWakeEventsInput;
      },
      { readonly wakes: Awaited<ReturnType<InkadeServices["wake"]["waitWakeEvents"]>> }
    >({
      kind: "wake.poll",
      auditAction: "poll_wake_events",
      // Delivery marking is the mutation; `markDelivered: false` is a pure peek.
      mutating: (request) => request.input.markDelivered !== false,
      write: async (principal, request, execCtx) => ({
        wakes: await drainWakeEvents(services, principal, request.input, execCtx),
      }),
    }),

    ackWake: restWriteCommand<
      {
        readonly wakeId: Parameters<InkadeServices["wake"]["ackWakeEvent"]>[1];
        readonly input: Parameters<InkadeServices["wake"]["ackWakeEvent"]>[2];
      },
      { readonly wake: Awaited<ReturnType<InkadeServices["wake"]["ackWakeEvent"]>> }
    >({
      kind: "wake.ack",
      auditAction: "ack_wake_event",
      write: async (principal, input, execCtx) => ({
        wake: await wake.ackWakeEvent(principal, input.wakeId, input.input, execCtx),
      }),
    }),
  };
}

/**
 * Delivers pending wakes without ever blocking. A positive `timeoutMs` is handled by the caller:
 * the long-poll tail must run *after* the write lock is released, because holding `BEGIN IMMEDIATE`
 * for the whole timeout would stall every other writer.
 */
async function drainWakeEvents(
  services: InkadeServices,
  principal: Principal,
  input: PollWakeEventsInput,
  execCtx: ExecutionContext,
): Promise<Awaited<ReturnType<InkadeServices["wake"]["waitWakeEvents"]>>> {
  // `pollWakeEventsOp` applies the ADE bridge defaults (`adeKind` / `externalThreadId` /
  // `workspacePath`) itself, so the raw input plus the bridge context is the full contract.
  return await services.wake.pollWakeEvents(principal, input, execCtx.bridgeContext);
}

export function registerThreadRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createThreadRouteCommands(services);
  const { commandPipeline } = services;

  router.get("/thread-bindings", zValidate("query", listThreadBindingsQuerySchema), async (c) => {
    const bindings = await services.threadBinding.listBindings(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json({ bindings });
  });

  router.get(
    "/thread-bindings/:id",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("query", getThreadBindingQuerySchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.get,
          c.get("principal"),
          {
            bindingId,
            consumeSteering: Boolean(c.req.valid("query").consumeSteering),
          },
          c.get("execCtx"),
        );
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
      const result = await commandPipeline.run(
        commands.bind,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );

  router.patch(
    "/thread-bindings/:id",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", patchThreadBindingInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.update,
        c.get("principal"),
        {
          bindingId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.delete(
    "/thread-bindings/:id",
    zValidate("param", threadBindingIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { bindingId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/thread-bindings/request-decision",
    zValidate("json", INKADE_TOOL_DEFINITIONS_BY_NAME.request_human_decision.inputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.requestDecision,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );

  router.post(
    "/thread-bindings/:id/claim",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", claimThreadBindingInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.claim,
        c.get("principal"),
        {
          bindingId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/thread-bindings/:id/approve",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", approveThreadBindingInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.approve,
        c.get("principal"),
        {
          bindingId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/thread-bindings/:id/steer",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", steerThreadBindingInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.steer,
        c.get("principal"),
        {
          bindingId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/thread-bindings/:id/activities",
    zValidate("param", threadBindingIdParamSchema),
    zValidate("json", appendThreadActivityBodySchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.appendActivity,
          c.get("principal"),
          { bindingId, item: c.req.valid("json") },
          c.get("execCtx"),
        );
        return c.json(result);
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
        const result = await commandPipeline.run(
          commands.release,
          c.get("principal"),
          { bindingId, input: c.req.valid("json") },
          c.get("execCtx"),
        );
        return c.json(result);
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
        const result = await commandPipeline.run(
          commands.cancel,
          c.get("principal"),
          {
            bindingId,
            input: {
              ...(body.reason ?? body.lastSummary
                ? { reason: body.reason ?? body.lastSummary }
                : {}),
              ...(body.force !== undefined ? { force: body.force } : {}),
            },
          },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    "/thread-bindings/:id/retry",
    zValidate("param", threadBindingIdParamSchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.retry,
          c.get("principal"),
          { bindingId },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    "/thread-bindings/:id/undo-approval",
    zValidate("param", threadBindingIdParamSchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.undoApproval,
          c.get("principal"),
          { bindingId },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    "/thread-bindings/:id/complete",
    zValidate("param", threadBindingIdParamSchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.complete,
          c.get("principal"),
          { bindingId },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    "/thread-bindings/:id/archive",
    zValidate("param", threadBindingIdParamSchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.archive,
          c.get("principal"),
          { bindingId },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    "/wake/sessions/heartbeat",
    zValidate("json", heartbeatBridgeSessionInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.heartbeat,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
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
      const principal = c.get("principal");
      const execCtx = c.get("execCtx");
      const input = c.req.valid("json");
      // Mirrors `GET /wake/wait`: the immediate non-blocking poll runs through the funnel (same
      // audit decision as before) and only an empty poll enters the lock-free wait loop.
      const immediate = await commandPipeline.run(
        commands.pollWake,
        principal,
        { input: { ...input, timeoutMs: 0 } },
        execCtx,
      );
      if (immediate.wakes.length > 0 || (input.timeoutMs ?? 0) <= 0) return c.json(immediate);
      const wakes = await services.wake.waitWakeEvents(
        principal,
        input,
        c.req.raw.signal,
        execCtx.bridgeContext,
      );
      return c.json({ wakes });
    },
  );

  router.get(
    "/wake/wait",
    zValidate("query", waitWakeEventsQuerySchema),
    async (c) => {
      const principal = c.get("principal");
      const execCtx = c.get("execCtx");
      const input = c.req.valid("query");
      // The blocking tail of a long poll must never hold the kernel write lock: it would stall
      // every other writer for the whole timeout. The immediate non-blocking poll runs through
      // the funnel (same audit decision as before); only an empty poll enters the wait loop.
      const immediate = await commandPipeline.run(
        commands.pollWake,
        principal,
        { input: { ...input, timeoutMs: 0 } },
        execCtx,
      );
      if (immediate.wakes.length > 0) return c.json(immediate);
      const wakes = await services.wake.waitWakeEvents(
        principal,
        input,
        c.req.raw.signal,
        execCtx.bridgeContext,
      );
      return c.json({ wakes });
    },
  );

  router.post(
    "/wake/:id/ack",
    zValidate("param", wakeEventIdParamSchema),
    zValidate("json", ackWakeEventInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.ackWake,
        c.get("principal"),
        { wakeId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );
}
