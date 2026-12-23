import {
  extractExcerpt,
  markdownToPlainText,
  type DocumentId,
  type EntityRef,
  type OpenEntityType,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import {
  asDocumentId,
  asSpaceId,
  ATTACHMENT_EXTRACTION_STATUSES,
  COMMENT_STATUSES,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  deduplicateTags,
  DOCUMENT_VISIBILITIES,
  isKnownSyncEntityType,
  isPlainRecord,
  resolveSyncOpMetadata,
  sha256Hex,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type {
  AtomicReplicaProjection,
  LocalReplicaStore,
  OutboxMutationRecord,
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncSearchDocInput,
} from "../types/index.ts";
import {
  buildSearchDocInputFromRecord,
  createInitialMeta,
  getSyncOpContainerEntityId,
} from "./engine-helpers.ts";
import { shouldApplyIncomingReplicaEntity } from "./replica-consistency.ts";
import type {
  ConfirmedBaselineSlot,
  EngineRuntimeContext,
  PersistedDiscardedMutationEntry,
  ReplicaSyncMetaWithProjectionState,
} from "./engine-types.ts";

export interface EntityTargetRef {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
}

const MAX_PERSISTED_DISCARDED_MUTATIONS = 128;
const ROOT_DELETE_TYPES = new Set<OpenEntityType>([
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Space,
  CORE_ENTITY_TYPES.byKey.Project,
  CORE_ENTITY_TYPES.byKey.Task,
]);
const DOC_SKIP_KEYS = new Set(["addTags", "removeTags", "propertiesPatch", "triagePatch"]);
const TASK_SKIP_KEYS = new Set(["addTags", "removeTags", "propertiesPatch", "completed", "canceled", "trashed"]);
const PROJECT_SKIP_KEYS = new Set(["archived"]);
const makeEntityKey = (entityType: OpenEntityType, entityId: string): string => `${entityType}:${entityId}`;
const asProjectionMeta = (meta: ReplicaSyncMeta): ReplicaSyncMetaWithProjectionState => meta;

export function readConfirmedBaselines(
  meta: ReplicaSyncMeta | null | undefined,
): Record<string, ConfirmedBaselineSlot> {
  const raw = meta ? asProjectionMeta(meta).confirmedBaselines : undefined;
  return raw && isPlainRecord(raw) ? { ...raw } : {};
}

function withConfirmedBaselines(
  meta: ReplicaSyncMeta,
  baselines: Readonly<Record<string, ConfirmedBaselineSlot>>,
): ReplicaSyncMetaWithProjectionState {
  const { confirmedBaselines: _prev, ...rest } = asProjectionMeta(meta);
  void _prev;
  return Object.keys(baselines).length === 0 ? rest : { ...rest, confirmedBaselines: { ...baselines } };
}

export function readPersistedDiscardedMutations(
  meta: ReplicaSyncMeta | null | undefined,
): readonly PersistedDiscardedMutationEntry[] {
  const raw = meta ? asProjectionMeta(meta).discardedMutations : undefined;
  if (!Array.isArray(raw)) return [];
  const entries: PersistedDiscardedMutationEntry[] = [];
  for (const item of raw) {
    if (
      isPlainRecord(item) &&
      typeof item.namespace === "string" &&
      typeof item.entityType === "string" &&
      isKnownSyncEntityType(item.entityType) &&
      typeof item.entityId === "string" &&
      typeof item.mutationId === "string" &&
      (item.reason === "accepted_server" || item.reason === "explicit_discard")
    ) {
      entries.push({
        namespace: item.namespace,
        entityType: item.entityType,
        entityId: item.entityId,
        mutationId: item.mutationId,
        reason: item.reason,
      });
    }
  }
  return entries;
}

export function withPersistedDiscardedMutations(
  meta: ReplicaSyncMeta,
  entries: readonly PersistedDiscardedMutationEntry[],
): ReplicaSyncMetaWithProjectionState {
  const { discardedMutations: _prev, ...rest } = asProjectionMeta(meta);
  void _prev;
  if (entries.length === 0) return rest;
  const start = Math.max(0, entries.length - MAX_PERSISTED_DISCARDED_MUTATIONS);
  return { ...rest, discardedMutations: entries.slice(start) };
}

export function collectAffectedEntityRefsForOp(op: SyncMutationOp): readonly EntityTargetRef[] {
  if (op.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
    const seen = new Set<string>();
    const refs: EntityTargetRef[] = [];
    for (const subOp of op.operations) {
      const nodeId = subOp.op === "create" ? subOp.id : subOp.nodeId;
      if (!nodeId || seen.has(nodeId)) continue;
      seen.add(nodeId);
      refs.push({ entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: nodeId });
    }
    return refs;
  }
  if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) {
    return [
      { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: op.nodeId },
      { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: op.entityId },
    ];
  }
  return [{ entityType: resolveSyncOpMetadata(op).entityType, entityId: getSyncOpContainerEntityId(op) }];
}

export async function captureConfirmedBaselinesBeforeProjection(
  replicaStore: LocalReplicaStore,
  projection: AtomicReplicaProjection | undefined,
): Promise<readonly string[]> {
  if (!projection) return [];
  const targets = new Map<string, EntityTargetRef>();
  if (projection.puts) {
    for (const put of projection.puts) {
      targets.set(makeEntityKey(put.entityType, put.entityId), {
        entityType: put.entityType,
        entityId: put.entityId,
      });
    }
  }
  if (projection.deletes) {
    for (const del of projection.deletes) {
      targets.set(makeEntityKey(del.entityType, del.entityId), {
        entityType: del.entityType,
        entityId: del.entityId,
      });
    }
  }
  if (targets.size === 0) return [];
  const existingMeta = await replicaStore.getMeta();
  const meta = existingMeta ?? createInitialMeta();
  const baselines = readConfirmedBaselines(meta);
  const addedKeys: string[] = [];
  for (const [key, ref] of targets) {
    if (key in baselines) continue;
    const existing = await replicaStore.getEntity(ref.entityType, ref.entityId);
    baselines[key] = existing ? { kind: "present", entity: existing } : { kind: "absent" };
    addedKeys.push(key);
  }
  if (addedKeys.length > 0) {
    await replicaStore.putMeta(withConfirmedBaselines(meta, baselines));
  }
  return addedKeys;
}

export async function releaseCapturedBaselines(
  replicaStore: LocalReplicaStore,
  addedKeys: readonly string[],
): Promise<void> {
  if (addedKeys.length === 0) return;
  const meta = await replicaStore.getMeta();
  if (!meta) return;
  const baselines = readConfirmedBaselines(meta);
  let changed = false;
  for (const key of addedKeys) {
    if (key in baselines) {
      delete baselines[key];
      changed = true;
    }
  }
  if (changed) {
    await replicaStore.putMeta(withConfirmedBaselines(meta, baselines));
  }
}

function resolveSpaceId(
  entityType: OpenEntityType,
  entityId: string,
  data: Record<string, unknown>,
  existing: StoredSyncEntity | null,
): StoredSyncEntity["spaceId"] {
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) return asSpaceId(entityId);
  if (typeof data.spaceId === "string" && data.spaceId.length > 0) return asSpaceId(data.spaceId);
  return existing ? existing.spaceId : null;
}

