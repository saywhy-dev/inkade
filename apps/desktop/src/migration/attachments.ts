import {
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_OVERSIZE_ENTITY_BYTES,
  asAttachmentId,
  asDocumentId,
  sha256Hex,
} from "@inkade/core";
import type { MigrationContext } from "./types.ts";
import { LocalToRemoteMigrationError } from "./types.ts";
import { createSnapshotCheckpoint, emitProgress } from "./state.ts";
import { extractReferencedAttachmentIds } from "./attachments-refs.ts";

const TEXT_ENCODER = new TextEncoder();
const ATTACHMENT_URL_PATTERN = /(\/api\/v1\/attachments\/)(att_[A-Za-z0-9_-]+)/g;

export function rewriteAttachmentUrlsInText(
  text: string,
  idMap: ReadonlyMap<string, string>,
): string {
  if (!text || idMap.size === 0) return text;
  return text.replace(ATTACHMENT_URL_PATTERN, (_full, prefix: string, attId: string) => {
    const mapped = idMap.get(attId) ?? attId;
    return `${prefix}${mapped}`;
  });
}

export { extractReferencedAttachmentIds };

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  return value.startsWith("http://") || value.startsWith("https://");
}

export interface OversizeDocPayload {
  readonly localId: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly title: string;
}

export interface DocumentPayloadPlan {
  readonly activeLocalDocs: readonly import("@inkade/core").DocumentRecord[];
  readonly activeLocalDocIdSet: ReadonlySet<string>;
  readonly docContentByLocalId: ReadonlyMap<string, string>;
  readonly docBlobShaByLocalId: ReadonlyMap<string, string>;
  readonly oversizeDocs: readonly OversizeDocPayload[];
  readonly validMappedAttachmentIdSet: ReadonlySet<string>;
  readonly docVersionByMappedDocId: ReadonlyMap<string, number>;
}

export function prepareDocumentPayloads(ctx: MigrationContext): DocumentPayloadPlan {
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;
  const activeLocalDocs = ctx.localBundle.documents.filter((doc) => doc.trashedAt === null);
  const activeLocalDocIdSet = new Set<string>(activeLocalDocs.map((doc) => doc.id));
  const docContentByLocalId = new Map<string, string>();
  const docBlobShaByLocalId = new Map<string, string>();
  const oversizeDocs: OversizeDocPayload[] = [];

  for (const doc of activeLocalDocs) {
    if (ctx.remapPlan.skipCreateDocumentIds.has(doc.id)) continue;
    const rewrittenContent = rewriteAttachmentUrlsInText(doc.contentMarkdown, ctx.state.idMap);
    docContentByLocalId.set(doc.id, rewrittenContent);
    const bytes = TEXT_ENCODER.encode(rewrittenContent);
    if (bytes.byteLength > SYNC_OVERSIZE_ENTITY_BYTES) {
      const contentSha = sha256Hex(bytes);
      docBlobShaByLocalId.set(doc.id, contentSha);
      oversizeDocs.push({
        localId: doc.id,
        bytes,
        sha256: contentSha,
        title: doc.title || doc.id,
      });
    }
  }

  const validMappedAttachmentIdSet = new Set<string>(
    ctx.localBundle.attachments.map((att) => mapId(att.id)),
  );
  const docVersionByMappedDocId = new Map<string, number>();
  for (const doc of activeLocalDocs) {
    docVersionByMappedDocId.set(asDocumentId(mapId(doc.id)), Math.max(1, doc.version));
  }

  return {
    activeLocalDocs,
    activeLocalDocIdSet,
    docContentByLocalId,
    docBlobShaByLocalId,
    oversizeDocs,
    validMappedAttachmentIdSet,
    docVersionByMappedDocId,
  };
}

