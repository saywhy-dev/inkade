import { inferClipImageFilename } from "@inkade/clipper-core/utils";
import { extractReferencedAttachmentIds, ignoreExpectedError, sha256Hex } from "@inkade/core/pure";
import type { AttachmentId, DocumentId } from "@inkade/core";
import { t } from "@inkade/i18n/clipper";
import {
  composeSignalWithDeadline,
  isInkadeApiError,
  isTimeoutError,
  isUnknownWriteOutcome,
  type FetchLike,
  type InkadeClient,
} from "@inkade/sdk";
import { formatRedactedDiagnostic } from "../shared/webext.ts";
import { withTemporaryImageRefererRules } from "./dnr-rules.ts";
import { isSafeProxyFetchTarget } from "./proxy-fetch-guard.ts";
import { readResponseBytesCapped } from "./response-body-cap.ts";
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
const MAX_IMAGE_REDIRECTS = 5;
const IMAGE_FETCH_TIMEOUT_MS = 15_000;
const IMAGE_MIRROR_BATCH_TIMEOUT_MS = 45_000;
const IMAGE_UPLOAD_TIMEOUT_MS = 30_000;

async function cancelResponseBody(res: Response): Promise<void> {
  if (!res.body) return;
  try {
    await res.body.cancel();
  } catch (err) {
    ignoreExpectedError(err, "stream_closed");
  }
}

function exceedsContentLengthCap(res: Response, maxBytes: number): boolean {
  const raw = res.headers.get("content-length")?.trim();
  if (!raw || !/^\d+$/.test(raw)) return false;
  const parsed = Number(raw);
  return !Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maxBytes;
}

function isNetworkFetchError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { readonly code?: unknown }).code;
  if (
    typeof code === "string" &&
    /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|ERR_NETWORK|UND_ERR_)/i.test(
      code,
    )
  ) {
    return true;
  }
  if (!(err instanceof Error)) return false;
  if (err.name === "FetchError") return true;
  if (err.name === "TypeError") {
    return /failed to fetch|network|load failed|fetch|dns|socket|connection|unable to connect/i.test(
      err.message,
    );
  }
  return false;
}