function resolveConfirmedVersion(
  merged: Record<string, unknown>,
  result: SyncPushMutationResult,
  existing: StoredSyncEntity | null,
): number | null {
  if (typeof merged.version === "number") return merged.version;
  if (result.newVersion !== undefined) return result.newVersion;
  return existing ? existing.version : null;
}

function resolveConfirmedUpdatedAt(
  merged: Record<string, unknown>,
  existing: StoredSyncEntity | null,
  nowIso: string,
): string {
  if (typeof merged.updatedAt === "string") return merged.updatedAt;
  return existing ? existing.updatedAt : nowIso;
}

function buildStoredReplicaRecord(
  entityType: OpenEntityType,
  entityId: string,
  data: Record<string, unknown>,
  existing: StoredSyncEntity | null,
  syncSeq: number,
  version: number | null,
  updatedAt: string,
): StoredSyncEntity {
  return {
    key: makeEntityKey(entityType, entityId),
    entityType,
    entityId,
    spaceId: resolveSpaceId(entityType, entityId, data, existing),
    scopeRootType: existing ? existing.scopeRootType : entityType,
    scopeRootId: existing ? existing.scopeRootId : entityId,
    syncSeq,
    version,
    updatedAt,
    data,
    ...(existing?.oversize !== undefined ? { oversize: existing.oversize } : {}),
    ...(existing?.contentSha256 !== undefined ? { contentSha256: existing.contentSha256 } : {}),
    ...(existing?.byteSize !== undefined ? { byteSize: existing.byteSize } : {}),
  };
}