export async function uploadOversizeBlobs(
  ctx: MigrationContext,
  oversizeDocs: readonly OversizeDocPayload[],
): Promise<void> {
  if (oversizeDocs.length === 0) return;

  const totalChunks = oversizeDocs.reduce(
    (sum, item) => sum + Math.max(1, Math.ceil(item.bytes.byteLength / SYNC_BLOB_CHUNK_MAX_BYTES)),
    0,
  );
  let uploadedChunks = 0;

  for (const docBlob of oversizeDocs) {
    const chunkCount = Math.max(1, Math.ceil(docBlob.bytes.byteLength / SYNC_BLOB_CHUNK_MAX_BYTES));
    if (ctx.state.completedBlobSha256s.has(docBlob.sha256)) {
      uploadedChunks += chunkCount;
      emitProgress(ctx.input.onProgress, {
        phase: "uploading_blobs",
        done: uploadedChunks,
        total: totalChunks,
        currentItem: docBlob.title,
      });
      continue;
    }

    try {
      for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
        const start = chunkIndex * SYNC_BLOB_CHUNK_MAX_BYTES;
        const end = Math.min(docBlob.bytes.byteLength, start + SYNC_BLOB_CHUNK_MAX_BYTES);
        await ctx.input.remoteClient.sync.uploadBlobChunk(
          docBlob.sha256,
          chunkIndex,
          chunkCount,
          docBlob.bytes.subarray(start, end),
        );
        uploadedChunks += 1;
        emitProgress(ctx.input.onProgress, {
          phase: "uploading_blobs",
          done: uploadedChunks,
          total: totalChunks,
          currentItem: docBlob.title,
        });
      }
      ctx.state.completedBlobSha256s.add(docBlob.sha256);
    } catch (error) {
      throw new LocalToRemoteMigrationError(
        "MIGRATION_STEP_FAILED",
        `Failed uploading chunked markdown blob for "${docBlob.title}": ${
          error instanceof Error ? error.message : String(error)
        }`,
        createSnapshotCheckpoint(ctx.state),
        error,
      );
    }
  }
}

export interface AttachmentMigrationResult {
  readonly uploadedAttachments: number;
  readonly skippedAttachments: number;
}

export async function migrateAttachments(ctx: MigrationContext): Promise<AttachmentMigrationResult> {
  let uploadedAttachments = 0;
  let skippedAttachments = 0;
  const totalAttachments = ctx.localBundle.attachments.length;
  const mapId = (rawId: string): string => ctx.state.idMap.get(rawId) ?? rawId;

  for (let idx = 0; idx < totalAttachments; idx += 1) {
    const att = ctx.localBundle.attachments[idx];
    if (!att) continue;
    const mappedAttachmentId = asAttachmentId(mapId(att.id));
    const mappedDocumentId = att.documentId ? asDocumentId(mapId(att.documentId)) : undefined;

    if (
      ctx.state.completedAttachmentIds.has(att.id) ||
      ctx.state.completedAttachmentIds.has(mappedAttachmentId)
    ) {
      skippedAttachments += 1;
      ctx.state.skippedAttachmentIds.add(att.id);
      emitProgress(ctx.input.onProgress, {
        phase: "migrating_attachments",
        done: idx + 1,
        total: totalAttachments,
        currentItem: att.filename,
      });
      continue;
    }

    try {
      const bytes = await ctx.input.localClient.attachments.download(asAttachmentId(att.id));
      const attachmentSha = att.sha256.trim() ? att.sha256 : sha256Hex(bytes);
      await ctx.input.remoteClient.attachments.upload({
        id: mappedAttachmentId,
        sha256: attachmentSha,
        ...(mappedDocumentId !== undefined ? { documentId: mappedDocumentId } : {}),
        filename: att.filename,
        ...(att.mimeType ? { mimeType: att.mimeType } : {}),
        data: bytes,
        ...(typeof att.extractedText === "string" ? { extractedText: att.extractedText } : {}),
      });
      ctx.state.completedAttachmentIds.add(att.id);
      uploadedAttachments += 1;
      emitProgress(ctx.input.onProgress, {
        phase: "migrating_attachments",
        done: idx + 1,
        total: totalAttachments,
        currentItem: att.filename,
      });
    } catch (error) {
      throw new LocalToRemoteMigrationError(
        "MIGRATION_STEP_FAILED",
        `Failed migrating attachment "${att.filename}" (${att.id}): ${
          error instanceof Error ? error.message : String(error)
        }`,
        createSnapshotCheckpoint(ctx.state),
        error,
      );
    }
  }

  return { uploadedAttachments, skippedAttachments };
}
