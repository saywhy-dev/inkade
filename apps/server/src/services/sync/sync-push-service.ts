import {
  asDocumentId,
  asProjectId,
  assertValidSyncGroupId,
  asTaskId,
  asWorkspaceId,
  checkSyncProtocolVersion,
  CORE_ENTITY_TYPES,
  ENTITY_TYPE_MANIFEST_HASH,
  evaluateSyncPushRequestBudget,
  ignoreExpectedError,
  InkadeError,
  isCustomEntityType,
  isPlainRecord,
  measureSyncPushRequestUtf8Bytes,
  partitionSyncMutationUnits,
  resolveSyncOpMetadata,
  SYNC_MAX_GROUP_PREPARED_STAGED_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES,
  syncPushMutationResultSchema,
  syncPushRequestSchema,
  utf8ByteLength,
  type PublishableInkadeEvent,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
  AUDIT_TRANSPORTS,
} from "@inkade/core";
import type {
  InkadeDbKernel,
  SyncClientIdAliasKey,
  SyncClientIdAliasRecord,
} from "@inkade/db";
import { BoundedLruCache } from "../../lib/bounded-cache.ts";
import type { ServerLogger } from "../../logger.ts";
import type { Principal } from "../../types.ts";
import {
  createCommandPipeline,
  type CommandPipeline,
} from "../../application/command-pipeline.ts";
import type { DomainCommand } from "../../application/command-contract.ts";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import { createPostCommitQueue, type PostCommitQueue } from "../../application/post-commit.ts";
import { ClientAliasLookup } from "./sync-push-alias-lookup.ts";
import { rewriteOpWithAliases } from "./sync-push-alias-rewrite.ts";
import {
  GroupRollbackSignal,
  buildClientAliasKey,
  buildScopedIdempotencyClientKey,
  extractOpAffectedEntityId,
} from "./sync-push-aliases.ts";
import {
  createSyncMutationCommand,
  type PreparedBytesBudget,
  type SyncMutationCommandPrepared,
  type SyncMutationCommandInput,
  type SyncPushMutationOutcome,
} from "./sync-push-commands.ts";
import {
  createSyncGroupPrepareContext,
  type PendingClientAlias,
} from "./sync-push-inline-refs.ts";
import type {
  SyncOpHandledResult,
  SyncPushServiceDeps as BaseSyncPushServiceDeps,
} from "./sync-push-entity-types.ts";
import {
  assertCompatibleSyncProtocolHeader,
  createSyncProtocolVersionMismatchError,
} from "./protocol-mismatch.ts";
import type { SyncBlobGenerationReceipt } from "./types.ts";

export interface SyncPushServiceDeps extends BaseSyncPushServiceDeps {
  readonly logger?: ServerLogger | undefined;
  readonly maxTrackedPruneWorkspaces?: number | undefined;
}

type WorkspaceSyncState = Awaited<
  ReturnType<InkadeDbKernel["syncAudit"]["ensureWorkspaceState"]>
>;

const APPLIED_MUTATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const APPLIED_MUTATION_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_MAX_TRACKED_PRUNE_WORKSPACES = 1024;
const MAX_INLINE_RESULT_ENTITY_BYTES = 65_536;
const FAST_OVERSIZED_ENTITY_CHARS = 65_536;
const SLIM_STORED_RESULT_FORMAT = "slim_v1";

interface SlimEntityRef {
  readonly entityType: string;
  readonly entityId: string;
  readonly version: number | null;
  readonly trashedAt: string | null;
}

interface StoredSlimResultEnvelope {
  readonly __storedFormat: typeof SLIM_STORED_RESULT_FORMAT;
  readonly result: Record<string, unknown>;
  readonly entityRef: SlimEntityRef;
}

function isResultEntityOversized(entity: unknown): boolean {
  if (entity === undefined || entity === null) return false;
  if (isPlainRecord(entity)) {
    const mdLen = typeof entity.contentMarkdown === "string" ? entity.contentMarkdown.length : 0;
    const textLen = typeof entity.contentText === "string" ? entity.contentText.length : 0;
    if (mdLen + textLen > FAST_OVERSIZED_ENTITY_CHARS) {
      return true;
    }
  }
  return utf8ByteLength(JSON.stringify(entity)) > MAX_INLINE_RESULT_ENTITY_BYTES;
}

