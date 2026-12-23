import {
  markdownToPlainText,
  type DocumentId,
  type OpenEntityType,
  type PdfAnnotation,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import {
  asDocumentId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  isCustomEntityType,
  isKnownSyncEntityType,
  isPlainRecord,
  resolveSyncOpMetadata,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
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
  const visibility = data.visibility;
  return (
    (DOCUMENT_VISIBILITIES.is(visibility) &&
      visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) ||
    (typeof data.trashedAt === "string" && data.trashedAt.length > 0)
  );
}

export function resolveOutlineNodeDocumentId(
  scopeRootType: string | null | undefined,
  scopeRootId: string | null | undefined,
  dataRec: Record<string, unknown> | null,
): string | null {
  if (scopeRootType === CORE_ENTITY_TYPES.byKey.Document && typeof scopeRootId === "string" && scopeRootId.length > 0) {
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
  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    return (
      op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash ||
      op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete ||
      op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete
    );
  }
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate) {
    return op.action === "delete" || op.action === "detach" || op.action === "unbind";
  }
  return false;
}

const SCOPE_ROOT_ENTITY_TYPES = new Set<string>([
  CORE_ENTITY_TYPES.byKey.Workspace,
  CORE_ENTITY_TYPES.byKey.Space,
  CORE_ENTITY_TYPES.byKey.Project,
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Task,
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
    { rootType: CORE_ENTITY_TYPES.byKey.Document, field: "companionDocumentId" },
    { rootType: CORE_ENTITY_TYPES.byKey.Space, field: "spaceId" },
  ],
  outline_node: [{ rootType: CORE_ENTITY_TYPES.byKey.Document, field: "documentId" }],
  document_artifact: [{ rootType: CORE_ENTITY_TYPES.byKey.Document, field: "documentId" }],
  project_milestone: [{ rootType: CORE_ENTITY_TYPES.byKey.Project, field: "projectId" }],
  task_reminder: [{ rootType: CORE_ENTITY_TYPES.byKey.Task, field: "taskId" }],
  focus_session: [{ rootType: CORE_ENTITY_TYPES.byKey.Task, field: "taskId" }],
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
    (entityType === CORE_ENTITY_TYPES.byKey.EntityComment || entityType === CORE_ENTITY_TYPES.byKey.ThreadBinding) && isPlainRecord(data.target)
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
  return op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId;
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
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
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
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Space,
  CORE_ENTITY_TYPES.byKey.Project,
  CORE_ENTITY_TYPES.byKey.Task,
]);

/**
 * Prunes a local-only (`syncSeq === 0`) optimistic entity created by a non-daily sync op when
 * that op is discarded or rejected without authoritative server state.
 */
