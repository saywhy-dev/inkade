import { InkadeError, type DocumentId, type WorkspaceId } from "@inkade/core";
import { IDEMPOTENCY_KEY_STATUSES, type InkadeDbKernel } from "@inkade/db";
import type { ServerLogger } from "../logger.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { AuditService } from "../services/audit-service.ts";
import type { Principal } from "../types.ts";
import {
  buildAllowedPrincipalAuditEvent,
  buildFailurePrincipalAuditEvent,
  isAccessDeniedError,
  recordAuditOutcomeSafe,
  resolveDefaultAuditResource,
  runAuditedUseCase,
  type AuditTargetIds,
  type DeferredFailureAudit,
} from "./audit-runner.ts";
import {
  resolvePokeReason,
  type CommandCommitContext,
  type CommandIdempotencyRecord,
  type CommandIdempotencySpec,
  type CommandPrepareContext,
  type DomainCommand,
} from "./command-contract.ts";
import {
  toCommandTransport,
  type AuditSink,
  type ExecutionContext,
} from "./execution-context.ts";
import {
  createPostCommitQueue,
  type PostCommitFlushDeps,
  type PostCommitQueue,
  type SyncPokeReason,
} from "./post-commit.ts";

/** Bounded short-transaction window for bulk imports (write-lock fairness per `sync-infra`). */
export const DEFAULT_BULK_CHUNK_SIZE = 50;
/** Opportunistic ledger GC cadence: keeps `idempotency_keys` bounded without a scheduler. */
const IDEMPOTENCY_PURGE_INTERVAL_MS = 60_000;
const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_IDEMPOTENCY_PENDING_LEASE_MS = 45 * 1_000;

/** Commands without a `prepare` phase carry nothing into `commit`. */
const NO_PREPARED: undefined = undefined;

/** One row of the `idempotency_keys` ledger, as the sync/audit store returns it. */
type IdempotencyLedgerRecord = NonNullable<
  Awaited<ReturnType<InkadeDbKernel["syncAudit"]["find"]>>
>;

export interface CommandPipelineDeps {
  readonly kernel: InkadeDbKernel;
  readonly sseHub: Pick<SseHub, "publish">;
  readonly logger?: ServerLogger | undefined;
  /** When absent the pipeline still commits, it just records no principal audit outcome. */
  readonly auditService?: AuditService | undefined;
  readonly onDocumentChanged?:
    | ((workspaceId: WorkspaceId, documentId: DocumentId) => void)
    | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CommandRunOptions {
  /** Overrides `command.auditAction` / `command.kind` for the recorded audit action. */
  readonly action?: string | undefined;
}

export interface CommandBulkOptions extends CommandRunOptions {
  /** Items committed per short transaction. Defaults to 50. */
  readonly chunkSize?: number | undefined;
  /** Event-loop hand-off between chunks; injectable so tests can count real yields. */
  readonly yieldBetweenChunks?: (() => Promise<void>) | undefined;
  /** Forced poke reason for the whole bulk (defaults to the transport-derived reason). */
  readonly pokeReason?: SyncPokeReason | undefined;
}

/**
 * A command bound to its input, executable inside an already-open group transaction.
 * Produced by `pipeline.groupEntry(...)` so heterogeneous command types never need a cast.
 */
export interface CommandGroupMember<Output = unknown> {
  readonly kind: string;
  run(
    principal: Principal,
    execCtx: ExecutionContext,
    options?: CommandRunOptions,
  ): Promise<Output>;
}

export interface CommandPipeline {
  /** Prepare outside the write lock, commit in one short transaction, then flush side effects. */
  run<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    execCtx: ExecutionContext,
    options?: CommandRunOptions,
  ): Promise<Output>;
  /** All-or-nothing group: one outer transaction, one shared queue, zero effects on failure. */
  runGroup<Output>(
    members: readonly CommandGroupMember<Output>[],
    principal: Principal,
    execCtx: ExecutionContext,
    options?: CommandRunOptions,
  ): Promise<readonly Output[]>;
  /** Chunked bulk: prepare per chunk, commit per chunk, yield between chunks, flush once. */
  runBulkChunked<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    inputs: readonly Input[],
    execCtx: ExecutionContext,
    options?: CommandBulkOptions,
  ): Promise<readonly Output[]>;
  groupEntry<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    input: Input,
  ): CommandGroupMember<Output>;
}

