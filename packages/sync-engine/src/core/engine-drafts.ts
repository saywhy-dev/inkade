import type {
  DocumentId,
  EntityRef,
  OpenEntityType,
  SyncMutationOp,
} from "@inkade/core";
import {
  asDocumentId,
  assertValidSyncGroupId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  sha256Hex,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type {
  AtomicReplicaProjection,
  EnqueueGroupWithProjectionResult,
  EnqueueWithProjectionResult,
  OutboxMutationRecord,
} from "../types/index.ts";
import {
  DEFAULT_RPC_DEDUP_RETENTION_MS,
  executeWithRpcDedupLedger,
  type RpcDedupLedger,
} from "../sqlite/outbox-dedup.ts";
import { buildAliasMap } from "./alias-rewriter.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import { enqueueGroupWithCompaction, enqueueWithCompaction } from "./compactor.ts";
import { extractErrorMessage } from "./engine-helpers.ts";
import { parseOutboxMutationStatus } from "./local-codecs.ts";
import type { EngineTimerController } from "./engine-timers.ts";
import type {
  EnqueueDraftContentInput,
  EnqueueMutationGroupWithProjectionInput,
  EnqueueMutationWithProjectionInput,
  EngineRuntimeContext,
  PendingDraftEntry,
  StageOfflineAttachmentInput,
  StageOfflineAttachmentResult,
} from "./engine-types.ts";

export function hasAtomicReplicaProjection(
  projection: AtomicReplicaProjection | undefined,
): projection is AtomicReplicaProjection {
  if (!projection) return false;
  return (
    (projection.puts !== undefined && projection.puts.length > 0) ||
    (projection.deletes !== undefined && projection.deletes.length > 0) ||
    projection.metaUpdate !== undefined
  );
}

/**
 * Closes the TOCTOU window between caller-side follow-up inspection and outbox lock acquisition:
 * if `followUpMutationId` settled for the exact same entity while this enqueue waited on
 * `serializeOutboxOp`, advance `op.expectedVersion` and matching projection entity versions
 * atomically to `settledVersion`.
 */
export function rebaseFollowUpEnqueueInput(
  input: EnqueueMutationWithProjectionInput,
  getSettledVersionForEntity: (
    entityType: OpenEntityType,
    entityId: string,
    mutationId: string,
  ) => number | undefined,
): EnqueueMutationWithProjectionInput {
  const followUpId = input.followUpMutationId;
  if (!followUpId || input.op.op !== SYNC_OP_NAMES.byKey.ObjectPatch) {
    return input;
  }
  const currentExpected = input.op.expectedVersion;
  if (currentExpected === undefined) {
    return input;
  }
  const settledVersion = getSettledVersionForEntity(
    input.op.entityType,
    input.op.entityId,
    followUpId,
  );
  if (settledVersion === undefined || settledVersion <= currentExpected) {
    return input;
  }
  const rebasedOp: SyncMutationOp = { ...input.op, expectedVersion: settledVersion };
  const puts = input.projection?.puts;
  if (!puts || puts.length === 0) {
    return { ...input, op: rebasedOp };
  }
  const targetEntityType = input.op.entityType;
  const targetEntityId = input.op.entityId;
  const rebasedPuts = puts.map((put) => {
    if (
      put.entityType !== targetEntityType ||
      put.entityId !== targetEntityId ||
      typeof put.version !== "number" ||
      put.version >= settledVersion
    ) {
      return put;
    }
    const nextData =
      isPlainRecord(put.data) &&
      typeof put.data.version === "number" &&
      put.data.version < settledVersion
        ? { ...put.data, version: settledVersion }
        : put.data;
    return { ...put, version: settledVersion, data: nextData };
  });
  return {
    ...input,
    op: rebasedOp,
    projection: { ...input.projection, puts: rebasedPuts },
  };
}

function isValidEntityRefList(value: unknown): value is readonly EntityRef[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isPlainRecord(entry) &&
        typeof entry.entityType === "string" &&
        typeof entry.entityId === "string",
    )
  );
}

