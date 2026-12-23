import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import { extractReferencedAttachmentIds, sha256Hex, COMMENT_ANCHOR_KINDS, CORE_ENTITY_TYPES } from "@inkade/core/pure";
import type {
  AttachmentId,
  DocumentId,
  DocumentRecord,
  OutlineNode,
  OutlineNodeId,
  SpaceId,
} from "@inkade/core";
import { t } from "@inkade/i18n/clipper";
import { formatRedactedDiagnostic } from "../shared/webext.ts";
import type { FetchLike, InkadeClient } from "@inkade/sdk";
import type { ClipExtractionMode } from "../shared/storage/types.ts";
import { appendClipToDaily, appendClipToDailySafely, resolveTargetSpaceId } from "./connection.ts";
import {
  fallbackFailedPreparedImages,
  mirrorImagesAndPatchDocument,
  prepareClipImages,
  uploadPreparedClipImages,
  type PreparedClipImage,
} from "./image-mirror.ts";
import {
  createClipperAttachmentId,
  createClipperDocumentId,
  hasSyncPushSupport,
  pushSingleSyncMutation,
  recordAttemptedSyncMeta,
  resolveDocumentFromSyncResult,
  type ClipperQueuedSyncMeta,
} from "./sync-protocol.ts";

export interface SyncClipPageInput {
  readonly extracted: ExtractedArticle;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly markdownOverride?: string | undefined;
  readonly personalNote?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly baseVersion?: number | undefined;
  readonly baseContentSha256?: string | undefined;
  readonly updateMetadataOnly?: boolean | undefined;
  readonly mode?: ClipExtractionMode | undefined;
  readonly mirrorImages?: boolean | undefined;
  readonly asyncMirror?: boolean | undefined;
  readonly compressWebp?: boolean | undefined;
  readonly saveHtmlSnapshot?: boolean | undefined;
  readonly appendToDaily?: boolean | undefined;
  readonly dailyLineOverride?: string | undefined;
  readonly fetchFn?: FetchLike | typeof fetch | undefined;
  readonly onBackgroundTasks?: ((promise: Promise<void>) => void) | undefined;
  readonly entityId?: DocumentId | undefined;
  readonly ingestedDocumentId?: DocumentId | undefined;
  readonly mutationId?: string | undefined;
  readonly clientId?: string | undefined;
  readonly clientSeq?: number | undefined;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
  readonly dailyNodeId?: OutlineNodeId | undefined;
  readonly dailyMutationId?: string | undefined;
  readonly preallocatedImageIds?: ReadonlyMap<string, AttachmentId> | undefined;
  readonly notePersisted?: boolean | undefined;
  readonly noteFingerprint?: string | undefined;
}

export interface SyncClipPageResult {
  readonly document: DocumentRecord;
  readonly mirroredImages: number;
  readonly mirrorPending: boolean;
  readonly conflictSkipped: boolean;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
  readonly dailyNode?: OutlineNode | undefined;
  readonly mode: ClipExtractionMode;
}

interface PostCreateAssets {
  readonly mirroredImages: number;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
  readonly conflictSkipped: boolean;
}

