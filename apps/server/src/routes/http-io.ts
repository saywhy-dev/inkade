import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { deduplicateTags, InkadeError, parseTagListInput } from "@inkade/core";
import type { InkadeAppEnv } from "../types.ts";
import {
  DEFAULT_JSON_BODY_MAX_BYTES,
  readRequestBytesWithLimit,
  readRequestTextWithLimit,
  UPLOAD_BODY_MAX_BYTES,
} from "./http-body-limit.ts";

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
interface LimitedBodySource {
  readonly body?: ReadableStream<Uint8Array> | null;
  readonly headers?: Headers;
  readonly text: () => Promise<string>;
}

async function readBodyTextOrThrow(
  req: LimitedBodySource,
  maxBytes: number = DEFAULT_JSON_BODY_MAX_BYTES,
): Promise<string> {
  try {
    // Real Requests enforce the byte budget while streaming; lightweight test doubles fall back
    // to their `text()` implementation.
    if (req.headers instanceof Headers && req.body !== undefined) {
      return await readRequestTextWithLimit(
        { body: req.body ?? null, headers: req.headers },
        maxBytes,
      );
    }
    return await req.text();
  } catch (err) {
    if (err instanceof InkadeError) throw err;
    throw new InkadeError("VALIDATION_ERROR", "Unable to read request body");
  }
}

/**
 * Parses a required JSON request body, throwing `400 VALIDATION_ERROR` on empty or malformed JSON.
 */
export async function parseJsonBodyOrThrow<T = unknown>(
  req: LimitedBodySource,
  maxBytes: number = DEFAULT_JSON_BODY_MAX_BYTES,
): Promise<T> {
  const text = await readBodyTextOrThrow(req, maxBytes);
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
  req: LimitedBodySource,
  maxBytes: number = DEFAULT_JSON_BODY_MAX_BYTES,
): Promise<T> {
  const text = await readBodyTextOrThrow(req, maxBytes);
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

/** Reads multipart form data under a hard streaming byte budget. */
export async function readCappedFormData(
  c: Context<InkadeAppEnv>,
  maxBytes: number = UPLOAD_BODY_MAX_BYTES,
): Promise<FormData> {
  const bytes = await readRequestBytesWithLimit(c.req.raw, maxBytes);
  const contentType = c.req.header("content-type");
  return new Response(
    bytes.slice(),
    contentType ? { headers: { "Content-Type": contentType } } : undefined,
  ).formData();
}

/**
 * Reads either a `multipart/form-data` file upload or a JSON request containing a Base64 field.
 */
export async function readMultipartFileOrBase64(
  c: Context<InkadeAppEnv>,
  options: {
    readonly defaultFilename: string;
    readonly defaultMimeType: string;
    readonly base64FieldNames?: readonly string[] | undefined;
    readonly missingBase64Message?: string | undefined;
    readonly maxBytes?: number | undefined;
  },
): Promise<MultipartOrBase64Result> {
  const contentType = c.req.header("content-type") ?? "";
  const maxBytes = options.maxBytes ?? UPLOAD_BODY_MAX_BYTES;
  if (contentType.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await readCappedFormData(c, maxBytes);
    } catch (err) {
      if (err instanceof InkadeError) throw err;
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

  const rawJson = await parseJsonBodyOrThrow<unknown>(c.req.raw, maxBytes);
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
  options?: { readonly initialComment?: string | undefined },
): Response {
  return streamSSE(c, async (stream) => {
    const controller = new AbortController();
    const abortHandler = () => controller.abort();
    stream.onAbort(abortHandler);
    if (c.req.raw.signal.aborted) {
      controller.abort();
    } else {
      c.req.raw.signal.addEventListener("abort", abortHandler, { once: true });
    }
    try {
      if (options?.initialComment) {
        await stream.write(options.initialComment);
      }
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