export function buildConfirmedEntityFromPushResult(args: {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly result: SyncPushMutationResult;
  readonly existing: StoredSyncEntity | null;
  readonly fallbackSeq: number;
  readonly nowIso: string;
}): StoredSyncEntity | null {
  const { entityType, entityId, result, existing, fallbackSeq, nowIso } = args;
  const rawEntity = isPlainRecord(result.entity) ? result.entity : null;
  const assigned = isPlainRecord(result.assignedFields) ? result.assignedFields : null;
  if (!rawEntity && !assigned) return null;
  let baseData: Record<string, unknown> = {};
  if (rawEntity) {
    baseData = { ...rawEntity };
  } else if (existing && isPlainRecord(existing.data)) {
    baseData = { ...existing.data };
  }
  const merged: Record<string, unknown> = assigned ? { ...baseData, ...assigned } : baseData;
  merged.id = entityId;
  if (result.newVersion !== undefined) merged.version = result.newVersion;
  const version = resolveConfirmedVersion(merged, result, existing);
  const updatedAt = resolveConfirmedUpdatedAt(merged, existing, nowIso);
  const syncSeq = typeof result.syncSeq === "number" && result.syncSeq > 0 ? result.syncSeq : Math.max(1, fallbackSeq);
  return buildStoredReplicaRecord(entityType, entityId, merged, existing, syncSeq, version, updatedAt);
}

function copyPatchFields(
  data: Record<string, unknown>,
  patch: Readonly<Record<string, unknown>>,
  skipKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...data };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined && !skipKeys.has(k)) next[k] = v;
  }
  return next;
}

function mergeTagsAndProps(
  data: Record<string, unknown>,
  next: Record<string, unknown>,
  patch: Readonly<Record<string, unknown>>,
): void {
  if (Array.isArray(patch.addTags) || Array.isArray(patch.removeTags)) {
    const current = Array.isArray(data.tags) ? data.tags.filter((item): item is string => typeof item === "string") : [];
    const removeSet = new Set(Array.isArray(patch.removeTags) ? patch.removeTags : []);
    const addTags = Array.isArray(patch.addTags) ? patch.addTags.filter((item): item is string => typeof item === "string") : [];
    next.tags = deduplicateTags([...current.filter((tag) => !removeSet.has(tag)), ...addTags]);
  }
  if (isPlainRecord(patch.propertiesPatch)) {
    const props: Record<string, unknown> = isPlainRecord(data.properties) ? { ...data.properties } : {};
    for (const [k, v] of Object.entries(patch.propertiesPatch)) {
      if (v === null) delete props[k];
      else if (v !== undefined) props[k] = v;
    }
    next.properties = props;
  }
}

function applyBooleanTimestamp(
  next: Record<string, unknown>,
  data: Record<string, unknown>,
  flagValue: unknown,
  tsField: string,
  nowIso: string,
): void {
  if (flagValue === true) next[tsField] = typeof data[tsField] === "string" ? data[tsField] : nowIso;
  else if (flagValue === false) next[tsField] = null;
}

function buildV4EntityDefaults(entityType: OpenEntityType): Record<string, unknown> {
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return {
      visibility: DOCUMENT_VISIBILITIES.byKey.User,
      trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    return {
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) {
    return {
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.AttachmentMeta) {
    return {
      extractionStatus: ATTACHMENT_EXTRACTION_STATUSES.byKey.None,
      extractedText: null,
      uploadedByActorKey: null,
      draftLeaseExpiresAt: null,
      deletedAt: null,
    };
  }
  return {};
}

function copyDefinedPayloadFields(
  base: Record<string, unknown>,
  payload: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined) next[key] = value;
  }
  return next;
}