function findClosingFenceLength(
  markdown: string,
  startIndex: number,
  fenceChar: string,
  minLen: number,
): number {
  let cursor = startIndex;
  while (cursor < markdown.length) {
    const lineEnd = markdown.indexOf("\n", cursor);
    const end = lineEnd === -1 ? markdown.length : lineEnd;
    const line = markdown.slice(cursor, end);
    const match = /^( {0,3})(`{3,}|~{3,})[ \t]*\r?$/.exec(line);
    if (match && match[2] && match[2][0] === fenceChar && match[2].length >= minLen) {
      return lineEnd === -1 ? markdown.length : lineEnd + 1;
    }
    if (lineEnd === -1) return markdown.length;
    cursor = lineEnd + 1;
  }
  return markdown.length;
}

function findMatchingImageAltEnd(markdown: string, startAfterOpenBracket: number): number {
  let depth = 1;
  let i = startAfterOpenBracket;
  while (i < markdown.length) {
    const ch = markdown[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function parseImageDestinationBounds(
  markdown: string,
  afterOpenParen: number,
): { readonly urlStart: number; readonly urlEnd: number; readonly destEnd: number } | null {
  let i = afterOpenParen;
  while (i < markdown.length && (markdown[i] === " " || markdown[i] === "\t")) {
    i += 1;
  }
  if (i >= markdown.length) return null;
  if (markdown[i] === "<") {
    const urlStart = i + 1;
    const closeAngle = markdown.indexOf(">", urlStart);
    if (closeAngle === -1) return null;
    const closeParen = markdown.indexOf(")", closeAngle + 1);
    return {
      urlStart,
      urlEnd: closeAngle,
      destEnd: closeParen === -1 ? closeAngle + 1 : closeParen + 1,
    };
  }
  const urlStart = i;
  let parenDepth = 0;
  while (i < markdown.length) {
    const ch = markdown[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) break;
      parenDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") break;
    i += 1;
  }
  if (i === urlStart) return null;
  return { urlStart, urlEnd: i, destEnd: i };
}

/**
 * Single-pass Markdown image destination rewriter: skips fenced code blocks and inline code spans,
 * matches longest candidate URLs first, and only rewrites exact Markdown image destinations.
 */
export function rewriteMarkdownImageUrls(
  markdown: string,
  replacements: ReadonlyMap<string, string>,
): string {
  if (replacements.size === 0 || !markdown.includes("![")) return markdown;
  // Ordered longest-first so prefix URLs can never shadow longer URLs on boundary matches.
  const orderedEntries = [...replacements.entries()].sort((a, b) => b[0].length - a[0].length);
  const replacementByUrl = new Map<string, string>(orderedEntries);

  let out = "";
  let cursor = 0;
  let atLineStart = true;

  while (cursor < markdown.length) {
    if (atLineStart) {
      const rest = markdown.slice(cursor);
      const fenceMatch = /^( {0,3})(`{3,}|~{3,})/.exec(rest);
      if (fenceMatch && fenceMatch[2]) {
        const lineEnd = markdown.indexOf("\n", cursor);
        const contentStart = lineEnd === -1 ? markdown.length : lineEnd + 1;
        const fenceEnd = findClosingFenceLength(
          markdown,
          contentStart,
          fenceMatch[2][0]!,
          fenceMatch[2].length,
        );
        out += markdown.slice(cursor, fenceEnd);
        cursor = fenceEnd;
        atLineStart = true;
        continue;
      }
    }

    const ch = markdown[cursor];
    if (ch === "`") {
      let tickLen = 0;
      while (cursor + tickLen < markdown.length && markdown[cursor + tickLen] === "`") {
        tickLen += 1;
      }
      const closer = "`".repeat(tickLen);
      const closeIdx = markdown.indexOf(closer, cursor + tickLen);
      if (closeIdx !== -1) {
        const spanEnd = closeIdx + tickLen;
        const slice = markdown.slice(cursor, spanEnd);
        out += slice;
        cursor = spanEnd;
        atLineStart = slice.endsWith("\n");
        continue;
      }
      out += closer;
      cursor += tickLen;
      atLineStart = false;
      continue;
    }

    if (ch === "!" && markdown[cursor + 1] === "[") {
      const altEnd = findMatchingImageAltEnd(markdown, cursor + 2);
      if (altEnd !== -1 && markdown[altEnd + 1] === "(") {
        const bounds = parseImageDestinationBounds(markdown, altEnd + 2);
        if (bounds) {
          const originalUrl = markdown.slice(bounds.urlStart, bounds.urlEnd);
          const replaced = replacementByUrl.get(originalUrl);
          if (replaced !== undefined) {
            out += markdown.slice(cursor, bounds.urlStart);
            out += replaced;
            out += markdown.slice(bounds.urlEnd, bounds.destEnd);
            cursor = bounds.destEnd;
            atLineStart = markdown[cursor - 1] === "\n";
            continue;
          }
        }
      }
    }

    out += ch;
    atLineStart = ch === "\n";
    cursor += 1;
  }

  return out;
}

type FetchImageOutcome =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly mimeType: string }
  | { readonly ok: false; readonly timedOut: boolean; readonly aborted: boolean };

