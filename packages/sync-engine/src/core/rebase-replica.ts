import {
  asDocumentId,
  asSpaceId,
  isPlainRecord,
  type DocumentId,
  type PdfAnnotation,
  type SyncEntityType,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import type { EntityDeleteRef, LocalReplicaStore, StoredSyncEntity } from "../types/index.ts";
import { inferSyncEntityTypeFromOp } from "./alias-rewriter.ts";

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

export async function applySettledEntityToReplica(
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