function applyPatchOpToData(
  entityType: OpenEntityType,
  data: Record<string, unknown>,
  patch: Readonly<Record<string, unknown>>,
  nowIso: string,
): Record<string, unknown> {
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const next = copyPatchFields(data, patch, DOC_SKIP_KEYS);
    mergeTagsAndProps(data, next, patch);
    if (isPlainRecord(patch.triagePatch)) {
      const baseTriage: Record<string, unknown> = isPlainRecord(data.triage)
        ? data.triage
        : {
            archived: false,
            snoozedUntil: null,
            markedUnread: false,
            noteMarkdown: null,
          };
      const mergedTriage = copyDefinedPayloadFields(baseTriage, patch.triagePatch);
      if (mergedTriage.noteMarkdown === undefined) {
        mergedTriage.noteMarkdown = null;
      }
      next.triage = mergedTriage;
    }
    return next;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
    const next = copyPatchFields(data, patch, TASK_SKIP_KEYS);
    mergeTagsAndProps(data, next, patch);
    applyBooleanTimestamp(next, data, patch.completed, "completedAt", nowIso);
    applyBooleanTimestamp(next, data, patch.canceled, "canceledAt", nowIso);
    applyBooleanTimestamp(next, data, patch.trashed, "trashedAt", nowIso);
    return next;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
    const next = copyPatchFields(data, patch, PROJECT_SKIP_KEYS);
    applyBooleanTimestamp(next, data, patch.archived, "archivedAt", nowIso);
    return next;
  }
  return { ...data, ...patch };
}

function applyUpsertOpToEntity(
  entityType: OpenEntityType,
  entityId: string,
  current: StoredSyncEntity | null,
  payload: Readonly<Record<string, unknown>>,
  nowIso: string,
): StoredSyncEntity {
  const baseData: Record<string, unknown> =
    current && isPlainRecord(current.data)
      ? { ...current.data }
      : { id: entityId, ...buildV4EntityDefaults(entityType) };
  const nextData = copyDefinedPayloadFields(baseData, payload);
  nextData.id = entityId;
  nextData.updatedAt = nowIso;
  if (entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone) {
    applyBooleanTimestamp(nextData, baseData, payload.completed, "completedAt", nowIso);
    delete nextData.completed;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Document && typeof payload.contentMarkdown === "string") {
    nextData.contentText = markdownToPlainText(payload.contentMarkdown);
    nextData.excerpt = extractExcerpt(payload.contentMarkdown);
  }
  if (
    entityType === CORE_ENTITY_TYPES.byKey.OutlineNode &&
    typeof payload.noteMarkdown === "string" &&
    payload.noteText === undefined
  ) {
    nextData.noteText = payload.noteMarkdown ? markdownToPlainText(payload.noteMarkdown) : "";
  }
  return buildStoredReplicaRecord(
    entityType,
    entityId,
    nextData,
    current,
    current ? current.syncSeq : 0,
    current ? current.version : null,
    nowIso,
  );
}

function applyLifecycleOpToEntity(
  current: StoredSyncEntity | null,
  op: Extract<SyncMutationOp, { readonly op: "object.lifecycle" }>,
  nowIso: string,
): StoredSyncEntity | null {
  if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete || op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete) return null;
  if (!current || !isPlainRecord(current.data)) return current;
  const nextData: Record<string, unknown> = { ...current.data, updatedAt: nowIso };
  if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash) applyBooleanTimestamp(nextData, current.data, true, "trashedAt", nowIso);
  else if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore) {
    nextData[op.entityType === CORE_ENTITY_TYPES.byKey.Space || op.entityType === CORE_ENTITY_TYPES.byKey.Project ? "archivedAt" : "trashedAt"] = null;
  } else if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Archive) {
    nextData.archivedAt = op.transitionParams?.archived === false ? null : nowIso;
  }
  return { ...current, updatedAt: nowIso, data: nextData };
}

type OutlineSubOp = Extract<SyncMutationOp, { readonly op: "outline.batch" }>["operations"][number];

function resolveOutlineOrderKey(
  subOp: Extract<OutlineSubOp, { readonly op: "create" }>,
  existingData: Record<string, unknown> | null,
): string {
  if (typeof subOp.explicitOrderKey === "string") return subOp.explicitOrderKey;
  if (typeof subOp.orderKey === "string") return subOp.orderKey;
  if (existingData && typeof existingData.orderKey === "string") return existingData.orderKey;
  return "a0";
}

