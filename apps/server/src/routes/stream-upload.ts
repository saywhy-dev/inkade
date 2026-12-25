import { createHash, randomUUID } from "node:crypto";
import { open, unlink, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getMultipartBoundary,
  MaxFileSizeExceededError,
  MaxHeaderSizeExceededError,
  MultipartParseError,
  MultipartParser,
  type MultipartPart,
} from "@mjackson/multipart-parser";
import { InkadeError } from "@inkade/core";

const DEFAULT_MAX_HEADER_SIZE_BYTES = 16 * 1024;
const DEFAULT_MAX_TEXT_FIELD_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FIELDS_OVERHEAD_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_MULTIPART_PARTS = 64;

export interface StreamedTempFile {
  readonly filePath: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly filename: string;
  readonly mimeType: string;
}

export interface StreamUploadResult {
  readonly file: StreamedTempFile;
  readonly cleanup: () => Promise<void>;
}

export interface StreamMultipartResult {
  readonly file: StreamedTempFile | null;
  readonly fields: ReadonlyMap<string, string>;
  /** Unexpected file parts submitted on non-file field names (metadata preserved without buffering). */
  readonly fileFieldNames: ReadonlyMap<string, string>;
  readonly cleanup: () => Promise<void>;
}

export interface StreamUploadBaseOptions {
  readonly maxBytes: number;
  readonly defaultFilename: string;
  readonly defaultMimeType: string;
  readonly exceedErrorCode?: "VALIDATION_ERROR" | "PAYLOAD_TOO_LARGE" | undefined;
  readonly exceedMessage?: ((maxBytes: number, actualBytes?: number) => string) | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface StreamMultipartOptions extends StreamUploadBaseOptions {
  readonly fileFieldName?: string | undefined;
  readonly maxTextFieldBytes?: number | undefined;
  readonly maxHeaderSizeBytes?: number | undefined;
  readonly maxFieldsOverheadBytes?: number | undefined;
  readonly maxParts?: number | undefined;
}

function normalizeMediaType(contentType: string): string {
  return contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function isOctetStreamContentType(contentType: string | undefined): boolean {
  if (!contentType) return false;
  return normalizeMediaType(contentType) === "application/octet-stream";
}

export function isMultipartContentType(contentType: string | undefined): boolean {
  if (!contentType) return false;
  return normalizeMediaType(contentType) === "multipart/form-data";
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function decodePercentEscapesSafe(value: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === "%" && i + 2 < value.length) {
      const hex = value.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    const encoded = new TextEncoder().encode(value[i]);
    for (const byte of encoded) bytes.push(byte);
  }
  return utf8Decoder.decode(new Uint8Array(bytes));
}

export function decodeHeaderMetadataValue(raw: string | null): string | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (!trimmed.includes("%")) return trimmed;
  return decodePercentEscapesSafe(trimmed).trim() || undefined;
}

function makeTempFileCleanup(filePath: string | null): () => Promise<void> {
  let cleaned = false;
  return async () => {
    if (cleaned || filePath === null) return;
    cleaned = true;
    await unlink(filePath).then(undefined, () => undefined);
  };
}

function buildExceedError(
  options: StreamUploadBaseOptions,
  actualBytes?: number,
): InkadeError {
  const code = options.exceedErrorCode ?? "VALIDATION_ERROR";
  const message = options.exceedMessage
    ? options.exceedMessage(options.maxBytes, actualBytes)
    : `Upload size exceeds max limit of ${options.maxBytes} bytes`;
  return new InkadeError(code, message, { maxBytes: options.maxBytes });
}

function buildAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new InkadeError("VALIDATION_ERROR", "Upload aborted by client");
}

function combineAbortSignals(
  a: AbortSignal | undefined,
  b: AbortSignal | undefined,
): { readonly signal: AbortSignal | undefined; readonly dispose: () => void } {
  if (!a) return { signal: b, dispose: () => undefined };
  if (!b) return { signal: a, dispose: () => undefined };
  const controller = new AbortController();
  const forward = (source: AbortSignal): void => {
    if (!controller.signal.aborted) controller.abort(source.reason);
  };
  if (a.aborted) {
    forward(a);
    return { signal: controller.signal, dispose: () => undefined };
  }
  if (b.aborted) {
    forward(b);
    return { signal: controller.signal, dispose: () => undefined };
  }
  const onA = (): void => forward(a);
  const onB = (): void => forward(b);
  a.addEventListener("abort", onA, { once: true });
  b.addEventListener("abort", onB, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      a.removeEventListener("abort", onA);
      b.removeEventListener("abort", onB);
    },
  };
}

