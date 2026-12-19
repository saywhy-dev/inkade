import {
  asSpaceId,
  extractExcerpt,
  isPlainRecord,
  markdownToPlainText,
  sha256Hex,
  type DocumentId,
  type OpenEntityType,
} from "@inkade/core";
import type {
  OutboxMutationRecord,
  OutboxTxContext,
  SyncConflictDetail,
} from "../types/index.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import { deriveConflictDuplicateIds } from "./conflict-duplicate-projection.ts";
import type { DocumentCreateOp } from "./conflict-duplicate-projection.ts";
import { buildSearchDocInputFromRecord } from "./engine-helpers.ts";
import type {
  EngineRuntimeContext,
  ResolveConflictDuplicateInput,
} from "./engine-types.ts";
import { derivePartitionKey } from "./partitioner.ts";
import { blockTransitiveDependentsInTx } from "./rebase-outbox.ts";
import { resolveScopeRootForRecord } from "./rebase-replica.ts";

export function findPendingFollowupUpdate(
  all: readonly OutboxMutationRecord[],
  excludeMutationId: string,
  entityId: DocumentId,
): OutboxMutationRecord | undefined {
  return all.find(
    (m) =>
      m.mutationId !== excludeMutationId &&
      m.status === "pending" &&
      m.op.op === "prose.patch" &&
      m.op.documentId === entityId,
  );
}

export async function projectDocumentMarkdownToReplicaAndSearch(
  ctx: EngineRuntimeContext,
  input: {
    readonly documentId: DocumentId;
    readonly version: number;
    readonly contentMarkdown: string;
    readonly includeExcerpt: boolean;
    readonly nowIso: string;
    readonly forceMonotonicZeroSeq?: boolean | undefined;
  },
): Promise<void> {
  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    input.documentId,
  );
  const baseData = isPlainRecord(existing?.data)
    ? existing.data
    : { id: input.documentId, kind: "article", title: "", tags: [] };
  const nextData: Record<string, unknown> = {
    ...baseData,
    contentMarkdown: input.contentMarkdown,
    contentText: markdownToPlainText(input.contentMarkdown),
    ...(input.includeExcerpt ? { excerpt: extractExcerpt(input.contentMarkdown) } : {}),
    version: input.version,
    updatedAt: input.nowIso,
  };
  await ctx.replicaStore.applyEntriesMonotonic([
    {
      key: `document:${input.documentId}`,
      entityType: "document",
      entityId: input.documentId,
      spaceId: existing?.spaceId ?? null,
      scopeRootType: "document",
      scopeRootId: input.documentId,
      syncSeq: input.forceMonotonicZeroSeq ? 0 : (existing?.syncSeq ?? 0),
      version: input.version,
      updatedAt: input.nowIso,
      data: nextData,
      ...(existing?.oversize ? { oversize: true } : {}),
      contentSha256: sha256Hex(input.contentMarkdown),
    },
  ]);
  const searchDoc = buildSearchDocInputFromRecord(nextData);
  if (searchDoc && ctx.searchIndex) {
    await ctx.searchIndex.upsertDocuments([searchDoc]);
  }
}

export type DocumentPatchConflictField =
  | "title"
  | "spaceId"
  | "archived"
  | "snoozedUntil"
  | "markedUnread"
  | "pinned";

export interface DocumentPatchConflictEntry {
  readonly field: DocumentPatchConflictField;
  readonly localValue: string | boolean | null;
  readonly serverValue: string | boolean | null;
}

function readOptionalBool(val: unknown): boolean | null {
  return typeof val === "boolean" ? val : null;
}

function readOptionalStr(val: unknown): string | null {
  return typeof val === "string" ? val : null;
}

/**
 * Extracts structured metadata/triage field pairs comparing a conflicted `document` `object.patch`
 * against the authoritative server entity snapshot so Web & Mobile render localized diffs without duplication.
 */