function createOutlineNodeEntity(
  nodeId: string,
  state: StoredSyncEntity | null,
  documentId: string,
  subOp: Extract<OutlineSubOp, { readonly op: "create" }>,
  nowIso: string,
): StoredSyncEntity {
  const existingData = state && isPlainRecord(state.data) ? state.data : null;
  const contentMarkdown = typeof subOp.contentMarkdown === "string" ? subOp.contentMarkdown : "";
  const orderKey = resolveOutlineOrderKey(subOp, existingData);
  const noteMarkdown = typeof subOp.noteMarkdown === "string" ? subOp.noteMarkdown : "";
  const noteText = noteMarkdown ? markdownToPlainText(noteMarkdown) : "";
  const data: Record<string, unknown> = {
    id: nodeId,
    documentId,
    parentNodeId: subOp.parentNodeId,
    orderKey,
    contentMarkdown,
    contentText: markdownToPlainText(contentMarkdown),
    noteMarkdown,
    noteText,
    checked: subOp.checked === undefined ? null : subOp.checked,
    collapsed: subOp.collapsed === true,
    authorType: subOp.authorType ?? "human",
    authorId: null,
    sourceBindingId: subOp.sourceBindingId === undefined ? null : subOp.sourceBindingId,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: subOp.embeddedEntity === undefined ? null : subOp.embeddedEntity,
    createdAt: existingData && typeof existingData.createdAt === "string" ? existingData.createdAt : nowIso,
    updatedAt: nowIso,
    deletedAt: null,
  };
  return {
    key: makeEntityKey("outline_node", nodeId),
    entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
    entityId: nodeId,
    spaceId: state ? state.spaceId : null,
    scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
    scopeRootId: documentId,
    syncSeq: state ? state.syncSeq : 0,
    version: null,
    updatedAt: nowIso,
    data,
  };
}

function applyOutlineSubOp(
  nodeId: string,
  state: StoredSyncEntity | null,
  op: Extract<SyncMutationOp, { readonly op: "outline.batch" }>,
  subOp: OutlineSubOp,
  nowIso: string,
): StoredSyncEntity | null {
  if (subOp.op === "delete") return null;
  if (subOp.op === "create") return createOutlineNodeEntity(nodeId, state, op.entityId, subOp, nowIso);
  if (!state || !isPlainRecord(state.data)) return state;
  const nextData: Record<string, unknown> = { ...state.data, updatedAt: nowIso };
  if (subOp.op === "move") {
    nextData.parentNodeId = subOp.parentNodeId;
    if (typeof subOp.explicitOrderKey === "string") nextData.orderKey = subOp.explicitOrderKey;
    else if (typeof subOp.orderKey === "string") nextData.orderKey = subOp.orderKey;
    return { ...state, updatedAt: nowIso, data: nextData };
  }
  if (subOp.contentMarkdown !== undefined) {
    nextData.contentMarkdown = subOp.contentMarkdown;
    nextData.contentText = markdownToPlainText(subOp.contentMarkdown);
  }
  if (subOp.noteMarkdown !== undefined) {
    nextData.noteMarkdown = subOp.noteMarkdown;
    nextData.noteText = subOp.noteMarkdown ? markdownToPlainText(subOp.noteMarkdown) : "";
  }
  for (const field of ["checked", "collapsed", "mirrorOfNodeId", "rolledOverToDocId", "embeddedEntity", "sourceBindingId"] as const) {
    if (subOp[field] !== undefined) nextData[field] = subOp[field];
  }
  nextData.deletedAt = null;
  return { ...state, updatedAt: nowIso, data: nextData };
}

function resolveDailyAppendDocumentId(
  current: StoredSyncEntity | null,
  op: Extract<SyncMutationOp, { readonly op: "daily.append" }>,
): string {
  const existingData = current && isPlainRecord(current.data) ? current.data : null;
  if (existingData && typeof existingData.documentId === "string") return existingData.documentId;
  if (current?.scopeRootType === CORE_ENTITY_TYPES.byKey.Document && typeof current.scopeRootId === "string") return current.scopeRootId;
  return op.entityId;
}

