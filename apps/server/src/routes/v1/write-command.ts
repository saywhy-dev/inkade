import {
  defineCommand,
  type DomainCommand,
} from "../../application/command-contract.ts";
import type { AuditTargetIds } from "../../application/audit-runner.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { SyncPokeReason } from "../../application/post-commit.ts";
import type { Principal } from "../../types.ts";

/**
 * A REST write body: the already-typed domain service method, unchanged. The service keeps
 * ownership of scope checks, audit capture, entity events and wakes; the command only supplies
 * the pipeline envelope (single transaction, audited decision, coalesced post-commit effects).
 */
export type RestWriteBody<Input, Output> = (
  principal: Principal,
  input: Input,
  execCtx: ExecutionContext,
) => Promise<Output>;

export interface RestWriteCommandSpec<Input, Output> {
  /** Telemetry + default audit label, e.g. `document.create`. */
  readonly kind: string;
  /** Historic REST audit action (`create_document`); defaults to `kind`. */
  readonly auditAction?: string | undefined;
  /**
   * `true` only when the write appends `sync_changelog` rows, so replicas get one coalesced
   * `sync.poke` with reason `rest_write`. Config-only writes leave it off.
   */
  readonly mutatesSync:
    | boolean
    | ((input: Input, prepared: undefined, output: Output) => boolean);
  /** Defaults to `true`; read-like POSTs (search, validate, long polls) opt out. */
  readonly mutating?: boolean | ((input: Input) => boolean) | undefined;
  /** Overrides the transport-derived poke reason (`system_write`, `rollback`, …). */
  readonly pokeReason?: SyncPokeReason | undefined;
  readonly auditTarget?: ((input: Input) => Partial<AuditTargetIds>) | undefined;
  readonly write: RestWriteBody<Input, Output>;
}

/**
 * Reloads the resource a completed idempotency key created, or `null` when it has since vanished
 * (trashed, permissions revoked, hard-deleted). Returning `null` makes the pipeline fail the retry
 * closed with `CONFLICT` instead of replaying a body that no longer matches stored state.
 */
export async function replayOrNull<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch {
    // intentional-fallback: the ledger row outlived its resource; the retry fails closed.
    return null;
  }
}

/**
 * Binds one REST mutation to the command pipeline without duplicating the domain body.
 * Handlers keep their surface contract and still run through the single write funnel.
 */
export function restWriteCommand<Input, Output>(
  spec: RestWriteCommandSpec<Input, Output>,
): DomainCommand<Input, undefined, Output> {
  const auditTarget = spec.auditTarget;
  return defineCommand<Input, undefined, Output>({
    kind: spec.kind,
    ...(spec.auditAction !== undefined ? { auditAction: spec.auditAction } : {}),
    mutating: spec.mutating ?? true,
    mutatesSync: spec.mutatesSync,
    ...(spec.pokeReason !== undefined ? { pokeReason: spec.pokeReason } : {}),
    ...(auditTarget !== undefined
      ? { auditTarget: ({ input }: { readonly input: Input }) => auditTarget(input) }
      : {}),
    commit: ({ principal, input, execCtx }) => spec.write(principal, input, execCtx),
  });
}
