import {
  asDocumentId,
  asSpaceId,
  isCustomEntityType,
  isKnownSyncEntityType,
  isPlainRecord,
  markdownToPlainText,
  resolveSyncOpMetadata,
  type DocumentId,
  type OpenEntityType,
  type PdfAnnotation,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import type { EntityDeleteRef, LocalReplicaStore, StoredSyncEntity } from "../types/index.ts";
import { inferSyncEntityTypeFromOp } from "./alias-rewriter.ts";
import { UnknownSyncEntityTypeError } from "./engine-helpers.ts";

export const MAX_OUTLINE_FTS_BYTES = 64 * 1024;

function truncateUtf8ToMaxBytes(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) return "";
  if (input.length * 3 <= maxBytes) return input;
  let bytes = 0;
  let i = 0;
  while (i < input.length) {
    const code = input.charCodeAt(i);
    let unitLen = 1;
    let charBytes: number;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        unitLen = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else {
      charBytes = 3;
    }
    if (bytes + charBytes > maxBytes) {
      return input.slice(0, i);
    }
    bytes += charBytes;
    i += unitLen;
  }
  return input;
}

function extractOutlineNodePlainText(data: Record<string, unknown>): string {
  const content =
    typeof data.contentText === "string" && data.contentText.length > 0
      ? data.contentText
      : typeof data.contentMarkdown === "string"
        ? markdownToPlainText(data.contentMarkdown)
        : "";
  const note =
    typeof data.noteText === "string" && data.noteText.length > 0
      ? data.noteText
      : typeof data.noteMarkdown === "string"
        ? markdownToPlainText(data.noteMarkdown)
        : "";
  return note ? `${content}\n${note}` : content;
}

export function isDocumentHiddenFromSearch(data: Record<string, unknown>): boolean {
  return (
    data.visibility === "system_hidden" ||
    (typeof data.trashedAt === "string" && data.trashedAt.length > 0)
  );
}

export function resolveOutlineNodeDocumentId(
  scopeRootType: string | null | undefined,
  scopeRootId: string | null | undefined,
  dataRec: Record<string, unknown> | null,
): string | null {
  if (scopeRootType === "document" && typeof scopeRootId === "string" && scopeRootId.length > 0) {
    return scopeRootId;
  }
  if (dataRec && typeof dataRec.documentId === "string" && dataRec.documentId.length > 0) {
    return dataRec.documentId;
  }
  return null;
}

export function aggregateOutlineNodesPlainText(
  nodesById: ReadonlyMap<string, Record<string, unknown>>,
): string {
  const aliveNodes = [...nodesById.entries()]
    .filter(([, data]) => !(typeof data.deletedAt === "string" && data.deletedAt.length > 0))
    .sort(([idA, a], [idB, b]) => {
      const keyA = typeof a.orderKey === "string" ? a.orderKey : "";
      const keyB = typeof b.orderKey === "string" ? b.orderKey : "";
      return keyA.localeCompare(keyB) || idA.localeCompare(idB);
    });

  const parts: string[] = [];
  let approxBytes = 0;
  for (const [, data] of aliveNodes) {
    const text = extractOutlineNodePlainText(data).trim();
    if (!text) continue;
    if (approxBytes >= MAX_OUTLINE_FTS_BYTES) break;
    parts.push(text);
    approxBytes += text.length + 1;
  }
  return truncateUtf8ToMaxBytes(parts.join("\n"), MAX_OUTLINE_FTS_BYTES);
}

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

async function reconcileDailyPlaceholdersForCanonicalDoc(
  replicaStore: LocalReplicaStore,
  canonicalDocId: string,
  dailyDate: string,
  nowIso: string,
): Promise<DocumentId[]> {
  if (dailyDate.length === 0) return [];
  const docs = await replicaStore.listEntities("document");
  const placeholders = docs.filter(
    (d) =>
      d.syncSeq === 0 &&
      d.entityId !== canonicalDocId &&
      isPlainRecord(d.data) &&
      d.data.dailyDate === dailyDate,
  );
  if (placeholders.length === 0) return [];

  const placeholderIds = new Set(placeholders.map((p) => p.entityId));
  const allNodes = await replicaStore.listEntities("outline_node");
  const repointedNodes: StoredSyncEntity[] = [];
  for (const node of allNodes) {
    const nodeData = isPlainRecord(node.data) ? node.data : null;
    const isChildOfPlaceholder =
      (node.scopeRootId !== null && placeholderIds.has(node.scopeRootId)) ||
      (nodeData !== null &&
        typeof nodeData.documentId === "string" &&
        placeholderIds.has(nodeData.documentId));
    if (!isChildOfPlaceholder) continue;
    repointedNodes.push({
      ...node,
      scopeRootType: "document",
      scopeRootId: canonicalDocId,
      updatedAt: node.updatedAt || nowIso,
      data: nodeData ? { ...nodeData, documentId: canonicalDocId } : node.data,
    });
  }
  const deletes: EntityDeleteRef[] = placeholders.map((p) => ({
    entityType: "document",
    entityId: p.entityId,
  }));
  await replicaStore.applyEntriesMonotonic(repointedNodes, deletes);
  return placeholders.map((p) => asDocumentId(p.entityId));
}