function applyDailyAppendOp(
  entityType: OpenEntityType,
  entityId: string,
  current: StoredSyncEntity | null,
  op: Extract<SyncMutationOp, { readonly op: "daily.append" }>,
  nowIso: string,
  fallbackSpaceId?: StoredSyncEntity["spaceId"],
): StoredSyncEntity | null {
  if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode && op.nodeId === entityId) {
    const documentId = resolveDailyAppendDocumentId(current, op);
    return createOutlineNodeEntity(
      entityId,
      current,
      documentId,
      {
        op: "create",
        id: op.nodeId,
        parentNodeId: op.input.parentNodeId ?? null,
        orderKey: op.input.orderKey,
        contentMarkdown: op.input.contentMarkdown,
        ...(op.input.noteMarkdown !== undefined ? { noteMarkdown: op.input.noteMarkdown } : {}),
        ...(op.input.checked !== undefined ? { checked: op.input.checked } : {}),
        ...(op.input.collapsed !== undefined ? { collapsed: op.input.collapsed } : {}),
        ...(op.input.embeddedEntity !== undefined ? { embeddedEntity: op.input.embeddedEntity } : {}),
      },
      nowIso,
    );
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Document && op.entityId === entityId) {
    if (current !== null) return current;
    if (op.entityId.startsWith("daily:")) return null;
    const data: Record<string, unknown> = {
      id: entityId,
      spaceId: typeof fallbackSpaceId === "string" ? fallbackSpaceId : "",
      kind: "outline",
      visibility: DOCUMENT_VISIBILITIES.byKey.User,
      trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      title: op.date,
      icon: null,
      docStatus: null,
      slug: op.date,
      dailyDate: op.date,
      excerpt: extractExcerpt(op.input.contentMarkdown),
      tags: [],
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      trashGeneration: null,
      contentMarkdown: "",
      contentText: "",
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    return buildStoredReplicaRecord("document", entityId, data, null, 0, 1, nowIso);
  }
  return current;
}

function applyRelationOpToEntity(
  entityType: OpenEntityType,
  entityId: string,
  current: StoredSyncEntity | null,
  op: Extract<SyncMutationOp, { readonly op: "relation.mutate" }>,
  nowIso: string,
): StoredSyncEntity | null {
  if (op.action === "delete" || op.action === "detach" || op.action === "unbind") return null;
  const baseData: Record<string, unknown> = current && isPlainRecord(current.data) ? { ...current.data } : { id: entityId };
  let nextData: Record<string, unknown> = baseData;
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityComment && op.action === "update") {
    nextData = { ...baseData, ...op.patch, updatedAt: nowIso };
    if (op.patch.status === COMMENT_STATUSES.byKey.Resolved) {
      applyBooleanTimestamp(nextData, baseData, true, "resolvedAt", nowIso);
      nextData.resolvedByType = "human";
    } else if (op.patch.status === COMMENT_STATUSES.byKey.Open) {
      nextData.resolvedAt = null;
      nextData.resolvedByType = null;
    }
  } else if (op.relation === CORE_ENTITY_TYPES.byKey.EntityComment && op.action === "create") {
    nextData = { ...baseData, ...op.input, id: entityId, targetType: op.targetType, targetId: op.targetId, spaceId: op.spaceId, status: "open", deletedAt: null, updatedAt: nowIso };
  } else if (op.relation === CORE_ENTITY_TYPES.byKey.EntityLink && op.action === "update") {
    nextData = { ...baseData, ...op.patch, updatedAt: nowIso };
  } else if (op.relation === CORE_ENTITY_TYPES.byKey.EntityLink && op.action === "create") {
    nextData = { ...baseData, ...op.input, id: entityId, updatedAt: nowIso };
  } else if (op.relation === CORE_ENTITY_TYPES.byKey.EntityPropertySchema && op.action === "upsert") {
    nextData = { ...baseData, id: entityId, entityType: op.entityType, scopeType: op.scopeType, scopeId: op.scopeId === undefined ? null : op.scopeId, fields: op.fields, updatedAt: nowIso };
  } else if (op.relation === CORE_ENTITY_TYPES.byKey.EntityTag && op.action === "attach") {
    nextData = { ...baseData, id: entityId, spaceId: op.spaceId, entityType: op.targetType, entityId: op.targetId, tagKey: op.tagKey, deletedAt: null };
  } else if (op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob && op.action === "bind") {
    nextData = { ...baseData, id: entityId, objectType: op.targetType, objectId: op.targetId, blobId: op.blobId, role: op.role, deletedAt: null };
  }
  return buildStoredReplicaRecord(
    entityType,
    entityId,
    nextData,
    current,
    current ? current.syncSeq : 0,
    current ? current.version : null,
    nowIso,
  );
}

