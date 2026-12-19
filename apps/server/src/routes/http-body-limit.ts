import { InkadeError, SYNC_JSON_BODY_MAX_BYTES } from "@inkade/core";

/** Default hard cap for ordinary JSON endpoints (documents, sync, bootstrap, ...). */
export const DEFAULT_JSON_BODY_MAX_BYTES = SYNC_JSON_BODY_MAX_BYTES;
/** `/mcp` uses the same ordinary JSON budget; oversize blobs go through `/sync/blobs`. */
export const MCP_JSON_BODY_MAX_BYTES = DEFAULT_JSON_BODY_MAX_BYTES;
/** Multipart/base64 uploads must fit the largest legitimate service cap (100 MiB attachments). */
export const UPLOAD_BODY_MAX_BYTES = 128 * 1024 * 1024;

const CLOSE_CONNECTION_ERRORS = new WeakSet<InkadeError>();
const MAX_ABORT_DRAIN_BYTES = 512 * 1024;
const MAX_ABORT_DRAIN_MS = 50;

function payloadTooLargeError(maxBytes: number): InkadeError {
  const err = new InkadeError("VALIDATION_ERROR", `Request body exceeds maximum ${maxBytes} bytes`, {
    maxBytes,
  });
  CLOSE_CONNECTION_ERRORS.add(err);
  return err;
}

/**
 * Reports whether an error occurred after aborting a request stream early and therefore requires
 * `Connection: close` (RFC 9112 §9.6) on the HTTP response.
 */
export function shouldCloseConnectionAfterError(err: unknown): boolean {
  return err instanceof InkadeError && CLOSE_CONNECTION_ERRORS.has(err);
}

async function drainBoundedExcess(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBytes: number,
): Promise<boolean> {
  // Discard a small bounded tail without buffering so near-limit chunked requests finish their
  // terminating `0\r\n\r\n` frame instead of poisoning HTTP/1.1 keep-alive reuse in Bun.serve.
  const drainBudget = Math.min(maxBytes, MAX_ABORT_DRAIN_BYTES);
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
    throw payloadTooLargeError(maxBytes);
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
      reachedEof = await drainBoundedExcess(reader, maxBytes);
      throw payloadTooLargeError(maxBytes);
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
