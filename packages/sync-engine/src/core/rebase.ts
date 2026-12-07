import {
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asTemplateId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  markdownToPlainText,
  mergeMarkdownSafely,
  sha256Hex,
  type DocumentId,
  type HighlightId,
  type OutlineNodeId,
  type PdfAnnotation,
  type SavedViewId,
  type SpaceId,
  type SyncEntityType,
  type SyncMutationOp,
  type SyncOutlineBatchOperation,
  type SyncPushMutationResult,
  type TemplateId,
} from "@inkade/core";
import type {
  ActiveEditorRebaseEvent,
  AutoMergeReviewRecord,
  ClientAliasMapping,
  EntityDeleteRef,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxMutationRecord,
  StoredSyncEntity,
} from "../types.ts";
import { derivePartitionKey } from "./partitioner.ts";

/**
 * Server rejection codes that will never succeed on retry (bad payload, gone entity,
 * missing permission, dead session). Everything else is treated as transient.
 * Kept aligned with `ERROR_HTTP_STATUS` in `@inkade/core`.
 */
const PERMANENT_REJECTION_ERROR_CODES: ReadonlySet<string> = new Set([
  "UNAUTHORIZED",
  "SESSION_EXPIRED",
  "TOKEN_REVOKED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_ERROR",
  "CONFLICT",
  "VERSION_CONFLICT",
  "INVALID_PARENT_CYCLE",
  "SECTION_NOT_FOUND",
  "HARD_DELETE_BLOCKED",
]);

export interface SettlePushResultInput {
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly mutation: OutboxMutationRecord;
  readonly result: SyncPushMutationResult;
  readonly nowIso: string;
}

export interface SettlePushResultOutcome {
  readonly status: SyncPushMutationResult["status"];
  readonly editorRebase?: ActiveEditorRebaseEvent | undefined;
  readonly redirectAlias?:
    | {
        readonly entityType: SyncEntityType;
        readonly oldId: string;
        readonly canonicalId: string;
      }
    | undefined;
  readonly searchUpsertDoc?: Record<string, unknown> | undefined;
  readonly searchDeleteDocId?: DocumentId | undefined;
  readonly blockedMutationIds?: readonly string[] | undefined;
}

export function buildAliasMap(aliases: readonly ClientAliasMapping[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of aliases) {
    map.set(entry.clientEntityId, entry.canonicalEntityId);
  }
  return map;
}

function resolveAliasedString(aliases: ReadonlyMap<string, string>, raw: string): string {
  let current = raw;
  const visited = new Set<string>();
  while (aliases.has(current) && !visited.has(current)) {
    visited.add(current);
    const next = aliases.get(current);
    if (next === undefined) break;
    current = next;
  }
  return current;
}

function resolveDocId(aliases: ReadonlyMap<string, string>, id: DocumentId): DocumentId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asDocumentId(resolved);
}

function resolveSpaceId(aliases: ReadonlyMap<string, string>, id: SpaceId): SpaceId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asSpaceId(resolved);
}

function resolveOutlineNodeId(
  aliases: ReadonlyMap<string, string>,
  id: OutlineNodeId,
): OutlineNodeId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asOutlineNodeId(resolved);
}

function resolveHighlightId(
  aliases: ReadonlyMap<string, string>,
  id: HighlightId,
): HighlightId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asHighlightId(resolved);
}

function resolveTemplateId(aliases: ReadonlyMap<string, string>, id: TemplateId): TemplateId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asTemplateId(resolved);
}

function resolveSavedViewId(aliases: ReadonlyMap<string, string>, id: SavedViewId): SavedViewId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asSavedViewId(resolved);
}