async function fetchSafeImageBytes(
  imgUrl: string,
  fetchImpl: FetchLike | typeof fetch,
  maxBytes: number,
  callerSignal?: AbortSignal,
): Promise<FetchImageOutcome> {
  if (callerSignal?.aborted) {
    return { ok: false, timedOut: false, aborted: true };
  }
  const composed = composeSignalWithDeadline(callerSignal, IMAGE_FETCH_TIMEOUT_MS, {
    message: `Image fetch timed out after ${IMAGE_FETCH_TIMEOUT_MS}ms`,
  });
  let currentUrl = imgUrl;
  try {
    for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop += 1) {
      if (composed.signal.aborted) {
        return { ok: false, timedOut: composed.didTimeout(), aborted: !composed.didTimeout() };
      }
      if (!isSafeProxyFetchTarget(currentUrl)) {
        return { ok: false, timedOut: false, aborted: false };
      }

      const res = await fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: composed.signal,
      });

      if (composed.signal.aborted) {
        await cancelResponseBody(res);
        return { ok: false, timedOut: composed.didTimeout(), aborted: !composed.didTimeout() };
      }
      if (res.type === "opaqueredirect") {
        await cancelResponseBody(res);
        return { ok: false, timedOut: false, aborted: false };
      }
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location")?.trim();
        await cancelResponseBody(res);
        if (!location || hop >= MAX_IMAGE_REDIRECTS) {
          return { ok: false, timedOut: false, aborted: false };
        }
        try {
          currentUrl = new URL(location, currentUrl).toString();
        } catch (err) {
          ignoreExpectedError(err, "parse_invalid");
          return { ok: false, timedOut: false, aborted: false };
        }
        continue;
      }
      if (!res.ok) {
        await cancelResponseBody(res);
        return { ok: false, timedOut: false, aborted: false };
      }
      const rawMime =
        res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ||
        "application/octet-stream";
      if (!rawMime.startsWith("image/") || exceedsContentLengthCap(res, maxBytes)) {
        await cancelResponseBody(res);
        return { ok: false, timedOut: false, aborted: false };
      }

      const rawBytes = await readResponseBytesCapped(res.body, maxBytes, composed.signal);
      if (!rawBytes || rawBytes.byteLength === 0 || composed.signal.aborted) {
        const timedOut = composed.didTimeout();
        const aborted = Boolean(callerSignal?.aborted) && !timedOut;
        return { ok: false, timedOut, aborted };
      }
      return { ok: true, bytes: rawBytes, mimeType: rawMime };
    }
    return { ok: false, timedOut: false, aborted: false };
  } catch (err) {
    if (composed.didTimeout() || isTimeoutError(err)) {
      ignoreExpectedError(err, "abort_cancelled");
      return { ok: false, timedOut: true, aborted: false };
    }
    if (composed.signal.aborted) {
      ignoreExpectedError(err, "abort_cancelled");
      return { ok: false, timedOut: false, aborted: true };
    }
    if (isNetworkFetchError(err)) {
      ignoreExpectedError(err, "network_offline");
      return { ok: false, timedOut: false, aborted: false };
    }
    console.warn(
      "[Inkade Clipper] Unexpected non-network error fetching image:",
      imgUrl,
      formatRedactedDiagnostic(err),
    );
    return { ok: false, timedOut: false, aborted: false };
  } finally {
    composed.cleanup();
  }
}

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
  readonly signal?: AbortSignal | undefined;
  readonly batchTimeoutMs?: number | undefined;
}

export interface PrepareClipImagesResult {
  readonly preparedImages: readonly PreparedClipImage[];
  readonly failedImages: number;
  readonly totalBytes: number;
  readonly updatedMarkdown: string;
  readonly timedOut?: boolean | undefined;
  readonly aborted?: boolean | undefined;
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
  readonly signal?: AbortSignal | undefined;
  readonly batchTimeoutMs?: number | undefined;
}