const CACHED_OUTBOX_STATUSES: ReadonlySet<string> = new Set<string>([
  "pending",
  "in_flight",
  "conflict",
  "blocked_by_dependency",
  "acked",
  "conflicted",
  "rejected",
  "discarded",
  "blocked",
]);

function isValidCachedOutboxStatus(value: unknown): boolean {
  return (
    parseOutboxMutationStatus(value) ||
    (typeof value === "string" && CACHED_OUTBOX_STATUSES.has(value))
  );
}

function isValidOutboxRecord(value: unknown): value is OutboxMutationRecord {
  return (
    isPlainRecord(value) &&
    typeof value.mutationId === "string" &&
    typeof value.clientSeq === "number" &&
    typeof value.partitionKey === "string" &&
    isValidCachedOutboxStatus(value.status) &&
    isPlainRecord(value.op) &&
    SYNC_OP_NAMES.is(value.op.op)
  );
}

function decodeCachedSingleResult(raw: unknown): EnqueueWithProjectionResult {
  if (
    !isPlainRecord(raw) ||
    !isValidOutboxRecord(raw.record) ||
    !isValidEntityRefList(raw.appliedEntities) ||
    !isValidEntityRefList(raw.deletedEntities)
  ) {
    throw new Error("Invalid cached EnqueueWithProjectionResult in RPC dedup ledger");
  }
  return {
    record: raw.record,
    appliedEntities: raw.appliedEntities,
    deletedEntities: raw.deletedEntities,
  };
}

function decodeCachedGroupResult(raw: unknown): EnqueueGroupWithProjectionResult {
  if (
    !isPlainRecord(raw) ||
    !Array.isArray(raw.records) ||
    !raw.records.every(isValidOutboxRecord) ||
    !isValidEntityRefList(raw.appliedEntities) ||
    !isValidEntityRefList(raw.deletedEntities)
  ) {
    throw new Error("Invalid cached EnqueueGroupWithProjectionResult in RPC dedup ledger");
  }
  return {
    records: raw.records,
    appliedEntities: raw.appliedEntities,
    deletedEntities: raw.deletedEntities,
  };
}

async function runDirectRpcDedup<T>(
  ledger: RpcDedupLedger,
  input: {
    readonly requestId?: string | undefined;
    readonly sessionGeneration?: number | undefined;
    readonly sentAtMs?: number | undefined;
  },
  nowMs: number,
  execute: () => Promise<T>,
  decodeResult: (raw: unknown) => T,
): Promise<T> {
  if (!input.requestId) {
    return execute();
  }
  const outcome = await executeWithRpcDedupLedger(ledger, {
    requestId: input.requestId,
    ...(input.sessionGeneration !== undefined
      ? { sessionGeneration: input.sessionGeneration }
      : {}),
    sentAtMs: input.sentAtMs ?? nowMs,
    retentionMs: DEFAULT_RPC_DEDUP_RETENTION_MS,
    nowMs,
    decodeResult,
    execute,
  });
  return outcome.result;
}

