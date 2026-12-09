import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { deduplicateTags, InkadeError, parseTagListInput } from "@inkade/core";
import type { InkadeAppEnv } from "../types.ts";

/**
 * Decodes a raw or `data:<mime>;base64,<payload>` string into a `Uint8Array`.
 */
export function decodeBase64Payload(raw: string): Uint8Array {
  const commaIdx = raw.indexOf(",");
  const cleanB64 = commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw;
  const buf = Buffer.from(cleanB64.trim(), "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Reads a request body as text, converting transport/decoding failures into client errors.
 */
async function readBodyTextOrThrow(req: { readonly text: () => Promise<string> }): Promise<string> {
  try {
    return await req.text();
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Unable to read request body");
  }
}

/**
 * Parses a required JSON request body, throwing `400 VALIDATION_ERROR` on empty or malformed JSON.
 */
export async function parseJsonBodyOrThrow<T = unknown>(
  req: { readonly text: () => Promise<string> },
): Promise<T> {
  const text = await readBodyTextOrThrow(req);
  if (text.trim().length === 0) {
    throw new InkadeError("VALIDATION_ERROR", "JSON request body is required");
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Malformed JSON request body");
  }
}

/**
 * Parses an optional JSON request body: returns `{}` when empty, and throws `400 VALIDATION_ERROR`
 * when non-empty JSON is syntactically malformed.
 */
export async function parseOptionalJsonBody<T = Record<string, unknown>>(
  req: { readonly text: () => Promise<string> },
): Promise<T> {
  const text = await readBodyTextOrThrow(req);
  if (text.trim().length === 0) {
    return {} as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Malformed JSON request body");
  }
}

/**
 * Parses a single-range `Range: bytes=<start>-<end>` header against a known total length.
 * Returns `null` for absent/unsatisfiable/multi-range requests so callers serve the full body.
 */
export function parseByteRangeHeader(
  rangeHeader: string | undefined,
  totalLength: number,
): { readonly start: number; readonly end: number } | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (!startRaw && !endRaw) return null;

  let start = startRaw ? Number.parseInt(startRaw, 10) : 0;
  let end = endRaw ? Number.parseInt(endRaw, 10) : totalLength - 1;
  if (!startRaw && endRaw) {
    const suffixLen = Number.parseInt(endRaw, 10);
    start = Math.max(0, totalLength - suffixLen);
    end = totalLength - 1;
  }
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start > end ||
    start >= totalLength
  ) {
    return null;
  }
  return { start, end: Math.min(end, totalLength - 1) };
}

export interface MultipartFileResult {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly mimeType: string;
}

function payloadTooLargeError(maxBytes: number): InkadeError {
  return new InkadeError("VALIDATION_ERROR", `Request body exceeds maximum ${maxBytes} bytes`, {
    maxBytes,
  });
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
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        throw payloadTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // intentional-fallback: the stream is already errored or closed; nothing left to cancel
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

export async function readMultipartFile(
  fd: FormData,
  options: {
    readonly defaultFilename: string;
    readonly defaultMimeType: string;
  },
): Promise<MultipartFileResult> {
  const fileEntry = fd.get("file");
  if (!(fileEntry instanceof Blob)) {
    throw new InkadeError("VALIDATION_ERROR", 'Multipart field "file" is required');
  }
  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  const filenameRaw = fd.get("filename");
  const mimeTypeRaw = fd.get("mimeType");
  const filename =
    (typeof filenameRaw === "string" && filenameRaw.trim()) ||
    (fileEntry instanceof File && fileEntry.name ? fileEntry.name : options.defaultFilename);
  const mimeType =
    (typeof mimeTypeRaw === "string" && mimeTypeRaw.trim()) ||
    fileEntry.type ||
    options.defaultMimeType;
  return { bytes, filename, mimeType };
}

export type MultipartOrBase64Result =
  | {
      readonly kind: "multipart";
      readonly formData: FormData;
      readonly file: MultipartFileResult;
    }
  | {
      readonly kind: "json";
      readonly json: Record<string, unknown>;
      readonly bytes: Uint8Array;
    };

/**
 * Reads either a `multipart/form-data` file upload or a JSON request containing a Base64 field.
 */
export async function readMultipartFileOrBase64(
  c: {
    readonly req: {
      readonly header: (name: string) => string | undefined;
      readonly formData: () => Promise<FormData>;
      readonly text: () => Promise<string>;
    };
  },
  options: {
    readonly defaultFilename: string;
    readonly defaultMimeType: string;
    readonly base64FieldNames?: readonly string[] | undefined;
    readonly missingBase64Message?: string | undefined;
  },
): Promise<MultipartOrBase64Result> {
  const contentType = c.req.header("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      // Malformed multipart bodies throw native parser errors; report them as client errors and
      // never leak parser internals through the 500 fallback.
      throw new InkadeError("VALIDATION_ERROR", "Malformed multipart/form-data request body");
    }
    const file = await readMultipartFile(formData, {
      defaultFilename: options.defaultFilename,
      defaultMimeType: options.defaultMimeType,
    });
    return { kind: "multipart", formData, file };
  }

  const rawJson = await parseJsonBodyOrThrow<unknown>(c.req);
  if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) {
    throw new InkadeError("VALIDATION_ERROR", "JSON object body is required");
  }
  const json = rawJson as Record<string, unknown>;
  const fields = options.base64FieldNames ?? ["contentBase64"];
  let rawBase64 = "";
  for (const field of fields) {
    const candidate = json[field];
    if (typeof candidate === "string" && candidate.trim()) {
      rawBase64 = candidate;
      break;
    }
  }
  if (!rawBase64) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      options.missingBase64Message ?? `${fields.join(" or ")} or multipart file is required`,
    );
  }
  return {
    kind: "json",
    json,
    bytes: decodeBase64Payload(rawBase64),
  };
}

