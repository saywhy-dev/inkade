import {
  asAttachmentId,
  isPlainRecord,
  isPrefixedId,
  type AttachmentId,
  type DocumentId,
  type SyncMutationOp,
} from "@inkade/core";
import type { LocalReplicaStore, OutboxMutationRecord } from "../types/index.ts";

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

type OpRefExtractor = (op: SyncMutationOp, target: Set<AttachmentId>) => void;

const NOOP_REF_EXTRACTOR: OpRefExtractor = () => {};

const OP_REF_EXTRACTORS: { readonly [K in SyncMutationOp["kind"]]: OpRefExtractor } = {
  "document.create": (op, target) => {
    const typed = op as Extract<SyncMutationOp, { kind: "document.create" }>;
    addIdsFromMarkdown(target, typed.input.contentMarkdown);
    for (const id of typed.referencedAttachmentIds ?? []) target.add(id);
  },
  "document.update_content": (op, target) => {
    const typed = op as Extract<SyncMutationOp, { kind: "document.update_content" }>;
    addIdsFromMarkdown(target, typed.contentMarkdown);
    for (const id of typed.referencedAttachmentIds ?? []) target.add(id);
  },
  "outline.batch": (op, target) => {
    const typed = op as Extract<SyncMutationOp, { kind: "outline.batch" }>;
    for (const subOp of typed.operations) {
      if (subOp.op === "create" || subOp.op === "update") {
        addIdsFromMarkdown(target, subOp.contentMarkdown);
        addIdsFromMarkdown(target, subOp.noteMarkdown);
      }
    }
  },
  "daily.append": (op, target) => {
    const typed = op as Extract<SyncMutationOp, { kind: "daily.append" }>;
    addIdsFromMarkdown(target, typed.input.contentMarkdown);
    addIdsFromMarkdown(target, typed.input.noteMarkdown);
  },
  "task.create": (op, target) => {
    addIdsFromMarkdown(target, (op as Extract<SyncMutationOp, { kind: "task.create" }>).input.descriptionMarkdown);
  },
  "task.update": (op, target) => {
    addIdsFromMarkdown(target, (op as Extract<SyncMutationOp, { kind: "task.update" }>).patch.descriptionMarkdown);
  },
  "entity_comment.create": (op, target) => {
    addIdsFromMarkdown(target, (op as Extract<SyncMutationOp, { kind: "entity_comment.create" }>).input.bodyMarkdown);
  },
  "entity_comment.update": (op, target) => {
    addIdsFromMarkdown(target, (op as Extract<SyncMutationOp, { kind: "entity_comment.update" }>).patch.bodyMarkdown);
  },
  "attachment.bind_entity": (op, target) => {
    target.add((op as Extract<SyncMutationOp, { kind: "attachment.bind_entity" }>).attachmentId);
  },
  "document.patch_meta": NOOP_REF_EXTRACTOR,
  "document.trash": NOOP_REF_EXTRACTOR,
  "document.restore": NOOP_REF_EXTRACTOR,
  "task.delete": NOOP_REF_EXTRACTOR,
  "project.create": NOOP_REF_EXTRACTOR,
  "project.update": NOOP_REF_EXTRACTOR,
  "project.delete": NOOP_REF_EXTRACTOR,
  "project_milestone.upsert": NOOP_REF_EXTRACTOR,
  "project_milestone.delete": NOOP_REF_EXTRACTOR,
  "workflow_state.upsert": NOOP_REF_EXTRACTOR,
  "workflow_state.delete": NOOP_REF_EXTRACTOR,
  "entity_comment.delete": NOOP_REF_EXTRACTOR,
  "entity_link.create": NOOP_REF_EXTRACTOR,
  "entity_link.update": NOOP_REF_EXTRACTOR,
  "entity_link.delete": NOOP_REF_EXTRACTOR,
  "tag.attach": NOOP_REF_EXTRACTOR,
  "tag.detach": NOOP_REF_EXTRACTOR,
  "attachment.unbind_entity": NOOP_REF_EXTRACTOR,
  "entity_property_schema.upsert": NOOP_REF_EXTRACTOR,
  "entity_property_schema.delete": NOOP_REF_EXTRACTOR,
  "space.upsert": NOOP_REF_EXTRACTOR,
  "space.archive": NOOP_REF_EXTRACTOR,
  "space.delete": NOOP_REF_EXTRACTOR,
  "document_template.upsert": NOOP_REF_EXTRACTOR,
  "document_template.delete": NOOP_REF_EXTRACTOR,
  "saved_view.upsert": NOOP_REF_EXTRACTOR,
  "saved_view.delete": NOOP_REF_EXTRACTOR,
  "preferences.patch": NOOP_REF_EXTRACTOR,
  "pdf_annotation.upsert": NOOP_REF_EXTRACTOR,
  "pdf_annotation.delete": NOOP_REF_EXTRACTOR,
  "tag.upsert_meta": NOOP_REF_EXTRACTOR,
};

export function collectReferencedIdsFromOp(
  op: OutboxMutationRecord["op"],
  target: Set<AttachmentId>,
): void {
  OP_REF_EXTRACTORS[op.kind](op, target);
}

function isOutboxMutationForDoc(m: OutboxMutationRecord, docId: DocumentId): boolean {
  switch (m.op.kind) {
    case "document.create":
    case "document.update_content":
    case "document.patch_meta":
    case "document.trash":
    case "document.restore":
    case "outline.batch":
    case "daily.append":
      return m.op.entityId === docId;
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
      return m.op.documentId === docId;
    case "entity_comment.create":
    case "tag.attach":
    case "tag.detach":
    case "attachment.bind_entity":
    case "attachment.unbind_entity":
      return m.op.targetType === "document" && m.op.targetId === docId;
    default:
      return false;
  }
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
    if (m.op.kind === "document.create" || m.op.kind === "document.update_content") {
      latestContentMutation = m;
      trashedInOutbox = false;
    } else if (m.op.kind === "document.trash") {
      trashedInOutbox = true;
    } else if (m.op.kind === "document.restore") {
      trashedInOutbox = false;
    }
  }

  if (trashedInOutbox) {
    return refs;
  }

  if (latestContentMutation) {
    if (latestContentMutation.op.kind === "document.create") {
      collectReferencedIdsFromOp(latestContentMutation.op, refs);
    } else if (latestContentMutation.op.kind === "document.update_content") {
      const md =
        latestContentMutation.op.contentMarkdown ?? latestContentMutation.sentContentSnapshot;
      addIdsFromMarkdown(refs, md);
      for (const id of latestContentMutation.op.referencedAttachmentIds ?? []) {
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
    if (m.op.kind !== "document.create" && m.op.kind !== "document.update_content") {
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
    if (
      m.op.kind === "document.create" ||
      m.op.kind === "document.update_content" ||
      m.op.kind === "outline.batch"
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