export async function enqueueSingleMutationWithProjectionForContext(
  ctx: EngineRuntimeContext,
  input: EnqueueMutationWithProjectionInput,
): Promise<EnqueueWithProjectionResult> {
  const nowIso = ctx.nowIso();
  const nowMs = ctx.now();
  if (!ctx.state.isLeader && ctx.tabRpcForwarder) {
    const forwarded = {
      clientId: ctx.clientId,
      op: input.op,
      projection: input.projection,
      groupId: input.groupId,
      nowIso,
      nowMs,
      requestId: input.requestId,
      ...(input.followUpMutationId ? { followUpMutationId: input.followUpMutationId } : {}),
      ...(input.sessionGeneration !== undefined
        ? { sessionGeneration: input.sessionGeneration }
        : {}),
      ...(input.sentAtMs !== undefined ? { sentAtMs: input.sentAtMs } : {}),
    };
    return ctx.tabRpcForwarder.enqueueMutationWithProjection(forwarded);
  }
  const hasProj = hasAtomicReplicaProjection(input.projection);
  if (ctx.runAtomicWriteTx) {
    return ctx.runAtomicWriteTx(async (tx) =>
      runDirectRpcDedup(
        tx.outbox,
        input,
        nowMs,
        async (): Promise<EnqueueWithProjectionResult> => {
          const record = await enqueueWithCompaction(tx.outbox, {
            clientId: ctx.clientId,
            op: input.op,
            nowIso,
            nowMs,
            groupId: input.groupId,
          });
          if (!hasProj) return { record, appliedEntities: [], deletedEntities: [] };
          const applyRes = await tx.replica.applyEntriesMonotonic(
            input.projection.puts ?? [],
            input.projection.deletes,
            input.projection.metaUpdate,
          );
          return {
            record,
            appliedEntities: applyRes.appliedEntities,
            deletedEntities: applyRes.deletedEntities,
          };
        },
        decodeCachedSingleResult,
      ),
    );
  }

  // Non-atomic fallback: hosts that do not provide `runAtomicWriteTx` cannot join the Replica
  // projection and Outbox write in one transaction. Dedup lookup/recording still fails closed
  // before any mutation is enqueued, and `enqueueWithCompaction` keeps its own Outbox transaction.
  return runDirectRpcDedup(
    ctx.outboxStore,
    input,
    nowMs,
    async (): Promise<EnqueueWithProjectionResult> => {
      const record = await enqueueWithCompaction(ctx.outboxStore, {
        clientId: ctx.clientId,
        op: input.op,
        nowIso,
        nowMs,
        groupId: input.groupId,
      });
      if (!hasProj) return { record, appliedEntities: [], deletedEntities: [] };
      const targetReplica = ctx.rawReplicaStore ?? ctx.replicaStore;
      const applyRes = await targetReplica.applyEntriesMonotonic(
        input.projection.puts ?? [],
        input.projection.deletes,
        input.projection.metaUpdate,
      );
      return {
        record,
        appliedEntities: applyRes.appliedEntities,
        deletedEntities: applyRes.deletedEntities,
      };
    },
    decodeCachedSingleResult,
  );
}

export async function enqueueMutationGroupWithProjectionForContext(
  ctx: EngineRuntimeContext,
  input: EnqueueMutationGroupWithProjectionInput,
): Promise<EnqueueGroupWithProjectionResult> {
  const atomicity = input.atomicity ?? "atomic";
  if (atomicity === "outline_sequence" && (input.ops.length === 0 || input.groupId !== undefined)) {
    throw new Error("An outline sequence needs operations and cannot specify a groupId");
  }
  if (atomicity === "independent" && input.groupId !== undefined) {
    throw new Error("Independent mutation batch cannot specify a groupId");
  }
  assertValidSyncGroupId(input.groupId, "Atomic mutation groupId");
  const hasProj = hasAtomicReplicaProjection(input.projection);
  if (input.ops.length === 0 && !hasProj) {
    return { records: [], appliedEntities: [], deletedEntities: [] };
  }
  const nowIso = ctx.nowIso();
  const nowMs = ctx.now();
  if (!ctx.state.isLeader && ctx.tabRpcForwarder) {
    const forwarded = {
      clientId: ctx.clientId,
      ops: input.ops,
      atomicity,
      projection: input.projection,
      groupId: input.groupId,
      nowIso,
      nowMs,
      requestId: input.requestId,
      ...(input.sessionGeneration !== undefined
        ? { sessionGeneration: input.sessionGeneration }
        : {}),
      ...(input.sentAtMs !== undefined ? { sentAtMs: input.sentAtMs } : {}),
    };
    return ctx.tabRpcForwarder.enqueueMutationGroupWithProjection(forwarded);
  }
  if (ctx.runAtomicWriteTx) {
    return ctx.runAtomicWriteTx(async (tx) =>
      runDirectRpcDedup(
        tx.outbox,
        input,
        nowMs,
        async (): Promise<EnqueueGroupWithProjectionResult> => {
          const records =
            input.ops.length > 0
              ? await enqueueGroupWithCompaction(tx.outbox, {
                  clientId: ctx.clientId,
                  ops: input.ops,
                  atomicity,
                  groupId: input.groupId,
                  nowIso,
                  nowMs,
                })
              : [];
          if (!hasProj) return { records, appliedEntities: [], deletedEntities: [] };
          const applyRes = await tx.replica.applyEntriesMonotonic(
            input.projection.puts ?? [],
            input.projection.deletes,
            input.projection.metaUpdate,
          );
          return {
            records,
            appliedEntities: applyRes.appliedEntities,
            deletedEntities: applyRes.deletedEntities,
          };
        },
        decodeCachedGroupResult,
      ),
    );
  }

  // Non-atomic fallback boundary: see the single-mutation counterpart above.
  return runDirectRpcDedup(
    ctx.outboxStore,
    input,
    nowMs,
    async (): Promise<EnqueueGroupWithProjectionResult> => {
      const records =
        input.ops.length > 0
          ? await enqueueGroupWithCompaction(ctx.outboxStore, {
              clientId: ctx.clientId,
              ops: input.ops,
              atomicity,
              groupId: input.groupId,
              nowIso,
              nowMs,
            })
          : [];
      if (!hasProj) return { records, appliedEntities: [], deletedEntities: [] };
      const targetReplica = ctx.rawReplicaStore ?? ctx.replicaStore;
      const applyRes = await targetReplica.applyEntriesMonotonic(
        input.projection.puts ?? [],
        input.projection.deletes,
        input.projection.metaUpdate,
      );
      return {
        records,
        appliedEntities: applyRes.appliedEntities,
        deletedEntities: applyRes.deletedEntities,
      };
    },
    decodeCachedGroupResult,
  );
}