export interface MirrorImagesResult {
  readonly mirroredImages: number;
  readonly failedImages: number;
  readonly totalBytes: number;
  readonly conflictSkipped: boolean;
  readonly updatedMarkdown: string;
  readonly timedOut?: boolean | undefined;
  readonly outcomeUnknown?: boolean | undefined;
  readonly uploadUnknownIds?: readonly AttachmentId[] | undefined;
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
  } catch (err) {
    // WebP re-encode is an optimization; keep original bytes and mime type on failure.
    ignoreExpectedError(err, "unsupported_platform");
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
  let timedOut = false;
  let aborted = false;
  let nextIdx = 0;
  let uploadCounter = 0;
  const batchDeadline = composeSignalWithDeadline(
    input.signal,
    input.batchTimeoutMs ?? IMAGE_MIRROR_BATCH_TIMEOUT_MS,
    { message: `Image mirror batch timed out after ${input.batchTimeoutMs ?? IMAGE_MIRROR_BATCH_TIMEOUT_MS}ms` },
  );

  const worker = async () => {
    while (true) {
      if (batchDeadline.signal.aborted) {
        if (batchDeadline.didTimeout()) timedOut = true;
        else aborted = true;
        return;
      }
      const idx = nextIdx++;
      if (idx >= uniqueUrls.length) return;
      const imgUrl = uniqueUrls[idx]!;
      try {
        const fetched = await fetchSafeImageBytes(
          imgUrl,
          fetchImpl,
          MAX_SINGLE_IMAGE_BYTES,
          batchDeadline.signal,
        );
        if (!fetched.ok) {
          failedImages++;
          if (fetched.timedOut) timedOut = true;
          if (fetched.aborted) aborted = true;
          continue;
        }
        const { bytes: rawBytes, mimeType: rawMime } = fetched;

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
      } catch (err) {
        failedImages++;
        if (batchDeadline.didTimeout() || isTimeoutError(err)) timedOut = true;
        else if (batchDeadline.signal.aborted) aborted = true;
      }
    }
  };

  try {
    const workerCount = Math.min(IMAGE_MIRROR_CONCURRENCY, uniqueUrls.length);
    const safeUrlsForReferer = uniqueUrls.filter((url) => isSafeProxyFetchTarget(url));
    await withTemporaryImageRefererRules(input.sourcePageUrl, safeUrlsForReferer, async () => {
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    });
  } finally {
    if (batchDeadline.didTimeout()) timedOut = true;
    else if (input.signal?.aborted) aborted = true;
    batchDeadline.cleanup();
  }

  const preparedImages: PreparedClipImage[] = [];
  const replacements = new Map<string, string>();
  for (const imgUrl of uniqueUrls) {
    const item = preparedByUrl.get(imgUrl);
    if (!item) continue;
    preparedImages.push(item);
    replacements.set(item.originalUrl, item.downloadUrl);
  }
  const updatedMarkdown = rewriteMarkdownImageUrls(input.originalMarkdown, replacements);

  return {
    preparedImages,
    failedImages,
    totalBytes,
    updatedMarkdown,
    ...(timedOut ? { timedOut: true } : {}),
    ...(aborted ? { aborted: true } : {}),
  };
}

export interface UploadPreparedClipImagesResult {
  readonly uploadedCount: number;
  readonly failedCount: number;
  readonly timedOutCount: number;
  readonly unknownOutcomeIds: readonly AttachmentId[];
  readonly uploadedIds: readonly AttachmentId[];
  readonly failedIds: readonly AttachmentId[];
}

/**
 * Uploads prepared images with deterministic `{ id, sha256, documentId }` so retries
 * resolve via server HTTP 200 idempotent replay with zero duplicate attachments.
 */