interface PreparedHtmlSnapshot {
  readonly attachmentId: AttachmentId;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

const textEncoder = new TextEncoder();

function prepareHtmlSnapshot(
  htmlSnapshot: string,
  enabled: boolean,
  preferredId?: AttachmentId,
): PreparedHtmlSnapshot | undefined {
  if (!enabled || htmlSnapshot.trim().length === 0) {
    return undefined;
  }
  const bytes = textEncoder.encode(htmlSnapshot);
  return {
    attachmentId: preferredId ?? createClipperAttachmentId(),
    bytes,
    sha256: sha256Hex(bytes),
  };
}

async function uploadPreparedHtmlSnapshot(
  client: InkadeClient,
  documentId: DocumentId,
  snapshot: PreparedHtmlSnapshot,
): Promise<AttachmentId | undefined> {
  try {
    const uploaded = await client.attachments.upload({
      id: snapshot.attachmentId,
      sha256: snapshot.sha256,
      documentId,
      filename: "snapshot.html",
      mimeType: "text/html; charset=utf-8",
      data: snapshot.bytes,
    });
    return uploaded.attachment.id;
  } catch (err) {
    // snapshot.html is auxiliary; the clip body already committed. Return undefined so callers omit
    // the ref, but keep a diagnostic instead of silently swallowing the failure.
    console.warn("[Inkade Clipper] HTML snapshot upload failed:", documentId, err);
    return undefined;
  }
}

/**
 * Uploads the HTML snapshot and mirrors remote images in the background after async clip creation.
 */
async function runAsyncPostCreateAssets(
  client: InkadeClient,
  doc: DocumentRecord,
  input: SyncClipPageInput,
  contentMarkdown: string,
  baseSourceMeta: Record<string, unknown>,
  mirrorImages: boolean,
  preparedSnapshot: PreparedHtmlSnapshot | undefined,
): Promise<PostCreateAssets> {
  const snapshotAttachmentId = preparedSnapshot
    ? await uploadPreparedHtmlSnapshot(client, doc.id, preparedSnapshot)
    : undefined;

  if (mirrorImages && input.extracted.imageUrls.length > 0) {
    const mirrorResult = await mirrorImagesAndPatchDocument(client, {
      documentId: doc.id,
      expectedVersion: doc.version,
      originalMarkdown: contentMarkdown,
      imageUrls: input.extracted.imageUrls,
      sourcePageUrl: input.extracted.url,
      baseSourceMeta,
      snapshotAttachmentId,
      compressWebp: input.compressWebp,
      fetchFn: input.fetchFn,
      preallocatedAttachmentIds: input.preallocatedImageIds,
    });
    return {
      mirroredImages: mirrorResult.mirroredImages,
      snapshotAttachmentId,
      conflictSkipped: mirrorResult.conflictSkipped,
    };
  }

  return {
    mirroredImages: 0,
    snapshotAttachmentId,
    conflictSkipped: false,
  };
}

/**
 * Clip create/update for `client-dom` mode via `/api/v1/sync/push` with deterministic IDs
 * and `>400KB` chunking (`documents.update` is used only when `baseVersion` is absent).
 */
async function upsertClipDocument(
  client: InkadeClient,
  input: SyncClipPageInput,
  finalTitle: string,
  contentMarkdown: string,
  sourceMeta: Record<string, unknown>,
  tags: readonly string[],
  referencedAttachmentIds: readonly AttachmentId[],
  deterministicDocId: DocumentId,
): Promise<DocumentRecord> {
  if (input.existingDocumentId) {
    if (input.baseVersion !== undefined) {
      const baseContentSha256 = input.baseContentSha256 ?? sha256Hex("");
      const pushed = await pushSingleSyncMutation(client, {
        mutationId: input.mutationId,
        clientId: input.clientId,
        clientSeq: input.clientSeq,
        op: {
          op: "prose.patch",
          documentId: input.existingDocumentId,
          baseVersion: input.baseVersion,
          baseContentSha256,
          contentMarkdown,
          contentSha256: sha256Hex(contentMarkdown),
          referencedAttachmentIds: [...referencedAttachmentIds],
        },
        metaForRetry: {
          entityId: input.existingDocumentId,
          documentId: input.existingDocumentId,
          baseVersion: input.baseVersion,
          baseContentSha256,
          snapshotAttachmentId: input.snapshotAttachmentId,
        },
      });
      return resolveDocumentFromSyncResult(client, pushed.result, input.existingDocumentId);
    }

    return client.documents.update(input.existingDocumentId, {
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      title: finalTitle,
      contentMarkdown,
      tags: [...tags],
      sourceMeta,
      ...(input.properties !== undefined ? { properties: input.properties } : {}),
      changeSummary: t("clipper.changeSummaryClipCreated"),
    });
  }

  let spaceId: SpaceId;
  try {
    spaceId = await resolveTargetSpaceId(client, input.spaceId);
  } catch (err) {
    recordAttemptedSyncMeta(err, {
      entityId: deterministicDocId,
      documentId: deterministicDocId,
      ...(input.mutationId ? { mutationId: input.mutationId } : {}),
      ...(input.clientId ? { clientId: input.clientId } : {}),
      ...(input.clientSeq !== undefined ? { clientSeq: input.clientSeq } : {}),
      ...(input.snapshotAttachmentId ? { snapshotAttachmentId: input.snapshotAttachmentId } : {}),
      ...(input.dailyNodeId ? { nodeId: input.dailyNodeId } : {}),
      ...(input.dailyMutationId ? { dailyNodeMutationId: input.dailyMutationId } : {}),
    });
    throw err;
  }

  const docInput = {
    spaceId,
    kind: "clip" as const,
    title: finalTitle,
    contentMarkdown,
    tags: [...tags],
    sourceUrl: input.extracted.url,
    sourceMeta,
    ...(input.properties !== undefined ? { properties: input.properties } : {}),
    pinned: false,
  };

  const pushed = await pushSingleSyncMutation(client, {
    mutationId: input.mutationId,
    clientId: input.clientId,
    clientSeq: input.clientSeq,
    op: {
      op: "object.upsert",
      entityType: "document",
      entityId: deterministicDocId,
      payload: {
        ...docInput,
        ...(referencedAttachmentIds.length > 0
          ? { referencedAttachmentIds: [...referencedAttachmentIds] }
          : {}),
      },
    },
    metaForRetry: {
      entityId: deterministicDocId,
      documentId: deterministicDocId,
      ...(input.snapshotAttachmentId ? { snapshotAttachmentId: input.snapshotAttachmentId } : {}),
      ...(input.dailyNodeId ? { nodeId: input.dailyNodeId } : {}),
      ...(input.dailyMutationId ? { dailyNodeMutationId: input.dailyMutationId } : {}),
    },
  });
  return resolveDocumentFromSyncResult(client, pushed.result, deterministicDocId);
}

interface NotePersistenceState {
  readonly notePersisted: boolean;
  readonly noteFingerprint?: string | undefined;
}

async function persistPersonalNoteComment(
  client: InkadeClient,
  documentId: DocumentId,
  personalNote: string | undefined,
  persisted: { readonly notePersisted?: boolean | undefined; readonly noteFingerprint?: string | undefined } = {},
): Promise<NotePersistenceState> {
  const cleanNote = personalNote?.trim();
  if (!cleanNote) return { notePersisted: false };
  const noteFingerprint = sha256Hex(cleanNote);
  if (persisted.notePersisted === true && persisted.noteFingerprint === noteFingerprint) {
    return { notePersisted: true, noteFingerprint };
  }
  const idempotencyKey = `clipper-note:${sha256Hex(`${documentId}\n${noteFingerprint}`)}`;
  await client.comments.create(
    {
      targetType: CORE_ENTITY_TYPES.byKey.Document,
      targetId: documentId,
      anchorKind: COMMENT_ANCHOR_KINDS.byKey.Entity,
      bodyMarkdown: cleanNote,
    },
    { idempotencyKey },
  );
  return { notePersisted: true, noteFingerprint };
}

async function ingestClipViaServer(
  client: InkadeClient,
  input: SyncClipPageInput,
  finalTitle: string,
  tags: readonly string[],
  mirrorImages: boolean,
  saveHtmlSnapshot: boolean,
): Promise<SyncClipPageResult> {
  if (input.ingestedDocumentId) {
    let noteState: NotePersistenceState = { notePersisted: false };
    try {
      noteState = await persistPersonalNoteComment(
        client,
        input.ingestedDocumentId,
        input.personalNote,
        {
          notePersisted: input.notePersisted,
          noteFingerprint: input.noteFingerprint,
        },
      );
      const dailyNode = input.appendToDaily
        ? await appendClipToDaily(client, {
            title: finalTitle,
            url: input.extracted.url,
            customMarkdown: input.dailyLineOverride,
            nodeId: input.dailyNodeId,
            mutationId: input.dailyMutationId,
            clientId: input.clientId,
          })
        : undefined;
      const existingDoc = await client.documents.get(input.ingestedDocumentId);
      return {
        document: existingDoc,
        mirroredImages: 0,
        mirrorPending: false,
        conflictSkipped: false,
        ...(dailyNode ? { dailyNode } : {}),
        mode: "server-ingest",
      };
    } catch (err) {
      recordAttemptedSyncMeta(err, {
        entityId: input.ingestedDocumentId,
        documentId: input.ingestedDocumentId,
        ingestedDocumentId: input.ingestedDocumentId,
        ...(noteState.notePersisted
          ? {
              notePersisted: true,
              noteFingerprint: noteState.noteFingerprint,
            }
          : {}),
      });
      throw err;
    }
  }

  const ingested = await client.clips.ingestUrl({
    url: input.extracted.url,
    ...(input.spaceId ? { spaceId: input.spaceId } : {}),
    tags: [...tags],
    title: finalTitle,
    mirrorImages,
    saveHtmlSnapshot,
  });
  let dailyNode: OutlineNode | undefined;
  let noteState: NotePersistenceState = { notePersisted: false };
  try {
    noteState = await persistPersonalNoteComment(
      client,
      ingested.document.id,
      input.personalNote,
      {
        notePersisted: input.notePersisted,
        noteFingerprint: input.noteFingerprint,
      },
    );
    dailyNode = input.appendToDaily
      ? await appendClipToDaily(client, {
          title: ingested.document.title,
          url: input.extracted.url,
          customMarkdown: input.dailyLineOverride,
          nodeId: input.dailyNodeId,
          mutationId: input.dailyMutationId,
          clientId: input.clientId,
        })
      : undefined;
  } catch (err) {
    // Preserve the server-created document ID so retries only finish the note/daily step
    // instead of re-calling ingestUrl and creating a duplicate clip.
    recordAttemptedSyncMeta(err, {
      entityId: ingested.document.id,
      documentId: ingested.document.id,
      ingestedDocumentId: ingested.document.id,
      ...(noteState.notePersisted
        ? {
            notePersisted: true,
            noteFingerprint: noteState.noteFingerprint,
          }
        : {}),
    });
    throw err;
  }
  return {
    document: ingested.document,
    mirroredImages: ingested.mirroredImages,
    mirrorPending: false,
    conflictSkipped: false,
    ...(dailyNode ? { dailyNode } : {}),
    mode: "server-ingest",
  };
}

async function rollbackFailedMirroredImages(
  client: InkadeClient,
  doc: DocumentRecord,
  effectiveMarkdown: string,
  failedImages: readonly PreparedClipImage[],
  uploadedCount: number,
  baseSourceMeta: Record<string, unknown>,
  snapshotAttachmentId: AttachmentId | undefined,
): Promise<DocumentRecord> {
  const currentMarkdown = doc.contentMarkdown || effectiveMarkdown;
  const fallbackMarkdown = fallbackFailedPreparedImages(currentMarkdown, failedImages);
  const sourceMeta: Record<string, unknown> = {
    ...baseSourceMeta,
    mirroredImages: uploadedCount,
    ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
  };
  const referencedAttachmentIds = [
    ...new Set([
      ...extractReferencedAttachmentIds(fallbackMarkdown),
      ...(snapshotAttachmentId ? [snapshotAttachmentId] : []),
    ]),
  ];
  if (
    fallbackMarkdown !== currentMarkdown &&
    hasSyncPushSupport(client) &&
    doc.version !== undefined
  ) {
    const baseContentSha256 = sha256Hex(currentMarkdown);
    const pushed = await pushSingleSyncMutation(client, {
      op: {
        op: "prose.patch",
        documentId: doc.id,
        baseVersion: doc.version,
        baseContentSha256,
        contentMarkdown: fallbackMarkdown,
        contentSha256: sha256Hex(fallbackMarkdown),
        referencedAttachmentIds,
      },
      metaForRetry: {
        entityId: doc.id,
        documentId: doc.id,
        baseVersion: doc.version,
        baseContentSha256,
        ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
      },
    });
    let nextDoc = await resolveDocumentFromSyncResult(client, pushed.result, doc.id);
    const nextVersion = pushed.result.newVersion ?? nextDoc.version;
    if (typeof client.documents?.update === "function") {
      nextDoc = await client.documents.update(doc.id, {
        expectedVersion: nextVersion,
        sourceMeta,
      });
    }
    return nextDoc;
  }
  if (typeof client.documents?.update === "function") {
    return client.documents.update(doc.id, {
      ...(doc.version !== undefined ? { expectedVersion: doc.version } : {}),
      ...(fallbackMarkdown !== currentMarkdown
        ? {
            contentMarkdown: fallbackMarkdown,
            changeSummary: t("clipper.changeSummaryClipImagesMirrored"),
          }
        : {}),
      sourceMeta,
    });
  }
  return doc;
}

function noteMetaPatch(noteState: NotePersistenceState): Partial<ClipperQueuedSyncMeta> {
  return noteState.notePersisted
    ? { notePersisted: true, noteFingerprint: noteState.noteFingerprint }
    : {};
}

async function syncMetadataOnlyClip(
  client: InkadeClient,
  input: SyncClipPageInput,
  existingDocumentId: DocumentId,
  context: {
    readonly mode: ClipExtractionMode;
    readonly finalTitle: string;
    readonly tags: readonly string[];
  },
): Promise<SyncClipPageResult> {
  const doc = await client.documents.update(existingDocumentId, {
    ...(input.spaceId ? { spaceId: input.spaceId } : {}),
    title: context.finalTitle,
    tags: [...context.tags],
    ...(input.properties !== undefined ? { properties: input.properties } : {}),
    ...(input.baseVersion !== undefined ? { expectedVersion: input.baseVersion } : {}),
    changeSummary: t("clipper.changeSummaryClipMetadataUpdated"),
  });
  let noteState: NotePersistenceState = { notePersisted: false };
  try {
    noteState = await persistPersonalNoteComment(client, doc.id, input.personalNote, {
      notePersisted: input.notePersisted,
      noteFingerprint: input.noteFingerprint,
    });
    const dailyNode = input.appendToDaily
      ? await appendClipToDailySafely(client, {
          title: doc.title,
          url: input.extracted.url,
          customMarkdown: input.dailyLineOverride,
          nodeId: input.dailyNodeId,
          mutationId: input.dailyMutationId,
          clientId: input.clientId,
        })
      : undefined;
    return {
      document: doc,
      mirroredImages: 0,
      mirrorPending: false,
      conflictSkipped: false,
      ...(dailyNode ? { dailyNode } : {}),
      mode: context.mode,
    };
  } catch (err) {
    recordAttemptedSyncMeta(err, {
      entityId: doc.id,
      documentId: doc.id,
      ...(input.baseVersion !== undefined ? { baseVersion: input.baseVersion } : {}),
      ...noteMetaPatch(noteState),
    });
    throw err;
  }
}

interface ClientDomAssets {
  readonly preparedSnapshot?: PreparedHtmlSnapshot | undefined;
  readonly effectiveMarkdown: string;
  readonly preparedImages: readonly PreparedClipImage[];
}

async function prepareClientDomAssets(
  input: SyncClipPageInput,
  isAsyncMirror: boolean,
  rawContentMarkdown: string,
  mirrorImages: boolean,
  saveHtmlSnapshot: boolean,
): Promise<ClientDomAssets> {
  const preparedSnapshot = prepareHtmlSnapshot(
    input.extracted.htmlSnapshot,
    saveHtmlSnapshot,
    input.snapshotAttachmentId,
  );
  let effectiveMarkdown = rawContentMarkdown;
  let preparedImages: readonly PreparedClipImage[] = [];
  if (!isAsyncMirror && mirrorImages && input.extracted.imageUrls.length > 0) {
    const prepared = await prepareClipImages({
      originalMarkdown: rawContentMarkdown,
      imageUrls: input.extracted.imageUrls,
      sourcePageUrl: input.extracted.url,
      compressWebp: input.compressWebp,
      fetchFn: input.fetchFn,
      preallocatedAttachmentIds: input.preallocatedImageIds,
    });
    effectiveMarkdown = prepared.updatedMarkdown;
    preparedImages = prepared.preparedImages;
  }
  return { preparedSnapshot, effectiveMarkdown, preparedImages };
}

function buildClientDomAttachmentIds(assets: ClientDomAssets): AttachmentId[] {
  return [
    ...new Set([
      ...extractReferencedAttachmentIds(assets.effectiveMarkdown),
      ...assets.preparedImages.map((img) => img.attachmentId),
      ...(assets.preparedSnapshot ? [assets.preparedSnapshot.attachmentId] : []),
    ]),
  ];
}

function buildInitialClientDomSourceMeta(
  baseSourceMeta: Record<string, unknown>,
  assets: ClientDomAssets,
  isAsyncMirror: boolean,
): Record<string, unknown> {
  return {
    ...baseSourceMeta,
    ...(assets.preparedSnapshot ? { snapshotAttachmentId: assets.preparedSnapshot.attachmentId } : {}),
    ...(!isAsyncMirror ? { mirroredImages: assets.preparedImages.length } : {}),
  };
}

async function finalizeNonAsyncClientDomAssets(
  client: InkadeClient,
  doc: DocumentRecord,
  assets: ClientDomAssets,
  baseSourceMeta: Record<string, unknown>,
): Promise<{
  readonly document: DocumentRecord;
  readonly mirroredImages: number;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
}> {
  const snapshotAttachmentId = assets.preparedSnapshot
    ? await uploadPreparedHtmlSnapshot(client, doc.id, assets.preparedSnapshot)
    : undefined;
  let uploadedImages = 0;
  let failedUploadImages: readonly PreparedClipImage[] = [];
  if (assets.preparedImages.length > 0) {
    const uploadRes = await uploadPreparedClipImages(client, doc.id, assets.preparedImages);
    uploadedImages = uploadRes.uploadedCount;
    const uploadedIds = new Set(uploadRes.uploadedIds);
    failedUploadImages = assets.preparedImages.filter((img) => !uploadedIds.has(img.attachmentId));
  }
  const finalDoc =
    failedUploadImages.length > 0
      ? await rollbackFailedMirroredImages(
          client,
          doc,
          assets.effectiveMarkdown,
          failedUploadImages,
          uploadedImages,
          baseSourceMeta,
          snapshotAttachmentId,
        )
      : doc;
  return {
    document: finalDoc,
    mirroredImages: uploadedImages,
    ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
  };
}

function scheduleAsyncClientDomAssets(
  client: InkadeClient,
  doc: DocumentRecord,
  input: SyncClipPageInput,
  rawContentMarkdown: string,
  baseSourceMeta: Record<string, unknown>,
  mirrorImages: boolean,
  preparedSnapshot: PreparedHtmlSnapshot | undefined,
): Promise<void> {
  const task = runAsyncPostCreateAssets(
    client,
    doc,
    input,
    rawContentMarkdown,
    baseSourceMeta,
    mirrorImages,
    preparedSnapshot,
  )
    .then(() => undefined)
    .catch((err) => {
      console.warn(
        "[Inkade Clipper] Background asset mirroring failed for clip:",
        doc.id,
        formatRedactedDiagnostic(err),
      );
    });
  return task;
}

async function runClientDomPostCreate(
  client: InkadeClient,
  doc: DocumentRecord,
  input: SyncClipPageInput,
  context: {
    readonly rawContentMarkdown: string;
    readonly baseSourceMeta: Record<string, unknown>;
    readonly mirrorImages: boolean;
    readonly isAsyncMirror: boolean;
  },
  assets: ClientDomAssets,
): Promise<SyncClipPageResult> {
  let noteState: NotePersistenceState = { notePersisted: false };
  try {
    noteState = await persistPersonalNoteComment(client, doc.id, input.personalNote, {
      notePersisted: input.notePersisted,
      noteFingerprint: input.noteFingerprint,
    });
    const dailyNode = input.appendToDaily
      ? await appendClipToDailySafely(client, {
          title: doc.title,
          url: input.extracted.url,
          customMarkdown: input.dailyLineOverride,
          nodeId: input.dailyNodeId,
          mutationId: input.dailyMutationId,
          clientId: input.clientId,
        })
      : undefined;

    if (context.isAsyncMirror && input.onBackgroundTasks) {
      const task = scheduleAsyncClientDomAssets(
        client,
        doc,
        input,
        context.rawContentMarkdown,
        context.baseSourceMeta,
        context.mirrorImages,
        assets.preparedSnapshot,
      );
      input.onBackgroundTasks(task);
      return {
        document: doc,
        mirroredImages: 0,
        mirrorPending: context.mirrorImages && input.extracted.imageUrls.length > 0,
        conflictSkipped: false,
        ...(assets.preparedSnapshot
          ? { snapshotAttachmentId: assets.preparedSnapshot.attachmentId }
          : {}),
        ...(dailyNode ? { dailyNode } : {}),
        mode: "client-dom",
      };
    }

    const finalized = await finalizeNonAsyncClientDomAssets(
      client,
      doc,
      assets,
      context.baseSourceMeta,
    );
    return {
      document: finalized.document,
      mirroredImages: finalized.mirroredImages,
      mirrorPending: false,
      conflictSkipped: false,
      ...(finalized.snapshotAttachmentId
        ? { snapshotAttachmentId: finalized.snapshotAttachmentId }
        : {}),
      ...(dailyNode ? { dailyNode } : {}),
      mode: "client-dom",
    };
  } catch (err) {
    recordAttemptedSyncMeta(err, {
      entityId: doc.id,
      documentId: doc.id,
      ...(input.snapshotAttachmentId ? { snapshotAttachmentId: input.snapshotAttachmentId } : {}),
      ...noteMetaPatch(noteState),
    });
    throw err;
  }
}

/**
 * Clips a web page to Inkade either via browser DOM extraction (supporting logged-in pages
 * with deterministic IDs & `/api/v1/sync/push`) or via server `/api/v1/clips/ingest-url`,
 * with document-first -> attachment-second ordering and optional Daily outline appending.
 */
export async function syncClipPage(
  client: InkadeClient,
  input: SyncClipPageInput,
): Promise<SyncClipPageResult> {
  const mode: ClipExtractionMode = input.mode ?? "client-dom";
  const mirrorImages = input.mirrorImages ?? true;
  const saveHtmlSnapshot = input.saveHtmlSnapshot ?? true;
  const tags = input.tags ?? [];
  const finalTitle = input.title?.trim() || input.extracted.title;
  const rawContentMarkdown = input.markdownOverride ?? input.extracted.markdown;

  if (input.existingDocumentId && input.updateMetadataOnly) {
    return syncMetadataOnlyClip(client, input, input.existingDocumentId, {
      mode,
      finalTitle,
      tags,
    });
  }
  if (mode === "server-ingest") {
    return ingestClipViaServer(client, input, finalTitle, tags, mirrorImages, saveHtmlSnapshot);
  }
  const baseSourceMeta: Record<string, unknown> = {
    ...input.extracted.meta,
    extractor: `extension-${input.extracted.extractor}`,
  };
  const isAsyncMirror = Boolean(input.asyncMirror && input.onBackgroundTasks);
  const deterministicDocId = input.existingDocumentId ?? input.entityId ?? createClipperDocumentId();
  const assets = await prepareClientDomAssets(
    input,
    isAsyncMirror,
    rawContentMarkdown,
    mirrorImages,
    saveHtmlSnapshot,
  );
  const initialSourceMeta = buildInitialClientDomSourceMeta(baseSourceMeta, assets, isAsyncMirror);
  const doc = await upsertClipDocument(
    client,
    {
      ...input,
      ...(assets.preparedSnapshot
        ? { snapshotAttachmentId: assets.preparedSnapshot.attachmentId }
        : {}),
    },
    finalTitle,
    assets.effectiveMarkdown,
    initialSourceMeta,
    tags,
    buildClientDomAttachmentIds(assets),
    deterministicDocId,
  );
  return runClientDomPostCreate(
    client,
    doc,
    input,
    { rawContentMarkdown, baseSourceMeta, mirrorImages, isAsyncMirror },
    assets,
  );
}