export async function enqueueSingleMutationForContext(
  ctx: EngineRuntimeContext,
  input: {
    readonly op: SyncMutationOp;
    readonly groupId?: string | undefined;
    readonly requestId?: string | undefined;
    readonly sessionGeneration?: number | undefined;
    readonly sentAtMs?: number | undefined;
  },
): Promise<OutboxMutationRecord> {
  const nowIso = ctx.nowIso();
  const nowMs = ctx.now();
  if (!ctx.state.isLeader && ctx.tabRpcForwarder) {
    const forwarded = {
      clientId: ctx.clientId,
      op: input.op,
      groupId: input.groupId,
      nowIso,
      nowMs,
      requestId: input.requestId,
      ...(input.sessionGeneration !== undefined
        ? { sessionGeneration: input.sessionGeneration }
        : {}),
      ...(input.sentAtMs !== undefined ? { sentAtMs: input.sentAtMs } : {}),
    };
    return ctx.tabRpcForwarder.enqueueMutation(forwarded);
  }
  return enqueueWithCompaction(ctx.outboxStore, {
    clientId: ctx.clientId,
    op: input.op,
    nowIso,
    nowMs,
    groupId: input.groupId,
  });
}

export function bufferLocalDraftContent(
  ctx: EngineRuntimeContext,
  pendingLocalDrafts: Map<DocumentId, PendingDraftEntry>,
  timers: EngineTimerController,
  input: EnqueueDraftContentInput,
): void {
  const prev = pendingLocalDrafts.get(input.documentId);
  const extracted = extractReferencedAttachmentIds(input.contentMarkdown);
  const mergedRefs = [
    ...new Set([
      ...(prev?.referencedAttachmentIds ?? []),
      ...(input.referencedAttachmentIds ?? []),
      ...extracted,
    ]),
  ];
  pendingLocalDrafts.set(input.documentId, {
    documentId: input.documentId,
    baseVersion: prev ? prev.baseVersion : input.baseVersion,
    ...(prev?.baseContentSha256 !== undefined || input.baseContentSha256 !== undefined
      ? { baseContentSha256: prev?.baseContentSha256 ?? input.baseContentSha256 }
      : {}),
    contentMarkdown: input.contentMarkdown,
    referencedAttachmentIds: mergedRefs,
  });

  timers.clearDraftTimer();

  if (ctx.localDebounceMs <= 0) {
    void ctx.flushLocalDraftsNow().catch((err) => {
      void ctx.recordDiagnostic(
        "error",
        "storage",
        `Draft flush failed: ${extractErrorMessage(err)}`,
      );
    });
    return;
  }

  timers.draftDebounceTimer = setTimeout(() => {
    timers.draftDebounceTimer = null;
    void ctx.flushLocalDraftsNow().catch((err) => {
      void ctx.recordDiagnostic(
        "error",
        "storage",
        `Debounced draft flush failed: ${extractErrorMessage(err)}`,
      );
    });
  }, ctx.localDebounceMs);
}

