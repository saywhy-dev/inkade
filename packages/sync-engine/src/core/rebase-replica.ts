import {
  asDocumentId,
  asSpaceId,
  isCustomEntityType,
  isKnownSyncEntityType,
  isPlainRecord,
  type DocumentId,
  type OpenEntityType,
  type PdfAnnotation,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import type { EntityDeleteRef, LocalReplicaStore, StoredSyncEntity } from "../types/index.ts";
import { inferSyncEntityTypeFromOp } from "./alias-rewriter.ts";
import { UnknownSyncEntityTypeError } from "./engine-helpers.ts";

export function isDeleteSyncMutationOp(op: SyncMutationOp): boolean {
  if (op.op === "object.lifecycle") {
    return (
      op.transition === "trash" ||
      op.transition === "delete" ||
      op.transition === "hard_delete"
    );
  }
  if (op.op === "relation.mutate") {
    return op.action === "delete" || op.action === "detach" || op.action === "unbind";
  }
  return false;
}

const SCOPE_ROOT_ENTITY_TYPES = new Set<string>([
  "workspace",
  "space",
  "project",
  "document",
  "task",
]);

function asScopeRootType(raw: unknown): OpenEntityType | null {
  return typeof raw === "string" && isKnownSyncEntityType(raw) ? raw : null;
}

type ScopeRootRef = {
  readonly scopeRootType: OpenEntityType | null;
  readonly scopeRootId: string | null;
};

const FIXED_SCOPE_ROOT_FIELDS: Partial<
  Record<OpenEntityType, readonly { readonly rootType: OpenEntityType; readonly field: string }[]>
> = {
  document_asset: [
    { rootType: "document", field: "companionDocumentId" },
    { rootType: "space", field: "spaceId" },
  ],
  outline_node: [{ rootType: "document", field: "documentId" }],
  document_artifact: [{ rootType: "document", field: "documentId" }],
  project_milestone: [{ rootType: "project", field: "projectId" }],
  task_reminder: [{ rootType: "task", field: "taskId" }],
  focus_session: [{ rootType: "task", field: "taskId" }],
};

const POLYMORPHIC_SCOPE_ROOT_PAIRS: Partial<
  Record<OpenEntityType, ReadonlyArray<readonly [typeKey: string, idKey: string]>>
> = {
  workflow_state: [["scopeType", "scopeId"]],
  entity_property_schema: [["scopeType", "scopeId"]],
  entity_tag: [["entityType", "entityId"]],
  object_blob: [
    ["objectType", "objectId"],
    ["targetType", "targetId"],
    ["entityType", "entityId"],
  ],
  entity_comment: [
    ["targetType", "targetId"],
    ["entityType", "entityId"],
  ],
  thread_binding: [
    ["targetType", "targetId"],
    ["entityType", "entityId"],
  ],
  entity_link: [["srcType", "srcId"]],
};

function findFixedScopeRoot(entityType: OpenEntityType, data: Record<string, unknown>): ScopeRootRef | null {
  const specs = FIXED_SCOPE_ROOT_FIELDS[entityType];
  if (!specs) return null;
  for (const spec of specs) {
    const rawId = data[spec.field];
    if (typeof rawId === "string" && rawId.length > 0) {
      return { scopeRootType: spec.rootType, scopeRootId: rawId };
    }
  }
  return null;
}

function findPolymorphicScopeRoot(entityType: OpenEntityType, data: Record<string, unknown>): ScopeRootRef | null {
  const pairs = POLYMORPHIC_SCOPE_ROOT_PAIRS[entityType];
  if (!pairs) return null;
  const source =
    (entityType === "entity_comment" || entityType === "thread_binding") && isPlainRecord(data.target)
      ? data.target
      : data;
  for (const [typeKey, idKey] of pairs) {
    const rawType = source[typeKey];
    const rawId = source[idKey];
    if (typeof rawType === "string" && typeof rawId === "string") {
      return { scopeRootType: asScopeRootType(rawType), scopeRootId: rawId };
    }
  }
  return null;
}

export function resolveScopeRootForRecord(
  entityType: OpenEntityType,
  entityId: string,
  data: Record<string, unknown>,
  fallback?: ScopeRootRef | null,
): ScopeRootRef {
  if (SCOPE_ROOT_ENTITY_TYPES.has(entityType) || isCustomEntityType(entityType)) {
    return { scopeRootType: entityType, scopeRootId: entityId };
  }
  const fixed = findFixedScopeRoot(entityType, data);
  if (fixed) return fixed;
  const polymorphic = findPolymorphicScopeRoot(entityType, data);
  if (polymorphic) return polymorphic;
  if (fallback && fallback.scopeRootType !== null) return fallback;
  return { scopeRootType: entityType, scopeRootId: entityId };
}

function isPdfAnnotationRecord(raw: Record<string, unknown>): raw is Record<string, unknown> & PdfAnnotation {
  return typeof raw.id === "string" && typeof raw.assetId === "string" && !("storageKey" in raw);
}

async function applyDocumentAssetAnnotationResult(
  replicaStore: LocalReplicaStore,
  assetId: string,
  annotationId: string | undefined,
  isDelete: boolean,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<boolean> {
  if (!isDelete && !(isPlainRecord(result.entity) && isPdfAnnotationRecord(result.entity))) {
    return false;
  }
  if (isDelete && annotationId === undefined) {
    return false;
  }

  const existingAsset = await replicaStore.getEntity<Record<string, unknown>>("document_asset", assetId);
  if (!existingAsset || !isPlainRecord(existingAsset.data)) return true;

  const existingAnns = Array.isArray(existingAsset.data.annotations)
    ? (existingAsset.data.annotations as readonly PdfAnnotation[])
    : [];
  let nextAnns = existingAnns;
  if (isDelete && annotationId !== undefined) {
    nextAnns = existingAnns.filter((ann) => ann.id !== annotationId);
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
  return true;
}

function getOpPrimaryEntityId(op: SyncMutationOp): string {
  return op.op === "prose.patch" ? op.documentId : op.entityId;
}

async function buildAndApplyReplicaPut(
  replicaStore: LocalReplicaStore,
  op: SyncMutationOp,
  entityType: OpenEntityType,
  entityId: string,
  rawEntity: Record<string, unknown> | null,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<{ readonly searchUpsertDoc?: Record<string, unknown> | undefined }> {
  const opEntityId = getOpPrimaryEntityId(op);
  const existingCanonical = await replicaStore.getEntity(entityType, entityId);
  const existingOptimistic = opEntityId !== entityId
    ? await replicaStore.getEntity(entityType, opEntityId)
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
  const deletes = result.status === "redirected" && opEntityId !== entityId
    ? [{ entityType, entityId: opEntityId }]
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
  const opEntityId = getOpPrimaryEntityId(op);
  if (result.entityType !== undefined && !isKnownSyncEntityType(result.entityType)) {
    throw new UnknownSyncEntityTypeError(String(result.entityType), result.entityId ?? opEntityId);
  }

  if (
    (op.op === "object.upsert" || op.op === "object.lifecycle") &&
    op.entityType === "document_asset"
  ) {
    const isDelete = op.op === "object.lifecycle" && isDeleteSyncMutationOp(op);
    const annotationId =
      op.op === "object.upsert" ? op.payload.annotationId : op.transitionParams?.annotationId;
    const handled = await applyDocumentAssetAnnotationResult(
      replicaStore,
      op.entityId,
      annotationId,
      isDelete,
      result,
      nowIso,
    );
    if (handled) return {};
  }

  const entityType = result.entityType ?? inferSyncEntityTypeFromOp(op);
  if (!isKnownSyncEntityType(entityType)) {
    throw new UnknownSyncEntityTypeError(String(entityType), result.entityId ?? opEntityId);
  }
  const entityId =
    result.canonicalEntityId ??
    (isPlainRecord(result.entity) && typeof result.entity.id === "string"
      ? result.entity.id
      : result.entityId ?? opEntityId);

  if (isDeleteSyncMutationOp(op)) {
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