/**
 * Builds hardened download response headers: strips CR/LF/control chars and quotes to prevent
 * header injection, provides an ASCII fallback, and encodes UTF-8 filenames per RFC 5987.
 */
export function buildDownloadHeaders(options: {
  readonly filename: string;
  readonly mimeType: string;
  readonly byteLength?: number | undefined;
  readonly disposition?: "inline" | "attachment" | undefined;
  readonly fallbackFilename?: string | undefined;
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined;
}): Record<string, string> {
  const fallback = options.fallbackFilename ?? "download";
  const cleanName =
    options.filename.replace(/[\r\n"\x00-\x1f\x7f]/g, "").trim() || fallback;
  const asciiFallback =
    cleanName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || fallback;
  const cleanMimeType =
    options.mimeType.replace(/[\r\n\x00-\x1f\x7f]/g, "").trim() || "application/octet-stream";
  const disposition = options.disposition ?? "attachment";

  return {
    "content-type": cleanMimeType,
    ...(options.byteLength !== undefined ? { "content-length": String(options.byteLength) } : {}),
    "content-disposition": `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(cleanName)}`,
    ...(options.extraHeaders ?? {}),
  };
}

/**
 * Streams `{ type, ... }` events from an async iterable over SSE with abort propagation and
 * closed-stream safety.
 */
export function streamJsonSseEvents<TEvent extends { readonly type: string }>(
  c: Context<InkadeAppEnv>,
  createStream: (signal: AbortSignal) => AsyncIterable<TEvent>,
  fallbackErrorMessage: string,
): Response {
  return streamSSE(c, async (stream) => {
    const controller = new AbortController();
    const abortHandler = () => controller.abort();
    c.req.raw.signal.addEventListener("abort", abortHandler, { once: true });
    try {
      for await (const event of createStream(controller.signal)) {
        if (controller.signal.aborted) {
          break;
        }
        await stream.writeSSE({
          event: event.type,
          data: JSON.stringify(event),
        });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = err instanceof Error ? err.message : fallbackErrorMessage;
        try {
          await stream.writeSSE({
            event: "error",
            data: JSON.stringify({ type: "error", message }),
          });
        } catch {
          // Ignore write failures if the client disconnected mid-error
        }
      }
    } finally {
      c.req.raw.signal.removeEventListener("abort", abortHandler);
    }
  });
}

export function normalizeTagValues(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const tags = deduplicateTags(raw.map((v) => String(v)));
  return tags.length > 0 ? tags : undefined;
}

export const multipartTagsFieldSchema = z.preprocess((raw) => {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return normalizeTagValues(parsed);
      }
    } catch {
      // Malformed JSON array fallback: treat input as delimited tag tokens below
    }
  }
  const tags = parseTagListInput(trimmed);
  return tags.length > 0 ? tags : undefined;
}, z.array(z.string()).optional());