function rewriteOutlineSubOp(
  subOp: SyncOutlineBatchOperation,
  aliases: ReadonlyMap<string, string>,
): SyncOutlineBatchOperation {
  const nextDocId = subOp.documentId !== undefined ? resolveDocId(aliases, subOp.documentId) : undefined;
  switch (subOp.op) {
    case "create": {
      const nextId = subOp.id !== undefined ? resolveOutlineNodeId(aliases, subOp.id) : undefined;
      const nextParent =
        subOp.parentNodeId !== undefined && subOp.parentNodeId !== null
          ? resolveAliasedString(aliases, subOp.parentNodeId)
          : subOp.parentNodeId;
      const nextAfter =
        subOp.afterNodeId !== undefined && subOp.afterNodeId !== null
          ? resolveAliasedString(aliases, subOp.afterNodeId)
          : subOp.afterNodeId;
      const nextBefore =
        subOp.beforeNodeId !== undefined && subOp.beforeNodeId !== null
          ? resolveAliasedString(aliases, subOp.beforeNodeId)
          : subOp.beforeNodeId;
      const nextMirror =
        subOp.mirrorOfNodeId !== undefined && subOp.mirrorOfNodeId !== null
          ? resolveAliasedString(aliases, subOp.mirrorOfNodeId)
          : subOp.mirrorOfNodeId;
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        ...(nextId !== undefined ? { id: nextId } : {}),
        parentNodeId: nextParent ?? null,
        ...(nextAfter !== undefined ? { afterNodeId: nextAfter } : {}),
        ...(nextBefore !== undefined ? { beforeNodeId: nextBefore } : {}),
        ...(nextMirror !== undefined ? { mirrorOfNodeId: nextMirror } : {}),
      };
    }
    case "update": {
      const nextMirror =
        subOp.mirrorOfNodeId !== undefined && subOp.mirrorOfNodeId !== null
          ? resolveAliasedString(aliases, subOp.mirrorOfNodeId)
          : subOp.mirrorOfNodeId;
      const nextRolledOver =
        subOp.rolledOverToDocId !== undefined && subOp.rolledOverToDocId !== null
          ? resolveDocId(aliases, subOp.rolledOverToDocId)
          : subOp.rolledOverToDocId;
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        nodeId: resolveOutlineNodeId(aliases, subOp.nodeId),
        ...(nextMirror !== undefined ? { mirrorOfNodeId: nextMirror } : {}),
        ...(nextRolledOver !== undefined ? { rolledOverToDocId: nextRolledOver } : {}),
      };
    }
    case "move": {
      const nextParent =
        subOp.parentNodeId !== null ? resolveAliasedString(aliases, subOp.parentNodeId) : null;
      const nextAfter =
        subOp.afterNodeId !== undefined && subOp.afterNodeId !== null
          ? resolveAliasedString(aliases, subOp.afterNodeId)
          : subOp.afterNodeId;
      const nextBefore =
        subOp.beforeNodeId !== undefined && subOp.beforeNodeId !== null
          ? resolveAliasedString(aliases, subOp.beforeNodeId)
          : subOp.beforeNodeId;
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        nodeId: resolveOutlineNodeId(aliases, subOp.nodeId),
        parentNodeId: nextParent,
        ...(nextAfter !== undefined ? { afterNodeId: nextAfter } : {}),
        ...(nextBefore !== undefined ? { beforeNodeId: nextBefore } : {}),
      };
    }
    case "delete":
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        nodeId: resolveOutlineNodeId(aliases, subOp.nodeId),
      };
  }
}

/**
 * Rewrites entity IDs inside any `SyncMutationOp` using a `clientEntityId -> canonicalEntityId` map.
 */
