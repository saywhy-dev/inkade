import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import { extractReferencedAttachmentIds, ignoreExpectedError, sha256Hex } from "@inkade/core/pure";
import type {
  AttachmentId,
  DocumentId,
  DocumentRecord,
  OutlineNode,
  OutlineNodeId,
  SpaceId,
} from "@inkade/core";
import { t } from "@inkade/i18n/clipper";
import type { FetchLike, InkadeClient } from "@inkade/sdk";
import type { ClipExtractionMode } from "../shared/storage/types.ts";
import { appendClipToDaily, appendClipToDailySafely, resolveTargetSpaceId } from "./connection.ts";
import {
  mirrorImagesAndPatchDocument,
  prepareClipImages,
  uploadPreparedClipImages,
  type PreparedClipImage,
} from "./image-mirror.ts";
import {
  createClipperAttachmentId,
  createClipperDocumentId,
  pushSingleSyncMutation,
  recordAttemptedSyncMeta,
  resolveDocumentFromSyncResult,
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
    // snapshot.html is auxiliary; the clip body already committed. Return undefined so callers omit the ref.
    ignoreExpectedError(err, "optimistic_secondary");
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

async function persistPersonalNoteComment(
  client: InkadeClient,
  documentId: DocumentId,
  personalNote: string | undefined,
): Promise<void> {
  const cleanNote = personalNote?.trim();
  if (!cleanNote) return;
  await client.comments.create({
    targetType: "document",
    targetId: documentId,
    anchorKind: "entity",
    bodyMarkdown: cleanNote,
  });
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
    try {
      await persistPersonalNoteComment(client, input.ingestedDocumentId, input.personalNote);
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
  try {
    await persistPersonalNoteComment(client, ingested.document.id, input.personalNote);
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
    const doc = await client.documents.update(input.existingDocumentId, {
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      title: finalTitle,
      tags: [...tags],
      ...(input.properties !== undefined ? { properties: input.properties } : {}),
      changeSummary: t("clipper.changeSummaryClipMetadataUpdated"),
    });
    await persistPersonalNoteComment(client, doc.id, input.personalNote);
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
      mode,
    };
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

  const referencedAttachmentIds = [
    ...new Set([
      ...extractReferencedAttachmentIds(effectiveMarkdown),
      ...preparedImages.map((img) => img.attachmentId),
      ...(preparedSnapshot ? [preparedSnapshot.attachmentId] : []),
    ]),
  ];

  const initialSourceMeta: Record<string, unknown> = {
    ...baseSourceMeta,
    ...(preparedSnapshot ? { snapshotAttachmentId: preparedSnapshot.attachmentId } : {}),
    ...(!isAsyncMirror ? { mirroredImages: preparedImages.length } : {}),
  };

  const doc = await upsertClipDocument(
    client,
    {
      ...input,
      ...(preparedSnapshot ? { snapshotAttachmentId: preparedSnapshot.attachmentId } : {}),
    },
    finalTitle,
    effectiveMarkdown,
    initialSourceMeta,
    tags,
    referencedAttachmentIds,
    deterministicDocId,
  );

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

  if (isAsyncMirror && input.onBackgroundTasks) {
    input.onBackgroundTasks(
      runAsyncPostCreateAssets(
        client,
        doc,
        input,
        rawContentMarkdown,
        baseSourceMeta,
        mirrorImages,
        preparedSnapshot,
      )
        .then(() => undefined)
        .catch(() => {
          /* Background asset mirroring failures are non-fatal to the saved clip */
        }),
    );
    return {
      document: doc,
      mirroredImages: 0,
      mirrorPending: mirrorImages && input.extracted.imageUrls.length > 0,
      conflictSkipped: false,
      ...(preparedSnapshot ? { snapshotAttachmentId: preparedSnapshot.attachmentId } : {}),
      ...(dailyNode ? { dailyNode } : {}),
      mode: "client-dom",
    };
  }

  const snapshotAttachmentId = preparedSnapshot
    ? await uploadPreparedHtmlSnapshot(client, doc.id, preparedSnapshot)
    : undefined;

  if (preparedImages.length > 0) {
    await uploadPreparedClipImages(client, doc.id, preparedImages);
  }

  return {
    document: doc,
    mirroredImages: preparedImages.length,
    mirrorPending: false,
    conflictSkipped: false,
    ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
    ...(dailyNode ? { dailyNode } : {}),
    mode: "client-dom",
  };
}
