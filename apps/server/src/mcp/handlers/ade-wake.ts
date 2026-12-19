import {
  InkadeError,
  manageThreadBindingStrictSchema,
  type InkadeToolArgsMap,
  type InkadeToolOutputMap,
  type PollWakeEventsInput,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  projectRequestHumanDecisionResultForMcp,
  projectViewerContextForMcp,
  projectWakeEventForMcp,
} from "../projections-docs.ts";
import { projectThreadBindingForMcp } from "../projections-entities.ts";
import { resolveSpaceRefForMcp } from "../resolvers.ts";
import { withMcpSyncMutationFlag } from "./tool-command.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

function resolveEffectivePollWakeArgs(
  args: InkadeToolArgsMap["poll_wake_events"],
  ctx: ExecutionContext,
): PollWakeEventsInput {
  return {
    ...args,
    adeKind: args.adeKind ?? ctx.bridgeContext?.host,
    externalThreadId: args.externalThreadId ?? ctx.bridgeContext?.sessionId,
    workspacePath: args.workspacePath ?? ctx.bridgeContext?.workspacePath,
  };
}

export interface PreparedMcpPollWakeEvents {
  readonly effectiveArgs: PollWakeEventsInput;
}

/**
 * Lock-free read-only `waitForWakeCandidates` + short transactional `pollWakeEvents` split for
 * MCP `poll_wake_events`: zero DB writes happen during `prepare`, and stale expiration + wake claim
 * commit atomically with the principal audit row inside `CommandPipeline`'s `kernel.withTx`.
 */
export function createPollWakeEventsSplitHandler(deps: McpToolExecutionDeps): {
  readonly prepare: (
    principal: Principal,
    args: InkadeToolArgsMap["poll_wake_events"],
    ctx: ExecutionContext,
    signal?: AbortSignal,
  ) => Promise<PreparedMcpPollWakeEvents>;
  readonly commit: (
    principal: Principal,
    args: InkadeToolArgsMap["poll_wake_events"],
    prepared: PreparedMcpPollWakeEvents,
    ctx: ExecutionContext,
    signal?: AbortSignal,
  ) => Promise<InkadeToolOutputMap["poll_wake_events"]>;
} {
  const { services } = deps;
  return {
    prepare: async (principal, args, ctx, signal) => {
      const effectiveArgs = resolveEffectivePollWakeArgs(args, ctx);
      if (effectiveArgs.timeoutMs !== undefined && effectiveArgs.timeoutMs > 0) {
        await services.wake.waitForWakeCandidates(
          principal,
          effectiveArgs,
          signal,
          ctx.bridgeContext,
        );
      }
      return { effectiveArgs };
    },
    commit: async (principal, _args, { effectiveArgs }, ctx, signal) => {
      if (signal?.aborted) {
        return { wakes: [] };
      }
      const wakes = await services.wake.pollWakeEvents(
        principal,
        effectiveArgs,
        ctx.bridgeContext,
      );
      return { wakes: wakes.map(projectWakeEventForMcp) };
    },
  };
}

export function createAdeWakeHandlers(
  deps: McpToolExecutionDeps,
): Pick<
  McpToolHandlerMap,
  | "list_bound_threads"
  | "get_thread_binding"
  | "manage_thread_binding"
  | "request_human_decision"
  | "poll_wake_events"
  | "get_viewer_context"
