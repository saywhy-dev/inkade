import {
  asAttachmentId,
  asDocumentId,
  CORE_ENTITY_TYPES,
  OBJECT_BLOB_ROLES,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_OVERSIZE_ENTITY_BYTES,
  type AttachmentId,
  type DocumentRecord,
} from "@inkade/core";
import {
  extractMarkdownAttachmentRefs,
  rewriteMarkdownAttachmentsAndLinks,
} from "@inkade/migration-core";
import { createIdMapper } from "./remap-helpers.ts";
import { createSnapshotCheckpoint, emitProgress } from "./state.ts";
import { LocalToRemoteMigrationError, type MigrationContext } from "./types.ts";

const TEXT_ENCODER = new TextEncoder();

export function rewriteMarkdownReferences(
  text: string,
  idMap: ReadonlyMap<string, string>,
): string {
  return rewriteMarkdownAttachmentsAndLinks(text, idMap, { rewriteInkadeFences: true });
}

export function extractReferencedAttachmentIds(
  text: string,
  validAttachmentIds: ReadonlySet<string>,
): AttachmentId[] {
  if (!text) return [];
  return extractMarkdownAttachmentRefs(text, validAttachmentIds).map((id) => asAttachmentId(id));
}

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
  readonly activeLocalDocs: readonly DocumentRecord[];
  readonly activeLocalDocIdSet: ReadonlySet<string>;
  readonly docContentByLocalId: ReadonlyMap<string, string>;
  readonly docBlobShaByLocalId: ReadonlyMap<string, string>;
  readonly oversizeDocs: readonly OversizeDocPayload[];
  readonly oversizeDocBySha256: Map<string, OversizeDocPayload>;
  readonly validMappedAttachmentIdSet: ReadonlySet<string>;
  readonly docVersionByMappedDocId: ReadonlyMap<string, number>;
  readonly explicitInlineBoundAttIdsByLocalDocId: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface ResolvedLiveDocumentPayload {
  readonly contentMarkdown: string;
  readonly contentBlobSha256: string | undefined;
}

/**
 * Rewrites a document's Markdown against the live `idMap` (reflecting runtime server redirects)
 * and dynamically registers any updated oversize blob payload by its fresh SHA-256.
 */
export function resolveLiveDocumentPayload(
  doc: DocumentRecord,
  liveIdMap: ReadonlyMap<string, string>,
  docPlan: DocumentPayloadPlan,
): ResolvedLiveDocumentPayload {
  const contentMarkdown = rewriteMarkdownReferences(doc.contentMarkdown, liveIdMap);
  const bytes = TEXT_ENCODER.encode(contentMarkdown);
  if (bytes.byteLength > SYNC_OVERSIZE_ENTITY_BYTES) {
    const contentSha = sha256Hex(bytes);
    if (!docPlan.oversizeDocBySha256.has(contentSha)) {
      docPlan.oversizeDocBySha256.set(contentSha, {
        localId: doc.id,
        bytes,
        sha256: contentSha,
        title: doc.title || doc.id,
      });
    }
    return { contentMarkdown, contentBlobSha256: contentSha };
  }
  return { contentMarkdown, contentBlobSha256: undefined };
}

export function prepareDocumentPayloads(ctx: MigrationContext): DocumentPayloadPlan {
  const mapId = createIdMapper(ctx.state.idMap);
  const activeLocalDocs = ctx.localBundle.documents.filter((doc) => doc.trashedAt === null);
  const activeLocalDocIdSet = new Set<string>(activeLocalDocs.map((doc) => doc.id));
  const docContentByLocalId = new Map<string, string>();
  const docBlobShaByLocalId = new Map<string, string>();
  const oversizeDocs: OversizeDocPayload[] = [];
  const oversizeDocBySha256 = new Map<string, OversizeDocPayload>();

  for (const doc of activeLocalDocs) {
    if (ctx.remapPlan.skipCreateDocumentIds.has(doc.id)) continue;
    const rewrittenContent = rewriteMarkdownReferences(doc.contentMarkdown, ctx.state.idMap);
    docContentByLocalId.set(doc.id, rewrittenContent);
    const bytes = TEXT_ENCODER.encode(rewrittenContent);
    if (bytes.byteLength > SYNC_OVERSIZE_ENTITY_BYTES) {
      const contentSha = sha256Hex(bytes);
      docBlobShaByLocalId.set(doc.id, contentSha);
      const entry: OversizeDocPayload = {
        localId: doc.id,
        bytes,
        sha256: contentSha,
        title: doc.title || doc.id,
      };
      oversizeDocs.push(entry);
      oversizeDocBySha256.set(contentSha, entry);
    }
  }

  const validMappedAttachmentIdSet = new Set<string>(
    ctx.localBundle.attachments.map((att) => mapId(att.id)),
  );
  const docVersionByMappedDocId = new Map<string, number>();
  for (const doc of activeLocalDocs) {
    docVersionByMappedDocId.set(asDocumentId(mapId(doc.id)), Math.max(1, doc.version));
  }

  const explicitInlineBoundAttIdsByLocalDocId = new Map<string, Set<string>>();
  for (const ob of ctx.localBundle.objectBlobs) {
    if (
      ob.deletedAt !== null ||
      ob.objectType !== CORE_ENTITY_TYPES.byKey.Document ||
      ob.role !== OBJECT_BLOB_ROLES.byKey.Inline
    ) {
      continue;
    }
    let set = explicitInlineBoundAttIdsByLocalDocId.get(ob.objectId);
    if (!set) {
      set = new Set<string>();
      explicitInlineBoundAttIdsByLocalDocId.set(ob.objectId, set);
    }
    set.add(mapId(ob.blobId));
  }

  return {
    activeLocalDocs,
    activeLocalDocIdSet,
    docContentByLocalId,
    docBlobShaByLocalId,
    oversizeDocs,
    oversizeDocBySha256,
    validMappedAttachmentIdSet,
    docVersionByMappedDocId,
    explicitInlineBoundAttIdsByLocalDocId,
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