/** Full pipeline runtime surface including graceful-shutdown drain. */
export interface DrainableCommandPipeline extends CommandPipeline {
  /** Awaits every post-commit queue flush started by this pipeline (graceful shutdown). */
  drainPendingFlushes(): Promise<void>;
}

interface PipelineBoundary {
  readonly parent: PostCommitQueue | undefined;
  readonly queue: PostCommitQueue;
  readonly execCtx: ExecutionContext;
}

/**
 * A group member produced by `groupEntry`, which knows its command and can therefore split the
 * lock-free `prepare` phase from the transactional `commit` phase.
 */
interface PreparedGroupMember<Output> extends CommandGroupMember<Output> {
  prepare(
    principal: Principal,
    execCtx: ExecutionContext,
    options: CommandRunOptions,
  ): Promise<unknown>;
  commit(
    principal: Principal,
    execCtx: ExecutionContext,
    prepared: unknown,
    options: CommandRunOptions,
  ): Promise<Output>;
}

function isPreparedGroupMember<Output>(
  member: CommandGroupMember<Output>,
): member is PreparedGroupMember<Output> {
  const candidate = member as Partial<PreparedGroupMember<Output>>;
  return typeof candidate.prepare === "function" && typeof candidate.commit === "function";
}

interface ResolvedAudit {
  readonly action: string;
  readonly targetIds: AuditTargetIds;
  readonly execCtx: ExecutionContext;
}

interface CommitOutcome<Output> {
  readonly output: Output;
  /** True when the output came from the idempotency ledger: no writes, no side effects. */
  readonly replayed: boolean;
}

interface CommitMode {
  readonly openTx: boolean;
  /** Forces the post-commit poke reason for the whole bulk operation. */
  readonly pokeReason?: SyncPokeReason | undefined;
}

function defaultYieldBetweenChunks(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function resolveMutating<Input, Prepared, Output>(
  command: DomainCommand<Input, Prepared, Output>,
  input: Input,
): boolean {
  const declared = command.mutating;
  if (declared === undefined) return true;
  return typeof declared === "function" ? declared(input) : declared;
}

function resolveMutatesSync<Input, Prepared, Output>(
  command: DomainCommand<Input, Prepared, Output>,
  input: Input,
  prepared: Prepared,
  output: Output,
): boolean {
  const declared = command.mutatesSync;
  if (declared === undefined) return false;
  return typeof declared === "function" ? declared(input, prepared, output) : declared;
}

function requireQueue(execCtx: ExecutionContext): PostCommitQueue {
  const queue = execCtx.postCommit;
  if (queue === undefined) {
    throw new Error("CommandPipeline invariant: execution context has no post-commit queue");
  }
  return queue;
}

function parseStoredResponse(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // intentional-fallback: a truncated/tampered ledger body is treated as a cache miss so the
    // retry fails closed instead of replaying a half-written response.
    return undefined;
  }
}

class CommandPipelineImpl implements CommandPipeline {
  private lastIdempotencyPurgeAt = 0;
  private readonly pendingFlushes = new Set<Promise<void>>();
  private readonly deferredAuditCollectors = new WeakMap<AuditSink, DeferredFailureAudit[]>();
  private readonly inTxAuditFailures = new WeakSet<AuditSink>();

  constructor(private readonly deps: CommandPipelineDeps) {}

  private trackPendingFlush(flush: Promise<void>): Promise<void> {
    const tracked = flush.then(
      () => undefined,
      () => undefined,
    );
    this.pendingFlushes.add(tracked);
    void tracked.finally(() => {
      this.pendingFlushes.delete(tracked);
    });
    return tracked;
  }