export function rewriteOpWithAliases(
  op: SyncMutationOp,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  if (aliases.size === 0) return op;

  switch (op.kind) {
    case "document.create":
      return {
        ...op,
        entityId: resolveDocId(aliases, op.entityId),
        input: {
          ...op.input,
          spaceId: resolveSpaceId(aliases, op.input.spaceId),
        },
      };
    case "document.update_content":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
      return {
        ...op,
        entityId: resolveDocId(aliases, op.entityId),
      };
    case "document.patch_meta":
      return {
        ...op,
        entityId: resolveDocId(aliases, op.entityId),
        patch: {
          ...op.patch,
          ...(op.patch.spaceId !== undefined
            ? { spaceId: resolveSpaceId(aliases, op.patch.spaceId) }
            : {}),
        },
      };
    case "outline.batch":
      return {
        ...op,
        entityId: resolveDocId(aliases, op.entityId),
        operations: op.operations.map((subOp) => rewriteOutlineSubOp(subOp, aliases)),
      };
    case "daily.append":
      return {
        ...op,
        entityId: resolveAliasedString(aliases, op.entityId),
        nodeId: resolveOutlineNodeId(aliases, op.nodeId),
        input: {
          ...op.input,
          ...(op.input.parentNodeId !== undefined
            ? {
                parentNodeId:
                  op.input.parentNodeId !== null
                    ? resolveOutlineNodeId(aliases, op.input.parentNodeId)
                    : null,
              }
            : {}),
        },
      };
    case "highlight.create":
    case "highlight.patch":
    case "highlight.delete":
      return {
        ...op,
        entityId: resolveHighlightId(aliases, op.entityId),
        documentId: resolveDocId(aliases, op.documentId),
      };
    case "highlight_comment.create":
    case "highlight_comment.delete":
      return {
        ...op,
        highlightId: resolveHighlightId(aliases, op.highlightId),
        documentId: resolveDocId(aliases, op.documentId),
      };
    case "space.upsert":
      return {
        ...op,
        entityId: resolveSpaceId(aliases, op.entityId),
        input: {
          ...op.input,
          ...(op.input.parentId !== undefined
            ? {
                parentId:
                  op.input.parentId !== null
                    ? resolveSpaceId(aliases, op.input.parentId)
                    : null,
              }
            : {}),
        },
      };
    case "space.archive":
    case "space.delete":
      return {
        ...op,
        entityId: resolveSpaceId(aliases, op.entityId),
      };
    case "space_property_schema.upsert":
      return {
        ...op,
        ...(op.spaceId !== undefined ? { spaceId: resolveSpaceId(aliases, op.spaceId) } : {}),
        ...(op.templateId !== undefined
          ? { templateId: resolveTemplateId(aliases, op.templateId) }
          : {}),
      };
    case "document_template.upsert":
    case "document_template.delete":
      return {
        ...op,
        entityId: resolveTemplateId(aliases, op.entityId),
      };
    case "saved_view.upsert": {
      const filter = op.input.filter;
      const nextFilter = filter
        ? {
            ...filter,
            ...(filter.spaceId !== undefined
              ? { spaceId: resolveSpaceId(aliases, filter.spaceId) }
              : {}),
            ...(filter.taskFilter
              ? {
                  taskFilter: {
                    ...filter.taskFilter,
                    ...(filter.taskFilter.spaceId !== undefined
                      ? { spaceId: resolveSpaceId(aliases, filter.taskFilter.spaceId) }
                      : {}),
                  },
                }
              : {}),
          }
        : undefined;
      return {
        ...op,
        entityId: resolveSavedViewId(aliases, op.entityId),
        input: {
          ...op.input,
          ...(nextFilter !== undefined ? { filter: nextFilter } : {}),
        },
      };
    }
    case "saved_view.delete":
      return {
        ...op,
        entityId: resolveSavedViewId(aliases, op.entityId),
      };
    case "preferences.patch":
      return op;
    case "pdf_annotation.upsert":
      return {
        ...op,
        documentId: resolveDocId(aliases, op.documentId),
        ...(op.noteNodeId !== undefined
          ? { noteNodeId: resolveOutlineNodeId(aliases, op.noteNodeId) }
          : {}),
      };
    case "pdf_annotation.delete":
      return {
        ...op,
        documentId: resolveDocId(aliases, op.documentId),
      };
  }
}

/**
 * Maps a `SyncMutationOp` variant to its canonical `SyncEntityType`.
 */
export function inferSyncEntityTypeFromOp(op: SyncMutationOp): SyncEntityType {
  switch (op.kind) {
    case "document.create":
    case "document.update_content":
    case "document.patch_meta":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
    case "outline.batch":
    case "daily.append":
      return "document";
    case "highlight.create":
    case "highlight.patch":
    case "highlight.delete":
      return "document_highlight";
    case "highlight_comment.create":
    case "highlight_comment.delete":
      return "highlight_comment";
    case "space.upsert":
    case "space.archive":
    case "space.delete":
      return "space";
    case "space_property_schema.upsert":
      return "space_property_schema";
    case "document_template.upsert":
    case "document_template.delete":
      return "document_template";
    case "saved_view.upsert":
    case "saved_view.delete":
      return "saved_view";
    case "preferences.patch":
      return "user_preferences";
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
      return "document_asset";
  }
}

