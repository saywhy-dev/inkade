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
import { KNOWN_ENTITY_TYPES, UnknownSyncEntityTypeError } from "./engine-helpers.ts";

const DELETE_REPLICA_KINDS = new Set<SyncMutationOp["kind"]>([
  "document.trash",
  "task.delete",
  "project.delete",
  "project_milestone.delete",
  "workflow_state.delete",
  "entity_comment.delete",
  "entity_link.delete",
  "tag.detach",
  "attachment.unbind_entity",
  "entity_property_schema.delete",
  "space.delete",
  "document_template.delete",
  "saved_view.delete",
  "pdf_annotation.delete",
]);

const SCOPE_ROOT_ENTITY_TYPES = new Set<string>([
  "workspace",
  "space",
  "project",
  "document",
  "task",
]);

function asScopeRootType(raw: unknown): SyncEntityType | null {
  return typeof raw === "string" ? (raw as SyncEntityType) : null;
}

export function resolveScopeRootForRecord(
  entityType: SyncEntityType,
  entityId: string,
  data: Record<string, unknown>,
  fallback?: {
    readonly scopeRootType: SyncEntityType | null;
    readonly scopeRootId: string | null;
  } | null,
): { readonly scopeRootType: SyncEntityType | null; readonly scopeRootId: string | null } {
  if (SCOPE_ROOT_ENTITY_TYPES.has(entityType)) {
    return { scopeRootType: entityType, scopeRootId: entityId };
  }
  if (entityType === "document_asset") {
    if (typeof data.companionDocumentId === "string" && data.companionDocumentId.length > 0) {
      return { scopeRootType: "document", scopeRootId: data.companionDocumentId };
    }
    if (typeof data.spaceId === "string" && data.spaceId.length > 0) {
      return { scopeRootType: "space", scopeRootId: data.spaceId };
    }
  }
  if (
    (entityType === "outline_node" || entityType === "document_artifact") &&
    typeof data.documentId === "string"
  ) {
    return { scopeRootType: "document", scopeRootId: data.documentId };
  }
  if (entityType === "project_milestone" && typeof data.projectId === "string") {
    return { scopeRootType: "project", scopeRootId: data.projectId };
  }
  if (
    (entityType === "workflow_state" || entityType === "entity_property_schema") &&
    typeof data.scopeType === "string" &&
    typeof data.scopeId === "string"
  ) {
    return { scopeRootType: asScopeRootType(data.scopeType), scopeRootId: data.scopeId };
  }
  if ((entityType === "task_reminder" || entityType === "focus_session") && typeof data.taskId === "string") {
    return { scopeRootType: "task", scopeRootId: data.taskId };
  }
  if (
    (entityType === "entity_tag" || entityType === "entity_attachment") &&
    typeof data.entityType === "string" &&
    typeof data.entityId === "string"
  ) {
    return { scopeRootType: asScopeRootType(data.entityType), scopeRootId: data.entityId };
  }
  if (entityType === "entity_comment" || entityType === "thread_binding") {
    const targetRec = isPlainRecord(data.target) ? data.target : data;
    if (typeof targetRec.targetType === "string" && typeof targetRec.targetId === "string") {
      return { scopeRootType: asScopeRootType(targetRec.targetType), scopeRootId: targetRec.targetId };
    }
    if (typeof targetRec.entityType === "string" && typeof targetRec.entityId === "string") {
      return { scopeRootType: asScopeRootType(targetRec.entityType), scopeRootId: targetRec.entityId };
    }
  }
  if (entityType === "entity_link" && typeof data.srcType === "string" && typeof data.srcId === "string") {
    return { scopeRootType: asScopeRootType(data.srcType), scopeRootId: data.srcId };
  }
  if (fallback && fallback.scopeRootType !== null) return fallback;
  return { scopeRootType: entityType, scopeRootId: entityId };
}

function isPdfAnnotationRecord(raw: Record<string, unknown>): raw is Record<string, unknown> & PdfAnnotation {
  return typeof raw.id === "string" && typeof raw.assetId === "string";
}

async function applyPdfAnnotationPushResult(
  replicaStore: LocalReplicaStore,
  op: Extract<SyncMutationOp, { kind: "pdf_annotation.upsert" | "pdf_annotation.delete" }>,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<void> {
  const existingAsset = await replicaStore.getEntity<Record<string, unknown>>("document_asset", op.assetId);
  if (!existingAsset || !isPlainRecord(existingAsset.data)) return;

  const existingAnns = Array.isArray(existingAsset.data.annotations)
    ? (existingAsset.data.annotations as readonly PdfAnnotation[])
    : [];
  let nextAnns = existingAnns;
  if (op.kind === "pdf_annotation.delete") {
    nextAnns = existingAnns.filter((ann) => ann.id !== op.entityId);
  } else if (isPlainRecord(result.entity) && isPdfAnnotationRecord(result.entity)) {
    const upserted = result.entity;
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
      data: { ...existingAsset.data, annotations: nextAnns, updatedAt: nowIso },
    },
  ]);
}

