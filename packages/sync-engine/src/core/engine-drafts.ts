import {
  asDocumentId,
  assertValidSyncGroupId,
  createClientDeterministicId,
  ID_PREFIXES,
  ignoreExpectedError,
  isPlainRecord,
  sha256Hex,
  SYNC_OP_NAMES,
  type DocumentId,
  type EntityRef,
  type OpenEntityType,
  type SyncMutationOp,
} from "@inkade/core";
import type {
  AtomicReplicaProjection,
  EnqueueGroupWithProjectionResult,
  EnqueueWithProjectionResult,
  OutboxMutationRecord,
} from "../types/index.ts";
import { buildAliasMap } from "./alias-rewriter.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import { enqueueGroupWithCompaction, enqueueWithCompaction } from "./compactor.ts";
import { extractErrorMessage } from "./engine-helpers.ts";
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

const DIRECT_REQUEST_DEDUP_RETENTION_MS = 5 * 60 * 1000;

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

function isValidOutboxRecord(value: unknown): value is OutboxMutationRecord {
  return (
    isPlainRecord(value) &&
    typeof value.mutationId === "string" &&
    typeof value.clientSeq === "number" &&
    typeof value.partitionKey === "string" &&
    typeof value.status === "string" &&
    isPlainRecord(value.op)
  );
}

function tryDecodeCachedSingleResult(rawJson: string): EnqueueWithProjectionResult | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!isPlainRecord(parsed)) return null;
    if (
      !isValidOutboxRecord(parsed.record) ||
      !isValidEntityRefList(parsed.appliedEntities) ||
      !isValidEntityRefList(parsed.deletedEntities)
    ) {
      return null;
    }
    return {
      record: parsed.record,
      appliedEntities: parsed.appliedEntities,
      deletedEntities: parsed.deletedEntities,
    };
  } catch (error) {
    ignoreExpectedError(error, "parse_invalid");
    return null;
  }
}

function tryDecodeCachedGroupResult(rawJson: string): EnqueueGroupWithProjectionResult | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!isPlainRecord(parsed) || !Array.isArray(parsed.records)) return null;
    if (
      !parsed.records.every(isValidOutboxRecord) ||
      !isValidEntityRefList(parsed.appliedEntities) ||
      !isValidEntityRefList(parsed.deletedEntities)
    ) {
      return null;
    }
    return {
      records: parsed.records,
      appliedEntities: parsed.appliedEntities,
      deletedEntities: parsed.deletedEntities,
    };
  } catch (error) {
    ignoreExpectedError(error, "parse_invalid");
    return null;
  }
}