async function resolveDraftBaseContentSha256(
  ctx: EngineRuntimeContext,
  draft: PendingDraftEntry,
): Promise<string> {
  if (draft.baseContentSha256 && draft.baseContentSha256.length > 0) {
    return draft.baseContentSha256;
  }
  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    draft.documentId,
  );
  if (
    existing?.oversize === true &&
    isPlainRecord(existing.data) &&
    typeof existing.data.contentMarkdown === "string"
  ) {
    return sha256Hex(existing.data.contentMarkdown);
  }
  if (typeof existing?.contentSha256 === "string" && existing.contentSha256.length > 0) {
    return existing.contentSha256;
  }
  if (existing && isPlainRecord(existing.data)) {
    if (typeof existing.data.contentSha256 === "string" && existing.data.contentSha256.length > 0) {
      return existing.data.contentSha256;
    }
    if (typeof existing.data.contentMarkdown === "string") {
      return sha256Hex(existing.data.contentMarkdown);
    }
  }
  return sha256Hex("");
}

export async function drainLocalDraftsToOutbox(
  ctx: EngineRuntimeContext,
  pendingLocalDrafts: Map<DocumentId, PendingDraftEntry>,
  timers: EngineTimerController,
): Promise<void> {
  timers.clearDraftTimer();
  if (pendingLocalDrafts.size === 0) {
    return;
  }
  const entries = [...pendingLocalDrafts.entries()];

  await ctx.serializeOutboxOp(async () => {
    for (const [documentId, draft] of entries) {
      const baseContentSha256 = await resolveDraftBaseContentSha256(ctx, draft);
      await enqueueSingleMutationForContext(ctx, {
        op: {
          op: "prose.patch",
          documentId: draft.documentId,
          baseVersion: draft.baseVersion,
          baseContentSha256,
          contentMarkdown: draft.contentMarkdown,
          contentSha256: sha256Hex(draft.contentMarkdown),
          referencedAttachmentIds: [...draft.referencedAttachmentIds],
        },
      });
      // Delete only after the durable outbox write succeeded; a newer draft buffered while this
      // write was in flight keeps its own map entry and is drained on the next flush.
      if (pendingLocalDrafts.get(documentId) === draft) {
        pendingLocalDrafts.delete(documentId);
      }
    }
  });

  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

export async function stageOfflineAttachmentToOutbox(
  ctx: EngineRuntimeContext,
  input: StageOfflineAttachmentInput,
): Promise<StageOfflineAttachmentResult> {
  const attachmentId = createClientDeterministicId(ID_PREFIXES.attachment);
  const sha256 = sha256Hex(input.bytes);
  const aliases = buildAliasMap(await ctx.outboxStore.listAliases());
  const resolvedDocId =
    input.documentId !== null
      ? asDocumentId(aliases.get(input.documentId) ?? input.documentId)
      : null;
  const copy = new Uint8Array(input.bytes.byteLength);
  copy.set(input.bytes);

  await ctx.outboxStore.putPendingBlob({
    attachmentId,
    documentId: resolvedDocId,
    filename: input.filename,
    mimeType: input.mimeType,
    byteSize: copy.byteLength,
    sha256,
    bytes: copy,
    status: "pending_upload",
    createdAt: ctx.nowIso(),
    orphanedAt: null,
  });
  await ctx.refreshState();
  ctx.schedulePushOrPoke();

  return {
    attachmentId,
    downloadUrl: `/api/v1/attachments/${attachmentId}/download`,
    sha256,
  };
}
