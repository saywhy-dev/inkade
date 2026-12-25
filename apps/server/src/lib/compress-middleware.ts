import { deflateSync } from "node:zlib";
import type { MiddlewareHandler } from "hono";

export interface BunCompressMiddlewareOptions {
  /** Minimum uncompressed response byte length required before compressing. Default: 1024. */
  readonly threshold?: number | undefined;
  /** Maximum uncompressed response byte length allowed for synchronous buffering/compression. Default: 8 MiB. */
  readonly maxBytes?: number | undefined;
}

type SupportedEncoding = "gzip" | "deflate";

const ENCODING_PRIORITY: readonly SupportedEncoding[] = ["gzip", "deflate"];
const DEFAULT_COMPRESS_THRESHOLD_BYTES = 1024;
const DEFAULT_COMPRESS_MAX_BYTES = 8 * 1024 * 1024;

const COMPRESSIBLE_CONTENT_TYPE_RE =
  /^\s*(?:text\/(?!event-stream(?:[;\s]|$))[^;\s]+|application\/(?:javascript|json|xml)|image\/svg\+xml|[^;\s]+\+(?:json|xml))(?:[;\s]|$)/i;
const CONTENT_DISPOSITION_ATTACHMENT_RE = /^\s*attachment\b/i;
const CACHE_CONTROL_NO_TRANSFORM_RE = /(?:^|,)\s*no-transform\s*(?:,|$)/i;
const VARY_ACCEPT_ENCODING_RE = /(?:^|,)\s*accept-encoding\s*(?:,|$)/i;

function isCompressibleContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  return COMPRESSIBLE_CONTENT_TYPE_RE.test(contentType);
}

function isAttachmentResponse(contentDisposition: string | null): boolean {
  if (!contentDisposition) return false;
  return CONTENT_DISPOSITION_ATTACHMENT_RE.test(contentDisposition);
}

function shouldSkipByStatus(status: number): boolean {
  return status < 200 || status === 204 || status === 205 || status === 206 || status === 304;
}

function hasNoTransformDirective(cacheControl: string | null): boolean {
  if (!cacheControl) return false;
  return CACHE_CONTROL_NO_TRANSFORM_RE.test(cacheControl);
}

function appendVaryAcceptEncoding(headers: Headers): void {
  const current = headers.get("vary");
  if (current === "*") return;
  if (current && VARY_ACCEPT_ENCODING_RE.test(current)) return;
  headers.set("vary", current ? `${current}, Accept-Encoding` : "Accept-Encoding");
}

function parseQuality(rawParam: string): number | null {
  const eqIdx = rawParam.indexOf("=");
  if (eqIdx === -1) return null;
  const key = rawParam.slice(0, eqIdx).trim().toLowerCase();
  if (key !== "q") return null;
  const parsed = Number(rawParam.slice(eqIdx + 1).trim());
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return null;
  return parsed;
}

function selectEncoding(acceptEncoding: string | undefined): SupportedEncoding | null {
  if (!acceptEncoding) return null;

  const explicitQ = new Map<string, number>();
  let wildcardQ: number | null = null;

  for (const part of acceptEncoding.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const segments = trimmed.split(";");
    const token = segments[0]?.trim().toLowerCase();
    if (!token) continue;

    let q = 1;
    let invalid = false;
    for (let i = 1; i < segments.length; i += 1) {
      const seg = segments[i]?.trim();
      if (!seg) continue;
      const parsed = parseQuality(seg);
      if (parsed === null && seg.toLowerCase().startsWith("q")) {
        const key = seg.split("=")[0]?.trim().toLowerCase();
        if (key === "q") {
          invalid = true;
          break;
        }
      }
      if (parsed !== null) {
        q = parsed;
        break;
      }
    }
    if (invalid) continue;

    if (token === "*") {
      wildcardQ = q;
    } else {
      explicitQ.set(token, q);
    }
  }

  let bestEncoding: SupportedEncoding | null = null;
  let bestQ = 0;
  for (const candidate of ENCODING_PRIORITY) {
    const q = explicitQ.has(candidate) ? (explicitQ.get(candidate) ?? 0) : (wildcardQ ?? 0);
    if (q > bestQ) {
      bestQ = q;
      bestEncoding = candidate;
    }
  }
  return bestEncoding;
}

function parseContentLength(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

type BoundedBodyResult =
  | { readonly kind: "aborted" }
  | { readonly kind: "buffered"; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly kind: "overflow"; readonly stream: ReadableStream<Uint8Array> };

function createPrefixPassthroughStream(
  prefixChunks: Uint8Array[],
  reader: ReadableStreamDefaultReader<Uint8Array>,
): ReadableStream<Uint8Array> {
  let prefixIndex = 0;
  let released = false;
  const releaseReader = (): void => {
    if (released) return;
    released = true;
    reader.releaseLock();
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (prefixIndex < prefixChunks.length) {
          const chunk = prefixChunks[prefixIndex];
          prefixChunks[prefixIndex] = new Uint8Array(0);
          prefixIndex += 1;
          if (prefixIndex >= prefixChunks.length) {
            prefixChunks.length = 0;
          }
          if (chunk && chunk.byteLength > 0) {
            controller.enqueue(chunk);
            return;
          }
          continue;
        }
        try {
          const { done, value } = await reader.read();
          if (done) {
            releaseReader();
            controller.close();
            return;
          }
          if (value && value.byteLength > 0) {
            controller.enqueue(value);
            return;
          }
        } catch (err) {
          prefixChunks.length = 0;
          await reader.cancel(err).then(undefined, () => undefined);
          releaseReader();
          controller.error(err);
          return;
        }
      }
    },
    async cancel(reason) {
      prefixChunks.length = 0;
      await reader.cancel(reason).then(undefined, () => undefined);
      releaseReader();
    },
  });
}