export async function pruneDiscardedDailyAppendOptimistic(
  replicaStore: LocalReplicaStore,
  op: Extract<SyncMutationOp, { op: "daily.append" }>,
): Promise<{ readonly pruned: boolean; readonly deletedDocIds: DocumentId[] }> {
  let pruned = false;
  const existingNode = await replicaStore.getEntity("outline_node", op.nodeId);
  if (existingNode && existingNode.syncSeq === 0) {
    await replicaStore.deleteEntity("outline_node", op.nodeId);
    pruned = true;
  }

  const docs = await replicaStore.listEntities("document");
  const placeholders = docs.filter(
    (d) =>
      d.syncSeq === 0 &&
      isPlainRecord(d.data) &&
      d.data.dailyDate === op.date,
  );
  if (placeholders.length === 0) {
    return { pruned, deletedDocIds: [] };
  }

  const remainingNodes = await replicaStore.listEntities("outline_node");
  const referencedDocIds = new Set<string>();
  for (const node of remainingNodes) {
    if (node.scopeRootId) referencedDocIds.add(node.scopeRootId);
    if (isPlainRecord(node.data) && typeof node.data.documentId === "string") {
      referencedDocIds.add(node.data.documentId);
    }
  }

  const deletedDocIds: DocumentId[] = [];
  for (const placeholder of placeholders) {
    if (referencedDocIds.has(placeholder.entityId)) continue;
    await replicaStore.deleteByRoot("document", placeholder.entityId);
    deletedDocIds.push(asDocumentId(placeholder.entityId));
    pruned = true;
  }
  return { pruned, deletedDocIds };
}

const OPTIMISTIC_ROOT_DELETE_TYPES = new Set<OpenEntityType>([
  "document",
  "space",
  "project",
  "task",
]);

function isOptimisticRelationCreate(
  op: SyncMutationOp,
): op is Extract<SyncMutationOp, { readonly op: "relation.mutate" }> {
  return (
    op.op === "relation.mutate" &&
    (op.action === "create" || op.action === "attach" || op.action === "bind")
  );
}

/**
 * Prunes a local-only (`syncSeq === 0`) optimistic entity created by a non-daily sync op when
 * that op is discarded or rejected without authoritative server state.
 */
export async function pruneDiscardedNonDailyOptimistic(
  replicaStore: LocalReplicaStore,
  op: SyncMutationOp,
): Promise<{ readonly pruned: boolean; readonly deletedDocId?: DocumentId | undefined }> {
  if (isOptimisticRelationCreate(op)) {
    const existing = await replicaStore.getEntity(op.relation, op.entityId);
    if (existing && existing.syncSeq === 0) {
      await replicaStore.deleteEntity(op.relation, op.entityId);
      return { pruned: true };
    }
    return { pruned: false };
  }
  const metadata = resolveSyncOpMetadata(op);
  const entityType = metadata.entityType;
  if (metadata.optimisticCreatePrune && op.op !== "prose.patch" && op.op !== "outline.batch") {
    const existing = await replicaStore.getEntity(entityType, op.entityId);
    if (existing && existing.syncSeq === 0) {
      if (OPTIMISTIC_ROOT_DELETE_TYPES.has(entityType) || isCustomEntityType(entityType)) {
        await replicaStore.deleteByRoot(entityType, op.entityId);
      } else {
        await replicaStore.deleteEntity(entityType, op.entityId);
      }
      return entityType === "document"
        ? { pruned: true, deletedDocId: asDocumentId(op.entityId) }
        : { pruned: true };
    }
  }
  return { pruned: false };
}

async function buildAndApplyReplicaPut(
  replicaStore: LocalReplicaStore,
  op: SyncMutationOp,
  entityType: OpenEntityType,
  entityId: string,
  rawEntity: Record<string, unknown> | null,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<{
  readonly searchUpsertDoc?: Record<string, unknown> | undefined;
  readonly searchDeleteDocIds?: readonly DocumentId[] | undefined;
}> {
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
  let evictedDailyPlaceholders: DocumentId[] = [];
  if (
    entityType === "document" &&
    typeof data.dailyDate === "string" &&
    data.dailyDate.length > 0
  ) {
    evictedDailyPlaceholders = await reconcileDailyPlaceholdersForCanonicalDoc(
      replicaStore,
      entityId,
      data.dailyDate,
      nowIso,
    );
  }
  let searchUpsertDoc: Record<string, unknown> | undefined;
  if (applyRes.appliedCount > 0 && entityType === "document") {
    if (data.kind === "outline") {
      if (!isDocumentHiddenFromSearch(data)) {
        const nodes = await replicaStore.listEntities("outline_node", {
          scopeRootType: "document",
          scopeRootId: entityId,
        });
        const nodesById = new Map<string, Record<string, unknown>>();
        for (const node of nodes) {
          if (isPlainRecord(node.data)) {
            nodesById.set(node.entityId, node.data);
          }
        }
        searchUpsertDoc = {
          ...data,
          contentText: aggregateOutlineNodesPlainText(nodesById),
        };
      }
    } else {
      searchUpsertDoc = data;
    }
  }
  return {
    ...(searchUpsertDoc ? { searchUpsertDoc } : {}),
    ...(evictedDailyPlaceholders.length > 0
      ? { searchDeleteDocIds: evictedDailyPlaceholders }
      : {}),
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
  readonly searchDeleteDocIds?: readonly DocumentId[] | undefined;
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