function serializeAppliedMutationResult(result: SyncPushMutationResult): string {
  if (
    result.status === SYNC_MUTATION_STATUSES.byKey.Conflict ||
    result.status === SYNC_MUTATION_STATUSES.byKey.Rejected ||
    result.entity === undefined ||
    !isResultEntityOversized(result.entity)
  ) {
    return JSON.stringify(result);
  }
  const targetEntityId = result.canonicalEntityId ?? result.entityId;
  if (!result.entityType || !targetEntityId) {
    return JSON.stringify(result);
  }
  const { entity, ...resultWithoutEntity } = result;
  const trashedAt =
    isPlainRecord(entity) && typeof entity.trashedAt === "string" ? entity.trashedAt : null;
  const version =
    result.newVersion ??
    (isPlainRecord(entity) && typeof entity.version === "number" ? entity.version : null);
  const envelope: StoredSlimResultEnvelope = {
    __storedFormat: SLIM_STORED_RESULT_FORMAT,
    result: resultWithoutEntity,
    entityRef: {
      entityType: result.entityType,
      entityId: targetEntityId,
      version,
      trashedAt,
    },
  };
  return JSON.stringify(envelope);
}

function isStoredSlimResultEnvelope(raw: unknown): raw is StoredSlimResultEnvelope {
  return (
    isPlainRecord(raw) &&
    raw.__storedFormat === SLIM_STORED_RESULT_FORMAT &&
    isPlainRecord(raw.result) &&
    isPlainRecord(raw.entityRef) &&
    typeof raw.entityRef.entityType === "string" &&
    typeof raw.entityRef.entityId === "string"
  );
}

/** Collects every explicit `spaceId` carried by a mutation (including nested inputs/patches). */
function collectSpaceIdsFromValue(value: unknown, out: Set<string>): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectSpaceIdsFromValue(item, out);
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (key === "spaceId" && typeof nested === "string" && nested.length > 0) {
      out.add(nested);
      continue;
    }
    collectSpaceIdsFromValue(nested, out);
  }
}

export class SyncPushService {
  private readonly deps: SyncPushServiceDeps;
  private readonly commandPipeline: CommandPipeline;
  private readonly mutationCommand: DomainCommand<
    SyncMutationCommandInput,
    SyncMutationCommandPrepared,
    SyncPushMutationOutcome
  >;
  private readonly lastPrunedAtByWorkspace: BoundedLruCache<string, number>;

  constructor(deps: SyncPushServiceDeps) {
    this.deps = deps;
    this.lastPrunedAtByWorkspace = new BoundedLruCache<string, number>({
      maxEntries: deps.maxTrackedPruneWorkspaces ?? DEFAULT_MAX_TRACKED_PRUNE_WORKSPACES,
      ttlMs: APPLIED_MUTATION_PRUNE_INTERVAL_MS,
    });
    this.commandPipeline =
      deps.commandPipeline ??
      createCommandPipeline({
        kernel: deps.kernel,
        sseHub: deps.sseHub,
        ...(deps.onDocumentChanged !== undefined
          ? { onDocumentChanged: deps.onDocumentChanged }
          : {}),
      });
    this.mutationCommand = createSyncMutationCommand({
      deps,
      loadReplayResult: (workspaceId, idempotencyClientKey, mutationId) =>
        this.getReplayResult(workspaceId, idempotencyClientKey, mutationId),
      rewriteWithCurrentAliases: (workspaceId, aliasKey, op, pendingAliases) =>
        this.rewriteWithCurrentAliases(workspaceId, aliasKey, op, pendingAliases),
      materializeHandledResult: (workspaceId, envelope, rewrittenOp, handled) =>
        this.materializeHandledResult(workspaceId, envelope, rewrittenOp, handled),
      persistAppliedOutcome: (workspaceId, idempotencyClientKey, envelope, result) =>
        this.persistAppliedOutcome(workspaceId, idempotencyClientKey, envelope, result),
    });
  }