export function replayOutboxOpsOnBaseline(
  entityType: OpenEntityType,
  entityId: string,
  baseline: StoredSyncEntity | null,
  activeOps: readonly SyncMutationOp[],
  nowIso: string,
  fallbackSpaceId?: StoredSyncEntity["spaceId"],
): StoredSyncEntity | null {
  let current: StoredSyncEntity | null = baseline
    ? { ...baseline, data: isPlainRecord(baseline.data) ? { ...baseline.data } : baseline.data }
    : null;
  for (const op of activeOps) {
    if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && isPlainRecord(op.payload)) {
      current = applyUpsertOpToEntity(entityType, entityId, current, op.payload, nowIso);
    } else if (op.op === SYNC_OP_NAMES.byKey.ObjectPatch && current && isPlainRecord(current.data)) {
      const nextData = applyPatchOpToData(op.entityType, current.data, isPlainRecord(op.patch) ? op.patch : {}, nowIso);
      nextData.updatedAt = nowIso;
      current = buildStoredReplicaRecord(entityType, entityId, nextData, current, current.syncSeq, current.version, nowIso);
    } else if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
      current = applyLifecycleOpToEntity(current, op, nowIso);
    } else if (op.op === SYNC_OP_NAMES.byKey.ProsePatch && current && isPlainRecord(current.data) && op.contentMarkdown !== undefined) {
      current = {
        ...current,
        updatedAt: nowIso,
        contentSha256: sha256Hex(op.contentMarkdown),
        data: {
          ...current.data,
          contentMarkdown: op.contentMarkdown,
          contentText: markdownToPlainText(op.contentMarkdown),
          excerpt: extractExcerpt(op.contentMarkdown),
          updatedAt: nowIso,
        },
      };
    } else if (op.op === SYNC_OP_NAMES.byKey.OutlineBatch && entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      for (const subOp of op.operations) {
        if ((subOp.op === "create" ? subOp.id : subOp.nodeId) === entityId) {
          current = applyOutlineSubOp(entityId, current, op, subOp, nowIso);
        }
      }
    } else if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) {
      current = applyDailyAppendOp(entityType, entityId, current, op, nowIso, fallbackSpaceId);
    } else if (op.op === SYNC_OP_NAMES.byKey.RelationMutate) {
      current = applyRelationOpToEntity(entityType, entityId, current, op, nowIso);
    }
  }
  return current;
}

function isStaleBaselineReplacement(
  existing: StoredSyncEntity | null,
  next: StoredSyncEntity,
): boolean {
  if (existing === null) return false;
  if (
    next.syncSeq === 0 &&
    existing.syncSeq > 0 &&
    next.version !== null &&
    existing.version !== null &&
    next.version < existing.version
  ) {
    return true;
  }
  return !shouldApplyIncomingReplicaEntity(existing, next);
}

async function replaceSingleReplicaEntityWithoutCascade(
  replicaStore: LocalReplicaStore,
  existing: StoredSyncEntity | null,
  next: StoredSyncEntity | null,
): Promise<readonly EntityRef[]> {
  if (next === null) {
    if (existing === null) return [];
    if (existing.syncSeq === 0 && ROOT_DELETE_TYPES.has(existing.entityType)) {
      await replicaStore.deleteByRoot(existing.entityType, existing.entityId);
    } else {
      await replicaStore.deleteEntity(existing.entityType, existing.entityId);
    }
    return [];
  }
  if (isStaleBaselineReplacement(existing, next)) {
    return [];
  }
  const applied = await replicaStore.applyEntriesMonotonic([next]);
  return applied.appliedEntities;
}

function indexOutboxByEntityKey(mutations: readonly OutboxMutationRecord[]) {
  const allByKey = new Map<string, OutboxMutationRecord[]>();
  const activeByKey = new Map<string, OutboxMutationRecord[]>();
  for (const m of mutations) {
    for (const ref of collectAffectedEntityRefsForOp(m.op)) {
      const k = makeEntityKey(ref.entityType, ref.entityId);
      const list = allByKey.get(k);
      if (list) list.push(m);
      else allByKey.set(k, [m]);
      if (m.status === "pending" || m.status === "in_flight") {
        const activeList = activeByKey.get(k);
        if (activeList) activeList.push(m);
        else activeByKey.set(k, [m]);
      }
    }
  }
  return { allByKey, activeByKey };
}

