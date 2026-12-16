import { inferClipImageFilename } from "@inkade/clipper-core";
import { sha256Hex, type AttachmentId, type DocumentId } from "@inkade/core";
import { t } from "@inkade/i18n/clipper";
import { isInkadeApiError, type FetchLike, type InkadeClient } from "@inkade/sdk";
import { extractClipperReferencedAttachmentIds } from "./sync-helpers.ts";
import { withTemporaryImageRefererRules } from "./dnr-rules.ts";
import {
  buildDeterministicAttachmentDownloadUrl,
  createClipperAttachmentId,
  hasSyncPushSupport,
  pushSingleSyncMutation,
} from "./sync-protocol.ts";

const MAX_MIRRORED_IMAGES = 30;
export const MAX_SINGLE_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_TOTAL_MIRROR_BYTES = 60 * 1024 * 1024;
const IMAGE_MIRROR_CONCURRENCY = 4;

export interface PreparedClipImage {
  readonly originalUrl: string;
  readonly attachmentId: AttachmentId;
  readonly downloadUrl: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface PrepareClipImagesInput {
  readonly originalMarkdown: string;
  readonly imageUrls: readonly string[];
  readonly sourcePageUrl?: string | undefined;
  readonly compressWebp?: boolean | undefined;
  readonly fetchFn?: FetchLike | typeof fetch | undefined;
  readonly preallocatedAttachmentIds?: ReadonlyMap<string, AttachmentId> | undefined;
}

export interface PrepareClipImagesResult {
  readonly preparedImages: readonly PreparedClipImage[];
  readonly failedImages: number;
  readonly totalBytes: number;
  readonly updatedMarkdown: string;
}

export interface MirrorImagesInput {
  readonly documentId: DocumentId;
  readonly expectedVersion?: number | undefined;
  readonly baseContentSha256?: string | undefined;
  readonly originalMarkdown: string;
  readonly imageUrls: readonly string[];
  readonly sourcePageUrl?: string | undefined;
  readonly baseSourceMeta?: Record<string, unknown> | undefined;
  readonly snapshotAttachmentId?: AttachmentId | undefined;
  readonly compressWebp?: boolean | undefined;
  readonly fetchFn?: FetchLike | typeof fetch | undefined;
  readonly preallocatedAttachmentIds?: ReadonlyMap<string, AttachmentId> | undefined;
}

export interface MirrorImagesResult {
  readonly mirroredImages: number;
  readonly failedImages: number;
  readonly totalBytes: number;
  readonly conflictSkipped: boolean;
  readonly updatedMarkdown: string;
}

async function tryCompressToWebp(
  bytes: Uint8Array,
  mimeType: string,
): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string }> {
  if (
    mimeType === "image/webp" ||
    mimeType === "image/svg+xml" ||
    mimeType === "image/gif" ||
    typeof createImageBitmap !== "function" ||
    typeof OffscreenCanvas !== "function"
  ) {
    return { bytes, mimeType };
  }

  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: mimeType });
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return { bytes, mimeType };
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const webpBlob = await canvas.convertToBlob({ type: "image/webp", quality: 0.86 });
    if (webpBlob.size > 0 && webpBlob.size < bytes.byteLength) {
      return {
        bytes: new Uint8Array(await webpBlob.arrayBuffer()),
        mimeType: "image/webp",
      };
    }
  } catch {
    // intentional-fallback: WebP re-encode is an optimization; keep original bytes and mime type
    // so a single unsupported image never drops the mirrored attachment.
  }
  return { bytes, mimeType };
}

/**
 * Concurrently downloads up to 30 remote images, assigns deterministic `att_<ulid>` IDs and
 * SHA-256 digests, and rewrites Markdown links to `/api/v1/attachments/<id>/download` before
 * document creation/update so document-first -> attachment-second semantics hold cleanly.
 */