async function buildAndApplyReplicaPut(
  replicaStore: LocalReplicaStore,
  op: SyncMutationOp,
  entityType: SyncEntityType,
  entityId: string,
  rawEntity: Record<string, unknown> | null,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<{ readonly searchUpsertDoc?: Record<string, unknown> | undefined }> {
  const existingCanonical = await replicaStore.getEntity(entityType, entityId);
  const existingOptimistic = op.entityId !== entityId
    ? await replicaStore.getEntity(entityType, op.entityId)
    : null;
  const fallbackExisting = existingCanonical ?? existingOptimistic;

  const baseData = rawEntity ?? (isPlainRecord(fallbackExisting?.data) ? fallbackExisting.data : null);
  const assigned = isPlainRecord(result.assignedFields) ? result.assignedFields : null;
  if (!baseData && !assigned) return {};

  const data: Record<string, unknown> = {
    ...(baseData ?? {}),
    ...(assigned ?? {}),
    id: entityId,
    ...(result.newVersion !== undefined ? { version: result.newVersion } : {}),
  };

  const version = typeof data.version === "number"
    ? data.version
    : (result.newVersion ?? fallbackExisting?.version ?? null);
  const updatedAt = typeof data.updatedAt === "string"
    ? data.updatedAt
    : (fallbackExisting?.updatedAt ?? nowIso);
  const spaceId = entityType === "space"
    ? asSpaceId(entityId)
    : typeof data.spaceId === "string"
      ? asSpaceId(data.spaceId)
      : (fallbackExisting?.spaceId ?? null);
  const scopeRoot = resolveScopeRootForRecord(
    entityType,
    entityId,
    data,
    fallbackExisting
      ? { scopeRootType: fallbackExisting.scopeRootType, scopeRootId: fallbackExisting.scopeRootId }
      : null,
  );

  const entry: StoredSyncEntity = {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId,
    scopeRootType: scopeRoot.scopeRootType,
    scopeRootId: scopeRoot.scopeRootId,
    syncSeq: result.syncSeq ?? fallbackExisting?.syncSeq ?? 0,
    version,
    updatedAt,
    data,
  };
  const deletes = result.status === "redirected" && op.entityId !== entityId
    ? [{ entityType, entityId: op.entityId }]
    : undefined;
  const applyRes = await replicaStore.applyEntriesMonotonic([entry], deletes);
  return applyRes.appliedCount > 0 && entityType === "document" ? { searchUpsertDoc: data } : {};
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
  if (result.entityType !== undefined && !KNOWN_ENTITY_TYPES.has(result.entityType)) {
    throw new UnknownSyncEntityTypeError(String(result.entityType), result.entityId ?? op.entityId);
  }
  if (op.kind === "pdf_annotation.upsert" || op.kind === "pdf_annotation.delete") {
    await applyPdfAnnotationPushResult(replicaStore, op, result, nowIso);
    return {};
  }

  const entityType = result.entityType ?? inferSyncEntityTypeFromOp(op);
  if (!KNOWN_ENTITY_TYPES.has(entityType)) {
    throw new UnknownSyncEntityTypeError(String(entityType), result.entityId ?? op.entityId);
  }
  const entityId =
    result.canonicalEntityId ??
    (isPlainRecord(result.entity) && typeof result.entity.id === "string"
      ? result.entity.id
      : result.entityId ?? op.entityId);

  if (DELETE_REPLICA_KINDS.has(op.kind)) {
    const deletes: EntityDeleteRef[] = [{ entityType, entityId }];
    await replicaStore.applyEntriesMonotonic([], deletes);
    return entityType === "document" ? { searchDeleteDocId: asDocumentId(entityId) } : {};
  }

  const rawEntity = isPlainRecord(result.entity) ? result.entity : null;
  if (entityType === "document" && rawEntity && typeof rawEntity.trashedAt === "string" && rawEntity.trashedAt.length > 0) {
    await replicaStore.applyEntriesMonotonic([], [{ entityType, entityId }]);
    return { searchDeleteDocId: asDocumentId(entityId) };
  }

  return buildAndApplyReplicaPut(replicaStore, op, entityType, entityId, rawEntity, result, nowIso);
}