export async function pruneDiscardedNonDailyOptimistic(
  replicaStore: LocalReplicaStore,
  op: SyncMutationOp,
): Promise<{ readonly pruned: boolean; readonly deletedDocId?: DocumentId | undefined }> {
  const metadata = resolveSyncOpMetadata(op);
  const entityType = metadata.entityType;
  if (metadata.optimisticCreatePrune && op.op !== SYNC_OP_NAMES.byKey.ProsePatch && op.op !== SYNC_OP_NAMES.byKey.OutlineBatch) {
    const existing = await replicaStore.getEntity(entityType, op.entityId);
    if (existing && existing.syncSeq === 0) {
      if (OPTIMISTIC_ROOT_DELETE_TYPES.has(entityType) || isCustomEntityType(entityType)) {
        await replicaStore.deleteByRoot(entityType, op.entityId);
      } else {
        await replicaStore.deleteEntity(entityType, op.entityId);
      }
      return entityType === CORE_ENTITY_TYPES.byKey.Document
        ? { pruned: true, deletedDocId: asDocumentId(op.entityId) }
        : { pruned: true };
    }
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && (op.entityType === CORE_ENTITY_TYPES.byKey.Document || op.entityType === CORE_ENTITY_TYPES.byKey.Space)) {
    const existing = await replicaStore.getEntity(op.entityType, op.entityId);
    if (existing && existing.syncSeq === 0) {
      if (OPTIMISTIC_ROOT_DELETE_TYPES.has(op.entityType)) {
        await replicaStore.deleteByRoot(op.entityType, op.entityId);
      } else {
        await replicaStore.deleteEntity(op.entityType, op.entityId);
      }
      return op.entityType === CORE_ENTITY_TYPES.byKey.Document
        ? { pruned: true, deletedDocId: asDocumentId(op.entityId) }
        : { pruned: true };
    }
  }
  if (op.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
    let pruned = false;
    for (const subOp of op.operations) {
      if (subOp.op !== "create" || !subOp.id) continue;
      const existingNode = await replicaStore.getEntity("outline_node", subOp.id);
      if (existingNode && existingNode.syncSeq === 0) {
        await replicaStore.deleteEntity("outline_node", subOp.id);
        pruned = true;
      }
    }
    return { pruned };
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
  const spaceId = entityType === CORE_ENTITY_TYPES.byKey.Space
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
  const deletes = result.status === SYNC_MUTATION_STATUSES.byKey.Redirected && opEntityId !== entityId
    ? [{ entityType, entityId: opEntityId }]
    : undefined;
  const applyRes = await replicaStore.applyEntriesMonotonic([entry], deletes);
  let evictedDailyPlaceholders: DocumentId[] = [];
  if (
    entityType === CORE_ENTITY_TYPES.byKey.Document &&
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
  if (applyRes.appliedCount > 0 && entityType === CORE_ENTITY_TYPES.byKey.Document) {
    if (data.kind === DOCUMENT_KINDS.byKey.Outline) {
      if (!isDocumentHiddenFromSearch(data)) {
        const nodes = await replicaStore.listEntities("outline_node", {
          scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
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

export interface SettledReplicaBatchItem {
  readonly mutationId: string;
  readonly op: SyncMutationOp;
  readonly result: SyncPushMutationResult;
}

export interface SettledReplicaBatchOutcome {
  readonly searchUpsertByMutationId: ReadonlyMap<string, Record<string, unknown>>;
  readonly searchDeleteDocIdByMutationId: ReadonlyMap<string, DocumentId>;
  readonly searchDeleteDocIdsByMutationId: ReadonlyMap<string, readonly DocumentId[]>;
}

interface ResolvedBatchReplicaTarget {
  readonly item: SettledReplicaBatchItem;
  readonly opEntityId: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly rawEntity: Record<string, unknown> | null;
  readonly isDelete: boolean;
}

function buildStoredEntityForReplicaPut(args: {
  readonly opEntityId: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly rawEntity: Record<string, unknown> | null;
  readonly fallbackExisting: StoredSyncEntity | null;
  readonly result: SyncPushMutationResult;
  readonly nowIso: string;
}): StoredSyncEntity | null {
  const { entityType, entityId, rawEntity, fallbackExisting, result, nowIso } = args;
  const baseData = rawEntity ?? (isPlainRecord(fallbackExisting?.data) ? fallbackExisting.data : null);
  const assigned = isPlainRecord(result.assignedFields) ? result.assignedFields : null;
  if (!baseData && !assigned) return null;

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
  const spaceId = entityType === CORE_ENTITY_TYPES.byKey.Space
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
  return {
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
}

function resolveBatchReplicaTargets(
  items: readonly SettledReplicaBatchItem[],
): ResolvedBatchReplicaTarget[] {
  const targets: ResolvedBatchReplicaTarget[] = [];
  for (const item of items) {
    const opEntityId = getOpPrimaryEntityId(item.op);
    if (item.result.entityType !== undefined && !isKnownSyncEntityType(item.result.entityType)) {
      throw new UnknownSyncEntityTypeError(
        String(item.result.entityType),
        item.result.entityId ?? opEntityId,
      );
    }
    const entityType = item.result.entityType ?? inferSyncEntityTypeFromOp(item.op);
    if (!isKnownSyncEntityType(entityType)) {
      throw new UnknownSyncEntityTypeError(
        String(entityType),
        item.result.entityId ?? opEntityId,
      );
    }
    const rawEntity = isPlainRecord(item.result.entity) ? item.result.entity : null;
    const entityId =
      item.result.canonicalEntityId ??
      (rawEntity && typeof rawEntity.id === "string"
        ? rawEntity.id
        : item.result.entityId ?? opEntityId);
    const isDelete =
      isDeleteSyncMutationOp(item.op) ||
      (entityType === CORE_ENTITY_TYPES.byKey.Document &&
        rawEntity !== null &&
        typeof rawEntity.trashedAt === "string" &&
        rawEntity.trashedAt.length > 0);
    targets.push({ item, opEntityId, entityType, entityId, rawEntity, isDelete });
  }
  return targets;
}

async function fetchExistingEntitiesByKeys(
  replicaStore: LocalReplicaStore,
  refs: ReadonlyArray<{ readonly entityType: OpenEntityType; readonly entityId: string }>,
): Promise<Map<string, StoredSyncEntity>> {
  const existingByKey = new Map<string, StoredSyncEntity>();
  if (refs.length === 0) return existingByKey;
  if (typeof replicaStore.getEntitiesByKeys === "function") {
    const loaded = await replicaStore.getEntitiesByKeys(
      refs.map((r) => `${r.entityType}:${r.entityId}`),
    );
    for (const entry of loaded) {
      existingByKey.set(entry.key, entry);
    }
    return existingByKey;
  }
  const loaded = await Promise.all(
    refs.map((r) => replicaStore.getEntity(r.entityType, r.entityId)),
  );
  for (const entry of loaded) {
    if (entry) existingByKey.set(entry.key, entry);
  }
  return existingByKey;
}

async function hydrateOutlineSearchDoc(
  replicaStore: LocalReplicaStore,
  entityId: string,
  data: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  if (isDocumentHiddenFromSearch(data)) return undefined;
  const nodes = await replicaStore.listEntities("outline_node", {
    scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
    scopeRootId: entityId,
  });
  const nodesById = new Map<string, Record<string, unknown>>();
  for (const node of nodes) {
    if (isPlainRecord(node.data)) {
      nodesById.set(node.entityId, node.data);
    }
  }
  return { ...data, contentText: aggregateOutlineNodesPlainText(nodesById) };
}

/**
 * Applies a batch of settled server entities to `replicaStore` using one batched key lookup and
 * one atomic monotonic write so N-row push settlements never incur N SQLite transactions or N
 * replica delta fan-outs. Pre-validates all entity types before committing any write.
 */
export async function applySettledBatchToReplica(
  replicaStore: LocalReplicaStore,
  items: readonly SettledReplicaBatchItem[],
  nowIso: string,
): Promise<SettledReplicaBatchOutcome> {
  const searchUpsertByMutationId = new Map<string, Record<string, unknown>>();
  const searchDeleteDocIdByMutationId = new Map<string, DocumentId>();
  const searchDeleteDocIdsByMutationId = new Map<string, readonly DocumentId[]>();
  if (items.length === 0) {
    return {
      searchUpsertByMutationId,
      searchDeleteDocIdByMutationId,
      searchDeleteDocIdsByMutationId,
    };
  }

  const targets = resolveBatchReplicaTargets(items);
  const hasDocumentAsset = targets.some(
    (t) =>
      (t.item.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert || t.item.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) &&
      t.item.op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset,
  );
  if (hasDocumentAsset || items.length === 1) {
    for (const item of items) {
      const outcome = await applySettledEntityToReplica(
        replicaStore,
        item.op,
        item.result,
        nowIso,
      );
      if (outcome.searchUpsertDoc) {
        searchUpsertByMutationId.set(item.mutationId, outcome.searchUpsertDoc);
      }
      if (outcome.searchDeleteDocId) {
        searchDeleteDocIdByMutationId.set(item.mutationId, outcome.searchDeleteDocId);
      }
      if (outcome.searchDeleteDocIds?.length) {
        searchDeleteDocIdsByMutationId.set(item.mutationId, outcome.searchDeleteDocIds);
      }
    }
    return {
      searchUpsertByMutationId,
      searchDeleteDocIdByMutationId,
      searchDeleteDocIdsByMutationId,
    };
  }

  const lookupRefs = new Map<string, { readonly entityType: OpenEntityType; readonly entityId: string }>();
  for (const t of targets) {
    if (t.isDelete) continue;
    lookupRefs.set(`${t.entityType}:${t.entityId}`, {
      entityType: t.entityType,
      entityId: t.entityId,
    });
    if (t.opEntityId !== t.entityId) {
      lookupRefs.set(`${t.entityType}:${t.opEntityId}`, {
        entityType: t.entityType,
        entityId: t.opEntityId,
      });
    }
  }
  const existingByKey = await fetchExistingEntitiesByKeys(replicaStore, [...lookupRefs.values()]);
  const pendingPutsByKey = new Map<string, StoredSyncEntity>();
  const pendingDeletesByKey = new Map<string, EntityDeleteRef>();
  const lastPutMutationByKey = new Map<string, string>();
  const dailyDocsToReconcile: Array<{
    readonly mutationId: string;
    readonly entityId: string;
    readonly dailyDate: string;
  }> = [];

  for (const t of targets) {
    const key = `${t.entityType}:${t.entityId}`;
    if (t.isDelete) {
      pendingPutsByKey.delete(key);
      pendingDeletesByKey.set(key, { entityType: t.entityType, entityId: t.entityId });
      existingByKey.delete(key);
      lastPutMutationByKey.delete(key);
      if (t.entityType === CORE_ENTITY_TYPES.byKey.Document) {
        searchDeleteDocIdByMutationId.set(t.item.mutationId, asDocumentId(t.entityId));
      }
      continue;
    }
    const existingCanonical = existingByKey.get(key) ?? null;
    const existingOptimistic =
      t.opEntityId !== t.entityId ? (existingByKey.get(`${t.entityType}:${t.opEntityId}`) ?? null) : null;
    const entry = buildStoredEntityForReplicaPut({
      opEntityId: t.opEntityId,
      entityType: t.entityType,
      entityId: t.entityId,
      rawEntity: t.rawEntity,
      fallbackExisting: existingCanonical ?? existingOptimistic,
      result: t.item.result,
      nowIso,
    });
    if (!entry) continue;
    pendingDeletesByKey.delete(key);
    pendingPutsByKey.set(key, entry);
    existingByKey.set(key, entry);
    lastPutMutationByKey.set(key, t.item.mutationId);
    if (t.item.result.status === SYNC_MUTATION_STATUSES.byKey.Redirected && t.opEntityId !== t.entityId) {
      const oldKey = `${t.entityType}:${t.opEntityId}`;
      pendingPutsByKey.delete(oldKey);
      pendingDeletesByKey.set(oldKey, { entityType: t.entityType, entityId: t.opEntityId });
      existingByKey.delete(oldKey);
      lastPutMutationByKey.delete(oldKey);
    }
    if (
      t.entityType === CORE_ENTITY_TYPES.byKey.Document &&
      isPlainRecord(entry.data) &&
      typeof entry.data.dailyDate === "string" &&
      entry.data.dailyDate.length > 0
    ) {
      dailyDocsToReconcile.push({
        mutationId: t.item.mutationId,
        entityId: t.entityId,
        dailyDate: entry.data.dailyDate,
      });
    }
  }

  const applyRes = await replicaStore.applyEntriesMonotonic(
    [...pendingPutsByKey.values()],
    [...pendingDeletesByKey.values()],
  );
  for (const daily of dailyDocsToReconcile) {
    const evicted = await reconcileDailyPlaceholdersForCanonicalDoc(
      replicaStore,
      daily.entityId,
      daily.dailyDate,
      nowIso,
    );
    if (evicted.length > 0) {
      searchDeleteDocIdsByMutationId.set(daily.mutationId, evicted);
    }
  }
  const appliedKeys = new Set(
    applyRes.appliedEntities.map((ref) => `${ref.entityType}:${ref.entityId}`),
  );
  for (const [key, entry] of pendingPutsByKey) {
    if (entry.entityType !== CORE_ENTITY_TYPES.byKey.Document || !appliedKeys.has(key) || !isPlainRecord(entry.data)) {
      continue;
    }
    const mutationId = lastPutMutationByKey.get(key);
    if (!mutationId) continue;
    if (entry.data.kind === DOCUMENT_KINDS.byKey.Outline) {
      const doc = await hydrateOutlineSearchDoc(replicaStore, entry.entityId, entry.data);
      if (doc) searchUpsertByMutationId.set(mutationId, doc);
    } else {
      searchUpsertByMutationId.set(mutationId, entry.data);
    }
  }
  return {
    searchUpsertByMutationId,
    searchDeleteDocIdByMutationId,
    searchDeleteDocIdsByMutationId,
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
    (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert || op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) &&
    op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset
  ) {
    const isDelete = op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle && isDeleteSyncMutationOp(op);
    const annotationId =
      op.op === SYNC_OP_NAMES.byKey.ObjectUpsert ? op.payload.annotationId : op.transitionParams?.annotationId;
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
    return entityType === CORE_ENTITY_TYPES.byKey.Document ? { searchDeleteDocId: asDocumentId(entityId) } : {};
  }

  const rawEntity = isPlainRecord(result.entity) ? result.entity : null;
  if (entityType === CORE_ENTITY_TYPES.byKey.Document && rawEntity && typeof rawEntity.trashedAt === "string" && rawEntity.trashedAt.length > 0) {
    await replicaStore.applyEntriesMonotonic([], [{ entityType, entityId }]);
    return { searchDeleteDocId: asDocumentId(entityId) };
  }

  return buildAndApplyReplicaPut(replicaStore, op, entityType, entityId, rawEntity, result, nowIso);
}