export function extractDocumentPatchConflictEntries(
  record: OutboxMutationRecord,
): readonly DocumentPatchConflictEntry[] {
  if (record.op.op !== "object.patch" || record.op.entityType !== "document") {
    return [];
  }
  const patch = record.op.patch;
  const serverEntity =
    record.conflictDetail && isPlainRecord(record.conflictDetail.serverEntity)
      ? record.conflictDetail.serverEntity
      : null;
  const serverTriage =
    serverEntity && isPlainRecord(serverEntity.triage) ? serverEntity.triage : null;
  const entries: DocumentPatchConflictEntry[] = [];

  if (patch.title !== undefined || readOptionalStr(serverEntity?.title) !== null) {
    const serverTitle = readOptionalStr(serverEntity?.title);
    entries.push({
      field: "title",
      localValue: patch.title ?? serverTitle,
      serverValue: serverTitle,
    });
  }
  if (patch.spaceId !== undefined) {
    entries.push({
      field: "spaceId",
      localValue: patch.spaceId,
      serverValue: readOptionalStr(serverEntity?.spaceId),
    });
  }
  if (patch.triagePatch?.archived !== undefined) {
    entries.push({
      field: "archived",
      localValue: patch.triagePatch.archived,
      serverValue: readOptionalBool(serverTriage?.archived),
    });
  }
  if (patch.triagePatch?.snoozedUntil !== undefined) {
    entries.push({
      field: "snoozedUntil",
      localValue: patch.triagePatch.snoozedUntil,
      serverValue: readOptionalStr(serverTriage?.snoozedUntil),
    });
  }
  if (patch.triagePatch?.markedUnread !== undefined) {
    entries.push({
      field: "markedUnread",
      localValue: patch.triagePatch.markedUnread,
      serverValue: readOptionalBool(serverTriage?.markedUnread),
    });
  }
  if (patch.pinned !== undefined) {
    entries.push({
      field: "pinned",
      localValue: patch.pinned,
      serverValue: readOptionalBool(serverEntity?.pinned),
    });
  }
  return entries;
}

export interface ObjectPatchConflictEntry {
  readonly field: string;
  readonly localValue: string | boolean | number | null;
  readonly serverValue: string | boolean | number | null;
}

function toConflictScalar(value: unknown): string | boolean | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * Extracts field-level local vs server comparison entries for any `object.patch` conflict
 * (`document` metadata/triage patches via `extractDocumentPatchConflictEntries`, and generic
 * key/value diffs for `task`, `project`, `object_type`, `user_preferences`, and `custom:*`).
 */
export function extractObjectPatchConflictEntries(
  record: OutboxMutationRecord,
): readonly ObjectPatchConflictEntry[] {
  if (record.op.op !== "object.patch") {
    return [];
  }
  if (record.op.entityType === "document") {
    return extractDocumentPatchConflictEntries(record);
  }
  const patch = isPlainRecord(record.op.patch) ? record.op.patch : {};
  const serverEntity =
    record.conflictDetail && isPlainRecord(record.conflictDetail.serverEntity)
      ? record.conflictDetail.serverEntity
      : null;
  const entries: ObjectPatchConflictEntry[] = [];
  for (const [field, rawLocal] of Object.entries(patch)) {
    if (rawLocal === undefined || field === "expectedVersion") continue;
    entries.push({
      field,
      localValue: toConflictScalar(rawLocal),
      serverValue: toConflictScalar(serverEntity?.[field]),
    });
  }
  return entries;
}