export async function prepareClipImages(
  input: PrepareClipImagesInput,
): Promise<PrepareClipImagesResult> {
  const uniqueUrls = [...new Set(input.imageUrls)].slice(0, MAX_MIRRORED_IMAGES);
  const fetchImpl =
    input.fetchFn ?? ((u: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(u, init));

  if (uniqueUrls.length === 0) {
    return {
      preparedImages: [],
      failedImages: 0,
      totalBytes: 0,
      updatedMarkdown: input.originalMarkdown,
    };
  }

  const preparedByUrl = new Map<string, PreparedClipImage>();
  let totalBytes = 0;
  let failedImages = 0;
  let nextIdx = 0;
  let uploadCounter = 0;

  const worker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= uniqueUrls.length) return;
      const imgUrl = uniqueUrls[idx]!;
      try {
        const res = await fetchImpl(imgUrl, { method: "GET" });
        if (!res.ok) {
          failedImages++;
          continue;
        }
        const rawMime =
          res.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
        if (!rawMime.startsWith("image/")) {
          failedImages++;
          continue;
        }
        const rawBytes = new Uint8Array(await res.arrayBuffer());
        if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_SINGLE_IMAGE_BYTES) {
          failedImages++;
          continue;
        }

        const processed = input.compressWebp
          ? await tryCompressToWebp(rawBytes, rawMime)
          : { bytes: rawBytes, mimeType: rawMime };

        if (totalBytes + processed.bytes.byteLength > MAX_TOTAL_MIRROR_BYTES) {
          failedImages++;
          continue;
        }

        totalBytes += processed.bytes.byteLength;
        const seq = uploadCounter++;
        const attachmentId =
          input.preallocatedAttachmentIds?.get(imgUrl) ?? createClipperAttachmentId();
        const sha256 = sha256Hex(processed.bytes);
        const downloadUrl = buildDeterministicAttachmentDownloadUrl(attachmentId);
        preparedByUrl.set(imgUrl, {
          originalUrl: imgUrl,
          attachmentId,
          downloadUrl,
          filename: inferClipImageFilename(imgUrl, processed.mimeType, seq),
          mimeType: processed.mimeType,
          bytes: processed.bytes,
          sha256,
        });
      } catch {
        failedImages++;
      }
    }
  };

  const workerCount = Math.min(IMAGE_MIRROR_CONCURRENCY, uniqueUrls.length);
  await withTemporaryImageRefererRules(input.sourcePageUrl, uniqueUrls, async () => {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  });

  let updatedMarkdown = input.originalMarkdown;
  const preparedImages: PreparedClipImage[] = [];
  for (const imgUrl of uniqueUrls) {
    const item = preparedByUrl.get(imgUrl);
    if (!item) continue;
    preparedImages.push(item);
    updatedMarkdown = updatedMarkdown.split(item.originalUrl).join(item.downloadUrl);
  }

  return {
    preparedImages,
    failedImages,
    totalBytes,
    updatedMarkdown,
  };
}

/**
 * Uploads prepared images with deterministic `{ id, sha256, documentId }` so retries
 * resolve via server HTTP 200 idempotent replay with zero duplicate attachments.
 */