  async drainPendingFlushes(): Promise<void> {
    for (;;) {
      const pending = [...this.pendingFlushes];
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  private get kernel(): InkadeDbKernel {
    return this.deps.kernel;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private resolveBoundary(execCtx: ExecutionContext): PipelineBoundary {
    const queue = createPostCommitQueue(this.kernel.tx);
    return {
      parent: execCtx.postCommit,
      queue,
      execCtx: {
        ...execCtx,
        postCommit: queue,
        commandTransport: execCtx.commandTransport ?? toCommandTransport(execCtx.transport),
      },
    };
  }

  private async settleBoundary({ queue, parent }: PipelineBoundary): Promise<void> {
    if (parent) {
      this.kernel.tx.onAfterCommit(() => parent.mergeFrom(queue));
    } else if (this.kernel.tx.isInTransaction()) {
      this.kernel.tx.onAfterCommit(() => {
        void this.trackPendingFlush(
          queue.flush(this.flushDeps()).catch((error: unknown) => {
            this.deps.logger?.warn({ err: error }, "Failed to flush deferred post-commit effects");
          }),
        );
      });
    } else {
      const flush = this.trackPendingFlush(queue.flush(this.flushDeps()));
      await flush;
    }
  }

  private flushDeps(): PostCommitFlushDeps {
    return {
      syncAudit: this.kernel.syncAudit,
      publish: (event) => {
        this.deps.sseHub.publish(event);
      },
      ...(this.deps.onDocumentChanged !== undefined
        ? { onDocumentChanged: this.deps.onDocumentChanged }
        : {}),
      ...(this.deps.logger !== undefined ? { logger: this.deps.logger } : {}),
    };
  }

  private async prepareEntry<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    execCtx: ExecutionContext,
  ): Promise<Prepared> {
    const prepareCtx: CommandPrepareContext<Input> = {
      kernel: this.kernel,
      principal,
      input,
      execCtx,
      postCommit: requireQueue(execCtx),
    };
    if (command.prepare === undefined) {
      // Convention: a command without `prepare` declares `Prepared = undefined`.
      return NO_PREPARED as Prepared;
    }
    return await command.prepare(prepareCtx);
  }

  /**
   * Phase 1 plus the audit contract `runAuditedUseCase` applies to phase 2: a `prepare` that throws
   * `FORBIDDEN` (or any failure of a mutating command) still records its own outcome, because
   * hoisting `assertScope` / pre-write guards into `prepare` must not lose the `denied` row.
   */
  private async prepareEntryAudited<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    entryCtx: ExecutionContext,
    options: CommandRunOptions,
  ): Promise<Prepared> {
    try {
      return await this.prepareEntry(command, principal, input, entryCtx);
    } catch (error) {
      await this.recordPrepareFailureAudit(command, principal, input, entryCtx, error, options);
      throw error;
    }
  }

  /** Mirrors `runAuditedUseCase`'s `catch` branch for a failure that happened before `commit`. */
  private async recordPrepareFailureAudit<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    entryCtx: ExecutionContext,
    error: unknown,
    options: CommandRunOptions,
  ): Promise<void> {
    const auditService = this.deps.auditService;
    const sink = entryCtx.auditSink;
    if (auditService === undefined || sink === undefined) return;
    if (entryCtx.suppressAudit === true || sink.recorded === true) return;
    const denied = isAccessDeniedError(error);
    if (!denied && !resolveMutating(command, input)) return;
    sink.recorded = true;
    const action = options.action ?? command.auditAction ?? command.kind;
    // `prepared` does not exist yet: every declared `auditTarget` derives its ids from `input`.
    const target = command.auditTarget?.({ input, prepared: undefined });
    const targetIds: AuditTargetIds = {
      spaceId: target?.spaceId ?? null,
      documentId: target?.documentId ?? null,
      artifactId: target?.artifactId ?? null,
    };
    await recordAuditOutcomeSafe(
      auditService,
      principal,
      buildFailurePrincipalAuditEvent({
        transport: entryCtx.transport,
        action,
        defaultResource: resolveDefaultAuditResource(action, targetIds),
        targetIds,
        sink,
        batchMeta: auditService.ensureActiveBatchContext(principal, entryCtx),
        denied,
        error,
      }),
      entryCtx,
      this.deps.logger,
    );
  }