async function readBoundedBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal | undefined,
): Promise<BoundedBodyResult> {
  if (signal?.aborted) {
    await body.cancel(signal.reason).then(undefined, () => undefined);
    return { kind: "aborted" };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let aborted = false;
  let handedOff = false;
  let released = false;
  let cancelPromise: Promise<void> | null = null;
  const releaseReader = (): void => {
    if (released) return;
    released = true;
    reader.releaseLock();
  };
  const cancelReader = (reason: unknown): Promise<void> => {
    if (cancelPromise === null) {
      cancelPromise = reader.cancel(reason).then(undefined, () => undefined);
    }
    return cancelPromise;
  };
  const onAbort = (): void => {
    aborted = true;
    chunks.length = 0;
    void cancelReader(signal?.reason);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (aborted) {
        await cancelReader(signal?.reason);
        return { kind: "aborted" };
      }
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      chunks.push(value);
      total += value.byteLength;
      if (total > maxBytes) {
        handedOff = true;
        return {
          kind: "overflow",
          stream: createPrefixPassthroughStream(chunks, reader),
        };
      }
    }
    releaseReader();
    if (total === 0) {
      return { kind: "buffered", bytes: new Uint8Array(0) };
    }
    const singleChunk = chunks[0];
    if (chunks.length === 1 && singleChunk !== undefined && singleChunk.buffer instanceof ArrayBuffer) {
      return {
        kind: "buffered",
        bytes: new Uint8Array(singleChunk.buffer, singleChunk.byteOffset, singleChunk.byteLength),
      };
    }
    const merged = new Uint8Array(new ArrayBuffer(total));
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { kind: "buffered", bytes: merged };
  } catch (err) {
    chunks.length = 0;
    await cancelReader(err);
    if (aborted) return { kind: "aborted" };
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!handedOff) {
      releaseReader();
    }
  }
}

/**
 * Response compression middleware backed by native `Bun.gzipSync` and `node:zlib` `deflateSync`
 * (RFC 1950 zlib-framed deflate; `Bun.deflateSync` emits raw RFC 1951 streams incompatible with
 * HTTP `Content-Encoding: deflate`). Avoids Web Streams `CompressionStream` heap retention on large JSON payloads.
 */
export function createBunCompressMiddleware(
  options?: BunCompressMiddlewareOptions,
): MiddlewareHandler {
  const threshold = options?.threshold ?? DEFAULT_COMPRESS_THRESHOLD_BYTES;
  const maxBytes = options?.maxBytes ?? DEFAULT_COMPRESS_MAX_BYTES;

  return async function bunCompressMiddleware(c, next) {
    await next();

    if (c.req.method === "HEAD") return;

    const res = c.res;
    if (shouldSkipByStatus(res.status)) return;
    if (res.body === null) return;
    if (res.headers.has("content-encoding")) return;
    if (res.headers.has("transfer-encoding")) return;
    if (isAttachmentResponse(res.headers.get("content-disposition"))) return;
    if (hasNoTransformDirective(res.headers.get("cache-control"))) return;
    if (!isCompressibleContentType(res.headers.get("content-type"))) return;

    const declaredLength = parseContentLength(res.headers.get("content-length"));
    if (declaredLength === 0) return;
    if (declaredLength !== null && declaredLength > maxBytes) return;

    const headers = new Headers(res.headers);
    appendVaryAcceptEncoding(headers);

    const encoding = selectEncoding(c.req.header("accept-encoding"));
    if (declaredLength !== null && declaredLength < threshold) {
      c.header("Vary", headers.get("vary") ?? "Accept-Encoding");
      return;
    }

    if (!encoding) {
      c.header("Vary", headers.get("vary") ?? "Accept-Encoding");
      return;
    }

    const bounded = await readBoundedBody(res.body, maxBytes, c.req.raw.signal);
    if (bounded.kind === "aborted") {
      c.res = new Response(null, { status: 499 });
      return;
    }
    if (bounded.kind === "overflow") {
      c.res = new Response(bounded.stream, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
      c.res.headers.set("vary", headers.get("vary") ?? "Accept-Encoding");
      return;
    }

    const rawBytes = bounded.bytes;
    if (rawBytes.byteLength === 0) {
      c.res = new Response(null, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
      return;
    }

    if (rawBytes.byteLength < threshold) {
      c.res = new Response(rawBytes, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
      c.res.headers.set("vary", headers.get("vary") ?? "Accept-Encoding");
      return;
    }

    const compressed = encoding === "gzip" ? Bun.gzipSync(rawBytes) : deflateSync(rawBytes);

    c.res = new Response(compressed, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
    // Mutate after `c.res = ...` so Hono's `#headers` merge on assignment cannot overwrite these headers.
    c.res.headers.set("content-encoding", encoding);
    c.res.headers.set("content-length", String(compressed.byteLength));
    c.res.headers.set("vary", headers.get("vary") ?? "Accept-Encoding");
    const etag = c.res.headers.get("etag");
    if (etag && !etag.startsWith("W/")) {
      c.res.headers.set("etag", `W/${etag}`);
    }
  };
}