export async function applyConflictServerEntityToReplica(
  ctx: EngineRuntimeContext,
  entityType: OpenEntityType,
  detail: SyncConflictDetail,
  nowIso: string,
): Promise<void> {
  if (!isPlainRecord(detail.serverEntity)) {
    return;
  }
  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    entityType,
    detail.entityId,
  );
  const entity = detail.serverEntity;
  const spaceId =
    typeof entity.spaceId === "string" && entity.spaceId.length > 0
      ? asSpaceId(entity.spaceId)
      : (existing?.spaceId ?? null);
  const version =
    typeof entity.version === "number" ? entity.version : detail.serverVersion;
  const updatedAt =
    typeof entity.updatedAt === "string" && entity.updatedAt.length > 0
      ? entity.updatedAt
      : nowIso;
  const scopeRoot = resolveScopeRootForRecord(
    entityType,
    detail.entityId,
    entity,
    existing
      ? { scopeRootType: existing.scopeRootType, scopeRootId: existing.scopeRootId }
      : null,
  );
  await ctx.replicaStore.applyEntriesMonotonic([
    {
      key: `${entityType}:${detail.entityId}`,
      entityType,
      entityId: detail.entityId,
      spaceId,
      scopeRootType: scopeRoot.scopeRootType,
      scopeRootId: scopeRoot.scopeRootId,
      syncSeq: detail.serverSyncSeq ?? existing?.syncSeq ?? 0,
      version,
      updatedAt,
      data: {
        ...entity,
        id: detail.entityId,
        version,
        updatedAt,
      },
    },
  ]);
}

export async function applyConflictDocumentToReplicaAndSearch(
  ctx: EngineRuntimeContext,
  detail: SyncConflictDetail,
  contentMarkdown: string,
  includeExcerpt: boolean,
  nowIso: string,
): Promise<void> {
  await projectDocumentMarkdownToReplicaAndSearch(ctx, {
    documentId: detail.entityId,
    version: detail.serverVersion,
    contentMarkdown,
    includeExcerpt,
    nowIso,
  });
}

/**
 * Restores a full authoritative server document snapshot (metadata, triage, space, content, and
 * version) onto the local replica + FTS search index when resolving a metadata/triage conflict.
 */
export async function applyConflictServerEntityToReplicaAndSearch(
  ctx: EngineRuntimeContext,
  detail: SyncConflictDetail,
  nowIso: string,
  pendingLocalContentMarkdown?: string,
): Promise<void> {
  if (!isPlainRecord(detail.serverEntity)) {
    await applyConflictDocumentToReplicaAndSearch(
      ctx,
      detail,
      pendingLocalContentMarkdown ?? detail.serverContentMarkdown,
      false,
      nowIso,
    );
    return;
  }
  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    detail.entityId,
  );
  const entity = detail.serverEntity;
  const contentMarkdown =
    pendingLocalContentMarkdown ??
    (typeof entity.contentMarkdown === "string"
      ? entity.contentMarkdown
      : detail.serverContentMarkdown);
  const spaceId =
    typeof entity.spaceId === "string" && entity.spaceId.length > 0
      ? asSpaceId(entity.spaceId)
      : (existing?.spaceId ?? null);
  const version =
    typeof entity.version === "number" ? entity.version : detail.serverVersion;
  const updatedAt =
    typeof entity.updatedAt === "string" && entity.updatedAt.length > 0
      ? entity.updatedAt
      : nowIso;
  const nextData: Record<string, unknown> = {
    ...entity,
    id: detail.entityId,
    contentMarkdown,
    ...(pendingLocalContentMarkdown !== undefined
      ? { contentText: markdownToPlainText(pendingLocalContentMarkdown) }
      : {}),
    version,
    updatedAt,
  };
  await ctx.replicaStore.applyEntriesMonotonic([
    {
      key: `document:${detail.entityId}`,
      entityType: "document",
      entityId: detail.entityId,
      spaceId,
      scopeRootType: "document",
      scopeRootId: detail.entityId,
      syncSeq: detail.serverSyncSeq ?? 0,
      version,
      updatedAt,
      data: nextData,
      ...(existing?.oversize ? { oversize: true } : {}),
      contentSha256: sha256Hex(contentMarkdown),
    },
  ]);
  const searchDoc = buildSearchDocInputFromRecord(nextData);
  if (searchDoc && ctx.searchIndex) {
    await ctx.searchIndex.upsertDocuments([searchDoc]);
  }
}

export interface DuplicateAsNewTxOutcome {
  readonly record: OutboxMutationRecord;
  readonly detail: SyncConflictDetail | null;
  readonly blockedIds: readonly string[];
  readonly nowIso: string;
}