> {
  const { services } = deps;

  return {
    list_bound_threads: async (principal, args) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const bindings = await services.threadBinding.listBindings(principal, {
        ...(args.targetType !== undefined ? { targetType: args.targetType } : {}),
        ...(args.targetId !== undefined ? { targetId: args.targetId } : {}),
        ...(resolvedSpaceId !== undefined ? { spaceId: resolvedSpaceId } : {}),
        ...(args.status !== undefined ? { status: args.status } : {}),
      });
      return {
        bindings: bindings.map((b) => projectThreadBindingForMcp(b, args.responseFormat)),
      };
    },

    get_thread_binding: async (principal, args, ctx) => {
      const { binding, mutatedSync } = await services.threadBinding.getBinding(
        principal,
        args.bindingId,
        { consumeSteering: args.consumeSteering },
        ctx,
      );
      return withMcpSyncMutationFlag(
        { binding: projectThreadBindingForMcp(binding, "detailed") },
        mutatedSync,
      );
    },

    manage_thread_binding: async (principal, args, ctx) => {
      const parsed = manageThreadBindingStrictSchema.safeParse(args);
      if (!parsed.success) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid manage_thread_binding arguments", {
          issues: parsed.error.issues,
        });
      }
      const data = parsed.data;

      if (data.action === "bind") {
        const binding = await services.threadBinding.upsertBinding(
          principal,
          {
            target: { entityType: data.targetType, entityId: data.targetId },
            ...(data.anchor !== undefined ? { anchor: data.anchor } : {}),
            adeKind: data.adeKind ?? "any",
            externalWorkspaceId: data.externalWorkspaceId,
            externalThreadId: data.externalThreadId,
            deepLink: data.deepLink,
            title: data.title,
            status: data.status ?? "queued",
            lastSummary: data.lastSummary,
            unreadResult: false,
            parentBindingId: data.parentBindingId,
            progressSteps: data.progressSteps,
            activities: data.activities,
            pendingApproval: data.pendingApproval,
          },
          ctx,
        );
        return { binding: projectThreadBindingForMcp(binding, "detailed") };
      }

      if (data.action === "claim") {
        const binding = await services.threadBinding.claimBinding(
          principal,
          data.bindingId,
          {
            adeKind: data.adeKind,
            externalThreadId: data.externalThreadId,
            externalWorkspaceId: data.externalWorkspaceId,
            deepLink: data.deepLink,
            status: data.status,
            lastSummary: data.lastSummary,
          },
          ctx,
        );
        return { binding: projectThreadBindingForMcp(binding, "detailed") };
      }

      if (data.action === "cancel") {
        const binding =
          data.lastSummary !== undefined
            ? await services.threadBinding.ackCancel(
                principal,
                data.bindingId,
                { status: "canceled", lastSummary: data.lastSummary },
                ctx,
              )
            : await services.threadBinding.requestCancel(
                principal,
                data.bindingId,
                { force: false },
                ctx,
              );
        return { binding: projectThreadBindingForMcp(binding, "detailed") };
      }

      const binding = await services.threadBinding.updateBinding(
        principal,
        data.bindingId,
        {
          ...(data.title !== undefined ? { title: data.title } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.deepLink !== undefined ? { deepLink: data.deepLink } : {}),
          ...(data.lastSummary !== undefined ? { lastSummary: data.lastSummary } : {}),
          ...(data.parentBindingId !== undefined ? { parentBindingId: data.parentBindingId } : {}),
          ...(data.progressSteps !== undefined ? { progressSteps: data.progressSteps } : {}),
          ...(data.activities !== undefined ? { activities: data.activities } : {}),
          ...(data.pendingApproval !== undefined ? { pendingApproval: data.pendingApproval } : {}),
          ...(data.cancelRequestedAt !== undefined
            ? { cancelRequestedAt: data.cancelRequestedAt }
            : {}),
        },
        ctx,
      );
      return { binding: projectThreadBindingForMcp(binding, "detailed") };
    },

    request_human_decision: async (principal, args, ctx) => {
      const res = await services.threadBinding.requestHumanDecision(
        principal,
        {
          ...(args.targetType !== undefined ? { targetType: args.targetType } : {}),
          ...(args.targetId !== undefined ? { targetId: args.targetId } : {}),
          ...(args.bindingId !== undefined ? { bindingId: args.bindingId } : {}),
          question: args.question,
          ...(args.context !== undefined ? { context: args.context } : {}),
          ...(args.options !== undefined ? { options: args.options } : {}),
          urgency: args.urgency,
        },
        ctx,
      );
      return projectRequestHumanDecisionResultForMcp(res);
    },

    poll_wake_events: async (principal, args, ctx, signal) => {
      const effectiveArgs = resolveEffectivePollWakeArgs(args, ctx);
      const wakes =
        effectiveArgs.timeoutMs !== undefined && effectiveArgs.timeoutMs > 0
          ? await services.wake.waitWakeEvents(principal, effectiveArgs, signal, ctx.bridgeContext)
          : await services.wake.pollWakeEvents(principal, effectiveArgs, ctx.bridgeContext);
      return { wakes: wakes.map(projectWakeEventForMcp) };
    },

    get_viewer_context: async (principal) => {
      const res = await services.viewerContext.getContext(principal);
      return projectViewerContextForMcp(res);
    },
  };
}