export async function uploadPreparedClipImages(
  client: InkadeClient,
  documentId: DocumentId,
  images: readonly PreparedClipImage[],
  options?: { readonly signal?: AbortSignal | undefined; readonly timeoutMs?: number | undefined },
): Promise<UploadPreparedClipImagesResult> {
  let uploadedCount = 0;
  let failedCount = 0;
  let timedOutCount = 0;
  const unknownOutcomeIds: AttachmentId[] = [];
  const uploadedIds: AttachmentId[] = [];
  const failedIds: AttachmentId[] = [];
  let nextIdx = 0;
  const uploadTimeoutMs = options?.timeoutMs ?? IMAGE_UPLOAD_TIMEOUT_MS;

  const worker = async () => {
    while (true) {
      if (options?.signal?.aborted) return;
      const idx = nextIdx++;
      if (idx >= images.length) return;
      const img = images[idx]!;
      const composed = composeSignalWithDeadline(options?.signal, uploadTimeoutMs, {
        message: `Attachment upload timed out after ${uploadTimeoutMs}ms`,
        outcomeMayBeUnknown: true,
      });
      try {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const onAbort = (): void => {
            if (settled) return;
            settled = true;
            const reason: unknown = composed.didTimeout()
              ? composed.getTimeoutError()
              : composed.signal.reason;
            reject(reason instanceof Error ? reason : new Error("Attachment upload aborted"));
          };
          if (composed.signal.aborted) {
            onAbort();
            return;
          }
          composed.signal.addEventListener("abort", onAbort, { once: true });
          client.attachments
            .upload({
              id: img.attachmentId,
              sha256: img.sha256,
              documentId,
              filename: img.filename,
              mimeType: img.mimeType,
              data: img.bytes,
            })
            .then(
              () => {
                if (settled) return;
                settled = true;
                composed.signal.removeEventListener("abort", onAbort);
                resolve();
              },
              (err: unknown) => {
                if (settled) return;
                settled = true;
                composed.signal.removeEventListener("abort", onAbort);
                reject(err instanceof Error ? err : new Error(String(err)));
              },
            );
        });
        uploadedCount++;
        uploadedIds.push(img.attachmentId);
      } catch (err) {
        failedCount++;
        failedIds.push(img.attachmentId);
        if (isUnknownWriteOutcome(err) || composed.didTimeout() || isTimeoutError(err)) {
          timedOutCount++;
          unknownOutcomeIds.push(img.attachmentId);
        }
      } finally {
        composed.cleanup();
      }
    }
  };

  const workerCount = Math.min(IMAGE_MIRROR_CONCURRENCY, Math.max(1, images.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return {
    uploadedCount,
    failedCount,
    timedOutCount,
    unknownOutcomeIds,
    uploadedIds,
    failedIds,
  };
}

/** Restores original remote URLs for prepared images that failed to upload. */
export function fallbackFailedPreparedImages(
  markdown: string,
  failedImages: readonly PreparedClipImage[],
): string {
  const replacements = new Map<string, string>();
  for (const img of failedImages) {
    replacements.set(img.downloadUrl, img.originalUrl);
  }
  return rewriteMarkdownImageUrls(markdown, replacements);
}

interface PatchMirroredDocumentResult {
  readonly conflictSkipped: boolean;
  readonly finalMarkdown: string;
  readonly outcomeUnknown: boolean;
  readonly nextVersion?: number | undefined;
}

function isVersionConflictError(error: unknown): boolean {
  return isInkadeApiError(error) && (error.status === 409 || error.code === "VERSION_CONFLICT");
}

function buildSourceMetaPayload(
  baseSourceMeta: Record<string, unknown> | undefined,
  snapshotAttachmentId: AttachmentId | undefined,
  mirroredImages: number,
): Record<string, unknown> {
  return {
    ...(baseSourceMeta ?? {}),
    ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
    mirroredImages,
  };
}

async function patchMirroredDocument(
  client: InkadeClient,
  input: MirrorImagesInput,
  prepared: PrepareClipImagesResult,
  referencedAttachmentIds: readonly AttachmentId[],
): Promise<PatchMirroredDocumentResult> {
  const mirroredImages = prepared.preparedImages.length;
  const hasMarkdownChanges = prepared.updatedMarkdown !== input.originalMarkdown;
  const sourceMeta = buildSourceMetaPayload(
    input.baseSourceMeta,
    input.snapshotAttachmentId,
    mirroredImages,
  );

  if (hasMarkdownChanges && hasSyncPushSupport(client) && input.expectedVersion !== undefined) {
    let nextVersion: number | undefined = input.expectedVersion;
    let finalMarkdown = prepared.updatedMarkdown;
    let outcomeUnknown = false;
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
          referencedAttachmentIds: [...referencedAttachmentIds],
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
      if (isVersionConflictError(error)) {
        return { conflictSkipped: true, finalMarkdown: input.originalMarkdown, outcomeUnknown: false };
      }
      throw error;
    }

    if (
      typeof client.documents?.update === "function" &&
      (input.baseSourceMeta !== undefined || input.snapshotAttachmentId !== undefined)
    ) {
      try {
        const updatedMetaDoc = await client.documents.update(input.documentId, {
          ...(nextVersion !== undefined ? { expectedVersion: nextVersion } : {}),
          sourceMeta,
        });
        if (typeof updatedMetaDoc?.version === "number") {
          nextVersion = updatedMetaDoc.version;
        }
      } catch (metaErr) {
        if (isUnknownWriteOutcome(metaErr)) {
          outcomeUnknown = true;
        } else if (isInkadeApiError(metaErr)) {
          console.warn(
            "[Inkade Clipper] Failed to update mirrored document sourceMeta:",
            input.documentId,
            `HTTP ${metaErr.status} ${metaErr.code}`,
            formatRedactedDiagnostic(metaErr),
          );
        } else {
          console.warn(
            "[Inkade Clipper] Unexpected error updating mirrored document sourceMeta:",
            input.documentId,
            formatRedactedDiagnostic(metaErr),
          );
        }
      }
    }
    return {
      conflictSkipped: false,
      finalMarkdown,
      outcomeUnknown,
      ...(nextVersion !== undefined ? { nextVersion } : {}),
    };
  }

  try {
    const updatedDoc = await client.documents.update(input.documentId, {
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      ...(hasMarkdownChanges
        ? {
            contentMarkdown: prepared.updatedMarkdown,
            changeSummary: t("clipper.changeSummaryClipImagesMirrored"),
          }
        : {}),
      sourceMeta,
    });
    return {
      conflictSkipped: false,
      finalMarkdown: prepared.updatedMarkdown,
      outcomeUnknown: false,
      ...(typeof updatedDoc?.version === "number" ? { nextVersion: updatedDoc.version } : {}),
    };
  } catch (error) {
    if (isVersionConflictError(error)) {
      return { conflictSkipped: true, finalMarkdown: input.originalMarkdown, outcomeUnknown: false };
    }
    throw error;
  }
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
    signal: input.signal,
    batchTimeoutMs: input.batchTimeoutMs,
  });

  if (prepared.preparedImages.length === 0 && !input.snapshotAttachmentId) {
    return {
      mirroredImages: 0,
      failedImages: prepared.failedImages,
      totalBytes: prepared.totalBytes,
      conflictSkipped: false,
      updatedMarkdown: prepared.updatedMarkdown,
      ...(prepared.timedOut ? { timedOut: true } : {}),
    };
  }
  if (input.signal?.aborted) {
    return {
      mirroredImages: 0,
      failedImages: prepared.failedImages,
      totalBytes: prepared.totalBytes,
      conflictSkipped: false,
      updatedMarkdown: input.originalMarkdown,
      ...(prepared.timedOut ? { timedOut: true } : {}),
    };
  }

  const initialMirroredImages = prepared.preparedImages.length;
  const initialReferencedAttachmentIds = [
    ...new Set([
      ...extractReferencedAttachmentIds(prepared.updatedMarkdown),
      ...prepared.preparedImages.map((img) => img.attachmentId),
      ...(input.snapshotAttachmentId ? [input.snapshotAttachmentId] : []),
    ]),
  ];

  const patched = await patchMirroredDocument(
    client,
    input,
    prepared,
    initialReferencedAttachmentIds,
  );
  if (patched.conflictSkipped) {
    return {
      mirroredImages: 0,
      failedImages: prepared.failedImages,
      totalBytes: prepared.totalBytes,
      conflictSkipped: true,
      updatedMarkdown: patched.finalMarkdown,
    };
  }

  let outcomeUnknown = patched.outcomeUnknown;
  let uploadUnknownIds: readonly AttachmentId[] = [];
  let uploadedIds: readonly AttachmentId[] = [];
  let uploadFailedCount = 0;
  if (initialMirroredImages > 0) {
    const uploadRes = await uploadPreparedClipImages(
      client,
      input.documentId,
      prepared.preparedImages,
      { signal: input.signal },
    );
    uploadedIds = uploadRes.uploadedIds;
    uploadFailedCount = uploadRes.failedIds.length;
    if (uploadRes.unknownOutcomeIds.length > 0) {
      outcomeUnknown = true;
      uploadUnknownIds = uploadRes.unknownOutcomeIds;
    }
  }

  const uploadedIdSet = new Set(uploadedIds);
  const failedPreparedImages = prepared.preparedImages.filter(
    (img) => !uploadedIdSet.has(img.attachmentId),
  );
  const successfulImages = prepared.preparedImages.filter((img) =>
    uploadedIdSet.has(img.attachmentId),
  );
  const mirroredImages = successfulImages.length;
  const failedImages = prepared.failedImages + uploadFailedCount;

  if (failedPreparedImages.length > 0) {
    const fallbackMarkdown = fallbackFailedPreparedImages(
      patched.finalMarkdown,
      failedPreparedImages,
    );
    const fallbackPrepared: PrepareClipImagesResult = {
      ...prepared,
      preparedImages: successfulImages,
      failedImages,
      updatedMarkdown: fallbackMarkdown,
    };
    const rollbackVersion = patched.nextVersion ?? input.expectedVersion;
    try {
      const rollbackPatched = await patchMirroredDocument(
        client,
        {
          ...input,
          originalMarkdown: patched.finalMarkdown,
          baseContentSha256: sha256Hex(patched.finalMarkdown),
          ...(rollbackVersion !== undefined ? { expectedVersion: rollbackVersion } : {}),
        },
        fallbackPrepared,
        [
          ...new Set([
            ...extractReferencedAttachmentIds(fallbackMarkdown),
            ...successfulImages.map((img) => img.attachmentId),
            ...(input.snapshotAttachmentId ? [input.snapshotAttachmentId] : []),
          ]),
        ],
      );
      outcomeUnknown = outcomeUnknown || rollbackPatched.outcomeUnknown;
      return {
        mirroredImages,
        failedImages,
        totalBytes: prepared.totalBytes,
        conflictSkipped: rollbackPatched.conflictSkipped,
        updatedMarkdown: rollbackPatched.finalMarkdown,
        ...(prepared.timedOut ? { timedOut: true } : {}),
        ...(outcomeUnknown ? { outcomeUnknown: true } : {}),
        ...(uploadUnknownIds.length > 0 ? { uploadUnknownIds } : {}),
      };
    } catch (rollbackErr) {
      console.warn(
        "[Inkade Clipper] Failed to roll back failed mirrored image links:",
        input.documentId,
        formatRedactedDiagnostic(rollbackErr),
      );
    }
  }

  return {
    mirroredImages,
    failedImages,
    totalBytes: prepared.totalBytes,
    conflictSkipped: false,
    updatedMarkdown:
      failedPreparedImages.length > 0
        ? fallbackFailedPreparedImages(patched.finalMarkdown, failedPreparedImages)
        : patched.finalMarkdown,
    ...(prepared.timedOut ? { timedOut: true } : {}),
    ...(outcomeUnknown ? { outcomeUnknown: true } : {}),
    ...(uploadUnknownIds.length > 0 ? { uploadUnknownIds } : {}),
  };
}
