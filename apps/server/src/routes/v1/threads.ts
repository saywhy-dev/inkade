import type { Hono } from "hono";
import {
  ackWakeEventInputSchema,
  approveThreadBindingInputSchema,
  claimThreadBindingInputSchema,
  createThreadBindingInputSchema,
  getThreadBindingQuerySchema,
  heartbeatBridgeSessionInputSchema,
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
import {
  THREAD_BINDINGS_ACTIVITIES_ENDPOINT,
  THREAD_BINDINGS_APPROVE_ENDPOINT,
  THREAD_BINDINGS_ARCHIVE_ENDPOINT,
  THREAD_BINDINGS_CANCEL_ENDPOINT,
  THREAD_BINDINGS_CLAIM_ENDPOINT,
  THREAD_BINDINGS_COMPLETE_ENDPOINT,
  THREAD_BINDINGS_CREATE_ENDPOINT,
  THREAD_BINDINGS_DELETE_ENDPOINT,
  THREAD_BINDINGS_GET_ENDPOINT,
  THREAD_BINDINGS_LIST_ENDPOINT,
  THREAD_BINDINGS_RELEASE_ENDPOINT,
  THREAD_BINDINGS_REQUEST_DECISION_ENDPOINT,
  THREAD_BINDINGS_RETRY_ENDPOINT,
  THREAD_BINDINGS_STEER_ENDPOINT,
  THREAD_BINDINGS_UNDO_APPROVAL_ENDPOINT,
  THREAD_BINDINGS_UPDATE_ENDPOINT,
  WAKE_ACK_ENDPOINT,
  WAKE_POLL_ENDPOINT,
  WAKE_SESSIONS_HEARTBEAT_ENDPOINT,
  WAKE_SESSIONS_LIST_ENDPOINT,
  WAKE_WAIT_ENDPOINT,
} from "@inkade/core/contracts";
import {
  appendThreadActivityBodySchema,
  cancelThreadBindingBodySchema,
  releaseThreadBindingBodySchema,
  requestHumanDecisionBodySchema,
} from "@inkade/core/validators";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv, Principal } from "../../types.ts";
import {
  contractJson,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
  v1Subpath,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

/**
 * Thread binding mutations append `sync_changelog` rows via `emitBindingSync`, so they declare
 * `mutatesSync: true` (`get` does so when `consumeSteering === true`); bridge heartbeats, wake
 * polling, and wake acks stay `false`.
 */
function createThreadRouteCommands(services: InkadeServices) {
  const { threadBinding, wake } = services;

  return {
    get: restWriteCommand<
      {
        readonly bindingId: Parameters<InkadeServices["threadBinding"]["getBinding"]>[1];
        readonly consumeSteering?: boolean | undefined;
      },
      Awaited<ReturnType<InkadeServices["threadBinding"]["getBinding"]>>
    >({
      kind: "thread.binding.get",
      auditAction: "get_thread_binding",
      // Reading a binding is a pure read; only steering consumption writes.
      mutating: (input) => input.consumeSteering === true,
      mutatesSync: (_input, _prepared, output) => output.mutatedSync,
      write: (principal, input, execCtx) =>
        threadBinding.getBinding(
          principal,
          input.bindingId,
          { consumeSteering: input.consumeSteering },
          execCtx,
        ),
    }),

    bind: restWriteCommand<
      Parameters<InkadeServices["threadBinding"]["upsertBinding"]>[1],
      { readonly binding: AdeThreadBinding }
    >({
      kind: "thread.binding.bind",
      auditAction: "bind_thread",
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: true,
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
      mutatesSync: false,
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
      mutatesSync: false,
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
      mutatesSync: false,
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

  router.get(
    v1Subpath(THREAD_BINDINGS_LIST_ENDPOINT),
    validateContractQuery(THREAD_BINDINGS_LIST_ENDPOINT, listThreadBindingsQuerySchema),
    async (c) => {
    const bindings = await services.threadBinding.listBindings(
      c.get("principal"),
      c.req.valid("query"),
    );
    return contractJson(c, THREAD_BINDINGS_LIST_ENDPOINT, { bindings });
  });

  router.get(
    v1Subpath(THREAD_BINDINGS_GET_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_GET_ENDPOINT, threadBindingIdParamSchema),
    validateContractQuery(THREAD_BINDINGS_GET_ENDPOINT, getThreadBindingQuerySchema),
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
        return contractJson(c, THREAD_BINDINGS_GET_ENDPOINT, { binding: result.binding });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_CREATE_ENDPOINT),
    validateContractJson(THREAD_BINDINGS_CREATE_ENDPOINT, createThreadBindingInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.bind,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, THREAD_BINDINGS_CREATE_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(THREAD_BINDINGS_UPDATE_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_UPDATE_ENDPOINT, threadBindingIdParamSchema),
    validateContractJson(THREAD_BINDINGS_UPDATE_ENDPOINT, patchThreadBindingInputSchema),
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
      return contractJson(c, THREAD_BINDINGS_UPDATE_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(THREAD_BINDINGS_DELETE_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_DELETE_ENDPOINT, threadBindingIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { bindingId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, THREAD_BINDINGS_DELETE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_REQUEST_DECISION_ENDPOINT),
    validateContractJson(THREAD_BINDINGS_REQUEST_DECISION_ENDPOINT, requestHumanDecisionBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.requestDecision,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, THREAD_BINDINGS_REQUEST_DECISION_ENDPOINT, result, 201);
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_CLAIM_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_CLAIM_ENDPOINT, threadBindingIdParamSchema),
    validateContractJson(THREAD_BINDINGS_CLAIM_ENDPOINT, claimThreadBindingInputSchema),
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
      return contractJson(c, THREAD_BINDINGS_CLAIM_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_APPROVE_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_APPROVE_ENDPOINT, threadBindingIdParamSchema),
    validateContractJson(THREAD_BINDINGS_APPROVE_ENDPOINT, approveThreadBindingInputSchema),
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
      return contractJson(c, THREAD_BINDINGS_APPROVE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_STEER_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_STEER_ENDPOINT, threadBindingIdParamSchema),
    validateContractJson(THREAD_BINDINGS_STEER_ENDPOINT, steerThreadBindingInputSchema),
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
      return contractJson(c, THREAD_BINDINGS_STEER_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_ACTIVITIES_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_ACTIVITIES_ENDPOINT, threadBindingIdParamSchema),
    validateContractJson(THREAD_BINDINGS_ACTIVITIES_ENDPOINT, appendThreadActivityBodySchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.appendActivity,
          c.get("principal"),
          { bindingId, item: c.req.valid("json") },
          c.get("execCtx"),
        );
        return contractJson(c, THREAD_BINDINGS_ACTIVITIES_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_RELEASE_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_RELEASE_ENDPOINT, threadBindingIdParamSchema),
    validateContractJson(THREAD_BINDINGS_RELEASE_ENDPOINT, releaseThreadBindingBodySchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.release,
          c.get("principal"),
          { bindingId, input: c.req.valid("json") },
          c.get("execCtx"),
        );
        return contractJson(c, THREAD_BINDINGS_RELEASE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_CANCEL_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_CANCEL_ENDPOINT, threadBindingIdParamSchema),
    validateContractJson(THREAD_BINDINGS_CANCEL_ENDPOINT, cancelThreadBindingBodySchema),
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
        return contractJson(c, THREAD_BINDINGS_CANCEL_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_RETRY_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_RETRY_ENDPOINT, threadBindingIdParamSchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.retry,
          c.get("principal"),
          { bindingId },
          c.get("execCtx"),
        );
        return contractJson(c, THREAD_BINDINGS_RETRY_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_UNDO_APPROVAL_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_UNDO_APPROVAL_ENDPOINT, threadBindingIdParamSchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.undoApproval,
          c.get("principal"),
          { bindingId },
          c.get("execCtx"),
        );
        return contractJson(c, THREAD_BINDINGS_UNDO_APPROVAL_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_COMPLETE_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_COMPLETE_ENDPOINT, threadBindingIdParamSchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.complete,
          c.get("principal"),
          { bindingId },
          c.get("execCtx"),
        );
        return contractJson(c, THREAD_BINDINGS_COMPLETE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(THREAD_BINDINGS_ARCHIVE_ENDPOINT),
    validateContractParam(THREAD_BINDINGS_ARCHIVE_ENDPOINT, threadBindingIdParamSchema),
    async (c) => {
      const bindingId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.archive,
          c.get("principal"),
          { bindingId },
          c.get("execCtx"),
        );
        return contractJson(c, THREAD_BINDINGS_ARCHIVE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(WAKE_SESSIONS_HEARTBEAT_ENDPOINT),
    validateContractJson(WAKE_SESSIONS_HEARTBEAT_ENDPOINT, heartbeatBridgeSessionInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.heartbeat,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(
        c,
        WAKE_SESSIONS_HEARTBEAT_ENDPOINT,
        { session: result.session },
        result.created ? 201 : 200,
      );
    },
  );

  router.get(
    v1Subpath(WAKE_SESSIONS_LIST_ENDPOINT),
    validateContractQuery(WAKE_SESSIONS_LIST_ENDPOINT, listBridgeSessionsQuerySchema),
    async (c) => {
      const sessions = await services.wake.listBridgeSessions(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, WAKE_SESSIONS_LIST_ENDPOINT, { sessions });
    },
  );

  router.post(
    v1Subpath(WAKE_POLL_ENDPOINT),
    validateContractJson(WAKE_POLL_ENDPOINT, pollWakeEventsInputSchema),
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
      if (immediate.wakes.length > 0 || (input.timeoutMs ?? 0) <= 0) return contractJson(c, WAKE_POLL_ENDPOINT, immediate);
      const wakes = await services.wake.waitWakeEvents(
        principal,
        input,
        c.req.raw.signal,
        execCtx.bridgeContext,
      );
      return contractJson(c, WAKE_POLL_ENDPOINT, { wakes });
    },
  );

  router.get(
    v1Subpath(WAKE_WAIT_ENDPOINT),
    validateContractQuery(WAKE_WAIT_ENDPOINT, waitWakeEventsQuerySchema),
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
      if (immediate.wakes.length > 0) return contractJson(c, WAKE_WAIT_ENDPOINT, immediate);
      const wakes = await services.wake.waitWakeEvents(
        principal,
        input,
        c.req.raw.signal,
        execCtx.bridgeContext,
      );
      return contractJson(c, WAKE_WAIT_ENDPOINT, { wakes });
    },
  );

  router.post(
    v1Subpath(WAKE_ACK_ENDPOINT),
    validateContractParam(WAKE_ACK_ENDPOINT, wakeEventIdParamSchema),
    validateContractJson(WAKE_ACK_ENDPOINT, ackWakeEventInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.ackWake,
        c.get("principal"),
        { wakeId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, WAKE_ACK_ENDPOINT, result);
    },
  );
}
