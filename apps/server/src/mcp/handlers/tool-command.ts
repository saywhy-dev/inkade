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

const mcpSyncMutatedByResult = new WeakMap<object, boolean>();

/**
 * Records whether a dynamic-write MCP handler actually appended `sync_changelog` rows without
 * adding internal metadata to the wire response body.
 */
export function withMcpSyncMutationFlag<T extends Record<string, unknown>>(
  result: T,
  mutatedSync: boolean,
): T {
  mcpSyncMutatedByResult.set(result, mutatedSync);
  return result;
}

/**
 * Mutating tools that commit without a workspace-wide `sync.poke`. Wake delivery only advances
 * per-binding control-plane bookkeeping, and poking on every wake poll would flood every replica
 * for state that the owning session hydrates on its next pull. `manage_thread_binding` with
 * `action: "consume_steering"` writes `thread_binding` `sync_changelog` rows only when undelivered
 * steering exists, so the handler reports the actual outcome via `withMcpSyncMutationFlag`.
 */
const NON_SYNC_WRITING_TOOLS: ReadonlySet<InkadeMcpToolName> = new Set([
  "poll_wake_events",
]);

/**
 * Tools whose handler blocks on the outside world or off-thread large-doc parsing: `clip_url`
 * runs the SSRF-checked fetch plus image mirroring, `poll_wake_events` long-polls for wakes, and
 * `upsert_document`/`patch_document_section` parse large Markdown via `LargeDocWorkerService`. All
 * run in the lock-free `prepare` phase so no SQLite write transaction is ever held across network
 * I/O or worker parsing.
 */
const LOCK_FREE_HANDLER_TOOLS: ReadonlySet<InkadeMcpToolName> = new Set([
  "clip_url",
  "patch_document_section",
  "poll_wake_events",
  "upsert_document",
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
type PreparedMcpToolRun<Prepared> =
  | { readonly phase: "prepared"; readonly prepared: Prepared }
  | { readonly phase: "pending" };

/** One handler invocation: the parsed tool arguments plus the effective context. */
export type McpToolHandlerRun<Input> = (
  input: Input,
  ctx: ExecutionContext,
) => Promise<Record<string, unknown>>;

/**
 * Lock-free `prepare` + transactional `commit` pair for MCP handlers whose `prepare` performs
 * network I/O or read-only long polling outside `kernel.withTx` (with zero DB writes or auditing
 * inside `prepare`).
 */
export interface McpToolCommandSplit<Input, Prepared> {
  readonly prepare: (input: Input, ctx: ExecutionContext) => Promise<Prepared> | Prepared;
  readonly commit: (
    input: Input,
    prepared: Prepared,
    ctx: ExecutionContext,
  ) => Promise<Record<string, unknown>>;
}

export interface McpToolCommandSpec<Input, Prepared = undefined> {
  readonly toolName: InkadeMcpToolName;
  readonly plan: McpToolWritePlan;
  readonly auditTarget: AuditTargetIds;
  readonly invoke: McpToolHandlerRun<Input>;
  readonly split?: McpToolCommandSplit<Input, Prepared> | undefined;
  /** Set `false` when the split commit owns its own short transactions (e.g. `clip_url` staging). */
  readonly openTx?: boolean | undefined;
}

/**
 * Wraps one MCP tool invocation in a `DomainCommand` so `CommandPipeline` owns the write
 * transaction, the in-transaction principal audit outcome and the post-commit `sync.poke`
 * (`reason: "mcp_write"`).
 *
 * Lock-free tools supply `split`: `prepare` runs strictly outside `kernel.withTx` with zero DB
 * writes and no `runAuditedUseCase` wrapper; `commit` executes inside `kernel.withTx` atomically
 * with the principal audit row.
 */
export function createMcpToolCommand<Input, Prepared = undefined>(
  spec: McpToolCommandSpec<Input, Prepared>,
): DomainCommand<Input, PreparedMcpToolRun<Prepared>, Record<string, unknown>> {
  const { plan, split } = spec;
  return {
    kind: `mcp.${spec.toolName}`,
    mutating: plan.mutating,
    ...(spec.openTx === false ? { openTx: false } : {}),
    mutatesSync: (_input, _prepared, output) =>
      plan.mutatesSync && (mcpSyncMutatedByResult.get(output) ?? true),
    // Target ids only: returning `resource`/`summary` here would fork the audit sink object and
    // hide the handler's own audit stamping from the recorded outcome.
    auditTarget: () => ({
      spaceId: spec.auditTarget.spaceId,
      documentId: spec.auditTarget.documentId,
      artifactId: spec.auditTarget.artifactId,
    }),
    prepare: split
      ? async (ctx) => ({
          phase: "prepared" as const,
          prepared: await split.prepare(ctx.input, ctx.execCtx),
        })
      : () => ({ phase: "pending" as const }),
    commit: (ctx) =>
      ctx.prepared.phase === "prepared" && split
        ? split.commit(ctx.input, ctx.prepared.prepared, ctx.execCtx)
        : spec.invoke(ctx.input, ctx.execCtx),
  };
}