export async function reconcileEntityProjectionsFromBaselines(
  ctx: EngineRuntimeContext,
  targetRefs: readonly EntityTargetRef[],
  options: {
    readonly nowIso: string;
    readonly baselineUpdates?: ReadonlyMap<string, ConfirmedBaselineSlot> | undefined;
    readonly dropBaselineKeys?: ReadonlySet<string> | undefined;
    readonly skipReplayWhenNoMutation?: ReadonlySet<string> | undefined;
  },
): Promise<{
  readonly unbaselinedKeys: ReadonlySet<string>;
  readonly searchUpsertDocs: readonly SyncSearchDocInput[];
  readonly searchDeleteDocIds: readonly DocumentId[];
}> {
  const uniqueTargets = new Map(
    targetRefs.map((ref) => [makeEntityKey(ref.entityType, ref.entityId), ref]),
  );
  const unbaselinedKeys = new Set<string>();
  const searchUpsertDocs: SyncSearchDocInput[] = [];
  const searchDeleteDocIds: DocumentId[] = [];
  if (uniqueTargets.size === 0 && !options.dropBaselineKeys?.size) {
    return { unbaselinedKeys, searchUpsertDocs, searchDeleteDocIds };
  }
  const existingMeta = await ctx.replicaStore.getMeta();
  const meta = existingMeta ?? createInitialMeta();
  const baselines = readConfirmedBaselines(meta);
  let metaChanged = false;
  if (options.dropBaselineKeys) {
    for (const dropKey of options.dropBaselineKeys) {
      if (dropKey in baselines) {
        delete baselines[dropKey];
        metaChanged = true;
      }
    }
  }
  const sortedMutations = [...(await ctx.outboxStore.listMutations())].sort(
    (a, b) => a.clientSeq - b.clientSeq,
  );
  const { allByKey, activeByKey } = indexOutboxByEntityKey(sortedMutations);
  const replacedRefs: EntityRef[] = [];
  const replacedKeys: string[] = [];
  const writeStore = ctx.rawReplicaStore ?? ctx.replicaStore;

  for (const [key, ref] of uniqueTargets) {
    const existing = await ctx.replicaStore.getEntity(ref.entityType, ref.entityId);
    const update = options.baselineUpdates?.get(key);
    const prevBaseline = baselines[key];
    const isStaleUpdate =
      update?.kind === "present" &&
      (isStaleBaselineReplacement(existing, update.entity) ||
        (prevBaseline?.kind === "present" &&
          isStaleBaselineReplacement(prevBaseline.entity, update.entity)));
    if (update !== undefined && !isStaleUpdate) {
      baselines[key] = update;
      metaChanged = true;
    }
    const slot = baselines[key];
    const keyRefs = allByKey.get(key);
    const hasAnyOutboxRef = Boolean(keyRefs && keyRefs.length > 0);
    if (slot === undefined) {
      unbaselinedKeys.add(key);
      continue;
    }
    if (!hasAnyOutboxRef && options.skipReplayWhenNoMutation?.has(key)) {
      delete baselines[key];
      metaChanged = true;
      continue;
    }
    const activeRefs = activeByKey.get(key);
    const projected = replayOutboxOpsOnBaseline(
      ref.entityType,
      ref.entityId,
      slot.kind === "present" ? slot.entity : null,
      activeRefs ? activeRefs.map((m) => m.op) : [],
      options.nowIso,
      existing ? existing.spaceId : null,
    );
    const applied = await replaceSingleReplicaEntityWithoutCascade(
      projected === null ? ctx.replicaStore : writeStore,
      existing,
      projected,
    );
    if (applied.length > 0) {
      replacedRefs.push(...applied);
      replacedKeys.push(key);
    }
    if (ref.entityType === CORE_ENTITY_TYPES.byKey.Document && (projected === null || applied.length > 0)) {
      const docInput = projected && isPlainRecord(projected.data) ? buildSearchDocInputFromRecord(projected.data) : null;
      if (docInput) searchUpsertDocs.push(docInput);
      else searchDeleteDocIds.push(asDocumentId(ref.entityId));
    }
    if (!hasAnyOutboxRef) {
      delete baselines[key];
      metaChanged = true;
    }
  }
  if (metaChanged) {
    const latestMeta = await ctx.replicaStore.getMeta();
    await ctx.replicaStore.putMeta(withConfirmedBaselines(latestMeta ?? meta, baselines));
  }
  if (replacedRefs.length > 0 && ctx.notifyReplicaDelta) {
    ctx.notifyReplicaDelta({
      upserts: replacedRefs,
      deletes: [],
      reset: false,
      source: "apply",
      replaceKeys: replacedKeys,
    });
  }
  return { unbaselinedKeys, searchUpsertDocs, searchDeleteDocIds };
}