  private async maybePruneExpiredAppliedMutations(workspaceId: string): Promise<void> {
    const now = Date.now();
    const lastPrunedAt = this.lastPrunedAtByWorkspace.get(workspaceId, { touchLru: false });
    if (lastPrunedAt !== undefined && now - lastPrunedAt < APPLIED_MUTATION_PRUNE_INTERVAL_MS) {
      return;
    }
    this.lastPrunedAtByWorkspace.set(workspaceId, now);
    const cutoffIso = new Date(now - APPLIED_MUTATION_RETENTION_MS).toISOString();
    await this.deps.kernel.syncAudit.pruneAppliedMutationsOlderThan(asWorkspaceId(workspaceId), cutoffIso);
  }

  async push(
    principal: Principal,
    req: SyncPushRequest,
    options?: { readonly rawWireBytes?: number | undefined },
  ): Promise<SyncPushResponse> {
    const wireBytes = options?.rawWireBytes ?? measureSyncPushRequestUtf8Bytes(req);
    return this.executeValidatedPush(principal, req, wireBytes);
  }

  /**
   * Validates and executes a raw parsed JSON sync push payload, measuring compact UTF-8 JSON bytes
   * strictly on the raw value (before Zod defaults/trimming/stripping) so neither HTTP callers nor
   * internal callers can forge or under-report `wireBytes`.
   */
  async pushRaw(
    principal: Principal,
    rawBody: unknown,
  ): Promise<SyncPushResponse> {
    if (!isPlainRecord(rawBody)) {
      throw new InkadeError("VALIDATION_ERROR", "Request validation failed", {
        target: "json",
      });
    }
    assertCompatibleSyncProtocolHeader(rawBody);
    const parsed = syncPushRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new InkadeError("VALIDATION_ERROR", "Request validation failed", {
        target: "json",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
          code: issue.code,
        })),
      });
    }
    const serialized = JSON.stringify(rawBody);
    if (typeof serialized !== "string") {
      throw new InkadeError("VALIDATION_ERROR", "Request validation failed", {
        target: "json",
      });
    }
    return this.executeValidatedPush(principal, parsed.data, utf8ByteLength(serialized));
  }

  private async executeValidatedPush(
    principal: Principal,
    req: SyncPushRequest,
    wireBytes: number,
  ): Promise<SyncPushResponse> {
    const protocolVersion = req.protocolVersion ?? SYNC_MAX_PROTOCOL_VERSION;
    const versionCheck = checkSyncProtocolVersion(protocolVersion);
    if (!versionCheck.ok) {
      throw createSyncProtocolVersionMismatchError(protocolVersion);
    }
    const budget = evaluateSyncPushRequestBudget({
      mutationCount: req.mutations.length,
      wireBytes,
    });
    if (!budget.ok) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        budget.reason === "too_many_items"
          ? `Sync push batch exceeds max size ${budget.maxItems}`
          : `Sync push request (${budget.wireBytes} bytes) exceeds maximum ${budget.maxBytes} bytes`,
        {
          reason: budget.reason,
          mutationCount: budget.mutationCount,
          maxItems: budget.maxItems,
          wireBytes: budget.wireBytes,
          maxBytes: budget.maxBytes,
        },
      );
    }

    for (const mutation of req.mutations) assertValidSyncGroupId(mutation.groupId);
    const workspaceId = principal.workspaceId;
    await this.maybePruneExpiredAppliedMutations(workspaceId);
    const idempotencyClientKey = buildScopedIdempotencyClientKey(principal, req.clientId);
    const aliasKey = buildClientAliasKey(principal, req.clientId);
    const units = partitionSyncMutationUnits(req.mutations);
    const results: SyncPushMutationResult[] = new Array<SyncPushMutationResult>(req.mutations.length);
    // One queue for the whole push batch: every mutated command enqueues a `sync_push` poke here,
    // so a batch of singles + atomic groups still flushes exactly one coalesced `sync.poke`.
    const batchQueue = createPostCommitQueue();
    const batchExecCtx = createExecutionContext({
      transport: AUDIT_TRANSPORTS.byKey.System,
      commandTransport: "sync",
      suppressAudit: true,
      // Defense in depth: sync mutations are audited as `sync_changelog` rows, never as
      // `sync.push_mutation` principal events, even if a nested call forgets `suppressAudit`.
      auditSink: { recorded: true },
      postCommit: batchQueue,
    });

    const affectedSpaceIds = new Set<string>();
    const consumedBlobs = new Map<string, SyncBlobGenerationReceipt>();
    let mutatedAny = false;
    const onCommitted = async (
      envelope: SyncMutationEnvelope,
      { consumedBlobReceipt, mutated, result }: SyncPushMutationOutcome,
    ): Promise<void> => {
      if (consumedBlobReceipt) {
        const dedupKey = `${consumedBlobReceipt.key.workspaceId}\0${consumedBlobReceipt.key.actorKey}\0${consumedBlobReceipt.key.sha256}\0${consumedBlobReceipt.generation}`;
        consumedBlobs.set(dedupKey, consumedBlobReceipt);
      }
      if (!mutated) return;
      mutatedAny = true;
      collectSpaceIdsFromValue(envelope.op, affectedSpaceIds);
      await this.collectResolvedSpaceIds(
        principal.workspaceId,
        envelope.op,
        result,
        affectedSpaceIds,
      );
    };

    let primaryError: unknown;
    try {
      for (const unit of units) {
        if (unit.kind === "single") {
          const slot = unit.slots[0];
          const outcome = await this.processSingleMutation(
            principal,
            idempotencyClientKey,
            aliasKey,
            slot.envelope,
            batchExecCtx,
            onCommitted,
          );
          results[slot.index] = outcome.result;
        } else {
          const groupResults = await this.processAtomicGroup(
            principal,
            idempotencyClientKey,
            aliasKey,
            unit.groupId,
            unit.slots.map((s) => s.envelope),
            batchExecCtx,
            batchQueue,
            onCommitted,
          );
          unit.slots.forEach((slot, localIdx) => {
            const groupResult = groupResults[localIdx];
            if (groupResult) results[slot.index] = groupResult;
          });
        }
      }
    } catch (error) {
      primaryError = error;
    }

    let finalState: WorkspaceSyncState | undefined;
    try {
      finalState = await this.deps.kernel.syncAudit.ensureWorkspaceState(workspaceId);
      // D3: the pipeline no longer emits a workspace-wide poke for sync mutations. Publish exactly
      // one batch poke carrying the spaces actually touched, so restricted tokens can reject it.
      if (mutatedAny && !batchExecCtx.suppressSse) {
        batchQueue.enqueueEntityEvent({
          type: "sync.poke",
          workspaceId,
          spaceId: null,
          actorType: principal.actorType,
          payload: {
            syncSeq: finalState.currentSeq,
            syncEpoch: finalState.syncEpoch,
            reason: "sync_push",
            affectedSpaceIds: [...affectedSpaceIds],
          },
        } as PublishableInkadeEvent);
      }
    } catch (error) {
      this.deps.logger?.warn(
        { err: error, workspaceId },
        "Failed to resolve sync push workspace state or enqueue sync.poke",
      );
      if (primaryError === undefined) primaryError = error;
    }

    // Flushed once, strictly after every unit committed: an untouched queue (all replays/rejects)
    // publishes nothing, and a mutated batch publishes exactly one `reason: "sync_push"` poke.
    try {
      await batchQueue.flush({
        syncAudit: this.deps.kernel.syncAudit,
        publish: (event) => {
          this.deps.sseHub.publish(event);
        },
        logger: this.deps.logger,
        ...(this.deps.onDocumentChanged !== undefined
          ? { onDocumentChanged: this.deps.onDocumentChanged }
          : {}),
      });
    } catch (error) {
      this.deps.logger?.warn(
        { err: error, workspaceId },
        "Failed to flush sync push post-commit queue",
      );
      if (primaryError === undefined) primaryError = error;
    }

    try {
      await this.releaseConsumedAssembledBlobs(consumedBlobs);
    } catch (error) {
      this.deps.logger?.warn(
        { err: error, workspaceId },
        "Failed to release consumed sync push staged blobs",
      );
      if (primaryError === undefined) primaryError = error;
    }

    if (primaryError !== undefined) {
      if (primaryError instanceof Error) throw primaryError;
      throw new InkadeError(
        "INTERNAL_ERROR",
        typeof primaryError === "string" ? primaryError : "Sync push failed",
      );
    }
    if (finalState === undefined) {
      throw new InkadeError("INTERNAL_ERROR", "Sync push final workspace state is unavailable");
    }

    return {
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      workspaceSchemaVersion: finalState.schemaVersion,
      serverCurrentSeq: finalState.currentSeq,
      syncEpoch: finalState.syncEpoch,
      results,
    };
  }

  /** Only generation receipts returned after run/runGroup commit can authorize cleanup. */
  private async releaseConsumedAssembledBlobs(
    consumed: ReadonlyMap<string, SyncBlobGenerationReceipt>,
  ): Promise<void> {
    const blobReader = this.deps.blobReader;
    if (!blobReader) return;
    for (const receipt of consumed.values()) {
      try {
        await blobReader.releaseAssembledBlob(receipt);
      } catch (err) {
        // Best-effort cleanup: quota also prunes expired entries on the periodic schedule.
        if (this.deps.logger) {
          this.deps.logger.warn(
            { err, workspaceId: receipt.key.workspaceId, sha256: receipt.key.sha256 },
            "Failed to release consumed assembled sync blob",
          );
        } else {
          ignoreExpectedError(err, "optimistic_secondary");
        }
      }
    }
  }

  private async processSingleMutation(
    principal: Principal,
    idempotencyClientKey: string,
    aliasKey: SyncClientIdAliasKey,
    envelope: SyncMutationEnvelope,
    execCtx: ExecutionContext,
    onCommitted: (envelope: SyncMutationEnvelope, outcome: SyncPushMutationOutcome) => Promise<void>,
  ): Promise<SyncPushMutationOutcome> {
    const outcome = await this.commandPipeline.run(
      this.mutationCommand,
      principal,
      { envelope, idempotencyClientKey, aliasKey },
      execCtx,
    );
    await onCommitted(envelope, outcome);
    return outcome;
  }

  /** Resolves the owning space for root/sub-entity mutations that do not carry `spaceId` inline. */
  private async collectResolvedSpaceIds(
    workspaceId: string,
    op: SyncMutationOp,
    result: SyncPushMutationResult,
    out: Set<string>,
  ): Promise<void> {
    const entityType = resolveSyncOpMetadata(op).entityType;
    const entityId = result.canonicalEntityId ?? result.entityId;
    if (!entityId) return;
    try {
      if (entityType === CORE_ENTITY_TYPES.byKey.Document || entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
        const hostDocId =
          op.op === SYNC_OP_NAMES.byKey.OutlineBatch || op.op === SYNC_OP_NAMES.byKey.DailyAppend
            ? op.entityId
            : op.op === SYNC_OP_NAMES.byKey.ProsePatch
              ? op.documentId
              : entityId;
        const doc = await this.deps.kernel.proseTree.getDocumentById(
          asWorkspaceId(workspaceId),
          asDocumentId(hostDocId),
        );
        if (doc?.spaceId) out.add(doc.spaceId);
      } else if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
        const task = await this.deps.kernel.work.getTaskById(
          asWorkspaceId(workspaceId),
          asTaskId(entityId),
        );
        if (task?.spaceId) out.add(task.spaceId);
      } else if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
        const project = await this.deps.kernel.work.getProjectById(
          asWorkspaceId(workspaceId),
          asProjectId(entityId),
        );
        if (project?.spaceId) out.add(project.spaceId);
      } else if (isCustomEntityType(entityType)) {
        const obj = await this.deps.kernel.object.getObjectById(asWorkspaceId(workspaceId), entityId, {
          scope: { includeTrashed: true, includeSystem: true },
        });
        if (obj?.spaceId) out.add(obj.spaceId);
      }
    } catch (err) {
      // Fail-open on lookup: op-derived ids are already authoritative when present.
      if (this.deps.logger) {
        this.deps.logger.warn(
          { err, workspaceId, entityType, entityId },
          "sync push target space lookup failed; falling back to op-derived spaces",
        );
      } else {
        ignoreExpectedError(err, "optimistic_secondary");
      }
    }
  }

  private async processAtomicGroup(
    principal: Principal,
    idempotencyClientKey: string,
    aliasKey: SyncClientIdAliasKey,
    groupId: string,
    envelopes: readonly SyncMutationEnvelope[],
    batchExecCtx: ExecutionContext,
    batchQueue: PostCommitQueue,
    onCommitted: (envelope: SyncMutationEnvelope, outcome: SyncPushMutationOutcome) => Promise<void>,
  ): Promise<readonly SyncPushMutationResult[]> {
    const workspaceId = principal.workspaceId;
    const cachedAll = await Promise.all(
      envelopes.map((env) => this.getReplayResult(workspaceId, idempotencyClientKey, env.mutationId)),
    );
    if (cachedAll.every((entry): entry is SyncPushMutationResult => entry !== null)) {
      return cachedAll;
    }

    // A group owns its own queue: the atomic transaction may still roll back, and a rolled-back
    // group must never leak a poke from an earlier member into the outer batch queue.
    const groupQueue = createPostCommitQueue();
    const groupExecCtx: ExecutionContext = { ...batchExecCtx, postCommit: groupQueue };
    const preparedBytesBudget: PreparedBytesBudget = {
      totalBytes: 0,
      maxBytes: this.deps.maxGroupPreparedBytes ?? SYNC_MAX_GROUP_PREPARED_STAGED_BYTES,
    };
    const groupContext = createSyncGroupPrepareContext();
    // Single backward O(N) scan recording the latest `prose.patch` index per documentId, so
    // each member checks for a strictly later sibling patch in O(1) time and O(N) total space.
    const supersededDailyRedirectLastIndex = new Map<string, number>();
    for (let idx = envelopes.length - 1; idx >= 0; idx -= 1) {
      const op = envelopes[idx]?.op;
      if (op?.op === SYNC_OP_NAMES.byKey.ProsePatch && !supersededDailyRedirectLastIndex.has(op.documentId)) {
        supersededDailyRedirectLastIndex.set(op.documentId, idx);
      }
    }
    const members = envelopes.map((envelope, index) => {
      const hasLaterPatch = supersededDailyRedirectLastIndex.size > 0;
      return this.commandPipeline.groupEntry(this.mutationCommand, {
        envelope,
        idempotencyClientKey,
        aliasKey,
        replay: cachedAll[index] ?? null,
        group: { groupId, index },
        preparedBytesBudget,
        groupContext,
        ...(hasLaterPatch
          ? {
              isDailyRedirectSuperseded: (documentId: string) =>
                (supersededDailyRedirectLastIndex.get(documentId) ?? -1) > index,
            }
          : {}),
      });
    });

    try {
      const outcomes = await this.commandPipeline.runGroup(members, principal, groupExecCtx);
      batchQueue.mergeFrom(groupQueue);
      for (let idx = 0; idx < outcomes.length; idx += 1) {
        const outcome = outcomes[idx];
        const envelope = envelopes[idx];
        if (outcome && envelope) await onCommitted(envelope, outcome);
      }
      return outcomes.map((outcome) => outcome.result);
    } catch (err) {
      groupQueue.discard();
      if (err instanceof GroupRollbackSignal) {
        const failedEnv = envelopes[err.failingIndex];
        const failedMutationId = failedEnv?.mutationId ?? err.failedResult.mutationId;
        const rolledBackResults = envelopes.map((env, idx) =>
          idx === err.failingIndex
            ? err.failedResult
            : {
                mutationId: env.mutationId,
                status: "rejected" as const,
                entityType: resolveSyncOpMetadata(env.op).entityType,
                entityId: extractOpAffectedEntityId(env.op),
                errorCode: "GROUP_ABORTED",
                errorMessage: `Atomic group "${groupId}" rolled back due to failed mutation ${failedMutationId}`,
              },
        );
        return rolledBackResults;
      }
      throw err;
    }
  }

  private async getReplayResult(
    workspaceId: Principal["workspaceId"],
    idempotencyClientKey: string,
    mutationId: string,
  ): Promise<SyncPushMutationResult | null> {
    const cached = await this.deps.kernel.syncAudit.getAppliedMutation(
      workspaceId,
      idempotencyClientKey,
      mutationId,
    );
    if (!cached || cached.status === SYNC_MUTATION_STATUSES.byKey.Conflict || cached.status === SYNC_MUTATION_STATUSES.byKey.Rejected) {
      return null;
    }
    const raw: unknown = JSON.parse(cached.resultJson);
    if (isStoredSlimResultEnvelope(raw)) {
      const parsedBase = syncPushMutationResultSchema.safeParse(raw.result);
      if (!parsedBase.success) return null;
      const baseResult = parsedBase.data;
      if (
        baseResult.status === SYNC_MUTATION_STATUSES.byKey.Conflict ||
        baseResult.status === SYNC_MUTATION_STATUSES.byKey.Rejected
      ) {
        return null;
      }
      const { entityRef } = raw;
      if (
        entityRef.entityType === CORE_ENTITY_TYPES.byKey.Document &&
        typeof entityRef.version === "number"
      ) {
        const liveDoc = await this.deps.kernel.proseTree.getDocumentById(
          workspaceId,
          asDocumentId(entityRef.entityId),
        );
        const expectedTrashedAt =
          typeof entityRef.trashedAt === "string" ? entityRef.trashedAt : null;
        if (
          liveDoc &&
          liveDoc.version === entityRef.version &&
          (liveDoc.trashedAt ?? null) === expectedTrashedAt
        ) {
          return { ...baseResult, entity: liveDoc, idempotentReplay: true };
        }
      }
      return { ...baseResult, idempotentReplay: true };
    }
    const parsedLegacy = syncPushMutationResultSchema.safeParse(raw);
    if (!parsedLegacy.success) return null;
    const parsed = parsedLegacy.data;
    if (
      parsed.status === SYNC_MUTATION_STATUSES.byKey.Conflict ||
      parsed.status === SYNC_MUTATION_STATUSES.byKey.Rejected
    ) {
      return null;
    }
    return { ...parsed, idempotentReplay: true };
  }

  private async rewriteWithCurrentAliases(
    workspaceId: Principal["workspaceId"],
    aliasKey: SyncClientIdAliasKey,
    op: SyncMutationOp,
    pendingAliases?: ReadonlyMap<string, PendingClientAlias>,
  ): Promise<SyncMutationOp> {
    const aliasRecords = await this.deps.kernel.syncAudit.listClientAliases(workspaceId, aliasKey);
    if (!pendingAliases || pendingAliases.size === 0) {
      return rewriteOpWithAliases(op, new ClientAliasLookup(aliasRecords));
    }
    const syntheticAliases: SyncClientIdAliasRecord[] = [];
    for (const alias of pendingAliases.values()) {
      syntheticAliases.push({
        workspaceId,
        principalKey: aliasKey.principalKey,
        deviceClientId: aliasKey.deviceClientId,
        scopeHash: aliasKey.scopeHash,
        entityType: alias.entityType,
        clientEntityId: alias.clientEntityId,
        canonicalEntityId: alias.canonicalEntityId,
        createdAt: "",
      });
    }
    return rewriteOpWithAliases(
      op,
      new ClientAliasLookup([...syntheticAliases, ...aliasRecords]),
    );
  }

  private async materializeHandledResult(
    workspaceId: Principal["workspaceId"],
    envelope: SyncMutationEnvelope,
    rewrittenOp: SyncMutationOp,
    handled: SyncOpHandledResult,
  ): Promise<SyncPushMutationResult> {
    const postMutationState = await this.deps.kernel.syncAudit.ensureWorkspaceState(workspaceId);
    const resultSyncSeq = await this.resolveResultSyncSeq(
      workspaceId,
      rewrittenOp,
      handled,
      postMutationState.currentSeq,
    );
    const entityType = resolveSyncOpMetadata(rewrittenOp).entityType;
    const entityId = extractOpAffectedEntityId(rewrittenOp);
    const shared = {
      mutationId: envelope.mutationId,
      entityType,
      entityId,
      ...(handled.newVersion !== undefined ? { newVersion: handled.newVersion } : {}),
      ...(handled.entity !== undefined ? { entity: handled.entity } : {}),
    };
    if (handled.status === SYNC_MUTATION_STATUSES.byKey.Conflict) {
      return {
        ...shared,
        status: "conflict",
        ...(handled.canonicalEntityId !== undefined
          ? { canonicalEntityId: handled.canonicalEntityId }
          : {}),
        ...(handled.conflict !== undefined ? { conflict: handled.conflict } : {}),
      };
    }
    if (handled.status === SYNC_MUTATION_STATUSES.byKey.Redirected) {
      return {
        ...shared,
        status: "redirected",
        canonicalEntityId: handled.canonicalEntityId ?? entityId,
        ...(handled.assignedFields !== undefined ? { assignedFields: handled.assignedFields } : {}),
        ...(handled.warnings && handled.warnings.length > 0 ? { warnings: handled.warnings } : {}),
      };
    }
    if (handled.status === SYNC_MUTATION_STATUSES.byKey.Merged) {
      return {
        ...shared,
        status: "merged",
        ...(handled.canonicalEntityId !== undefined
          ? { canonicalEntityId: handled.canonicalEntityId }
          : {}),
        syncSeq: resultSyncSeq,
        ...(handled.assignedFields !== undefined ? { assignedFields: handled.assignedFields } : {}),
        ...(handled.mergeReview !== undefined ? { mergeReview: handled.mergeReview } : {}),
        ...(handled.warnings && handled.warnings.length > 0 ? { warnings: handled.warnings } : {}),
      };
    }
    return {
      ...shared,
      status: "applied",
      ...(handled.canonicalEntityId !== undefined
        ? { canonicalEntityId: handled.canonicalEntityId }
        : {}),
      syncSeq: resultSyncSeq,
      ...(handled.assignedFields !== undefined ? { assignedFields: handled.assignedFields } : {}),
      ...(handled.warnings && handled.warnings.length > 0 ? { warnings: handled.warnings } : {}),
    };
  }

  private async persistAppliedOutcome(
    workspaceId: Principal["workspaceId"],
    idempotencyClientKey: string,
    envelope: SyncMutationEnvelope,
    result: SyncPushMutationResult,
  ): Promise<void> {
    if (result.status !== SYNC_MUTATION_STATUSES.byKey.Applied && result.status !== SYNC_MUTATION_STATUSES.byKey.Merged && result.status !== SYNC_MUTATION_STATUSES.byKey.Redirected) {
      return;
    }
    await this.deps.kernel.syncAudit.saveAppliedMutation(workspaceId, {
      clientId: idempotencyClientKey,
      mutationId: envelope.mutationId,
      clientSeq: envelope.clientSeq,
      status: result.status,
      resultJson: serializeAppliedMutationResult(result),
    });
  }

  private async resolveResultSyncSeq(
    workspaceId: string,
    op: SyncMutationOp,
    handled: SyncOpHandledResult,
    fallbackCurrentSeq: number,
  ): Promise<number> {
    const entityType = resolveSyncOpMetadata(op).entityType;
    const entityId = handled.canonicalEntityId ?? handled.canonicalDocumentId;
    if (entityId !== undefined) {
      const entitySeq = await this.deps.kernel.syncAudit.getEntityChecksumSeq(
        asWorkspaceId(workspaceId),
        entityType,
        entityId,
      );
      if (entitySeq !== null) return entitySeq;
      if (entityType !== CORE_ENTITY_TYPES.byKey.Document && handled.canonicalDocumentId !== undefined) {
        const documentSeq = await this.deps.kernel.syncAudit.getEntityChecksumSeq(
          asWorkspaceId(workspaceId),
          "document",
          handled.canonicalDocumentId,
        );
        if (documentSeq !== null) return documentSeq;
      }
    }
    return fallbackCurrentSeq;
  }
}
