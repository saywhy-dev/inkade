import { createHash, randomUUID } from "node:crypto";
import { open, unlink, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Busboy, type BusboyFileStream, type BusboyInstance } from "@fastify/busboy";
import { INKADE_ERROR_CODES, InkadeError, type InkadeErrorCode } from "@inkade/core";
import { markConnectionCloseRequired } from "../lib/http-connection-close.ts";
import {
  validateAttachmentFilename,
  validateAttachmentMimeType,
} from "../services/attachment/upload-ops.ts";

const DEFAULT_MAX_HEADER_SIZE_BYTES = 16 * 1024;
const DEFAULT_MAX_TEXT_FIELD_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FIELDS_OVERHEAD_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_MULTIPART_PARTS = 64;
const BUSBOY_STREAM_HWM_BYTES = 64 * 1024;
const MULTIPART_BOUNDARY_RE = /;\s*boundary\s*=\s*(?:"([^"]*)"|([^;\s]*))/i;
const HEADER_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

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
  readonly exceedErrorCode?:
    | Extract<
        InkadeErrorCode,
        | typeof INKADE_ERROR_CODES.byKey.ValidationError
        | typeof INKADE_ERROR_CODES.byKey.PayloadTooLarge
      >
    | undefined;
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

function decodeHeaderMetadataRaw(raw: string | null): string | undefined {
  if (raw === null) return undefined;
  if (!raw.includes("%")) return raw;
  return decodePercentEscapesSafe(raw);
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
  const code = options.exceedErrorCode ?? INKADE_ERROR_CODES.byKey.ValidationError;
  const message = options.exceedMessage
    ? options.exceedMessage(options.maxBytes, actualBytes)
    : `Upload size exceeds max limit of ${options.maxBytes} bytes`;
  const err = new InkadeError(code, message, { maxBytes: options.maxBytes });
  markConnectionCloseRequired(err, true);
  return err;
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
  const rawFilename =
    decodeHeaderMetadataRaw(req.headers.get("x-inkade-filename")) ??
    url.searchParams.get("filename") ??
    undefined;
  const rawMimeType =
    decodeHeaderMetadataRaw(req.headers.get("x-inkade-mime-type")) ??
    url.searchParams.get("mimeType") ??
    undefined;
  const filename =
    rawFilename !== undefined && rawFilename !== ""
      ? validateAttachmentFilename(rawFilename)
      : validateAttachmentFilename(options.defaultFilename);
  const mimeType =
    rawMimeType !== undefined && rawMimeType !== ""
      ? validateAttachmentMimeType(rawMimeType)
      : validateAttachmentMimeType(options.defaultMimeType);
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

function hasValidMultipartBoundary(contentType: string): boolean {
  const match = MULTIPART_BOUNDARY_RE.exec(contentType);
  if (!match) return false;
  const boundary = (match[1] ?? match[2] ?? "").trim();
  return boundary.length > 0 && !HEADER_CONTROL_CHAR_RE.test(boundary);
}

function malformedMultipartError(): InkadeError {
  return new InkadeError("VALIDATION_ERROR", "Malformed multipart/form-data request body");
}

function normalizeMultipartError(err: unknown): Error {
  if (err instanceof InkadeError) return err;
  return malformedMultipartError();
}

function writeChunkToBusboy(
  busboy: BusboyInstance,
  chunk: Uint8Array,
  failurePromise: Promise<never>,
): Promise<void> {
  const writePromise = new Promise<void>((resolve, reject) => {
    busboy.write(chunk, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
  void writePromise.then(undefined, () => undefined);
  return Promise.race([writePromise, failurePromise]);
}

function createBusboyParser(
  contentType: string,
  limits: {
    readonly fileSize: number;
    readonly fieldSize: number;
    readonly fields: number;
    readonly files: number;
    readonly parts: number;
    readonly headerSize: number;
  },
): BusboyInstance {
  try {
    return new Busboy({
      headers: { "content-type": contentType },
      highWaterMark: BUSBOY_STREAM_HWM_BYTES,
      fileHwm: BUSBOY_STREAM_HWM_BYTES,
      limits: {
        fileSize: limits.fileSize,
        fieldSize: limits.fieldSize,
        fields: limits.fields,
        files: limits.files,
        parts: limits.parts,
        headerSize: limits.headerSize,
        headerPairs: 2000,
      },
    });
  } catch (err) {
    throw normalizeMultipartError(err);
  }
}

interface MultipartParserContext {
  readonly options: StreamMultipartOptions;
  readonly busboy: BusboyInstance;
  readonly maxFieldsOverheadBytes: number;
  readonly fields: Map<string, string>;
  readonly fileFieldNames: Map<string, string>;
  file: StreamedTempFile | null;
  fileSeen: boolean;
  tempPath: string | null;
  handle: FileHandle | null;
  openTempPromise: Promise<void> | null;
  activeFileStream: BusboyFileStream | null;
  inFlightWrite: Promise<void> | null;
  fileWriteDone: Promise<void> | null;
  firstFailure: Error | null;
  fieldsOverheadBytes: number;
  rejectFailure: ((err: Error) => void) | null;
}

function assertNoMultipartFailure(ctx: MultipartParserContext): void {
  const failure = ctx.firstFailure;
  if (failure !== null) throw failure;
}

function failMultipart(ctx: MultipartParserContext, err: unknown, requireClose: boolean): Error {
  if (ctx.firstFailure !== null) return ctx.firstFailure;
  const normalized = normalizeMultipartError(err);
  if (requireClose && normalized instanceof InkadeError) {
    markConnectionCloseRequired(normalized, true);
  }
  ctx.firstFailure = normalized;
  ctx.activeFileStream?.destroy();
  ctx.busboy.destroy();
  ctx.rejectFailure?.(normalized);
  return normalized;
}

function chargeMultipartOverhead(ctx: MultipartParserContext, deltaBytes: number): boolean {
  ctx.fieldsOverheadBytes += deltaBytes;
  if (ctx.fieldsOverheadBytes > ctx.maxFieldsOverheadBytes) {
    failMultipart(
      ctx,
      new InkadeError(
        "VALIDATION_ERROR",
        `Multipart non-file fields exceed max overhead of ${ctx.maxFieldsOverheadBytes} bytes`,
      ),
      true,
    );
    return false;
  }
  return true;
}

function pumpTargetFileChunks(
  ctx: MultipartParserContext,
  fileStream: BusboyFileStream,
  activeHandle: FileHandle,
  hasher: ReturnType<typeof createHash>,
  onByteSize: (next: number) => void,
  getByteSize: () => number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let ended = false;
    let writing = false;
    let settled = false;
    const settleResolve = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const settleReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const finishIfReady = (): void => {
      if (!ended || writing) return;
      if (ctx.firstFailure !== null) {
        settleReject(ctx.firstFailure);
        return;
      }
      if (fileStream.truncated) {
        settleReject(failMultipart(ctx, buildExceedError(ctx.options, getByteSize()), true));
        return;
      }
      settleResolve();
    };
    fileStream.on("data", (rawChunk: Buffer | Uint8Array) => {
      if (ctx.firstFailure !== null) return;
      fileStream.pause();
      const chunk = rawChunk instanceof Uint8Array ? rawChunk : new Uint8Array(rawChunk);
      if (chunk.byteLength === 0) {
        fileStream.resume();
        return;
      }
      const nextSize = getByteSize() + chunk.byteLength;
      onByteSize(nextSize);
      if (nextSize > ctx.options.maxBytes) {
        settleReject(failMultipart(ctx, buildExceedError(ctx.options, nextSize), true));
        return;
      }
      writing = true;
      const op = (async () => {
        hasher.update(chunk);
        await writeChunkFully(activeHandle, chunk);
      })();
      ctx.inFlightWrite = op;
      op.then(
        () => {
          writing = false;
          ctx.inFlightWrite = null;
          if (ctx.firstFailure !== null) {
            settleReject(ctx.firstFailure);
            return;
          }
          if (ended) finishIfReady();
          else fileStream.resume();
        },
        (err: unknown) => {
          writing = false;
          ctx.inFlightWrite = null;
          settleReject(failMultipart(ctx, err, true));
        },
      );
    });
    fileStream.once("end", () => {
      ended = true;
      finishIfReady();
    });
    fileStream.once("close", () => {
      if (!ended && !writing) {
        if (ctx.firstFailure !== null) settleReject(ctx.firstFailure);
        else settleResolve();
      }
    });
    fileStream.resume();
  });
}

function attachTargetFileConsumer(
  ctx: MultipartParserContext,
  fileStream: BusboyFileStream,
  filename: string,
  mimeType: string,
): void {
  let validatedFilename: string;
  let validatedMimeType: string;
  try {
    validatedFilename =
      filename !== undefined && filename !== ""
        ? validateAttachmentFilename(filename)
        : validateAttachmentFilename(ctx.options.defaultFilename);
    validatedMimeType =
      mimeType !== undefined && mimeType !== ""
        ? validateAttachmentMimeType(mimeType)
        : validateAttachmentMimeType(ctx.options.defaultMimeType);
  } catch (err) {
    fileStream.resume();
    failMultipart(ctx, err, true);
    return;
  }

  ctx.activeFileStream = fileStream;
  fileStream.pause();
  fileStream.once("limit", () => {
    failMultipart(ctx, buildExceedError(ctx.options, ctx.options.maxBytes + 1), true);
  });
  fileStream.once("error", () => {
    failMultipart(ctx, malformedMultipartError(), true);
  });

  const hasher = createHash("sha256");
  let byteSize = 0;

  ctx.openTempPromise = createUploadTempFile().then(
    (created) => {
      ctx.tempPath = created.filePath;
      ctx.handle = created.handle;
    },
    (err: unknown) => {
      failMultipart(ctx, err, true);
    },
  );

  ctx.fileWriteDone = ctx.openTempPromise.then(async () => {
    const activeHandle = ctx.handle;
    if (ctx.firstFailure !== null || activeHandle === null) return;
    await pumpTargetFileChunks(
      ctx,
      fileStream,
      activeHandle,
      hasher,
      (next) => {
        byteSize = next;
      },
      () => byteSize,
    );
    if (ctx.firstFailure !== null || ctx.handle === null || ctx.tempPath === null) return;
    const savedPath = ctx.tempPath;
    await ctx.handle.close();
    ctx.handle = null;
    ctx.activeFileStream = null;
    ctx.file = {
      filePath: savedPath,
      byteSize,
      sha256: hasher.digest("hex"),
      filename: validatedFilename,
      mimeType: validatedMimeType,
    };
  });
  void ctx.fileWriteDone.then(undefined, () => undefined);
}

function attachUnexpectedFileConsumer(
  ctx: MultipartParserContext,
  fieldname: string,
  fileStream: BusboyFileStream,
  filename: string,
): void {
  const unexpectedName = filename?.trim() || "upload";
  if (fieldname && !ctx.fileFieldNames.has(fieldname)) {
    ctx.fileFieldNames.set(fieldname, unexpectedName);
  }
  const headerBytes =
    Buffer.byteLength(fieldname, "utf8") + Buffer.byteLength(filename ?? "", "utf8");
  if (!chargeMultipartOverhead(ctx, headerBytes)) {
    fileStream.resume();
    return;
  }
  fileStream.once("limit", () => {
    failMultipart(
      ctx,
      new InkadeError(
        "VALIDATION_ERROR",
        `Multipart non-file fields exceed max overhead of ${ctx.maxFieldsOverheadBytes} bytes`,
      ),
      true,
    );
  });
  fileStream.once("error", () => {
    failMultipart(ctx, malformedMultipartError(), true);
  });
  fileStream.on("data", (rawChunk: Buffer | Uint8Array) => {
    if (ctx.firstFailure !== null) return;
    chargeMultipartOverhead(ctx, rawChunk.byteLength);
  });
  fileStream.resume();
}

function bindBusboyEvents(
  ctx: MultipartParserContext,
  fileFieldName: string,
  maxTextFieldBytes: number,
  maxParts: number,
): void {
  const { busboy } = ctx;
  busboy.on("error", (err) => {
    failMultipart(ctx, err, true);
  });
  const onPartLimit = (): void => {
    failMultipart(
      ctx,
      new InkadeError("VALIDATION_ERROR", `Multipart request exceeds ${maxParts} parts`),
      true,
    );
  };
  busboy.once("partsLimit", onPartLimit);
  busboy.once("fieldsLimit", onPartLimit);
  busboy.once("filesLimit", onPartLimit);
  busboy.on("field", (fieldname, value, fieldnameTruncated, valueTruncated) => {
    if (ctx.firstFailure !== null) return;
    if (fieldnameTruncated || valueTruncated) {
      failMultipart(
        ctx,
        new InkadeError(
          "VALIDATION_ERROR",
          `Multipart field exceeds max length of ${maxTextFieldBytes} bytes`,
        ),
        true,
      );
      return;
    }
    const bytes = Buffer.byteLength(fieldname, "utf8") + Buffer.byteLength(value, "utf8");
    if (!chargeMultipartOverhead(ctx, bytes)) return;
    if (fieldname && !ctx.fields.has(fieldname)) {
      ctx.fields.set(fieldname, value);
    }
  });
  busboy.on("file", (fieldname, fileStream, filename, _encoding, mimeType) => {
    if (ctx.firstFailure !== null) {
      fileStream.resume();
      return;
    }
    if (fieldname === fileFieldName) {
      if (ctx.fileSeen) {
        fileStream.resume();
        failMultipart(
          ctx,
          new InkadeError("VALIDATION_ERROR", `Duplicate multipart file field "${fileFieldName}"`),
          true,
        );
        return;
      }
      ctx.fileSeen = true;
      attachTargetFileConsumer(ctx, fileStream, filename, mimeType);
      return;
    }
    attachUnexpectedFileConsumer(ctx, fieldname, fileStream, filename);
  });
}

/**
 * Truly streams `multipart/form-data` via zero-dep MIT `@fastify/busboy`: writes each incoming
 * target file chunk straight to a `0600` temp file with pause/resume backpressure and incremental
 * SHA-256, independently caps non-file field + unexpected-file overhead, and cleans up fd/temp on
 * abort, limit violation, or malformed input.
 */
export async function streamMultipartToTempFile(
  req: Request,
  options: StreamMultipartOptions,
): Promise<StreamMultipartResult> {
  const contentType = req.headers.get("content-type") ?? "";
  if (!hasValidMultipartBoundary(contentType) || !req.body) {
    throw malformedMultipartError();
  }

  const fileFieldName = options.fileFieldName ?? "file";
  const maxFieldsOverheadBytes =
    options.maxFieldsOverheadBytes ?? DEFAULT_MAX_FIELDS_OVERHEAD_BYTES;
  const maxTextFieldBytes = Math.min(
    options.maxTextFieldBytes ?? DEFAULT_MAX_TEXT_FIELD_BYTES,
    maxFieldsOverheadBytes,
  );
  const maxHeaderSize = options.maxHeaderSizeBytes ?? DEFAULT_MAX_HEADER_SIZE_BYTES;
  const maxParts = options.maxParts ?? DEFAULT_MAX_MULTIPART_PARTS;
  const maxTotalBytes = options.maxBytes + maxFieldsOverheadBytes;

  const declaredLength = readDeclaredContentLength(req.headers);
  if (declaredLength !== null && declaredLength > maxTotalBytes) {
    await req.body.cancel().then(undefined, () => undefined);
    throw buildExceedError(options, declaredLength);
  }

  const { signal, dispose } = combineAbortSignals(options.signal, req.signal);
  const busboy = createBusboyParser(contentType, {
    fileSize: options.maxBytes,
    fieldSize: maxTextFieldBytes,
    fields: maxParts,
    files: maxParts,
    parts: maxParts,
    headerSize: maxHeaderSize,
  });
  const ctx: MultipartParserContext = {
    options,
    busboy,
    maxFieldsOverheadBytes,
    fields: new Map<string, string>(),
    fileFieldNames: new Map<string, string>(),
    file: null,
    fileSeen: false,
    tempPath: null,
    handle: null,
    openTempPromise: null,
    activeFileStream: null,
    inFlightWrite: null,
    fileWriteDone: null,
    firstFailure: null,
    fieldsOverheadBytes: 0,
    rejectFailure: null,
  };
  const failurePromise = new Promise<never>((_resolve, reject) => {
    ctx.rejectFailure = reject;
  });
  void failurePromise.then(undefined, () => undefined);
  bindBusboyEvents(ctx, fileFieldName, maxTextFieldBytes, maxParts);

  const finishPromise = new Promise<void>((resolve, reject) => {
    busboy.once("finish", () => resolve());
    busboy.once("error", (err) => reject(normalizeMultipartError(err)));
  });
  void finishPromise.then(undefined, () => undefined);

  const reader = req.body.getReader();
  let totalRead = 0;
  let reachedEof = false;

  try {
    if (signal?.aborted) throw buildAbortError(signal);
    for (;;) {
      assertNoMultipartFailure(ctx);
      const { done, value } = await readChunkWithAbort(reader, signal);
      if (done) {
        reachedEof = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      totalRead += value.byteLength;
      if (totalRead > maxTotalBytes) {
        throw failMultipart(ctx, buildExceedError(options, totalRead), true);
      }
      await writeChunkToBusboy(busboy, value, failurePromise);
    }
    assertNoMultipartFailure(ctx);
    busboy.end();
    await Promise.race([finishPromise, failurePromise]);
    if (ctx.fileWriteDone !== null) {
      await Promise.race([ctx.fileWriteDone, failurePromise]);
    }
    assertNoMultipartFailure(ctx);
    return {
      file: ctx.file,
      fields: ctx.fields,
      fileFieldNames: ctx.fileFieldNames,
      cleanup: makeTempFileCleanup(ctx.file?.filePath ?? ctx.tempPath),
    };
  } catch (err) {
    const finalErr = failMultipart(ctx, err, false);
    if (!reachedEof) {
      await cancelReaderSafely(reader, finalErr);
    }
    if (ctx.openTempPromise !== null) {
      await ctx.openTempPromise.then(undefined, () => undefined);
    }
    if (ctx.inFlightWrite !== null) {
      await ctx.inFlightWrite.then(undefined, () => undefined);
    }
    await ctx.handle?.close().then(undefined, () => undefined);
    ctx.handle = null;
    await makeTempFileCleanup(ctx.file?.filePath ?? ctx.tempPath)();
    throw finalErr;
  } finally {
    if (reachedEof) {
      reader.releaseLock();
    }
    dispose();
  }
}