  /**
   * A bulk/group entry owns a private audit sink so one item's denial never silences its siblings,
   * but the REST/MCP middleware only inspects the caller's sink. Copy the "already audited" fact
   * upward so a committed or denied entry never gets a second, generic fallback row.
   */
  private propagateRecorded(entryCtx: ExecutionContext, outerCtx: ExecutionContext): void {
    if (entryCtx.auditSink?.recorded !== true) return;
    const outerSink = outerCtx.auditSink;
    if (outerSink !== undefined && outerSink !== entryCtx.auditSink) outerSink.recorded = true;
  }

  private async flushDeferredFailureAudits(
    principal: Principal,
    deferred: readonly DeferredFailureAudit[],
    outerCtx: ExecutionContext,
  ): Promise<void> {
    const auditService = this.deps.auditService;
    if (auditService === undefined || deferred.length === 0) return;
    for (const item of deferred) {
      const persisted = await recordAuditOutcomeSafe(
        auditService,
        principal,
        item.event,
        item.ctx,
        this.deps.logger,
      );
      if (persisted) {
        item.sink.recorded = true;
        this.propagateRecorded(item.ctx, outerCtx);
      }
    }
  }

  private resolveAudit<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    commitCtx: CommandCommitContext<Input, Prepared>,
    options: CommandRunOptions,
  ): ResolvedAudit {
    const target = command.auditTarget?.({ input: commitCtx.input, prepared: commitCtx.prepared });
    const targetIds: AuditTargetIds = {
      spaceId: target?.spaceId ?? null,
      documentId: target?.documentId ?? null,
      artifactId: target?.artifactId ?? null,
    };
    const resource = target?.resource;
    const summary = target?.summary;
    // Same object, mutated in place: a shallow copy would hide `sink.recorded` from the caller
    // (MCP `LOCK_FREE_HANDLER_TOOLS`, REST audit middleware) and cause a duplicate audit row.
    const existingSink = commitCtx.execCtx.auditSink;
    const sink = existingSink ?? {};
    if (resource !== undefined) sink.resource = resource;
    if (summary !== undefined) sink.summary = summary;
    const execCtx: ExecutionContext =
      existingSink === undefined ? { ...commitCtx.execCtx, auditSink: sink } : commitCtx.execCtx;
    return {
      action: options.action ?? command.auditAction ?? command.kind,
      targetIds,
      execCtx,
    };
  }

  private async commitBody<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    commitCtx: CommandCommitContext<Input, Prepared>,
  ): Promise<CommitOutcome<Output>> {
    const spec = command.idempotency?.({
      principal: commitCtx.principal,
      input: commitCtx.input,
      prepared: commitCtx.prepared,
      execCtx: commitCtx.execCtx,
      kernel: this.kernel,
    });
    if (spec === undefined || spec === null) {
      return { output: await command.commit(commitCtx), replayed: false };
    }
    return await this.runWithIdempotency(spec, command, commitCtx);
  }

  private async handleGroupTxFailure(
    principal: Principal,
    entries: readonly { readonly itemCtx: ExecutionContext }[],
    deferred: readonly DeferredFailureAudit[],
    outerCtx: ExecutionContext,
  ): Promise<void> {
    await this.flushDeferredFailureAudits(principal, deferred, outerCtx);
    for (const entry of entries) {
      const sink = entry.itemCtx.auditSink;
      if (sink !== undefined && this.inTxAuditFailures.has(sink)) {
        this.inTxAuditFailures.delete(sink);
        this.propagateRecorded(entry.itemCtx, outerCtx);
      }
    }
  }

  private async persistCommitAudit(
    principal: Principal,
    action: string,
    targetIds: AuditTargetIds,
    mutating: boolean,
    effectiveCtx: ExecutionContext,
    replayed: boolean,
    inTx: boolean,
  ): Promise<void> {
    const auditService = this.deps.auditService;
    const sink = effectiveCtx.auditSink;
    if (!auditService || !sink || effectiveCtx.suppressAudit === true || !mutating || sink.recorded) return;
    if (replayed) {
      // Idempotent replays never insert duplicate rows or trigger middleware fallbacks.
      sink.recorded = true;
      return;
    }
    const allowedEvent = buildAllowedPrincipalAuditEvent({
      transport: effectiveCtx.transport,
      action,
      defaultResource: resolveDefaultAuditResource(action, targetIds),
      targetIds,
      sink,
      batchMeta: auditService.ensureActiveBatchContext(principal, effectiveCtx),
    });
    sink.recorded = true;
    if (inTx) {
      try {
        await auditService.recordPrincipalEvent(principal, allowedEvent, effectiveCtx);
      } catch (err) {
        this.inTxAuditFailures.add(sink);
        throw err;
      }
      return;
    }
    await recordAuditOutcomeSafe(auditService, principal, allowedEvent, effectiveCtx, this.deps.logger);
  }

  private async commitEntry<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    execCtx: ExecutionContext,
    prepared: Prepared,
    mode: CommitMode,
    options: CommandRunOptions,
  ): Promise<Output> {
    const commitCtx: CommandCommitContext<Input, Prepared> = {
      kernel: this.kernel,
      principal,
      input,
      execCtx,
      postCommit: requireQueue(execCtx),
      prepared,
    };
    const audit = this.resolveAudit(command, commitCtx, options);
    const mutating = resolveMutating(command, input);

    const execute = async (effectiveCtx: ExecutionContext): Promise<CommitOutcome<Output>> => {
      const effectiveCommitCtx: CommandCommitContext<Input, Prepared> = {
        ...commitCtx,
        execCtx: effectiveCtx,
      };
      const openTx = mode.openTx && command.openTx !== false;
      const runInPhase = async (inTx: boolean): Promise<CommitOutcome<Output>> => {
        const result = await this.commitBody(command, effectiveCommitCtx);
        await this.persistCommitAudit(
          principal,
          audit.action,
          audit.targetIds,
          mutating,
          effectiveCtx,
          result.replayed,
          inTx,
        );
        return result;
      };
      if (command.idempotency !== undefined) await this.purgeExpiredIdempotencyKeys();
      return openTx
        ? await this.kernel.withTx(() => runInPhase(true))
        : await runInPhase(this.kernel.tx.isInTransaction());
    };

    const auditService = this.deps.auditService;
    const collector =
      !mode.openTx && this.kernel.tx.isInTransaction() && audit.execCtx.auditSink !== undefined
        ? this.deferredAuditCollectors.get(audit.execCtx.auditSink)
        : undefined;
    const outcome = await this.kernel.withCommandLabel(command.kind, () =>
      auditService === undefined
        ? execute(audit.execCtx)
        : runAuditedUseCase(
            {
              auditService,
              principal,
              action: audit.action,
              transport: audit.execCtx.transport,
              mutating,
              targetIds: audit.targetIds,
              execCtx: audit.execCtx,
              logger: this.deps.logger,
              ...(collector !== undefined
                ? {
                    deferFailureAudit: (entry: DeferredFailureAudit) => {
                      collector.push(entry);
                    },
                  }
                : {}),
            },
            execute,
          ),
    );

    // A replayed idempotent response must not re-emit pokes for writes that never happened.
    if (!outcome.replayed) {
      this.enqueueSyncSignal(
        command,
        principal,
        input,
        prepared,
        outcome.output,
        execCtx,
        mode.pokeReason,
      );
    }
    return outcome.output;
  }

  /**
   * Post-commit sync signal. `suppressSse` mutes it together with entity events: `sync.poke` is an
   * SSE frame, and a hidden/rollback write must not leak a cross-space activity side channel.
   */
  private enqueueSyncSignal<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    prepared: Prepared,
    output: Output,
    execCtx: ExecutionContext,
    pokeReasonOverride?: SyncPokeReason,
  ): void {
    const postCommit = execCtx.postCommit;
    if (postCommit === undefined || execCtx.suppressSse === true) return;
    if (!resolveMutatesSync(command, input, prepared, output)) return;
    postCommit.enqueueSyncPoke({
      workspaceId: principal.workspaceId,
      reason: resolvePokeReason(command, execCtx, pokeReasonOverride),
      actorType: principal.actorType,
    });
  }

  private async runWithIdempotency<Input, Prepared, Output>(
    spec: CommandIdempotencySpec<Output>,
    command: DomainCommand<Input, Prepared, Output>,
    commitCtx: CommandCommitContext<Input, Prepared>,
  ): Promise<CommitOutcome<Output>> {
    const syncAudit = this.kernel.syncAudit;
    const ledgerScope = {
      workspaceId: commitCtx.principal.workspaceId,
      principalId: commitCtx.principal.actorId,
      scope: spec.scope,
      key: spec.key,
    };
    const requestHash = spec.requestHash ?? "";

    const existing = await syncAudit.find(ledgerScope);
    const replayed = await this.replayCompleted(spec, existing, spec.requestHash);
    if (replayed !== null) return { output: replayed, replayed: true };

    const now = this.now();
    const ttlMs = spec.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    const leaseMs = spec.pendingLeaseMs ?? DEFAULT_IDEMPOTENCY_PENDING_LEASE_MS;
    const claimToken = crypto.randomUUID();
    const claim = await syncAudit.claim({
      ...ledgerScope,
      requestHash,
      id: `idem_${crypto.randomUUID()}`,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
      pendingExpiresAt: new Date(now.getTime() + leaseMs).toISOString(),
      claimToken,
      staleBeforeIso: new Date(now.getTime() - leaseMs).toISOString(),
    });
    if (!claim.claimed) {
      const raced = await this.replayCompleted(spec, claim.record, spec.requestHash);
      if (raced !== null) return { output: raced, replayed: true };
      throw new InkadeError("CONFLICT", "Idempotency request is already in progress", { reason: "idempotency_in_progress" });
    }

    let output: Output;
    try {
      output = await command.commit(commitCtx);
    } catch (error) {
      await this.releaseClaim(ledgerScope, claimToken);
      throw error;
    }

    await syncAudit.complete({
      ...ledgerScope,
      requestHash,
      claimToken,
      resourceId: spec.resourceId(output),
      responseJson: JSON.stringify(
        spec.serializeResponse !== undefined
          ? spec.serializeResponse(output)
          : { resourceId: spec.resourceId(output) },
      ),
    });
    return { output, replayed: false };
  }

  private async replayCompleted<Output>(
    spec: CommandIdempotencySpec<Output>,
    record: IdempotencyLedgerRecord | null,
    requestHash: string | undefined,
  ): Promise<Output | null> {
    if (record === null || record.status !== IDEMPOTENCY_KEY_STATUSES.byKey.Completed) return null;
    if (
      requestHash !== undefined &&
      record.requestHash !== null &&
      record.requestHash !== requestHash
    ) {
      throw new InkadeError("CONFLICT", "Idempotency-Key reused with different request payload", { reason: "idempotency_payload_mismatch" });
    }
    const replayRecord: CommandIdempotencyRecord = {
      resourceId: record.resourceId,
      response: parseStoredResponse(record.responseJson),
    };
    const replayed = await spec.replay(replayRecord);
    if (replayed === null) {
      throw new InkadeError("CONFLICT", "Idempotency request completed but its resource is no longer available", { reason: "idempotency_resource_unavailable" });
    }
    return replayed;
  }

  private async releaseClaim(
    scope: {
      readonly workspaceId: WorkspaceId;
      readonly principalId: string;
      readonly scope: string;
      readonly key: string;
    },
    claimToken: string,
  ): Promise<void> {
    try {
      await this.kernel.syncAudit.release(scope, claimToken);
    } catch (error) {
      this.deps.logger?.warn({ err: error, scope: scope.scope }, "Failed to release idempotency claim");
    }
  }

  private async purgeExpiredIdempotencyKeys(): Promise<void> {
    if (this.kernel.tx.isInTransaction()) return;
    const nowMs = this.now().getTime();
    if (nowMs - this.lastIdempotencyPurgeAt < IDEMPOTENCY_PURGE_INTERVAL_MS) return;
    this.lastIdempotencyPurgeAt = nowMs;
    try {
      await this.kernel.syncAudit.purgeExpired(new Date(nowMs).toISOString());
    } catch (error) {
      this.deps.logger?.warn({ err: error }, "Failed to purge expired idempotency keys");
    }
  }

  async run<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    execCtx: ExecutionContext,
    options: CommandRunOptions = {},
  ): Promise<Output> {
    const boundary = this.resolveBoundary(execCtx);
    // One normalized sink for this single command's `prepare` + `commit` pair. The caller's sink
    // object is reused by reference (never copied) so `sink.recorded` propagates upstream.
    const entryCtx: ExecutionContext = {
      ...boundary.execCtx,
      auditSink: boundary.execCtx.auditSink ?? {},
    };
    try {
      const prepared = await this.prepareEntryAudited(command, principal, input, entryCtx, options);
      const output = await this.commitEntry(
        command,
        principal,
        input,
        entryCtx,
        prepared,
        { openTx: true },
        options,
      );
      await this.settleBoundary(boundary);
      return output;
    } catch (error) {
      boundary.queue.discard();
      throw error;
    }
  }

  groupEntry<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    input: Input,
  ): PreparedGroupMember<Output> {
    return {
      kind: command.kind,
      prepare: (principal, execCtx, options) =>
        this.prepareEntryAudited(command, principal, input, execCtx, options),
      commit: (principal, execCtx, prepared, options) =>
        this.commitEntry(
          command,
          principal,
          input,
          execCtx,
          prepared as Prepared,
          { openTx: false },
          options,
        ),
      run: (principal, execCtx, options) =>
        this.runGroupMember(command, principal, input, execCtx, options ?? {}),
    };
  }

  private async runGroupMember<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    execCtx: ExecutionContext,
    options: CommandRunOptions,
  ): Promise<Output> {
    const prepared = await this.prepareEntryAudited(command, principal, input, execCtx, options);
    return await this.commitEntry(
      command,
      principal,
      input,
      execCtx,
      prepared,
      { openTx: false },
      options,
    );
  }

  async runGroup<Output>(
    members: readonly CommandGroupMember<Output>[],
    principal: Principal,
    execCtx: ExecutionContext,
    options: CommandRunOptions = {},
  ): Promise<readonly Output[]> {
    const boundary = this.resolveBoundary(execCtx);
    const entries: Array<{
      readonly member: CommandGroupMember<Output>;
      readonly itemCtx: ExecutionContext;
      readonly prepared: unknown;
    }> = [];
    try {
      // Phase 1 for every member runs before the write lock is requested. Each member owns a
      // private `auditSink`, paired only with its own `commit`, so a denied member cannot silence
      // (or double-audit) the rest of the group.
      for (const member of members) {
        const itemCtx: ExecutionContext = { ...boundary.execCtx, auditSink: {} };
        try {
          const prepared = isPreparedGroupMember(member)
            ? await member.prepare(principal, itemCtx, options)
            : NO_PREPARED;
          entries.push({ member, itemCtx, prepared });
        } catch (error) {
          this.propagateRecorded(itemCtx, execCtx);
          throw error;
        }
      }
      const deferredFailures: DeferredFailureAudit[] = [];
      for (const entry of entries) {
        if (entry.itemCtx.auditSink) {
          this.deferredAuditCollectors.set(entry.itemCtx.auditSink, deferredFailures);
        }
      }
      let outputs: Output[];
      try {
        outputs = await this.kernel.withTx(async () => {
          const collected: Output[] = [];
          for (const entry of entries) {
            collected.push(
              isPreparedGroupMember(entry.member)
                ? await entry.member.commit(principal, entry.itemCtx, entry.prepared, options)
                : await entry.member.run(principal, entry.itemCtx, options),
            );
          }
          return collected;
        });
      } catch (error) {
        await this.handleGroupTxFailure(principal, entries, deferredFailures, execCtx);
        throw error;
      } finally {
        for (const entry of entries) {
          if (entry.itemCtx.auditSink) {
            this.deferredAuditCollectors.delete(entry.itemCtx.auditSink);
          }
        }
      }
      for (const entry of entries) {
        this.propagateRecorded(entry.itemCtx, execCtx);
      }
      await this.settleBoundary(boundary);
      return outputs;
    } catch (error) {
      boundary.queue.discard();
      throw error;
    }
  }

  async runBulkChunked<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    inputs: readonly Input[],
    execCtx: ExecutionContext,
    options: CommandBulkOptions = {},
  ): Promise<readonly Output[]> {
    const chunkSize = Math.max(1, options.chunkSize ?? DEFAULT_BULK_CHUNK_SIZE);
    const yieldBetweenChunks = options.yieldBetweenChunks ?? defaultYieldBetweenChunks;
    const boundary = this.resolveBoundary(execCtx);
    const items = [...inputs];
    const outputs: Output[] = [];
    const bulkOptions: CommandRunOptions =
      options.action !== undefined ? { action: options.action } : {};

    try {
      for (let start = 0; start < items.length; start += chunkSize) {
        const chunk = items.slice(start, start + chunkSize);
        // One queue per chunk: a failing chunk never merges its effects into the committed ones.
        const chunkBoundary = this.resolveBoundary(boundary.execCtx);
        const chunkCtx = chunkBoundary.execCtx;
        // Phase 1 for the whole chunk runs before the write lock is requested, and each item gets a
        // private `auditSink`: the prepares run concurrently, so one item's denial must neither
        // silence nor double-audit its siblings. `allSettled` keeps that deterministic — every
        // denial is recorded before the chunk failure is re-thrown.
        const settled = await Promise.allSettled(
          chunk.map(async (input) => {
            const itemCtx: ExecutionContext = { ...chunkCtx, auditSink: {} };
            try {
              const prepared = await this.prepareEntryAudited(
                command,
                principal,
                input,
                itemCtx,
                bulkOptions,
              );
              return { input, prepared, itemCtx };
            } finally {
              this.propagateRecorded(itemCtx, execCtx);
            }
          }),
        );
        for (const entry of settled) {
          if (entry.status === "rejected") throw entry.reason;
        }
        const preparedChunk = settled.flatMap((entry) =>
          entry.status === "fulfilled" ? [entry.value] : [],
        );
        const deferredFailures: DeferredFailureAudit[] = [];
        for (const entry of preparedChunk) {
          if (entry.itemCtx.auditSink) {
            this.deferredAuditCollectors.set(entry.itemCtx.auditSink, deferredFailures);
          }
        }
        let chunkOutputs: Output[];
        try {
          chunkOutputs = await this.kernel.withCommandLabel(command.kind, () =>
            this.kernel.withTx(async () => {
              const collected: Output[] = [];
              for (const entry of preparedChunk) {
                collected.push(
                  await this.commitEntry(
                    command,
                    principal,
                    entry.input,
                    entry.itemCtx,
                    entry.prepared,
                    {
                      openTx: false,
                      ...(options.pokeReason !== undefined
                        ? { pokeReason: options.pokeReason }
                        : {}),
                    },
                    bulkOptions,
                  ),
                );
              }
              return collected;
            }),
          );
        } catch (error) {
          await this.handleGroupTxFailure(principal, preparedChunk, deferredFailures, execCtx);
          throw error;
        } finally {
          for (const entry of preparedChunk) {
            if (entry.itemCtx.auditSink) {
              this.deferredAuditCollectors.delete(entry.itemCtx.auditSink);
            }
          }
        }
        for (const entry of preparedChunk) {
          this.propagateRecorded(entry.itemCtx, execCtx);
        }
        // Only committed chunks contribute effects: a failing chunk is never merged.
        await this.settleBoundary(chunkBoundary);
        outputs.push(...chunkOutputs);
        if (start + chunkSize < items.length) await yieldBetweenChunks();
      }
      return outputs;
    } finally {
      await this.settleBoundary(boundary);
    }
  }
}

export function createCommandPipeline(deps: CommandPipelineDeps): DrainableCommandPipeline {
  return new CommandPipelineImpl(deps);
}
