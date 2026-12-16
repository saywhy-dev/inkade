import type { InkadeMcpToolName } from "@inkade/core";
import { resolveDynamicMutatingOp, type AuditTargetIds } from "../../application/audit-runner.ts";
import type { DomainCommand } from "../../application/command-contract.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";

/**
 * Read-only subactions of multi-action tools: the invocation writes nothing, so it never enters
 * `CommandPipeline` and never enqueues a `sync.poke`.
 */
const MCP_READ_ONLY_ACTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  manage_task: new Set(["get"]),
  manage_project: new Set(["get"]),
  manage_comment: new Set(["list"]),
  manage_entity_link: new Set(["list"]),
  manage_object_type: new Set(["list", "get"]),
  manage_object: new Set(["list", "get"]),
};

/**
 * Mutating tools that commit without a workspace-wide `sync.poke`. Wake delivery and steering
 * consumption only advance per-binding control-plane bookkeeping, and poking on every wake poll
 * would flood every replica for state that the owning session hydrates on its next pull. The
 * pre-pipeline contract already skipped these two tools; the cutover preserves it exactly.
 */
const NON_SYNC_WRITING_TOOLS: ReadonlySet<InkadeMcpToolName> = new Set([
  "poll_wake_events",
  "get_thread_binding",
]);

/**
 * Tools whose handler blocks on the outside world: `clip_url` runs the SSRF-checked fetch plus
 * image mirroring, `poll_wake_events` long-polls for wakes. Both run in the lock-free `prepare`
 * phase so no SQLite write transaction is ever held across network I/O.
 */
const LOCK_FREE_HANDLER_TOOLS: ReadonlySet<InkadeMcpToolName> = new Set([
  "clip_url",
  "poll_wake_events",
]);

export interface McpToolWritePlan {
  /** True when this invocation writes and must run through `CommandPipeline`. */
  readonly throughPipeline: boolean;
  /** Mutating flag reported to audit and SSE telemetry (dynamic for steering + wake polls). */
  readonly mutating: boolean;
  /** True when the write appends sync changelog rows and therefore needs `sync.poke`. */
  readonly mutatesSync: boolean;
  /** True when the handler awaits network I/O or a long poll and must stay lock-free. */
  readonly lockFreeHandler: boolean;
}

function isReadOnlySubaction(
  toolName: InkadeMcpToolName,
  rawArgs: Record<string, unknown>,
): boolean {
  const readActions = MCP_READ_ONLY_ACTIONS[toolName];
  if (readActions === undefined) return false;
  const action = rawArgs.action;
  return typeof action === "string" && readActions.has(action);
}

/**
 * Classifies one MCP invocation for the write path. `mutating` stays exactly what audit and SSE
 * telemetry have always reported; `throughPipeline` additionally excludes multi-action tools
 * whose requested subaction is a pure read.
 */
export function resolveMcpToolWritePlan(
  toolName: InkadeMcpToolName,
  rawArgs: Record<string, unknown>,
  baseMutating: boolean,
): McpToolWritePlan {
  const mutating = resolveDynamicMutatingOp(toolName, rawArgs, baseMutating);
  const throughPipeline = mutating && !isReadOnlySubaction(toolName, rawArgs);
  return {
    throughPipeline,
    mutating,
    mutatesSync: throughPipeline && !NON_SYNC_WRITING_TOOLS.has(toolName),
    lockFreeHandler: LOCK_FREE_HANDLER_TOOLS.has(toolName),
  };
}

/** What the lock-free `prepare` phase hands to `commit` so the write lock stays uncontended. */
type PreparedMcpToolRun<Output> =
  | { readonly phase: "prepared"; readonly result: Output }
  | { readonly phase: "pending" };

/** One audited handler invocation: the parsed tool arguments plus the effective context. */
export type McpToolHandlerRun<Input> = (
  input: Input,
  ctx: ExecutionContext,
) => Promise<Record<string, unknown>>;

/** Applies the MCP audit contract (`runAuditedUseCase`) around one handler execution. */
export type McpAuditRunner = <T>(
  execute: (ctx: ExecutionContext) => Promise<T>,
) => Promise<T>;

export interface McpToolCommandSpec<Input> {
  readonly toolName: InkadeMcpToolName;
  readonly plan: McpToolWritePlan;
  readonly auditTarget: AuditTargetIds;
  readonly invoke: McpToolHandlerRun<Input>;
  readonly runAudited: McpAuditRunner;
}

/**
 * Wraps one MCP tool invocation in a `DomainCommand` so `CommandPipeline` owns the write
 * transaction, the audit outcome and the post-commit `sync.poke` (`reason: "mcp_write"`).
 *
 * Lock-free tools run the handler in `prepare` and replay its result from `commit`: the pipeline
 * still owns the poke, but the network fetch / long poll never holds the SQLite write lock.
 */
export function createMcpToolCommand<Input>(
  spec: McpToolCommandSpec<Input>,
): DomainCommand<Input, PreparedMcpToolRun<Record<string, unknown>>, Record<string, unknown>> {
  const { plan } = spec;
  return {
    kind: `mcp.${spec.toolName}`,
    mutating: plan.mutating,
    mutatesSync: plan.mutatesSync,
    // Target ids only: returning `resource`/`summary` here would fork the audit sink object and
    // hide the handler's own audit stamping from the recorded outcome.
    auditTarget: () => ({
      spaceId: spec.auditTarget.spaceId,
      documentId: spec.auditTarget.documentId,
      artifactId: spec.auditTarget.artifactId,
    }),
    prepare: plan.lockFreeHandler
      ? async (ctx) => ({
          phase: "prepared" as const,
          result: await spec.runAudited((effectiveCtx) =>
            spec.invoke(ctx.input, {
              ...effectiveCtx,
              // The MCP server's `runAudited` closes over an execution context that predates the
              // pipeline boundary: forward the queue + precise ingress so the handler's own
              // side effects land after commit instead of inside `BEGIN IMMEDIATE`.
              postCommit: ctx.execCtx.postCommit,
              commandTransport: ctx.execCtx.commandTransport ?? effectiveCtx.commandTransport,
            }),
          ),
        })
      : () => ({ phase: "pending" as const }),
    commit: (ctx) =>
      ctx.prepared.phase === "prepared"
        ? ctx.prepared.result
        : spec.invoke(ctx.input, ctx.execCtx),
  };
}