async function readChunkWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal | undefined,
): ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]> {
  if (!signal) return reader.read();
  if (signal.aborted) throw buildAbortError(signal);
  const readPromise = reader.read();
  void readPromise.then(undefined, () => undefined);
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(buildAbortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([readPromise, abortPromise]);
  } finally {
    if (onAbort !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

async function cancelReaderSafely(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  reason?: unknown,
): Promise<void> {
  await reader.cancel(reason).then(undefined, () => undefined);
}

async function writeChunkFully(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    offset += bytesWritten;
  }
}

async function createUploadTempFile(): Promise<{
  readonly filePath: string;
  readonly handle: FileHandle;
}> {
  const filePath = join(tmpdir(), `inkade-upload-${randomUUID()}.tmp`);
  const handle = await open(filePath, "wx", 0o600);
  return { filePath, handle };
}

function readDeclaredContentLength(headers: Headers): number | null {
  const raw = headers.get("content-length");
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function readOctetStreamMeta(
  req: Request,
  options: StreamUploadBaseOptions,
): { readonly filename: string; readonly mimeType: string } {
  const url = new URL(req.url, "http://127.0.0.1");
  const filename =
    decodeHeaderMetadataValue(req.headers.get("x-inkade-filename")) ??
    (url.searchParams.get("filename")?.trim() || undefined) ??
    options.defaultFilename;
  const mimeType =
    decodeHeaderMetadataValue(req.headers.get("x-inkade-mime-type")) ??
    (url.searchParams.get("mimeType")?.trim() || undefined) ??
    options.defaultMimeType;
  return { filename, mimeType };
}

/**
 * Streams an `application/octet-stream` request directly into a `0600` temp file with O(chunk)
 * memory, incremental SHA-256 hashing, exact per-chunk byte limit enforcement, and abort cleanup.
 */
export async function streamUploadToTempFile(
  req: Request,
  options: StreamUploadBaseOptions,
): Promise<StreamUploadResult> {
  const { signal, dispose } = combineAbortSignals(options.signal, req.signal);
  const { filename, mimeType } = readOctetStreamMeta(req, options);
  const declaredLength = readDeclaredContentLength(req.headers);
  if (declaredLength !== null && declaredLength > options.maxBytes) {
    if (req.body) {
      await req.body.cancel().then(undefined, () => undefined);
    }
    dispose();
    throw buildExceedError(options, declaredLength);
  }
  if (signal?.aborted) {
    if (req.body) {
      await req.body.cancel(signal.reason).then(undefined, () => undefined);
    }
    dispose();
    throw buildAbortError(signal);
  }

  let tempPath: string | null = null;
  let handle: FileHandle | null = null;
  const hasher = createHash("sha256");
  let byteSize = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let reachedEof = false;

  try {
    const created = await createUploadTempFile();
    tempPath = created.filePath;
    handle = created.handle;

    if (req.body) {
      reader = req.body.getReader();
      for (;;) {
        const { done, value } = await readChunkWithAbort(reader, signal);
        if (done) {
          reachedEof = true;
          break;
        }
        if (!value || value.byteLength === 0) continue;
        byteSize += value.byteLength;
        if (byteSize > options.maxBytes) {
          throw buildExceedError(options, byteSize);
        }
        hasher.update(value);
        await writeChunkFully(handle, value);
      }
    }

    await handle.close();
    handle = null;
    return {
      file: {
        filePath: tempPath,
        byteSize,
        sha256: hasher.digest("hex"),
        filename,
        mimeType,
      },
      cleanup: makeTempFileCleanup(tempPath),
    };
  } catch (err) {
    if (reader && !reachedEof) {
      await cancelReaderSafely(reader, err);
    }
    await handle?.close().then(undefined, () => undefined);
    handle = null;
    await makeTempFileCleanup(tempPath)();
    throw err;
  } finally {
    if (reader && reachedEof) {
      reader.releaseLock();
    }
    dispose();
  }
}

async function persistMultipartFilePart(
  part: MultipartPart,
  options: StreamUploadBaseOptions,
): Promise<StreamedTempFile> {
  if (part.size > options.maxBytes) {
    part.content.length = 0;
    throw buildExceedError(options, part.size);
  }
  const { filePath, handle } = await createUploadTempFile();
  const hasher = createHash("sha256");
  let byteSize = 0;
  try {
    for (const chunk of part.content) {
      if (chunk.byteLength === 0) continue;
      byteSize += chunk.byteLength;
      if (byteSize > options.maxBytes) {
        throw buildExceedError(options, byteSize);
      }
      hasher.update(chunk);
      await writeChunkFully(handle, chunk);
    }
    return {
      filePath,
      byteSize,
      sha256: hasher.digest("hex"),
      filename: part.filename?.trim() || options.defaultFilename,
      mimeType: part.mediaType?.trim() || options.defaultMimeType,
    };
  } catch (err) {
    await makeTempFileCleanup(filePath)();
    throw err;
  } finally {
    part.content.length = 0;
    await handle.close().then(undefined, () => undefined);
  }
}

function decodeMultipartTextPart(part: MultipartPart, maxTextFieldBytes: number): string {
  try {
    if (part.size > maxTextFieldBytes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Multipart field exceeds max length of ${maxTextFieldBytes} bytes`,
      );
    }
    return part.text;
  } catch (err) {
    if (err instanceof InkadeError) throw err;
    throw new InkadeError("VALIDATION_ERROR", "Malformed multipart/form-data request body");
  } finally {
    part.content.length = 0;
  }
}

function normalizeMultipartError(
  err: unknown,
  options: StreamUploadBaseOptions,
): unknown {
  if (err instanceof MaxFileSizeExceededError) {
    return buildExceedError(options);
  }
  if (err instanceof MaxHeaderSizeExceededError || err instanceof MultipartParseError) {
    return new InkadeError("VALIDATION_ERROR", "Malformed multipart/form-data request body");
  }
  return err;
}

/**
 * Parses `multipart/form-data` using MIT `@mjackson/multipart-parser` (no hand-rolled state
 * machine), writes the target file part straight to a `0600` temp file with incremental SHA-256,
 * clears part chunk arrays immediately, and guarantees handle/temp-file cleanup on abort or error.
 */
export async function streamMultipartToTempFile(
  req: Request,
  options: StreamMultipartOptions,
): Promise<StreamMultipartResult> {
  const contentType = req.headers.get("content-type") ?? "";
  const boundary = getMultipartBoundary(contentType)?.trim();
  if (!boundary) {
    throw new InkadeError("VALIDATION_ERROR", "Malformed multipart/form-data request body");
  }
  if (!req.body) {
    throw new InkadeError("VALIDATION_ERROR", "Malformed multipart/form-data request body");
  }

  const fileFieldName = options.fileFieldName ?? "file";
  const maxTextFieldBytes = options.maxTextFieldBytes ?? DEFAULT_MAX_TEXT_FIELD_BYTES;
  const maxFieldsOverheadBytes = options.maxFieldsOverheadBytes ?? DEFAULT_MAX_FIELDS_OVERHEAD_BYTES;
  const maxHeaderSize = options.maxHeaderSizeBytes ?? DEFAULT_MAX_HEADER_SIZE_BYTES;
  const maxParts = options.maxParts ?? DEFAULT_MAX_MULTIPART_PARTS;
  const maxTotalBytes = options.maxBytes + maxFieldsOverheadBytes;
  const maxPartBytes = Math.max(options.maxBytes, maxTextFieldBytes);

  const declaredLength = readDeclaredContentLength(req.headers);
  if (declaredLength !== null && declaredLength > maxTotalBytes) {
    await req.body.cancel().then(undefined, () => undefined);
    throw buildExceedError(options, declaredLength);
  }

  const { signal, dispose } = combineAbortSignals(options.signal, req.signal);
  const parser = new MultipartParser(boundary, { maxHeaderSize, maxFileSize: maxPartBytes });
  const reader = req.body.getReader();
  const fields = new Map<string, string>();
  const fileFieldNames = new Map<string, string>();
  const state: { file: StreamedTempFile | null } = { file: null };
  let totalRead = 0;
  let partCount = 0;
  let reachedEof = false;

  const consumePart = async (part: MultipartPart): Promise<void> => {
    partCount += 1;
    if (partCount > maxParts) {
      part.content.length = 0;
      throw new InkadeError("VALIDATION_ERROR", `Multipart request exceeds ${maxParts} parts`);
    }
    const name = part.name ?? "";
    if (name === fileFieldName && part.isFile) {
      if (state.file !== null) {
        part.content.length = 0;
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Duplicate multipart file field "${fileFieldName}"`,
        );
      }
      state.file = await persistMultipartFilePart(part, options);
      return;
    }
    if (part.isFile) {
      const unexpectedName = part.filename?.trim() || "upload";
      part.content.length = 0;
      if (name && !fileFieldNames.has(name)) {
        fileFieldNames.set(name, unexpectedName);
      }
      return;
    }
    const text = decodeMultipartTextPart(part, maxTextFieldBytes);
    if (name && !fields.has(name)) {
      fields.set(name, text);
    }
  };

  try {
    if (signal?.aborted) throw buildAbortError(signal);
    for (;;) {
      const { done, value } = await readChunkWithAbort(reader, signal);
      if (done) {
        reachedEof = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      totalRead += value.byteLength;
      if (totalRead > maxTotalBytes) {
        throw buildExceedError(options, totalRead);
      }
      for (const part of parser.write(value)) {
        await consumePart(part);
      }
    }
    parser.finish();
    return {
      file: state.file,
      fields,
      fileFieldNames,
      cleanup: makeTempFileCleanup(state.file?.filePath ?? null),
    };
  } catch (err) {
    if (!reachedEof) {
      await cancelReaderSafely(reader, err);
    }
    await makeTempFileCleanup(state.file?.filePath ?? null)();
    throw normalizeMultipartError(err, options);
  } finally {
    if (reachedEof) {
      reader.releaseLock();
    }
    dispose();
  }
}