function extractEntityDataForReplica(
  op: SyncMutationOp,
  result: SyncPushMutationResult,
): {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly data: Record<string, unknown> | null;
  readonly deleted: boolean;
} {
  const entityType = result.entityType ?? inferSyncEntityTypeFromOp(op);
  const rawEntity = result.entity;

  if (op.kind === "markdown_task.patch" && isPlainRecord(rawEntity)) {
    const doc = isPlainRecord(rawEntity.document) ? rawEntity.document : null;
    const docId =
      typeof doc?.id === "string"
        ? doc.id
        : (result.canonicalDocumentId ?? result.canonicalEntityId ?? op.entityId);
    return {
      entityType: "document",
      entityId: docId,
      data: doc,
      deleted: false,
    };
  }

  if (
    op.kind === "document.trash" ||
    op.kind === "highlight.delete" ||
    op.kind === "highlight_comment.delete" ||
    op.kind === "space.delete" ||
    op.kind === "document_template.delete" ||
    op.kind === "saved_view.delete"
  ) {
    return {
      entityType,
      entityId: result.canonicalEntityId ?? op.entityId,
      data: null,
      deleted: true,
    };
  }

  const data = isPlainRecord(rawEntity) ? rawEntity : null;
  const trashedAt = data?.trashedAt;
  if (entityType === "document" && typeof trashedAt === "string" && trashedAt.length > 0) {
    return {
      entityType,
      entityId: result.canonicalDocumentId ?? result.canonicalEntityId ?? op.entityId,
      data: null,
      deleted: true,
    };
  }

  const entityId =
    result.canonicalEntityId ??
    result.canonicalDocumentId ??
    (typeof data?.id === "string" ? data.id : op.entityId);

  return {
    entityType,
    entityId,
    data,
    deleted: false,
  };
}

