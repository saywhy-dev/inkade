import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import type { AuditTargetIds } from "./audit-runner.ts";
import type { ExecutionContext } from "./execution-context.ts";
import type { PostCommitQueue, SyncPokeReason } from "./post-commit.ts";

/** Everything a command body may touch, injected by the pipeline (never imported as a singleton). */
export interface CommandRuntime {
  readonly kernel: InkadeDbKernel;
  readonly principal: Principal;
  readonly execCtx: ExecutionContext;
  readonly postCommit: PostCommitQueue;
}

/** Phase 1: lock-free preparation. No `kernel.withTx`, no write mutex, slow I/O allowed. */
export interface CommandPrepareContext<Input> extends CommandRuntime {
  readonly input: Input;
}

/** Phase 2: short atomic commit. Runs inside `kernel.withTx` (or a nested `SAVEPOINT`). */
export interface CommandCommitContext<Input, Prepared> extends CommandPrepareContext<Input> {
  readonly prepared: Prepared;
}

/** The already-recorded idempotent response, handed back to a command's `replay` hook. */
export interface CommandIdempotencyRecord {
  readonly resourceId: string | null;
  /** Previously serialized response body, or `undefined` for legacy rows without one. */
  readonly response: unknown;
}

/**
 * Declarative idempotency contract. The claim, the domain writes and the completion record all
 * happen inside the same SQLite write transaction, so a retry can never observe a half-applied
 * command and a crash can never leave a completed ledger row pointing at missing data.
 */
export interface CommandIdempotencySpec<Output> {
  /** Client-supplied key (`Idempotency-Key` header, sync mutation id, …). */
  readonly key: string;
  /** Operation namespace, e.g. `document.create`. Part of the ledger primary key. */
  readonly scope: string;
  /** Canonical hash of the request payload; a mismatch on replay is a conflict. */
  readonly requestHash?: string | undefined;
  readonly ttlMs?: number | undefined;
  readonly pendingLeaseMs?: number | undefined;
  readonly resourceId: (output: Output) => string;
  readonly serializeResponse?: ((output: Output) => unknown) | undefined;
  /**
   * Rebuilds the original output from the ledger row. Returning `null` fails the retry closed
   * (the resource vanished) instead of silently re-executing the mutation.
   */
  readonly replay: (
    record: CommandIdempotencyRecord,
  ) => Promise<Output | null> | Output | null;
}

export interface CommandIdempotencyContext<Input, Prepared> {
  readonly principal: Principal;
  readonly input: Input;
  readonly prepared: Prepared;
  readonly execCtx: ExecutionContext;
  /** Needed by `replay` to reload the resource the first attempt created. */
  readonly kernel: InkadeDbKernel;
}

export interface CommandAuditTargetContext<Input, Prepared, Output> {
  readonly input: Input;
  readonly prepared?: Prepared | undefined;
  readonly output?: Output | undefined;
}

/**
 * A locally declared command. There is deliberately no central command enum: adding a domain
 * command means adding a `defineCommand(...)` object beside its domain module.
 */
export interface DomainCommand<Input, Prepared = undefined, Output = unknown> {
  /** Stable label used for audit actions and slow-transaction telemetry (`document.create`). */
  readonly kind: string;
  /** Defaults to `true`; a predicate lets one command cover read-like and write-like inputs. */
  readonly mutating?: boolean | ((input: Input) => boolean) | undefined;
  /**
   * Whether the command appends sync changelog rows and therefore needs a `sync.poke`.
   * Defaults to `false`. A predicate is evaluated after a successful commit.
   */
  readonly mutatesSync?:
    | boolean
    | ((input: Input, prepared: Prepared, output: Output) => boolean)
    | undefined;
  /** Overrides the transport-derived poke reason. */
  readonly pokeReason?: SyncPokeReason | ((execCtx: ExecutionContext) => SyncPokeReason) | undefined;
  /**
   * Defaults to `true`: the pipeline wraps `commit` in `kernel.withTx` (`BEGIN IMMEDIATE`).
   * `false` keeps `runAuditedUseCase` + `withCommandLabel` + `postCommit` intact while the command
   * body owns its own short transactions, so slow work (embedding HTTP calls, password hashing)
   * never holds the SQLite write lock.
   */
  readonly openTx?: boolean | undefined;
  /** Phase 1 body. Runs strictly outside `kernel.withTx`. */
  readonly prepare?: ((ctx: CommandPrepareContext<Input>) => Promise<Prepared> | Prepared) | undefined;
  readonly idempotency?:
    | ((
        ctx: CommandIdempotencyContext<Input, Prepared>,
      ) => CommandIdempotencySpec<Output> | null | undefined)
    | undefined;
  /** Phase 2 body. Runs inside `kernel.withTx`; must stay fast and lock-local. */
  readonly commit: (ctx: CommandCommitContext<Input, Prepared>) => Promise<Output> | Output;
  readonly auditTarget?:
    | ((
        ctx: CommandAuditTargetContext<Input, Prepared, Output>,
      ) => Partial<AuditTargetIds & { readonly resource?: string; readonly summary?: string }>)
    | undefined;
  /** Audit action name; defaults to `kind`. */
  readonly auditAction?: string | undefined;
}

/** Identity helper: keeps inference, adds no registry and no runtime cost. */
export function defineCommand<Input, Prepared = undefined, Output = unknown>(
  command: DomainCommand<Input, Prepared, Output>,
): DomainCommand<Input, Prepared, Output> {
  return command;
}

/** Default poke reason per ingress, so every transport produces an accurate sync signal. */
const DEFAULT_POKE_REASON_BY_TRANSPORT: Readonly<Record<string, SyncPokeReason>> = {
  rest: "rest_write",
  mcp: "mcp_write",
  sync: "sync_push",
  import: "import.committed",
  scheduler: "system_write",
  webhook: "system_write",
  system: "system_write",
};

function resolveDefaultPokeReason(execCtx: ExecutionContext): SyncPokeReason {
  const transport = execCtx.commandTransport ?? execCtx.transport;
  return DEFAULT_POKE_REASON_BY_TRANSPORT[transport] ?? "system_write";
}

export function resolvePokeReason(
  command: Pick<DomainCommand<unknown, unknown, unknown>, "pokeReason">,
  execCtx: ExecutionContext,
  override?: SyncPokeReason,
): SyncPokeReason {
  if (override !== undefined) return override;
  const declared = command.pokeReason;
  if (declared === undefined) return resolveDefaultPokeReason(execCtx);
  return typeof declared === "function" ? declared(execCtx) : declared;
}
