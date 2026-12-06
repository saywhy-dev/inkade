import { InkadeError, manageThreadBindingStrictSchema } from "@inkade/core";
import {
  projectRequestHumanDecisionResultForMcp,
  projectThreadBindingForMcp,
  projectViewerContextForMcp,
  projectWakeEventForMcp,
} from "../projections.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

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
      const bindings = await services.threadBinding.listBindings(principal, {
        documentId: args.documentId,
        nodeId: args.nodeId,
        status: args.status,
      });
      return {
        bindings: bindings.map((b) => projectThreadBindingForMcp(b, args.responseFormat)),
      };
    },

    get_thread_binding: async (principal, args) => {
      const binding = await services.threadBinding.getBinding(principal, args.bindingId, {
        consumeSteering: args.consumeSteering,
      });
      return {
        binding: projectThreadBindingForMcp(binding, "detailed"),
      };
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
        const binding = await services.threadBinding.upsertBinding(principal, {
          documentId: data.documentId,
          nodeId: data.nodeId ?? null,
          selectionAnchor: data.selectionAnchor,
          adeKind: data.adeKind ?? "any",
          externalWorkspaceId: data.externalWorkspaceId,
          externalThreadId: data.externalThreadId,
          deepLink: data.deepLink,
          title: data.title,
          status: data.status ?? "queued",
          lastSummary: data.lastSummary,
          unreadResult: data.unreadResult ?? false,
          parentBindingId: data.parentBindingId,
          progressSteps: data.progressSteps,
          pendingApproval: data.pendingApproval,
          steeringQueue: data.steeringQueue,
        });
        return { binding: projectThreadBindingForMcp(binding, "detailed") };
      }

      if (data.action === "claim") {
        const binding = await services.threadBinding.claimBinding(principal, data.bindingId, {
          adeKind: data.adeKind,
          externalThreadId: data.externalThreadId,
          externalWorkspaceId: data.externalWorkspaceId,
          deepLink: data.deepLink,
          status: data.status,
          lastSummary: data.lastSummary,
        });
        return { binding: projectThreadBindingForMcp(binding, "detailed") };
      }

      const binding = await services.threadBinding.updateBinding(
        principal,
        data.bindingId,
        {
          title: data.title,
          status: data.status,
          deepLink: data.deepLink,
          lastSummary: data.lastSummary,
          unreadResult: data.unreadResult,
          parentBindingId: data.parentBindingId,
          progressSteps: data.progressSteps,
          pendingApproval: data.pendingApproval,
          steeringQueue: data.steeringQueue,
        },
        ctx,
      );
      return { binding: projectThreadBindingForMcp(binding, "detailed") };
    },

    request_human_decision: async (principal, args, ctx) => {
      const res = await services.threadBinding.requestHumanDecision(principal, args, ctx);
      return projectRequestHumanDecisionResultForMcp(res);
    },

    poll_wake_events: async (principal, args, ctx, signal) => {
      const effectiveArgs = {
        ...args,
        adeKind: args.adeKind ?? ctx.bridgeContext?.host,
        externalThreadId: args.externalThreadId ?? ctx.bridgeContext?.sessionId,
        workspacePath: args.workspacePath ?? ctx.bridgeContext?.workspacePath,
      };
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