export async function enqueueSingleMutationWithProjectionForContext(
  ctx: EngineRuntimeContext,
  input: EnqueueMutationWithProjectionInput,
): Promise<EnqueueWithProjectionResult> {
  const nowIso = ctx.nowIso();
  const nowMs = ctx.now();
  if (!ctx.state.isLeader && ctx.tabRpcForwarder) {
    return ctx.tabRpcForwarder.enqueueMutationWithProjection({
      clientId: ctx.clientId,
      op: input.op,
      projection: input.projection,
      groupId: input.groupId,
      nowIso,
      nowMs,
      requestId: input.requestId,
      ...(input.followUpMutationId ? { followUpMutationId: input.followUpMutationId } : {}),
    });
  }
  const hasProj = hasAtomicReplicaProjection(input.projection);
  if (ctx.runAtomicWriteTx) {
    return ctx.runAtomicWriteTx(async (tx) => {
      if (input.requestId && tx.outbox.getRpcDedup) {
        const existing = await tx.outbox.getRpcDedup(input.requestId);
        if (existing && nowMs - existing.createdAt <= DIRECT_REQUEST_DEDUP_RETENTION_MS) {
          const decoded = tryDecodeCachedSingleResult(existing.resultJson);
          if (decoded) return decoded;
        }
      }
      const record = await enqueueWithCompaction(tx.outbox, {
        clientId: ctx.clientId,
        op: input.op,
        nowIso,
        nowMs,
        groupId: input.groupId,
      });
      const finalResult: EnqueueWithProjectionResult = hasProj
        ? await tx.replica
            .applyEntriesMonotonic(
              input.projection.puts ?? [],
              input.projection.deletes,
              input.projection.metaUpdate,
            )
            .then((applyRes) => ({
              record,
              appliedEntities: applyRes.appliedEntities,
              deletedEntities: applyRes.deletedEntities,
            }))
        : { record, appliedEntities: [], deletedEntities: [] };
      if (input.requestId && tx.outbox.putRpcDedup) {
        await tx.outbox.putRpcDedup({
          requestId: input.requestId,
          sessionGeneration: 0,
          resultJson: JSON.stringify(finalResult),
          createdAt: nowMs,
        });
      }
      return finalResult;
    });
  }

  if (input.requestId && ctx.outboxStore.getRpcDedup) {
    const existing = await ctx.outboxStore.getRpcDedup(input.requestId);
    if (existing && nowMs - existing.createdAt <= DIRECT_REQUEST_DEDUP_RETENTION_MS) {
      const decoded = tryDecodeCachedSingleResult(existing.resultJson);
      if (decoded) return decoded;
    }
  }
  const record = await enqueueWithCompaction(ctx.outboxStore, {
    clientId: ctx.clientId,
    op: input.op,
    nowIso,
    nowMs,
    groupId: input.groupId,
  });
  let finalResult: EnqueueWithProjectionResult = { record, appliedEntities: [], deletedEntities: [] };
  if (hasProj) {
    const targetReplica = ctx.rawReplicaStore ?? ctx.replicaStore;
    const applyRes = await targetReplica.applyEntriesMonotonic(
      input.projection.puts ?? [],
      input.projection.deletes,
      input.projection.metaUpdate,
    );
    finalResult = {
      record,
      appliedEntities: applyRes.appliedEntities,
      deletedEntities: applyRes.deletedEntities,
    };
  }
  if (input.requestId && ctx.outboxStore.putRpcDedup) {
    await ctx.outboxStore.putRpcDedup({
      requestId: input.requestId,
      sessionGeneration: 0,
      resultJson: JSON.stringify(finalResult),
      createdAt: nowMs,
    });
  }
  return finalResult;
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
    return ctx.tabRpcForwarder.enqueueMutationGroupWithProjection({
      clientId: ctx.clientId,
      ops: input.ops,
      atomicity,
      projection: input.projection,
      groupId: input.groupId,
      nowIso,
      nowMs,
      requestId: input.requestId,
    });
  }
  if (ctx.runAtomicWriteTx) {
    return ctx.runAtomicWriteTx(async (tx) => {
      if (input.requestId && tx.outbox.getRpcDedup) {
        const existing = await tx.outbox.getRpcDedup(input.requestId);
        if (existing && nowMs - existing.createdAt <= DIRECT_REQUEST_DEDUP_RETENTION_MS) {
          const decoded = tryDecodeCachedGroupResult(existing.resultJson);
          if (decoded) return decoded;
        }
      }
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
      const finalResult: EnqueueGroupWithProjectionResult = hasProj
        ? await tx.replica
            .applyEntriesMonotonic(
              input.projection.puts ?? [],
              input.projection.deletes,
              input.projection.metaUpdate,
            )
            .then((applyRes) => ({
              records,
              appliedEntities: applyRes.appliedEntities,
              deletedEntities: applyRes.deletedEntities,
            }))
        : { records, appliedEntities: [], deletedEntities: [] };
      if (input.requestId && tx.outbox.putRpcDedup) {
        await tx.outbox.putRpcDedup({
          requestId: input.requestId,
          sessionGeneration: 0,
          resultJson: JSON.stringify(finalResult),
          createdAt: nowMs,
        });
      }
      return finalResult;
    });
  }

  if (input.requestId && ctx.outboxStore.getRpcDedup) {
    const existing = await ctx.outboxStore.getRpcDedup(input.requestId);
    if (existing && nowMs - existing.createdAt <= DIRECT_REQUEST_DEDUP_RETENTION_MS) {
      const decoded = tryDecodeCachedGroupResult(existing.resultJson);
      if (decoded) return decoded;
    }
  }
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
  let finalResult: EnqueueGroupWithProjectionResult = {
    records,
    appliedEntities: [],
    deletedEntities: [],
  };
  if (hasProj) {
    const targetReplica = ctx.rawReplicaStore ?? ctx.replicaStore;
    const applyRes = await targetReplica.applyEntriesMonotonic(
      input.projection.puts ?? [],
      input.projection.deletes,
      input.projection.metaUpdate,
    );
    finalResult = {
      records,
      appliedEntities: applyRes.appliedEntities,
      deletedEntities: applyRes.deletedEntities,
    };
  }
  if (input.requestId && ctx.outboxStore.putRpcDedup) {
    await ctx.outboxStore.putRpcDedup({
      requestId: input.requestId,
      sessionGeneration: 0,
      resultJson: JSON.stringify(finalResult),
      createdAt: nowMs,
    });
  }
  return finalResult;
}

export async function enqueueSingleMutationForContext(
  ctx: EngineRuntimeContext,
  input: {
    readonly op: SyncMutationOp;
    readonly groupId?: string | undefined;
    readonly requestId?: string | undefined;
  },
): Promise<OutboxMutationRecord> {
  const nowIso = ctx.nowIso();
  const nowMs = ctx.now();
  if (!ctx.state.isLeader && ctx.tabRpcForwarder) {
    return ctx.tabRpcForwarder.enqueueMutation({
      clientId: ctx.clientId,
      op: input.op,
      groupId: input.groupId,
      nowIso,
      nowMs,
      requestId: input.requestId,
    });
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
