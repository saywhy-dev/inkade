import {
  DOCUMENT_WRITE_JSON_MAX_BYTES,
  ignoreExpectedError,
  InkadeError,
  SYNC_JSON_BODY_MAX_BYTES,
} from "@inkade/core";
import { markConnectionCloseRequired } from "../lib/http-connection-close.ts";

/** Default hard cap for ordinary JSON endpoints (sync, bootstrap, ...). */
export const DEFAULT_JSON_BODY_MAX_BYTES = SYNC_JSON_BODY_MAX_BYTES;
/** Document create/update/scaffold/section-patch JSON budget aligned with the 6 MiB Markdown cap. */
export const DOCUMENT_JSON_BODY_MAX_BYTES = DOCUMENT_WRITE_JSON_MAX_BYTES;
/** `/mcp` accepts full-size document writes; oversize blobs go through `/sync/blobs`. */
export const MCP_JSON_BODY_MAX_BYTES = DOCUMENT_JSON_BODY_MAX_BYTES;
/** Multipart/base64 uploads must fit the largest legitimate service cap (100 MiB attachments). */
export const UPLOAD_BODY_MAX_BYTES = 128 * 1024 * 1024;

const MAX_ABORT_DRAIN_BYTES = 512 * 1024;
const MAX_ABORT_DRAIN_MS = 50;

function payloadTooLargeError(maxBytes: number, closeIdle = true): InkadeError {
  const err = new InkadeError("PAYLOAD_TOO_LARGE", `Request body exceeds maximum ${maxBytes} bytes`, {
    maxBytes,
  });
  markConnectionCloseRequired(err, closeIdle);
  return err;
}

async function drainBoundedExcess(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  drainBudget: number,
): Promise<boolean> {
  // Discard a bounded tail without buffering so near-limit requests finish their terminating
  // frame instead of poisoning HTTP/1.1 keep-alive reuse in Bun.serve.
  const deadline = Date.now() + MAX_ABORT_DRAIN_MS;
  let drained = 0;
  while (drained <= drainBudget) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readPromise = reader.read();
    void readPromise.catch(() => {
      // intentional-fallback: timeout won the race and finally cancels the reader
    });
    const timeoutPromise = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), remainingMs);
    });
    const outcome = await Promise.race([readPromise, timeoutPromise]);
    if (timer !== undefined) clearTimeout(timer);
    if (outcome === "timeout") return false;
    if (outcome.done) return true;
    drained += outcome.value?.byteLength ?? 0;
  }
  return false;
}

/**
 * Reads a request body with a hard byte budget enforced *while streaming*, so a chunked upload
 * without `Content-Length` can never be buffered past the limit.
 */
export async function readRequestBytesWithLimit(
  req: { readonly body: ReadableStream<Uint8Array> | null; readonly headers: Headers },
  maxBytes: number,
): Promise<Uint8Array> {
  const declaredLength = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    const body = req.body;
    let drained = true;
    if (body) {
      const reader = body.getReader();
      const nearLimit = declaredLength <= maxBytes + 4 * 1024 * 1024;
      const drainBudget = nearLimit
        ? declaredLength
        : Math.min(maxBytes, MAX_ABORT_DRAIN_BYTES);
      drained = await drainBoundedExcess(reader, drainBudget).then(
        (ok) => ok,
        () => false,
      );
      if (drained) {
        reader.releaseLock();
      } else {
        await reader.cancel().then(undefined, (err: unknown) => {
          ignoreExpectedError(err, "stream_closed");
        });
      }
    }
    throw payloadTooLargeError(maxBytes, !drained);
  }
  const body = req.body;
  if (!body) return new Uint8Array();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let exceeded = false;
  let reachedEof = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        reachedEof = true;
        break;
      }
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        exceeded = true;
        chunks.length = 0;
        break;
      }
      chunks.push(value);
    }

    if (exceeded && !reachedEof) {
      reachedEof = await drainBoundedExcess(
        reader,
        Math.min(maxBytes, MAX_ABORT_DRAIN_BYTES),
      );
      throw payloadTooLargeError(maxBytes, !reachedEof);
    }
  } finally {
    if (!reachedEof) {
      try {
        await reader.cancel();
      } catch {
        // intentional-fallback: the stream is already errored or closed; nothing left to cancel
      }
    } else {
      reader.releaseLock();
    }
  }

  if (chunks.length === 1) return chunks[0] ?? new Uint8Array();
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/** UTF-8 variant of {@link readRequestBytesWithLimit}. */
export async function readRequestTextWithLimit(
  req: { readonly body: ReadableStream<Uint8Array> | null; readonly headers: Headers },
  maxBytes: number,
): Promise<string> {
  const bytes = await readRequestBytesWithLimit(req, maxBytes);
  return new TextDecoder().decode(bytes);
}
