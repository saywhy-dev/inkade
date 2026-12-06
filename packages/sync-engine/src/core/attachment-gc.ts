import {
  asAttachmentId,
  isPlainRecord,
  isPrefixedId,
  type AttachmentId,
  type AttachmentRecord,
  type DocumentId,
} from "@inkade/core";
import type {
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalReplicaStore,
  OutboxMutationRecord,
  SyncTransport,
} from "../types.ts";

export const DEFAULT_ORPHAN_BLOB_GRACE_MS = 24 * 60 * 60 * 1000;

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

function collectReferencedIdsFromOp(
  op: OutboxMutationRecord["op"],
  target: Set<AttachmentId>,
): void {
  switch (op.kind) {
    case "document.create": {
      addIdsFromMarkdown(target, op.input.contentMarkdown);
      for (const id of op.referencedAttachmentIds ?? []) {
        target.add(id);
      }
      return;
    }
    case "document.update_content": {
      addIdsFromMarkdown(target, op.contentMarkdown);
      for (const id of op.referencedAttachmentIds ?? []) {
        target.add(id);
      }
      return;
    }
    case "outline.batch": {
      for (const subOp of op.operations) {
        if (subOp.op === "create" || subOp.op === "update") {
          addIdsFromMarkdown(target, subOp.contentMarkdown);
          addIdsFromMarkdown(target, subOp.noteMarkdown);
        }
      }
      return;
    }
    case "daily.append": {
      addIdsFromMarkdown(target, op.input.contentMarkdown);
      addIdsFromMarkdown(target, op.input.noteMarkdown);
      return;
    }
    case "highlight.create": {
      addIdsFromMarkdown(target, op.input.noteMarkdown);
      return;
    }
    case "highlight.patch": {
      addIdsFromMarkdown(target, op.patch.noteMarkdown);
      return;
    }
    case "highlight_comment.create": {
      addIdsFromMarkdown(target, op.bodyMarkdown);
      return;
    }
    case "document.patch_meta":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
    case "highlight.delete":
    case "highlight_comment.delete":
    case "space.upsert":
    case "space.archive":
    case "space.delete":
    case "space_property_schema.upsert":
    case "document_template.upsert":
    case "document_template.delete":
    case "saved_view.upsert":
    case "saved_view.delete":
    case "preferences.patch":
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
      return;
  }
}

function isOutboxMutationForDoc(m: OutboxMutationRecord, docId: DocumentId): boolean {
  switch (m.op.kind) {
    case "document.create":
    case "document.update_content":
    case "document.patch_meta":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
    case "outline.batch":
      return m.op.entityId === docId;
    case "highlight.create":
    case "highlight.patch":
    case "highlight.delete":
    case "highlight_comment.create":
    case "highlight_comment.delete":
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
      return m.op.documentId === docId;
    case "daily.append":
      return m.op.entityId === docId;
    default:
      return false;
  }
}