export async function uploadPreparedClipImages(
  client: InkadeClient,
  documentId: DocumentId,
  images: readonly PreparedClipImage[],
): Promise<{ readonly uploadedCount: number; readonly failedCount: number }> {
  let uploadedCount = 0;
  let failedCount = 0;
  let nextIdx = 0;

  const worker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= images.length) return;
      const img = images[idx]!;
      try {
        await client.attachments.upload({
          id: img.attachmentId,
          sha256: img.sha256,
          documentId,
          filename: img.filename,
          mimeType: img.mimeType,
          data: img.bytes,
        });
        uploadedCount++;
      } catch {
        failedCount++;
      }
    }
  };

  const workerCount = Math.min(IMAGE_MIRROR_CONCURRENCY, Math.max(1, images.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return { uploadedCount, failedCount };
}

/**
 * Concurrently downloads up to 30 external images, patches Markdown links first via
 * `/api/v1/sync/push` (`prose.patch` with `referencedAttachmentIds`, or REST fallback),
 * and then uploads attachments with deterministic `att_<ulid>` + `sha256` digests.
 */
export async function mirrorImagesAndPatchDocument(
  client: InkadeClient,
  input: MirrorImagesInput,
): Promise<MirrorImagesResult> {
  const prepared = await prepareClipImages({
    originalMarkdown: input.originalMarkdown,
    imageUrls: input.imageUrls,
    sourcePageUrl: input.sourcePageUrl,
    compressWebp: input.compressWebp,
    fetchFn: input.fetchFn,
    preallocatedAttachmentIds: input.preallocatedAttachmentIds,
  });

  const mirroredImages = prepared.preparedImages.length;
  if (mirroredImages === 0 && !input.snapshotAttachmentId) {
    return {
      mirroredImages: 0,
      failedImages: prepared.failedImages,
      totalBytes: prepared.totalBytes,
      conflictSkipped: false,
      updatedMarkdown: prepared.updatedMarkdown,
    };
  }

  const hasMarkdownChanges = prepared.updatedMarkdown !== input.originalMarkdown;
  const referencedAttachmentIds = [
    ...new Set([
      ...extractClipperReferencedAttachmentIds(prepared.updatedMarkdown),
      ...prepared.preparedImages.map((img) => img.attachmentId),
      ...(input.snapshotAttachmentId ? [input.snapshotAttachmentId] : []),
    ]),
  ];

  let nextVersion = input.expectedVersion;
  let finalMarkdown = prepared.updatedMarkdown;

  if (hasMarkdownChanges && hasSyncPushSupport(client) && input.expectedVersion !== undefined) {
    try {
      const baseContentSha256 = input.baseContentSha256 ?? sha256Hex(input.originalMarkdown);
      const pushed = await pushSingleSyncMutation(client, {
        op: {
          op: "prose.patch",
          documentId: input.documentId,
          baseVersion: input.expectedVersion,
          baseContentSha256,
          contentMarkdown: prepared.updatedMarkdown,
          contentSha256: sha256Hex(prepared.updatedMarkdown),
          referencedAttachmentIds,
        },
        metaForRetry: {
          entityId: input.documentId,
          documentId: input.documentId,
          baseVersion: input.expectedVersion,
          baseContentSha256,
        },
      });
      nextVersion = pushed.result.newVersion ?? nextVersion;
      if (
        pushed.result.entity &&
        typeof pushed.result.entity === "object" &&
        "contentMarkdown" in pushed.result.entity &&
        typeof pushed.result.entity.contentMarkdown === "string"
      ) {
        finalMarkdown = pushed.result.entity.contentMarkdown;
      }
    } catch (error) {
      if (isInkadeApiError(error) && (error.status === 409 || error.code === "VERSION_CONFLICT")) {
        return {
          mirroredImages: 0,
          failedImages: prepared.failedImages,
          totalBytes: prepared.totalBytes,
          conflictSkipped: true,
          updatedMarkdown: input.originalMarkdown,
        };
      }
      throw error;
    }

    if (
      typeof client.documents?.update === "function" &&
      (input.baseSourceMeta !== undefined || input.snapshotAttachmentId !== undefined)
    ) {
      try {
        await client.documents.update(input.documentId, {
          ...(nextVersion !== undefined ? { expectedVersion: nextVersion } : {}),
          sourceMeta: {
            ...(input.baseSourceMeta ?? {}),
            ...(input.snapshotAttachmentId
              ? { snapshotAttachmentId: input.snapshotAttachmentId }
              : {}),
            mirroredImages,
          },
        });
      } catch {
        /* Best-effort sourceMeta update; content & referencedAttachmentIds already committed via sync.push */
      }
    }
  } else {
    try {
      await client.documents.update(input.documentId, {
        ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
        ...(hasMarkdownChanges
          ? {
              contentMarkdown: prepared.updatedMarkdown,
              changeSummary: t("clipper.changeSummaryClipImagesMirrored"),
            }
          : {}),
        sourceMeta: {
          ...(input.baseSourceMeta ?? {}),
          ...(input.snapshotAttachmentId
            ? { snapshotAttachmentId: input.snapshotAttachmentId }
            : {}),
          mirroredImages,
        },
      });
    } catch (error) {
      if (isInkadeApiError(error) && (error.status === 409 || error.code === "VERSION_CONFLICT")) {
        return {
          mirroredImages: 0,
          failedImages: prepared.failedImages,
          totalBytes: prepared.totalBytes,
          conflictSkipped: true,
          updatedMarkdown: input.originalMarkdown,
        };
      }
      throw error;
    }
  }

  if (prepared.preparedImages.length > 0) {
    await uploadPreparedClipImages(client, input.documentId, prepared.preparedImages);
  }

  return {
    mirroredImages,
    failedImages: prepared.failedImages,
    totalBytes: prepared.totalBytes,
    conflictSkipped: false,
    updatedMarkdown: finalMarkdown,
  };
}
