import {
  asAttachmentId,
  CORE_ENTITY_TYPES,
  isPlainRecord,
  isPrefixedId,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
  type AttachmentId,
  type DocumentId,
  type SyncMutationOp,
} from "@inkade/core";
import type { LocalReplicaStore, OutboxMutationRecord } from "../types/index.ts";
import { isCustomObjectPatchOp, isCustomObjectUpsertOp } from "./engine-helpers.ts";

const ATTACHMENT_URL_PATTERN = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download/g;

/**
 * Extracts deduplicated canonical `att_...` IDs referenced via `/api/v1/attachments/<id>/download` URLs.
 */
export function extractReferencedAttachmentIds(markdown: string): AttachmentId[] {
  if (!markdown) return [];
  const found = new Set<AttachmentId>();
  ATTACHMENT_URL_PATTERN.lastIndex = 0;
  let match = ATTACHMENT_URL_PATTERN.exec(markdown);
  while (match !== null) {
    const rawId = match[1];
    if (rawId && isPrefixedId("att", rawId)) {
      found.add(asAttachmentId(rawId));
    }
    match = ATTACHMENT_URL_PATTERN.exec(markdown);
  }
  return [...found];
}

function addIdsFromMarkdown(target: Set<AttachmentId>, markdown: unknown): void {
  if (typeof markdown !== "string" || markdown.length === 0) return;
  for (const id of extractReferencedAttachmentIds(markdown)) {
    target.add(id);
  }
}

function collectObjectUpsertRefs(
  op: Extract<SyncMutationOp, { op: "object.upsert" }>,
  target: Set<AttachmentId>,
): void {
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    addIdsFromMarkdown(target, op.payload.contentMarkdown);
    for (const id of op.payload.referencedAttachmentIds ?? []) target.add(id);
    return;
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    addIdsFromMarkdown(target, op.payload.descriptionMarkdown);
    return;
  }
  if (isCustomObjectUpsertOp(op) && op.payload.coverBlobId) {
    target.add(op.payload.coverBlobId);
  }
}

function collectObjectPatchRefs(
  op: Extract<SyncMutationOp, { op: "object.patch" }>,
  target: Set<AttachmentId>,
): void {
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    addIdsFromMarkdown(target, op.patch.descriptionMarkdown);
    return;
  }
  if (isCustomObjectPatchOp(op) && op.patch.coverBlobId) {
    target.add(op.patch.coverBlobId);
  }
}

function collectRelationMutateRefs(
  op: Extract<SyncMutationOp, { op: "relation.mutate" }>,
  target: Set<AttachmentId>,
): void {
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityComment) {
    if (op.action === "create") addIdsFromMarkdown(target, op.input.bodyMarkdown);
    else if (op.action === "update") addIdsFromMarkdown(target, op.patch.bodyMarkdown);
    return;
  }
  if (op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob && op.action === "bind") {
    target.add(op.blobId);
  }
}

function collectReferencedIdsFromOp(
  op: OutboxMutationRecord["op"],
  target: Set<AttachmentId>,
): void {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      collectObjectUpsertRefs(op, target);
      return;
    case SYNC_OP_NAMES.byKey.ObjectPatch:
      collectObjectPatchRefs(op, target);
      return;
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      return;
    case SYNC_OP_NAMES.byKey.RelationMutate:
      collectRelationMutateRefs(op, target);
      return;
    case SYNC_OP_NAMES.byKey.ProsePatch:
      addIdsFromMarkdown(target, op.contentMarkdown);
      for (const id of op.referencedAttachmentIds) target.add(id);
      return;
    case SYNC_OP_NAMES.byKey.OutlineBatch:
      for (const subOp of op.operations) {
        if (subOp.op === "create" || subOp.op === "update") {
          addIdsFromMarkdown(target, subOp.contentMarkdown);
          addIdsFromMarkdown(target, subOp.noteMarkdown);
        }
      }
      return;
    case SYNC_OP_NAMES.byKey.DailyAppend:
      addIdsFromMarkdown(target, op.input.contentMarkdown);
      addIdsFromMarkdown(target, op.input.noteMarkdown);
      return;
  }
}