async function collectReferencedAttachmentIdsForDocument(
  documentId: DocumentId,
  replicaStore: LocalReplicaStore,
  mutations: readonly OutboxMutationRecord[],
): Promise<Set<AttachmentId>> {
  const refs = new Set<AttachmentId>();
  const docMutations = mutations
    .filter((m) => isOutboxMutationForDoc(m, documentId))
    .sort((a, b) => a.clientSeq - b.clientSeq);

  // Determine the latest content-authoritative source for the document body:
  // if outbox holds unpushed create/update_content/trash mutations, they supersede replica content.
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

  // Also check replica outline nodes and any non-body outbox mutations targeting this document.
  const replicaNodes = await replicaStore.listEntities<Record<string, unknown>>("outline_node", {
    documentId,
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

async function collectAllReferencedAttachmentIds(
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

export interface AttachmentSyncManagerDeps {
  readonly outboxStore: LocalOutboxStore;
  readonly replicaStore: LocalReplicaStore;
  readonly transport: SyncTransport;
}

export interface FlushPendingBlobsOptions {
  readonly nowMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly onUploaded?:
    | ((attachmentId: AttachmentId, attachment: AttachmentRecord) => void | Promise<void>)
    | undefined;
}

export interface RunOrphanBlobGcOptions {
  readonly nowMs: number;
  readonly graceMs?: number | undefined;
  readonly isInUndoStack?: ((id: AttachmentId) => boolean) | undefined;
}

export interface OrphanBlobGcResult {
  readonly markedOrphanCount: number;
  readonly revivedCount: number;
  readonly deletedCount: number;
}

/**
 * Coordinates create-first attachment blob uploads and 24-hour mark-and-sweep orphan GC.
 */
export class AttachmentSyncManager {
  constructor(private readonly deps: AttachmentSyncManagerDeps) {}

  async flushPendingBlobs(options: FlushPendingBlobsOptions): Promise<{
    readonly uploadedIds: readonly AttachmentId[];
    readonly deferredIds: readonly AttachmentId[];
    readonly orphanedIds: readonly AttachmentId[];
  }> {
    const [blobs, mutations] = await Promise.all([
      this.deps.outboxStore.listPendingBlobs(),
      this.deps.outboxStore.listMutations(),
    ]);
    const nowIso = new Date(options.nowMs).toISOString();
    const pendingCreateDocIds = new Set<DocumentId>(
      mutations
        .filter(
          (m): m is OutboxMutationRecord & {
            readonly op: Extract<OutboxMutationRecord["op"], { kind: "document.create" }>;
          } => m.op.kind === "document.create",
        )
        .map((m) => m.op.entityId),
    );

    const uploadedIds: AttachmentId[] = [];
    const deferredIds: AttachmentId[] = [];
    const orphanedIds: AttachmentId[] = [];

    for (const blob of blobs) {
      if (blob.status !== "pending_upload") {
        continue;
      }
      if (options.signal?.aborted) {
        break;
      }

      // Enforce strict document.create first -> blob upload second ordering.
      if (blob.documentId !== null && pendingCreateDocIds.has(blob.documentId)) {
        deferredIds.push(blob.attachmentId);
        continue;
      }

      // Verify blob is still referenced in latest doc/outbox content before uploading.
      if (blob.documentId !== null) {
        const referenced = await collectReferencedAttachmentIdsForDocument(
          blob.documentId,
          this.deps.replicaStore,
          mutations,
        );
        if (!referenced.has(blob.attachmentId)) {
          if (blob.orphanedAt === null) {
            await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
              orphanedAt: nowIso,
            });
          }
          orphanedIds.push(blob.attachmentId);
          continue;
        }
      }

      if (blob.orphanedAt !== null) {
        await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
          orphanedAt: null,
        });
      }

      await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
        status: "uploading",
        lastError: null,
      });

      try {
        const res = await this.deps.transport.uploadAttachment(
          {
            id: blob.attachmentId,
            ...(blob.documentId !== null ? { documentId: blob.documentId } : {}),
            filename: blob.filename,
            mimeType: blob.mimeType,
            bytes: blob.bytes,
            sha256: blob.sha256,
          },
          options.signal ? { signal: options.signal } : undefined,
        );
        await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
          status: "uploaded",
          lastError: null,
        });
        uploadedIds.push(blob.attachmentId);
        await options.onUploaded?.(blob.attachmentId, res.attachment);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
          status: "pending_upload",
          lastError: message,
        });
        throw err;
      }
    }

    return { uploadedIds, deferredIds, orphanedIds };
  }

  async runOrphanBlobGc(options: RunOrphanBlobGcOptions): Promise<OrphanBlobGcResult> {
    const graceMs = options.graceMs ?? DEFAULT_ORPHAN_BLOB_GRACE_MS;
    const nowIso = new Date(options.nowMs).toISOString();
    const [blobs, mutations] = await Promise.all([
      this.deps.outboxStore.listPendingBlobs(),
      this.deps.outboxStore.listMutations(),
    ]);

    const docRefCache = new Map<DocumentId, Set<AttachmentId>>();
    let globalRefs: Set<AttachmentId> | null = null;
    let markedOrphanCount = 0;
    let revivedCount = 0;
    let deletedCount = 0;

    for (const blob of blobs) {
      if (blob.status === "uploaded") {
        const createdAtMs = Date.parse(blob.createdAt);
        const orphanAtMs = blob.orphanedAt !== null ? Date.parse(blob.orphanedAt) : Number.NaN;
        const createdExpired = Number.isFinite(createdAtMs) && options.nowMs - createdAtMs >= graceMs;
        const orphanExpired = Number.isFinite(orphanAtMs) && options.nowMs - orphanAtMs >= graceMs;
        if (createdExpired || orphanExpired) {
          await this.deps.outboxStore.deletePendingBlob(blob.attachmentId);
          deletedCount += 1;
        }
        continue;
      }

      let isReferenced = options.isInUndoStack?.(blob.attachmentId) ?? false;
      if (!isReferenced) {
        if (blob.documentId !== null) {
          let docRefs = docRefCache.get(blob.documentId);
          if (!docRefs) {
            docRefs = await collectReferencedAttachmentIdsForDocument(
              blob.documentId,
              this.deps.replicaStore,
              mutations,
            );
            docRefCache.set(blob.documentId, docRefs);
          }
          isReferenced = docRefs.has(blob.attachmentId);
        } else {
          if (globalRefs === null) {
            globalRefs = await collectAllReferencedAttachmentIds(
              this.deps.replicaStore,
              mutations,
            );
          }
          isReferenced = globalRefs.has(blob.attachmentId);
        }
      }

      if (isReferenced) {
        if (blob.orphanedAt !== null) {
          await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
            orphanedAt: null,
          });
          revivedCount += 1;
        }
        continue;
      }

      if (blob.orphanedAt === null) {
        await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
          orphanedAt: nowIso,
        });
        markedOrphanCount += 1;
        continue;
      }

      const orphanedAtMs = Date.parse(blob.orphanedAt);
      if (Number.isFinite(orphanedAtMs) && options.nowMs - orphanedAtMs >= graceMs) {
        await this.deps.outboxStore.deletePendingBlob(blob.attachmentId);
        deletedCount += 1;
      }
    }

    return { markedOrphanCount, revivedCount, deletedCount };
  }
}

export type PendingBlobLookup = LocalPendingBlobRecord;