/**
 * The single durable transaction for "save conflict as new document". Reads the latest draft,
 * writes the deterministic-id copy, removes the conflict + followup, and blocks dependents that
 * still target the original document. Any throw rolls back the whole outbox transaction.
 */
export async function duplicateAsNewInTx(params: {
  readonly ctx: EngineRuntimeContext;
  readonly tx: OutboxTxContext;
  readonly all: readonly OutboxMutationRecord[];
  readonly mutationId: string;
  readonly input: ResolveConflictDuplicateInput;
  readonly allocatedSeq: number;
  readonly nowIso: string;
}): Promise<DuplicateAsNewTxOutcome> {
  const { ctx, tx, all, mutationId, input, allocatedSeq, nowIso } = params;
  const { duplicateDocId, duplicateMutationId } = deriveConflictDuplicateIds(mutationId);
  const target = all.find((m) => m.mutationId === mutationId);
  const existingDuplicate = all.find((m) => m.mutationId === duplicateMutationId);

  if (!target || target.status !== "conflict" || !target.conflictDetail) {
    // Idempotent replay: a previous attempt committed the copy but never reported success.
    if (existingDuplicate) {
      return { record: existingDuplicate, detail: null, blockedIds: [], nowIso };
    }
    throw new Error(`Conflict mutation ${mutationId} not found`);
  }

  const detail = target.conflictDetail;
  if (target.op.op === "outline.batch" || Boolean(detail.outline) || input.kind === "outline") {
    throw new Error("Duplicate-as-new is not supported for outline conflicts");
  }
  if (target.op.op === "object.patch" || target.op.op === "object.lifecycle") {
    throw new Error("Duplicate-as-new is not supported for metadata/patch/lifecycle conflicts");
  }
  const followup = findPendingFollowupUpdate(all, target.mutationId, detail.entityId);
  const localContent =
    followup && followup.op.op === "prose.patch"
      ? (followup.op.contentMarkdown ?? detail.localContentMarkdown)
      : detail.localContentMarkdown;
  const referencedAttachmentIds = [
    ...new Set([
      ...extractReferencedAttachmentIds(localContent),
      ...(followup && followup.op.op === "prose.patch"
        ? followup.op.referencedAttachmentIds
        : []),
    ]),
  ];
  const createOp: DocumentCreateOp = {
    op: "object.upsert",
    entityType: "document",
    entityId: duplicateDocId,
    payload: {
      spaceId: input.spaceId,
      kind: input.kind,
      title: input.title,
      contentMarkdown: localContent,
      sourceMeta: { duplicateOf: detail.entityId },
      ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
    },
  };
  const record: OutboxMutationRecord = existingDuplicate ?? {
    mutationId: duplicateMutationId,
    clientId: ctx.clientId,
    clientSeq: allocatedSeq,
    partitionKey: derivePartitionKey(createOp),
    dependsOn: [],
    op: createOp,
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    derivedFromMutationId: mutationId,
  };
  if (!existingDuplicate) {
    await tx.putMutation(record);
  }

  await tx.deleteMutation(target.mutationId);
  if (followup) {
    await tx.deleteMutation(followup.mutationId);
  }

  // Dependents of the discarded original-document conflict still target the original entity, so
  // they cannot be re-pointed at the copy. Pause them (never drop) to keep them recoverable.
  const removedIds = new Set(
    [target.mutationId, followup?.mutationId, record.mutationId].filter(
      (id): id is string => typeof id === "string",
    ),
  );
  const remainingAll = all.filter((m) => !removedIds.has(m.mutationId));
  const blockedIds = await blockTransitiveDependentsInTx(tx, remainingAll, {
    seeds: followup ? [target, followup] : [target],
    nowIso,
    errorCode: "CONFLICT_DUPLICATED_DEPENDENCY",
    errorMessage: `Blocked because upstream conflict mutation ${mutationId} was saved as a new duplicate`,
    includeInFlight: true,
  });

  return { record, detail, blockedIds, nowIso };
}