function isOutboxMutationForDoc(m: OutboxMutationRecord, docId: DocumentId): boolean {
  const op = m.op;
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ProsePatch:
      return op.documentId === docId;
    case SYNC_OP_NAMES.byKey.OutlineBatch:
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return op.entityId === docId;
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      if (op.entityType === CORE_ENTITY_TYPES.byKey.Document) return op.entityId === docId;
      if (op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset) return op.payload.documentId === docId;
      return false;
    case SYNC_OP_NAMES.byKey.ObjectPatch:
      return op.entityType === CORE_ENTITY_TYPES.byKey.Document && op.entityId === docId;
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      if (op.entityType === CORE_ENTITY_TYPES.byKey.Document) return op.entityId === docId;
      if (op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset) return op.transitionParams?.documentId === docId;
      return false;
    case SYNC_OP_NAMES.byKey.RelationMutate:
      if (op.relation === CORE_ENTITY_TYPES.byKey.EntityComment) {
        return op.action === "create" && op.targetType === CORE_ENTITY_TYPES.byKey.Document && op.targetId === docId;
      }
      if (op.relation === CORE_ENTITY_TYPES.byKey.EntityTag || op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob) {
        return op.targetType === CORE_ENTITY_TYPES.byKey.Document && op.targetId === docId;
      }
      return false;
  }
}

function isDocumentContentMutation(m: OutboxMutationRecord): boolean {
  return m.op.op === SYNC_OP_NAMES.byKey.ProsePatch || (m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document);
}

export async function collectReferencedAttachmentIdsForDocument(
  documentId: DocumentId,
  replicaStore: LocalReplicaStore,
  mutations: readonly OutboxMutationRecord[],
): Promise<Set<AttachmentId>> {
  const refs = new Set<AttachmentId>();
  const docMutations = mutations
    .filter((m) => isOutboxMutationForDoc(m, documentId))
    .sort((a, b) => a.clientSeq - b.clientSeq);

  let latestContentMutation: OutboxMutationRecord | undefined;
  let trashedInOutbox = false;
  for (const m of docMutations) {
    if (isDocumentContentMutation(m)) {
      latestContentMutation = m;
      trashedInOutbox = false;
    } else if (m.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      if (
        m.op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash ||
        m.op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete ||
        m.op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete
      ) {
        trashedInOutbox = true;
      } else if (m.op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore) {
        trashedInOutbox = false;
      }
    }
  }

  if (trashedInOutbox) {
    return refs;
  }

  if (latestContentMutation) {
    if (latestContentMutation.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
      collectReferencedIdsFromOp(latestContentMutation.op, refs);
    } else if (latestContentMutation.op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
      const md =
        latestContentMutation.op.contentMarkdown ?? latestContentMutation.sentContentSnapshot;
      addIdsFromMarkdown(refs, md);
      for (const id of latestContentMutation.op.referencedAttachmentIds) {
        refs.add(id);
      }
    }
  } else {
    const replicaDoc = await replicaStore.getEntity<Record<string, unknown>>(
      "document",
      documentId,
    );
    if (replicaDoc && isPlainRecord(replicaDoc.data)) {
      addIdsFromMarkdown(refs, replicaDoc.data.contentMarkdown);
    }
  }

  const replicaNodes = await replicaStore.listEntities<Record<string, unknown>>("outline_node", {
    scopeRootType: "document",
    scopeRootId: documentId,
  });
  for (const nodeEntity of replicaNodes) {
    if (isPlainRecord(nodeEntity.data)) {
      addIdsFromMarkdown(refs, nodeEntity.data.contentMarkdown);
      addIdsFromMarkdown(refs, nodeEntity.data.noteMarkdown);
    }
  }
  for (const m of docMutations) {
    if (!isDocumentContentMutation(m)) {
      collectReferencedIdsFromOp(m.op, refs);
    }
  }

  return refs;
}

export async function collectAllReferencedAttachmentIds(
  replicaStore: LocalReplicaStore,
  mutations: readonly OutboxMutationRecord[],
): Promise<Set<AttachmentId>> {
  const refs = new Set<AttachmentId>();
  const docs = await replicaStore.listEntities<Record<string, unknown>>("document");
  const docIds = new Set<DocumentId>();
  for (const doc of docs) {
    docIds.add(doc.entityId as DocumentId);
  }
  for (const m of mutations) {
    if (m.op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
      docIds.add(m.op.documentId);
    } else if (
      (m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document) ||
      m.op.op === SYNC_OP_NAMES.byKey.OutlineBatch
    ) {
      docIds.add(m.op.entityId);
    }
    collectReferencedIdsFromOp(m.op, refs);
  }
  for (const docId of docIds) {
    const docRefs = await collectReferencedAttachmentIdsForDocument(
      docId,
      replicaStore,
      mutations,
    );
    for (const id of docRefs) {
      refs.add(id);
    }
  }
  return refs;
}
