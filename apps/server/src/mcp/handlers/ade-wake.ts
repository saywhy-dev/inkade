import {
  assertNever,
  type InkadeToolArgsMap,
  type InkadeToolOutputMap,
  type PollWakeEventsInput,
  ADE_THREAD_STATUSES,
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
      const { binding } = await services.threadBinding.getBinding(
        principal,
        args.bindingId,
        undefined,
        ctx,
      );
      return { binding: projectThreadBindingForMcp(binding, "detailed") };
    },

    manage_thread_binding: async (principal, args, ctx) => {
      switch (args.action) {
        case "bind": {
          const binding = await services.threadBinding.upsertBinding(
            principal,
            {
              target: { entityType: args.targetType, entityId: args.targetId },
              ...(args.anchor !== undefined ? { anchor: args.anchor } : {}),
              adeKind: args.adeKind ?? "any",
              externalWorkspaceId: args.externalWorkspaceId,
              externalThreadId: args.externalThreadId,
              deepLink: args.deepLink,
              title: args.title,
              status: args.status ?? "queued",
              lastSummary: args.lastSummary,
              unreadResult: false,
              parentBindingId: args.parentBindingId,
              progressSteps: args.progressSteps,
              activities: args.activities,
              pendingApproval: args.pendingApproval,
            },
            ctx,
          );
          return { binding: projectThreadBindingForMcp(binding, "detailed") };
        }
        case "claim": {
          const binding = await services.threadBinding.claimBinding(
            principal,
            args.bindingId,
            {
              adeKind: args.adeKind,
              externalThreadId: args.externalThreadId,
              externalWorkspaceId: args.externalWorkspaceId,
              deepLink: args.deepLink,
              status: args.status,
              lastSummary: args.lastSummary,
            },
            ctx,
          );
          return { binding: projectThreadBindingForMcp(binding, "detailed") };
        }
        case "cancel": {
          const binding =
            args.lastSummary !== undefined
              ? await services.threadBinding.ackCancel(
                  principal,
                  args.bindingId,
                  { status: ADE_THREAD_STATUSES.byKey.Canceled, lastSummary: args.lastSummary },
                  ctx,
                )
              : await services.threadBinding.requestCancel(
                  principal,
                  args.bindingId,
                  { force: false },
                  ctx,
                );
          return { binding: projectThreadBindingForMcp(binding, "detailed") };
        }
        case "update": {
          const binding = await services.threadBinding.updateBinding(
            principal,
            args.bindingId,
            {
              ...(args.title !== undefined ? { title: args.title } : {}),
              ...(args.status !== undefined ? { status: args.status } : {}),
              ...(args.deepLink !== undefined ? { deepLink: args.deepLink } : {}),
              ...(args.lastSummary !== undefined ? { lastSummary: args.lastSummary } : {}),
              ...(args.parentBindingId !== undefined
                ? { parentBindingId: args.parentBindingId }
                : {}),
              ...(args.progressSteps !== undefined ? { progressSteps: args.progressSteps } : {}),
              ...(args.activities !== undefined ? { activities: args.activities } : {}),
              ...(args.pendingApproval !== undefined
                ? { pendingApproval: args.pendingApproval }
                : {}),
              ...(args.cancelRequestedAt !== undefined
                ? { cancelRequestedAt: args.cancelRequestedAt }
                : {}),
            },
            ctx,
          );
          return { binding: projectThreadBindingForMcp(binding, "detailed") };
        }
        case "consume_steering": {
          const { binding, mutatedSync } = await services.threadBinding.getBinding(
            principal,
            args.bindingId,
            { consumeSteering: true },
            ctx,
          );
          return withMcpSyncMutationFlag(
            { binding: projectThreadBindingForMcp(binding, "detailed") },
            mutatedSync,
          );
        }
        default:
          return assertNever(args, "manage_thread_binding");
      }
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
