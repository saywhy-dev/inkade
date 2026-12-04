import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import type { AttachmentId, DocumentId, DocumentRecord, OutlineNode, SpaceId } from "@inkade/core";
import type { FetchLike, InkadeClient } from "@inkade/sdk";
import type { ClipExtractionMode } from "../shared/storage/types.ts";
import { appendClipToDaily, appendClipToDailySafely, resolveTargetSpaceId } from "./connection.ts";
import { mirrorImagesAndPatchDocument } from "./image-mirror.ts";

export interface SyncClipPageInput {
  readonly extracted: ExtractedArticle;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly markdownOverride?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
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

/**
 * Uploads the HTML snapshot and mirrors remote images after the clip document exists.
 * Failures here never fail the clip; conflicts are reported for the caller to decide.
 */
async function runPostCreateAssets(
  client: InkadeClient,
  doc: DocumentRecord,
  input: SyncClipPageInput,
  contentMarkdown: string,
  baseSourceMeta: Record<string, unknown>,
  mirrorImages: boolean,
  saveHtmlSnapshot: boolean,
): Promise<PostCreateAssets> {
  let snapshotAttachmentId: AttachmentId | undefined;
  if (saveHtmlSnapshot && input.extracted.htmlSnapshot.trim().length > 0) {
    try {
      const snap = await client.attachments.upload({
        documentId: doc.id,
        filename: "snapshot.html",
        mimeType: "text/html; charset=utf-8",
        data: new TextEncoder().encode(input.extracted.htmlSnapshot),
      });
      snapshotAttachmentId = snap.attachment.id;
    } catch {
      // Non-fatal
    }
  }

  if (mirrorImages && input.extracted.imageUrls.length > 0) {
    const mirrorResult = await mirrorImagesAndPatchDocument(client, {
      documentId: doc.id,
      expectedVersion: doc.version,
      originalMarkdown: contentMarkdown,
      imageUrls: input.extracted.imageUrls,
      baseSourceMeta,
      snapshotAttachmentId,
      compressWebp: input.compressWebp,
      fetchFn: input.fetchFn,
    });
    return {
      mirroredImages: mirrorResult.mirroredImages,
      snapshotAttachmentId,
      conflictSkipped: mirrorResult.conflictSkipped,
    };
  }

  if (snapshotAttachmentId) {
    try {
      await client.documents.update(doc.id, {
        expectedVersion: doc.version,
        sourceMeta: {
          ...baseSourceMeta,
          snapshotAttachmentId,
          mirroredImages: 0,
        },
      });
    } catch {
      // Ignore version conflict when patching snapshot metadata
    }
  }

  return {
    mirroredImages: 0,
    snapshotAttachmentId,
    conflictSkipped: false,
  };
}

/**
 * Clip create/update for `client-dom` mode: reuses an existing document or creates a new clip
 * in the resolved target Space.
 */
async function upsertClipDocument(
  client: InkadeClient,
  input: SyncClipPageInput,
  finalTitle: string,
  contentMarkdown: string,
  baseSourceMeta: Record<string, unknown>,
  tags: readonly string[],
): Promise<DocumentRecord> {
  if (input.existingDocumentId) {
    return client.documents.update(input.existingDocumentId, {
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      title: finalTitle,
      contentMarkdown,
      tags: [...tags],
      sourceMeta: baseSourceMeta,
      ...(input.properties !== undefined ? { properties: input.properties } : {}),
      changeSummary: "Updated web clip from extension",
    });
  }
  const spaceId = await resolveTargetSpaceId(client, input.spaceId);
  return client.documents.create({
    spaceId,
    kind: "clip",
    title: finalTitle,
    contentMarkdown,
    tags: [...tags],
    sourceUrl: input.extracted.url,
    sourceMeta: baseSourceMeta,
    ...(input.properties !== undefined ? { properties: input.properties } : {}),
    pinned: false,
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
  const ingested = await client.clips.ingestUrl({
    url: input.extracted.url,
    ...(input.spaceId ? { spaceId: input.spaceId } : {}),
    tags: [...tags],
    title: finalTitle,
    mirrorImages,
    saveHtmlSnapshot,
  });
  const dailyNode = input.appendToDaily
    ? await appendClipToDaily(client, {
        title: ingested.document.title,
        url: input.extracted.url,
        documentId: ingested.document.id,
        customMarkdown: input.dailyLineOverride,
      })
    : undefined;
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
 * Clips a web page to Inkade either via browser DOM extraction (supporting logged-in pages)
 * or via server `/api/v1/clips/ingest-url`, with optional asynchronous optimistic image mirroring
 * and Daily outline appending.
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
  const contentMarkdown = input.markdownOverride ?? input.extracted.markdown;

  if (mode === "server-ingest") {
    return ingestClipViaServer(client, input, finalTitle, tags, mirrorImages, saveHtmlSnapshot);
  }

  const baseSourceMeta: Record<string, unknown> = {
    ...input.extracted.meta,
    extractor: `extension-${input.extracted.extractor}`,
  };

  if (input.existingDocumentId && input.updateMetadataOnly) {
    const doc = await client.documents.update(input.existingDocumentId, {
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      title: finalTitle,
      tags: [...tags],
      ...(input.properties !== undefined ? { properties: input.properties } : {}),
      changeSummary: "Updated web clip metadata from extension",
    });
    const dailyNode = input.appendToDaily
      ? await appendClipToDailySafely(client, {
          title: doc.title,
          url: input.extracted.url,
          documentId: doc.id,
          customMarkdown: input.dailyLineOverride,
        })
      : undefined;
    return {
      document: doc,
      mirroredImages: 0,
      mirrorPending: false,
      conflictSkipped: false,
      ...(dailyNode ? { dailyNode } : {}),
      mode: "client-dom",
    };
  }

  const doc = await upsertClipDocument(
    client,
    input,
    finalTitle,
    contentMarkdown,
    baseSourceMeta,
    tags,
  );

  const dailyNode = input.appendToDaily
    ? await appendClipToDailySafely(client, {
        title: doc.title,
        url: input.extracted.url,
        documentId: doc.id,
        customMarkdown: input.dailyLineOverride,
      })
    : undefined;

  const runAssets = (): Promise<PostCreateAssets> =>
    runPostCreateAssets(
      client,
      doc,
      input,
      contentMarkdown,
      baseSourceMeta,
      mirrorImages,
      saveHtmlSnapshot,
    );

  if (input.asyncMirror && input.onBackgroundTasks) {
    input.onBackgroundTasks(
      runAssets()
        .then(() => undefined)
        .catch(() => undefined),
    );
    return {
      document: doc,
      mirroredImages: 0,
      mirrorPending: mirrorImages && input.extracted.imageUrls.length > 0,
      conflictSkipped: false,
      ...(dailyNode ? { dailyNode } : {}),
      mode: "client-dom",
    };
  }

  const post = await runAssets();
  let refreshedDoc = doc;
  if (post.mirroredImages > 0 && !post.conflictSkipped) {
    try {
      refreshedDoc = await client.documents.get(doc.id);
    } catch {
      // Keep original doc snapshot if reload fails
    }
  }

  return {
    document: refreshedDoc,
    mirroredImages: post.mirroredImages,
    mirrorPending: false,
    conflictSkipped: post.conflictSkipped,
    ...(post.snapshotAttachmentId ? { snapshotAttachmentId: post.snapshotAttachmentId } : {}),
    ...(dailyNode ? { dailyNode } : {}),
    mode: "client-dom",
  };
}