async function applySettledEntityToReplica(
  replicaStore: LocalReplicaStore,
  op: SyncMutationOp,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<{
  readonly searchUpsertDoc?: Record<string, unknown> | undefined;
  readonly searchDeleteDocId?: DocumentId | undefined;
}> {
  if (op.kind === "pdf_annotation.upsert" || op.kind === "pdf_annotation.delete") {
    const existingAsset = await replicaStore.getEntity<Record<string, unknown>>(
      "document_asset",
      op.assetId,
    );
    if (existingAsset && isPlainRecord(existingAsset.data)) {
      const existingAnns = Array.isArray(existingAsset.data.annotations)
        ? (existingAsset.data.annotations as readonly PdfAnnotation[])
        : [];
      let nextAnns = existingAnns;
      if (op.kind === "pdf_annotation.delete") {
        nextAnns = existingAnns.filter((ann) => ann.id !== op.entityId);
      } else if (isPlainRecord(result.entity)) {
        const upserted = result.entity as unknown as PdfAnnotation;
        const found = existingAnns.some((ann) => ann.id === upserted.id);
        nextAnns = found
          ? existingAnns.map((ann) => (ann.id === upserted.id ? upserted : ann))
          : [...existingAnns, upserted];
      }
      await replicaStore.applyEntriesMonotonic([
        {
          ...existingAsset,
          syncSeq: result.syncSeq ?? existingAsset.syncSeq,
          updatedAt: nowIso,
          data: {
            ...existingAsset.data,
            annotations: nextAnns,
            updatedAt: nowIso,
          },
        },
      ]);
    }
    return {};
  }

  const extracted = extractEntityDataForReplica(op, result);
  if (extracted.deleted) {
    const deletes: EntityDeleteRef[] = [
      { entityType: extracted.entityType, entityId: extracted.entityId },
    ];
    await replicaStore.applyEntriesMonotonic([], deletes);
    if (extracted.entityType === "document") {
      return { searchDeleteDocId: asDocumentId(extracted.entityId) };
    }
    return {};
  }

  if (!extracted.data) {
    return {};
  }

  const data = extracted.data;
  const version = typeof data.version === "number" ? data.version : (result.newVersion ?? null);
  const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : nowIso;
  const spaceId =
    extracted.entityType === "space"
      ? asSpaceId(extracted.entityId)
      : typeof data.spaceId === "string"
        ? asSpaceId(data.spaceId)
        : null;
  const documentId =
    extracted.entityType === "document"
      ? asDocumentId(extracted.entityId)
      : typeof data.documentId === "string"
        ? asDocumentId(data.documentId)
        : null;

  const entry: StoredSyncEntity = {
    key: `${extracted.entityType}:${extracted.entityId}`,
    entityType: extracted.entityType,
    entityId: extracted.entityId,
    spaceId,
    documentId,
    syncSeq: result.syncSeq ?? 0,
    version,
    updatedAt,
    data,
  };

  const applyRes = await replicaStore.applyEntriesMonotonic([entry]);
  if (applyRes.appliedCount > 0 && extracted.entityType === "document") {
    return { searchUpsertDoc: data };
  }
  return {};
}

function createAutoMergeReviewId(): string {
  return `mrev_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

function buildUpdateOpWithContent(
  baseOp: Extract<SyncMutationOp, { kind: "document.update_content" }>,
  contentMarkdown: string,
  baseVersion: number,
): Extract<SyncMutationOp, { kind: "document.update_content" }> {
  return {
    kind: "document.update_content",
    entityId: baseOp.entityId,
    baseVersion,
    contentMarkdown,
    contentSha256: sha256Hex(contentMarkdown),
    ...(baseOp.referencedAttachmentIds !== undefined
      ? { referencedAttachmentIds: baseOp.referencedAttachmentIds }
      : {}),
  };
}

/**
 * Settles one in-flight mutation result using strict cross-DB crash ordering:
 * Step 1 applies the server entity monotonically to `replicaStore`,
 * Step 2 atomically updates/removes/rebases `outboxStore` in a single transaction.
 */
export async function settlePushResult(
  input: SettlePushResultInput,
): Promise<SettlePushResultOutcome> {
  const { replicaStore, outboxStore, mutation, result, nowIso } = input;
  let searchUpsertDoc: Record<string, unknown> | undefined;
  let searchDeleteDocId: DocumentId | undefined;

  // STEP 1: Write Replica FIRST with monotonic guard before mutating Outbox.
  if (
    (result.status === "applied" ||
      result.status === "merged" ||
      result.status === "redirected") &&
    (result.entity !== undefined ||
      mutation.op.kind === "document.trash" ||
      mutation.op.kind === "highlight.delete" ||
      mutation.op.kind === "highlight_comment.delete" ||
      mutation.op.kind === "space.delete" ||
      mutation.op.kind === "document_template.delete" ||
      mutation.op.kind === "saved_view.delete")
  ) {
    const replicaOutcome = await applySettledEntityToReplica(
      replicaStore,
      mutation.op,
      result,
      nowIso,
    );
    searchUpsertDoc = replicaOutcome.searchUpsertDoc;
    searchDeleteDocId = replicaOutcome.searchDeleteDocId;
  }

  let editorRebase: ActiveEditorRebaseEvent | undefined;
  let redirectAlias: SettlePushResultOutcome["redirectAlias"];
  let blockedMutationIds: string[] | undefined;

  // STEP 2: Atomic single-tx Outbox settlement.
  await outboxStore.runAtomicOutboxTx(async (tx) => {
    const all = (await tx.getAllMutations()).sort((a, b) => a.clientSeq - b.clientSeq);

    switch (result.status) {
      case "applied": {
        await tx.deleteMutation(mutation.mutationId);
        for (const m of all) {
          if (m.mutationId === mutation.mutationId) continue;
          let changed = false;
          let nextDependsOn = m.dependsOn;
          if (m.dependsOn.includes(mutation.mutationId)) {
            nextDependsOn = m.dependsOn.filter((id) => id !== mutation.mutationId);
            changed = true;
          }
          let nextOp = m.op;
          let nextDerived = m.derivedFromMutationId;
          if (
            m.status === "pending" &&
            m.derivedFromMutationId === mutation.mutationId &&
            m.op.kind === "document.update_content" &&
            result.newVersion !== undefined
          ) {
            nextOp = {
              ...m.op,
              baseVersion: result.newVersion,
            };
            nextDerived = null;
            changed = true;
          }
          if (changed) {
            await tx.putMutation({
              ...m,
              dependsOn: nextDependsOn,
              derivedFromMutationId: nextDerived,
              op: nextOp,
              updatedAt: nowIso,
            });
          }
        }
        return;
      }

      case "redirected": {
        await tx.deleteMutation(mutation.mutationId);
        const entityType = result.entityType ?? inferSyncEntityTypeFromOp(mutation.op);
        const oldId = mutation.op.entityId;
        const canonicalId = result.canonicalDocumentId ?? result.canonicalEntityId;

        if (canonicalId && canonicalId !== oldId) {
          await tx.putAlias(entityType, oldId, canonicalId);
          redirectAlias = { entityType, oldId, canonicalId };
          const aliasMap = new Map<string, string>([[oldId, canonicalId]]);

          let existingPendingUpdateInCanonical:
            | (OutboxMutationRecord & {
                readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
              })
            | undefined;

          for (const m of all) {
            if (m.mutationId === mutation.mutationId) continue;
            if (
              m.status === "pending" &&
              m.op.kind === "document.update_content" &&
              m.op.entityId === canonicalId
            ) {
              existingPendingUpdateInCanonical = m as OutboxMutationRecord & {
                readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
              };
              break;
            }
          }

          for (const m of all) {
            if (m.mutationId === mutation.mutationId) continue;
            const rewrittenOp = rewriteOpWithAliases(m.op, aliasMap);
            const nextPartitionKey = derivePartitionKey(rewrittenOp);
            const nextDependsOn = m.dependsOn.filter((id) => id !== mutation.mutationId);
            const nextDerived =
              m.derivedFromMutationId === mutation.mutationId ? null : m.derivedFromMutationId;

            if (
              existingPendingUpdateInCanonical &&
              m.mutationId !== existingPendingUpdateInCanonical.mutationId &&
              m.status === "pending" &&
              rewrittenOp.kind === "document.update_content" &&
              rewrittenOp.entityId === canonicalId
            ) {
              // Preserve <= 1 pending update_content invariant on redirect merge.
              const mergedRefs = [
                ...new Set([
                  ...(existingPendingUpdateInCanonical.op.referencedAttachmentIds ?? []),
                  ...(rewrittenOp.referencedAttachmentIds ?? []),
                ]),
              ];
              const mergedTarget: OutboxMutationRecord & {
                readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
              } = {
                ...existingPendingUpdateInCanonical,
                op: {
                  ...existingPendingUpdateInCanonical.op,
                  ...(rewrittenOp.contentMarkdown !== undefined
                    ? { contentMarkdown: rewrittenOp.contentMarkdown }
                    : {}),
                  contentSha256: rewrittenOp.contentSha256,
                  ...(mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
                },
                updatedAt: nowIso,
              };
              existingPendingUpdateInCanonical = mergedTarget;
              await tx.putMutation(mergedTarget);
              await tx.deleteMutation(m.mutationId);
              continue;
            }

            await tx.putMutation({
              ...m,
              partitionKey: nextPartitionKey,
              dependsOn: nextDependsOn,
              derivedFromMutationId: nextDerived,
              op: rewrittenOp,
              updatedAt: nowIso,
            });
          }
        } else {
          for (const m of all) {
            if (m.mutationId === mutation.mutationId) continue;
            if (
              m.dependsOn.includes(mutation.mutationId) ||
              m.derivedFromMutationId === mutation.mutationId
            ) {
              await tx.putMutation({
                ...m,
                dependsOn: m.dependsOn.filter((id) => id !== mutation.mutationId),
                derivedFromMutationId:
                  m.derivedFromMutationId === mutation.mutationId ? null : m.derivedFromMutationId,
                updatedAt: nowIso,
              });
            }
          }
        }
        return;
      }

      case "merged": {
        await tx.deleteMutation(mutation.mutationId);
        const entityRecord = isPlainRecord(result.entity) ? result.entity : null;
        const mergedContentMarkdown =
          typeof entityRecord?.contentMarkdown === "string" ? entityRecord.contentMarkdown : "";
        const baseContentSnapshot = mutation.sentContentSnapshot ?? "";
        const baseVersion =
          mutation.op.kind === "document.update_content" ? mutation.op.baseVersion : 1;
        const mergedVersion =
          result.newVersion ??
          (typeof entityRecord?.version === "number" ? entityRecord.version : baseVersion + 1);
        const rawDocId =
          result.canonicalDocumentId ??
          result.mergeReview?.documentId ??
          (mutation.op.kind === "document.update_content" ? mutation.op.entityId : result.entityId);
        const documentId = asDocumentId(rawDocId ?? mutation.op.entityId);
        const orphanedHighlightIds = result.mergeReview?.orphanedHighlightIds ?? [];

        const review: AutoMergeReviewRecord = {
          id: createAutoMergeReviewId(),
          documentId,
          baseVersion,
          mergedVersion,
          baseContentMarkdown: baseContentSnapshot,
          mergedContentMarkdown,
          orphanedHighlightIds,
          mergedAt: result.mergeReview?.mergedAt ?? nowIso,
          dismissed: false,
        };
        await tx.putMergeReview(review);

        editorRebase = {
          documentId,
          expectedBaseSha256: sha256Hex(baseContentSnapshot),
          mergedContentMarkdown,
          mergedVersion,
          orphanedHighlightIds,
        };

        for (const m of all) {
          if (m.mutationId === mutation.mutationId) continue;
          const nextDependsOn = m.dependsOn.filter((id) => id !== mutation.mutationId);

          if (
            m.status === "pending" &&
            m.derivedFromMutationId === mutation.mutationId &&
            m.op.kind === "document.update_content"
          ) {
            const localB = m.op.contentMarkdown ?? "";
            const mergeRes = mergeMarkdownSafely(
              baseContentSnapshot,
              localB,
              mergedContentMarkdown,
            );
            if (mergeRes.status === "merged") {
              await tx.putMutation({
                ...m,
                dependsOn: nextDependsOn,
                derivedFromMutationId: null,
                op: buildUpdateOpWithContent(m.op, mergeRes.mergedMarkdown, mergedVersion),
                updatedAt: nowIso,
              });
            } else {
              await tx.putMutation({
                ...m,
                status: "conflict",
                dependsOn: nextDependsOn,
                derivedFromMutationId: null,
                conflictDetail: {
                  entityId: m.op.entityId,
                  serverVersion: mergedVersion,
                  serverContentMarkdown: mergedContentMarkdown,
                  localContentMarkdown: localB,
                  baseVersion: m.op.baseVersion,
                  reason: mergeRes.reason,
                  detectedAt: nowIso,
                },
                updatedAt: nowIso,
              });
            }
            continue;
          }

          if (m.dependsOn.includes(mutation.mutationId)) {
            await tx.putMutation({
              ...m,
              dependsOn: nextDependsOn,
              updatedAt: nowIso,
            });
          }
        }
        return;
      }

      case "conflict": {
        const conflictInfo = result.conflict;
        const targetEntityId =
          mutation.op.kind === "document.update_content"
            ? mutation.op.entityId
            : asDocumentId(result.canonicalDocumentId ?? mutation.op.entityId);

        const queuedFollowup = all.find(
          (m): m is OutboxMutationRecord & {
            readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
          } =>
            m.mutationId !== mutation.mutationId &&
            m.status === "pending" &&
            m.op.kind === "document.update_content" &&
            m.op.entityId === targetEntityId,
        );

        let localContentMarkdown =
          conflictInfo?.localMarkdown ??
          (mutation.op.kind === "document.update_content"
            ? (mutation.op.contentMarkdown ?? mutation.sentContentSnapshot ?? "")
            : (mutation.sentContentSnapshot ?? ""));

        let nextOp = mutation.op;
        if (nextOp.kind === "document.update_content") {
          const baseMarkdown = queuedFollowup?.op.contentMarkdown ?? localContentMarkdown;
          localContentMarkdown = baseMarkdown;
          const mergedRefs = queuedFollowup
            ? [
                ...new Set([
                  ...(nextOp.referencedAttachmentIds ?? []),
                  ...(queuedFollowup.op.referencedAttachmentIds ?? []),
                ]),
              ]
            : nextOp.referencedAttachmentIds;
          nextOp = {
            kind: "document.update_content",
            entityId: nextOp.entityId,
            baseVersion: nextOp.baseVersion,
            contentMarkdown: localContentMarkdown,
            contentSha256:
              queuedFollowup && queuedFollowup.op.contentMarkdown !== undefined
                ? queuedFollowup.op.contentSha256
                : sha256Hex(localContentMarkdown),
            ...(mergedRefs && mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
          };
        }

        if (queuedFollowup) {
          await tx.deleteMutation(queuedFollowup.mutationId);
        }

        const baseVersion =
          conflictInfo?.baseVersion ??
          (mutation.op.kind === "document.update_content" ? mutation.op.baseVersion : 0);
        const serverVersion = conflictInfo?.serverVersion ?? baseVersion;
        const serverContentMarkdown = conflictInfo?.serverMarkdown ?? "";

        await tx.putMutation({
          ...mutation,
          status: "conflict",
          op: nextOp,
          conflictDetail: {
            entityId: targetEntityId,
            serverVersion,
            serverContentMarkdown,
            localContentMarkdown,
            baseVersion,
            reason: conflictInfo?.reason ?? "conflict",
            detectedAt: nowIso,
          },
          updatedAt: nowIso,
        });
        return;
      }

      case "rejected": {
        const errorCode = result.errorCode ?? "INTERNAL_ERROR";
        const errorMessage = result.errorMessage ?? "Sync mutation rejected by server";
        const retryable = !PERMANENT_REJECTION_ERROR_CODES.has(errorCode);

        await tx.deleteMutation(mutation.mutationId);
        await tx.putDeadLetter({
          mutationId: mutation.mutationId,
          clientId: mutation.clientId,
          clientSeq: mutation.clientSeq,
          partitionKey: mutation.partitionKey,
          dependsOn: mutation.dependsOn,
          op: mutation.op,
          errorCode,
          errorMessage,
          failedAt: nowIso,
          retryable,
        });

        // Compute transitive dependency closure so downstream mutations pause as blocked_by_dependency.
        const blockedIds = new Set<string>([mutation.mutationId]);
        let expanded = true;
        while (expanded) {
          expanded = false;
          for (const m of all) {
            if (m.mutationId === mutation.mutationId || blockedIds.has(m.mutationId)) {
              continue;
            }
            const dependsOnDead =
              m.dependsOn.some((depId) => blockedIds.has(depId)) ||
              (m.derivedFromMutationId !== undefined &&
                m.derivedFromMutationId !== null &&
                blockedIds.has(m.derivedFromMutationId));
            if (dependsOnDead) {
              blockedIds.add(m.mutationId);
              expanded = true;
            }
          }
        }
        blockedIds.delete(mutation.mutationId);
        blockedMutationIds = [...blockedIds];

        for (const m of all) {
          if (!blockedIds.has(m.mutationId)) continue;
          if (m.status === "pending" || m.status === "blocked_by_dependency") {
            await tx.putMutation({
              ...m,
              status: "blocked_by_dependency",
              lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
              lastErrorMessage: `Blocked by dead-lettered dependency ${mutation.mutationId}`,
              updatedAt: nowIso,
            });
          }
        }
        return;
      }
    }
  });

  // Ensure replica entity is updated if local acceptance / contentText needs indexing from fallback
  if (
    searchUpsertDoc &&
    typeof searchUpsertDoc.contentText !== "string" &&
    typeof searchUpsertDoc.contentMarkdown === "string"
  ) {
    searchUpsertDoc = {
      ...searchUpsertDoc,
      contentText: markdownToPlainText(searchUpsertDoc.contentMarkdown),
    };
  }

  return {
    status: result.status,
    ...(editorRebase !== undefined ? { editorRebase } : {}),
    ...(redirectAlias !== undefined ? { redirectAlias } : {}),
    ...(searchUpsertDoc !== undefined ? { searchUpsertDoc } : {}),
    ...(searchDeleteDocId !== undefined ? { searchDeleteDocId } : {}),
    ...(blockedMutationIds !== undefined && blockedMutationIds.length > 0
      ? { blockedMutationIds }
      : {}),
  };
}
