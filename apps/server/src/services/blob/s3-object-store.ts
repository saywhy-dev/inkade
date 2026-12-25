import { lstat, open, type FileHandle } from "node:fs/promises";
import { AwsClient } from "aws4fetch";
import { ignoreExpectedError, InkadeError, isInkadeError } from "@inkade/core";
import { redactSensitiveSecrets } from "../../lib/redact-secrets.ts";
import {
  assertValidByteLimit,
  BlobRangeError,
  normalizeAndValidateStorageKey,
  type BlobByteRange,
  type BlobObjectHead,
  type BlobObjectStore,
  type BlobReadStreamResult,
} from "./object-store.ts";

export type S3ConditionalPutMode = "if-none-match" | "head-fallback";

export interface S3ObjectStoreOptions {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly prefix: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
  readonly conditionalPut: S3ConditionalPutMode;
  readonly timeoutMs: number;
}

export type S3FetchFn = (input: Request) => Promise<Response>;

interface S3ObjectStoreDeps {
  readonly fetchFn?: S3FetchFn | undefined;
}

interface S3StreamingBodyFactory {
  readonly create: (onProgress: () => void, signal: AbortSignal) => ReadableStream<Uint8Array>;
}

interface S3RequestSpec {
  readonly method: "GET" | "HEAD" | "PUT" | "DELETE";
  readonly key: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: Uint8Array | Blob | undefined;
  readonly bodyFactory?: S3StreamingBodyFactory | undefined;
  readonly timeoutMs?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly maxTotalTimeoutMs?: number | undefined;
}

const S3_UPLOAD_TIMEOUT_BYTES_PER_SECOND = 256 * 1024;
const MAX_S3_UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const S3_UPLOAD_STREAM_CHUNK_BYTES = 64 * 1024;

function createProgressFileStream(
  filePath: string,
  byteSize: number,
  onProgress: () => void,
  signal: AbortSignal,
): ReadableStream<Uint8Array> {
  if (byteSize === 0) return createEmptyStream();
  let handle: FileHandle | null = null;
  let offset = 0;
  let closed = false;
  let inFlight: Promise<void> | null = null;
  let closePromise: Promise<void> | null = null;

  const closeActiveHandle = async (): Promise<void> => {
    const active = handle;
    handle = null;
    signal.removeEventListener("abort", onAbort);
    await active?.close().then(undefined, () => undefined);
  };
  const closeHandle = (): Promise<void> => {
    closed = true;
    signal.removeEventListener("abort", onAbort);
    if (closePromise === null) {
      closePromise = (inFlight ?? Promise.resolve()).then(
        () => closeActiveHandle(),
        () => closeActiveHandle(),
      );
    }
    return closePromise;
  };
  const onAbort = (): void => {
    void closeHandle();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (closed || signal.aborted) {
        await closeHandle();
        return;
      }
      const op = (async () => {
        if (handle === null) handle = await open(filePath, "r");
        if (closed || signal.aborted) return;
        const remaining = byteSize - offset;
        if (remaining <= 0) {
          closed = true;
          await closeActiveHandle();
          controller.close();
          return;
        }
        const buf = new Uint8Array(Math.min(S3_UPLOAD_STREAM_CHUNK_BYTES, remaining));
        const { bytesRead } = await handle.read(buf, 0, buf.byteLength, offset);
        if (closed || signal.aborted) return;
        if (bytesRead === 0) {
          closed = true;
          await closeActiveHandle();
          controller.error(new InkadeError("VALIDATION_ERROR", "Upload source byte size mismatch"));
          return;
        }
        offset += bytesRead;
        onProgress();
        controller.enqueue(bytesRead === buf.byteLength ? buf : buf.subarray(0, bytesRead));
        if (offset >= byteSize) {
          closed = true;
          await closeActiveHandle();
          controller.close();
        }
      })();
      inFlight = op;
      await op.then(
        () => undefined,
        async (err: unknown) => {
          closed = true;
          await closeActiveHandle();
          controller.error(err);
        },
      );
      if (inFlight === op) inFlight = null;
    },
    cancel: () => closeHandle(),
  });
}

/**
 * Scales upload timeouts with payload size (assuming a conservative 256 KiB/s floor) while
 * capping derived timeouts at 10 minutes without shrinking an explicit larger `baseTimeoutMs`.
 */
export function computeS3UploadTimeoutMs(baseTimeoutMs: number, byteSize: number): number {
  if (!Number.isFinite(baseTimeoutMs) || baseTimeoutMs <= 0) return 0;
  const safeBytes = Number.isFinite(byteSize) && byteSize > 0 ? byteSize : 0;
  const scaled = baseTimeoutMs + Math.ceil(safeBytes / S3_UPLOAD_TIMEOUT_BYTES_PER_SECOND) * 1000;
  return Math.max(baseTimeoutMs, Math.min(MAX_S3_UPLOAD_TIMEOUT_MS, scaled));
}

interface ParsedContentRange {
  readonly start: number;
  readonly end: number;
  readonly total: number;
}

const responseAbortControllers = new WeakMap<Response, AbortController>();

function createTimeoutError(timeoutMs: number): Error {
  const err = new Error(`S3 request timed out after ${timeoutMs}ms`);
  err.name = "TimeoutError";
  return err;
}

function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

async function cancelResponseBody(response: Response): Promise<void> {
  if (response.body === null) return;
  await response.body.cancel().then(undefined, () => undefined);
}

function createEmptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
}

function toSafeS3Error(err: unknown, secrets: readonly string[]): Error {
  if (err instanceof BlobRangeError) return err;
  if (isInkadeError(err)) {
    const redacted = redactSensitiveSecrets(err.message, secrets);
    if (redacted === err.message) return err;
    return new InkadeError(err.code, redacted, err.details);
  }
  const message = err instanceof Error ? err.message : String(err);
  return new InkadeError("INTERNAL_ERROR", redactSensitiveSecrets(message, secrets));
}

function requireContentLength(headers: Headers, method: string): number {
  const raw = headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw.trim())) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      `S3 ${method} response is missing a valid Content-Length header`,
    );
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      `S3 ${method} response has an invalid Content-Length header`,
    );
  }
  return parsed;
}

async function requireContentLengthOrCancel(
  response: Response,
  method: string,
): Promise<number> {
  try {
    return requireContentLength(response.headers, method);
  } catch (err) {
    await cancelResponseBody(response);
    throw err;
  }
}

function parseContentRange(raw: string | null): ParsedContentRange | null {
  if (raw === null) return null;
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(raw.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= end
  ) {
    return null;
  }
  return { start, end, total };
}

function parseUnsatisfiedRangeTotal(headers: Headers): number {
  const raw = headers.get("content-range");
  if (raw === null) return 0;
  const match = /^bytes \*\/(\d+)$/.exec(raw.trim());
  if (!match) return 0;
  const total = Number(match[1]);
  return Number.isSafeInteger(total) && total >= 0 ? total : 0;
}

function assertRequestedRange(range: BlobByteRange): void {
  if (
    !Number.isInteger(range.start) ||
    !Number.isInteger(range.end) ||
    range.start < 0 ||
    range.end < range.start
  ) {
    throw new BlobRangeError(0);
  }
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
  abortUpstream?: (reason?: unknown) => void,
): Promise<StreamReadResult> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return await reader.read();
  return await new Promise<StreamReadResult>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const timeoutError = createTimeoutError(timeoutMs);
      abortUpstream?.(timeoutError);
      void reader.cancel(timeoutError).catch((err: unknown) => {
        ignoreExpectedError(err, "stream_closed");
      });
      reject(timeoutError);
    }, timeoutMs);
    timer.unref?.();
    reader.read().then(
      (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

function abortResponseUpstream(response: Response, reason?: unknown): void {
  const controller = responseAbortControllers.get(response);
  if (controller !== undefined && !controller.signal.aborted) {
    controller.abort(reason);
  }
}

async function readBoundedBody(
  response: Response,
  maxBytes: number,
  timeoutMs: number,
): Promise<Uint8Array> {
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await readChunkWithIdleTimeout(reader, timeoutMs, (reason) =>
        abortResponseUpstream(response, reason),
      );
      if (done) break;
      if (value === undefined || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        abortResponseUpstream(response, new Error(`Blob size exceeds max limit of ${maxBytes} bytes`));
        try {
          await reader.cancel();
        } catch (err) {
          ignoreExpectedError(err, "stream_closed");
        }
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Blob size exceeds max limit of ${maxBytes} bytes`,
        );
      }
      chunks.push(value);
    }
  } catch (err) {
    try {
      reader.releaseLock();
    } catch (releaseErr) {
      ignoreExpectedError(releaseErr, "stream_closed");
    }
    throw err;
  }
  reader.releaseLock();
  return concatChunks(chunks, total);
}

type StreamReadResult = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;

interface ExactLengthStreamOptions {
  readonly expectedBytes: number;
  readonly timeoutMs: number;
  readonly abortUpstream?: ((reason?: unknown) => void) | undefined;
  readonly sanitizeError: (err: unknown) => Error;
}

/**
 * Pass-through stream that enforces an exact byte count, applies a per-chunk idle timeout
 * (continuous data never times out on total duration), and sanitizes every stream error.
 */
function createExactLengthStream(
  source: ReadableStream<Uint8Array>,
  options: ExactLengthStreamOptions,
): ReadableStream<Uint8Array> {
  const { expectedBytes, timeoutMs, abortUpstream, sanitizeError } = options;
  const reader = source.getReader();
  let received = 0;
  let finished = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
  const cancelReader = async (reason?: unknown): Promise<void> => {
    try {
      await reader.cancel(reason);
    } catch (err) {
      ignoreExpectedError(err, "stream_closed");
    }
  };
  const readWithIdleTimeout = async (): Promise<StreamReadResult> => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return await reader.read();
    return await new Promise<StreamReadResult>((resolve, reject) => {
      let settled = false;
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (settled) return;
        settled = true;
        const timeoutError = createTimeoutError(timeoutMs);
        abortUpstream?.(timeoutError);
        void reader.cancel(timeoutError).catch((err: unknown) => {
          ignoreExpectedError(err, "stream_closed");
        });
        reject(timeoutError);
      }, timeoutMs);
      idleTimer.unref?.();
      reader.read().then(
        (result) => {
          if (settled) return;
          settled = true;
          clearIdleTimer();
          resolve(result);
        },
        (err: unknown) => {
          if (settled) return;
          settled = true;
          clearIdleTimer();
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) return;
      try {
        for (;;) {
          const { done, value } = await readWithIdleTimeout();
          if (done) {
            finished = true;
            clearIdleTimer();
            if (received !== expectedBytes) {
              controller.error(
                sanitizeError(
                  new InkadeError(
                    "INTERNAL_ERROR",
                    `S3 response stream ended after ${received} of ${expectedBytes} bytes`,
                  ),
                ),
              );
            } else {
              controller.close();
            }
            return;
          }
          if (value === undefined || value.byteLength === 0) continue;
          const remaining = expectedBytes - received;
          if (value.byteLength > remaining) {
            finished = true;
            clearIdleTimer();
            const overflow = sanitizeError(
              new InkadeError(
                "INTERNAL_ERROR",
                `S3 response stream exceeded expected length of ${expectedBytes} bytes`,
              ),
            );
            await cancelReader(overflow);
            controller.error(overflow);
            return;
          }
          received += value.byteLength;
          controller.enqueue(value);
          return;
        }
      } catch (err) {
        finished = true;
        clearIdleTimer();
        await cancelReader(err);
        try {
          controller.error(sanitizeError(err));
        } catch (controllerErr) {
          ignoreExpectedError(controllerErr, "stream_closed");
        }
      }
    },
    async cancel(reason) {
      finished = true;
      clearIdleTimer();
      abortUpstream?.(reason ?? new Error("S3 response stream cancelled"));
      await cancelReader(reason);
    },
  });
}

function sliceReadableStream(
  source: ReadableStream<Uint8Array>,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  const endExclusive = end + 1;
  let offset = 0;
  let remaining = endExclusive - start;
  let finished = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) return;
      try {
        while (remaining > 0) {
          const { done, value } = await reader.read();
          if (done) {
            finished = true;
            if (remaining > 0) {
              controller.error(
                new InkadeError(
                  "INTERNAL_ERROR",
                  "S3 response stream ended before requested range completed",
                ),
              );
            } else {
              controller.close();
            }
            return;
          }
          if (value === undefined || value.byteLength === 0) continue;
          const chunkStart = offset;
          offset += value.byteLength;
          if (offset <= start) continue;
          const from = Math.max(start, chunkStart) - chunkStart;
          const to = Math.min(endExclusive, offset) - chunkStart;
          if (to > from) {
            const slice = value.subarray(from, to);
            remaining -= slice.byteLength;
            controller.enqueue(slice);
            if (remaining === 0) {
              finished = true;
              try {
                await reader.cancel();
              } catch (err) {
                ignoreExpectedError(err, "stream_closed");
              }
              controller.close();
            }
            return;
          }
        }
        if (!finished) {
          finished = true;
          controller.close();
        }
      } catch (err) {
        finished = true;
        controller.error(err);
      }
    },
    async cancel(reason) {
      finished = true;
      try {
        await reader.cancel(reason);
      } catch (err) {
        ignoreExpectedError(err, "stream_closed");
      }
    },
  });
}

function encodeObjectKey(prefix: string, storageKey: string): string {
  const merged = prefix.length > 0 ? `${prefix}/${storageKey}` : storageKey;
  return merged
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * S3-compatible `BlobObjectStore` backed by `aws4fetch` signing and an injectable fetch transport.
 * Requests never follow redirects, header waits are bounded by `timeoutMs`, streaming bodies use a
 * per-chunk idle timeout, and every thrown error is redacted against the configured credentials.
 */
export function createS3BlobObjectStore(
  options: S3ObjectStoreOptions,
  deps: S3ObjectStoreDeps = {},
): BlobObjectStore {
  const fetchFn: S3FetchFn = deps.fetchFn ?? ((request) => globalThis.fetch(request));
  const client = new AwsClient({
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    service: "s3",
    region: options.region,
    retries: 0,
  });
  const secrets = [
    options.accessKeyId,
    options.secretAccessKey,
    encodeURIComponent(options.accessKeyId),
    encodeURIComponent(options.secretAccessKey),
  ];
  const prefix = options.prefix.replace(/^\/+|\/+$/g, "");
  const endpointUrl = new URL(options.endpoint);

  const buildObjectUrl = (normalizedKey: string): string => {
    const encodedKey = encodeObjectKey(prefix, normalizedKey);
    const basePath = endpointUrl.pathname.replace(/\/+$/, "");
    if (options.forcePathStyle) {
      return `${endpointUrl.origin}${basePath}/${options.bucket}/${encodedKey}`;
    }
    return `${endpointUrl.protocol}//${options.bucket}.${endpointUrl.host}${basePath}/${encodedKey}`;
  };

  const send = async (spec: S3RequestSpec): Promise<Response> => {
    const url = buildObjectUrl(spec.key);
    const headers = new Headers();
    if (spec.headers !== undefined) {
      for (const [name, value] of Object.entries(spec.headers)) {
        headers.set(name, value);
      }
    }
    const controller = new AbortController();
    const idleTimeoutMs = spec.idleTimeoutMs ?? spec.timeoutMs ?? options.timeoutMs;
    const totalTimeoutMs = spec.maxTotalTimeoutMs;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const armIdleTimer = (): void => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) {
        idleTimer = null;
        return;
      }
      idleTimer = setTimeout(() => {
        if (!controller.signal.aborted) {
          controller.abort(createTimeoutError(idleTimeoutMs));
        }
      }, idleTimeoutMs);
      idleTimer.unref?.();
    };
    const totalTimer =
      totalTimeoutMs !== undefined && Number.isFinite(totalTimeoutMs) && totalTimeoutMs > 0
        ? setTimeout(() => {
            if (!controller.signal.aborted) {
              controller.abort(createTimeoutError(totalTimeoutMs));
            }
          }, totalTimeoutMs)
        : null;
    totalTimer?.unref?.();
    armIdleTimer();
    const init: RequestInit & { duplex?: "half" } = {
      method: spec.method,
      headers,
      redirect: "manual",
      signal: controller.signal,
    };
    if (spec.bodyFactory !== undefined) {
      init.body = spec.bodyFactory.create(armIdleTimer, controller.signal);
      init.duplex = "half";
    } else if (spec.body !== undefined) {
      if (spec.body instanceof Uint8Array) {
        const rawBuffer = spec.body.buffer;
        init.body =
          rawBuffer instanceof ArrayBuffer
            ? new Uint8Array(rawBuffer, spec.body.byteOffset, spec.body.byteLength)
            : new Uint8Array(spec.body);
      } else {
        init.body = spec.body;
      }
    }
    try {
      let signed: Request;
      try {
        signed = await client.sign(url, init);
      } catch (err) {
        throw toSafeS3Error(err, secrets);
      }
      let response: Response;
      try {
        response = await fetchFn(signed);
      } catch (err) {
        throw toSafeS3Error(err, secrets);
      }
      responseAbortControllers.set(response, controller);
      if (isRedirectStatus(response.status)) {
        const status = response.status;
        await cancelResponseBody(response);
        throw new InkadeError("FORBIDDEN", `S3 redirect (${status}) refused`);
      }
      return response;
    } finally {
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (totalTimer !== null) clearTimeout(totalTimer);
    }
  };

  const exactLengthStream = (
    response: Response,
    body: ReadableStream<Uint8Array>,
    expectedBytes: number,
  ): ReadableStream<Uint8Array> =>
    createExactLengthStream(body, {
      expectedBytes,
      timeoutMs: options.timeoutMs,
      abortUpstream: (reason) =>
        abortResponseUpstream(response, reason ?? createTimeoutError(options.timeoutMs)),
      sanitizeError: (err) => toSafeS3Error(err, secrets),
    });

  const run = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (err) {
      throw toSafeS3Error(err, secrets);
    }
  };

  const sendPut = async (
    key: string,
    body: Uint8Array | Blob | undefined,
    contentType: string | undefined,
    extraHeaders?: Readonly<Record<string, string>>,
    streaming?: {
      readonly bodyFactory: S3StreamingBodyFactory;
      readonly idleTimeoutMs: number;
      readonly maxTotalTimeoutMs: number;
    },
  ): Promise<boolean> => {
    if (options.conditionalPut === "head-fallback") {
      const headResponse = await send({ method: "HEAD", key });
      const headStatus = headResponse.status;
      await cancelResponseBody(headResponse);
      if (isSuccessStatus(headStatus)) return false;
      if (headStatus !== 404) {
        throw new InkadeError("INTERNAL_ERROR", `S3 HEAD failed with status ${headStatus}`);
      }
    }
    const headers: Record<string, string> = {
      ...(extraHeaders ?? {}),
      ...(options.conditionalPut === "if-none-match" ? { "If-None-Match": "*" } : {}),
      ...(contentType !== undefined && contentType.length > 0 ? { "Content-Type": contentType } : {}),
    };
    const response = await send({
      method: "PUT",
      key,
      headers,
      ...(streaming !== undefined ? streaming : { body }),
    });
    const status = response.status;
    await cancelResponseBody(response);
    if (status === 412 || status === 409) return false;
    if (isSuccessStatus(status)) return true;
    throw new InkadeError("INTERNAL_ERROR", `S3 PUT failed with status ${status}`);
  };

  const openFullStream = async (key: string): Promise<BlobReadStreamResult | null> => {
    const response = await send({ method: "GET", key });
    if (response.status === 404) {
      await cancelResponseBody(response);
      return null;
    }
    if (!isSuccessStatus(response.status)) {
      const status = response.status;
      await cancelResponseBody(response);
      throw new InkadeError("INTERNAL_ERROR", `S3 GET failed with status ${status}`);
    }
    const totalBytes = await requireContentLengthOrCancel(response, "GET");
    const contentType = response.headers.get("content-type") ?? undefined;
    if (totalBytes === 0) {
      await cancelResponseBody(response);
      return {
        stream: createEmptyStream(),
        totalBytes: 0,
        start: 0,
        end: -1,
        contentType,
      };
    }
    if (response.body === null) {
      throw new InkadeError("INTERNAL_ERROR", "S3 GET response is missing a body");
    }
    return {
      stream: exactLengthStream(response, response.body, totalBytes),
      totalBytes,
      start: 0,
      end: totalBytes - 1,
      contentType,
    };
  };

  const openRangedStream = async (
    key: string,
    range: BlobByteRange,
  ): Promise<BlobReadStreamResult | null> => {
    const response = await send({
      method: "GET",
      key,
      headers: { Range: `bytes=${range.start}-${range.end}` },
    });
    if (response.status === 404) {
      await cancelResponseBody(response);
      return null;
    }
    if (response.status === 416) {
      const totalBytes = parseUnsatisfiedRangeTotal(response.headers);
      await cancelResponseBody(response);
      throw new BlobRangeError(totalBytes);
    }
    const contentType = response.headers.get("content-type") ?? undefined;
    if (response.status === 206) {
      const parsed = parseContentRange(response.headers.get("content-range"));
      if (
        parsed === null ||
        parsed.start !== range.start ||
        parsed.end !== range.end ||
        parsed.total <= parsed.end
      ) {
        await cancelResponseBody(response);
        throw new InkadeError("INTERNAL_ERROR", "S3 returned an inconsistent Content-Range");
      }
      const expectedBytes = parsed.end - parsed.start + 1;
      const contentLength = await requireContentLengthOrCancel(response, "GET");
      if (contentLength !== expectedBytes) {
        await cancelResponseBody(response);
        throw new InkadeError(
          "INTERNAL_ERROR",
          `S3 206 Content-Length ${contentLength} does not match requested range length ${expectedBytes}`,
        );
      }
      if (response.body === null) {
        throw new InkadeError("INTERNAL_ERROR", "S3 GET response is missing a body");
      }
      return {
        stream: exactLengthStream(response, response.body, expectedBytes),
        totalBytes: parsed.total,
        start: range.start,
        end: range.end,
        contentType,
      };
    }
    if (response.status === 200) {
      const totalBytes = await requireContentLengthOrCancel(response, "GET");
      if (range.start >= totalBytes || range.end >= totalBytes) {
        await cancelResponseBody(response);
        throw new BlobRangeError(totalBytes);
      }
      if (response.body === null) {
        throw new InkadeError("INTERNAL_ERROR", "S3 GET response is missing a body");
      }
      return {
        stream: sliceReadableStream(
          exactLengthStream(response, response.body, totalBytes),
          range.start,
          range.end,
        ),
        totalBytes,
        start: range.start,
        end: range.end,
        contentType,
      };
    }
    const status = response.status;
    await cancelResponseBody(response);
    throw new InkadeError("INTERNAL_ERROR", `S3 GET failed with status ${status}`);
  };

  return {
    driver: "s3",

    putIfAbsent(storageKey, bytes, contentType) {
      return run(async () => {
        const key = normalizeAndValidateStorageKey(storageKey);
        return await sendPut(key, bytes, contentType);
      });
    },

    putFileIfAbsent(storageKey, filePath, byteSize, contentType) {
      return run(async () => {
        const key = normalizeAndValidateStorageKey(storageKey);
        assertValidByteLimit(byteSize);
        const fileStat = await lstat(filePath);
        if (!fileStat.isFile()) {
          throw new InkadeError("VALIDATION_ERROR", "Upload source path is not a regular file");
        }
        if (fileStat.size !== byteSize) {
          throw new InkadeError("VALIDATION_ERROR", "Upload source byte size mismatch");
        }
        const streaming = {
          bodyFactory: {
            create: (onProgress: () => void, signal: AbortSignal) =>
              createProgressFileStream(filePath, byteSize, onProgress, signal),
          },
          idleTimeoutMs: options.timeoutMs,
          maxTotalTimeoutMs: Math.max(options.timeoutMs, MAX_S3_UPLOAD_TIMEOUT_MS),
        };
        const streamHeaders = {
          "Content-Length": String(byteSize),
          "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
        };
        return await sendPut(key, undefined, contentType, streamHeaders, streaming);
      });
    },

    getBytes(storageKey, maxBytes) {
      return run(async () => {
        const key = normalizeAndValidateStorageKey(storageKey);
        assertValidByteLimit(maxBytes);
        const response = await send({ method: "GET", key });
        if (response.status === 404) {
          await cancelResponseBody(response);
          return null;
        }
        if (!isSuccessStatus(response.status)) {
          const status = response.status;
          await cancelResponseBody(response);
          throw new InkadeError("INTERNAL_ERROR", `S3 GET failed with status ${status}`);
        }
        const declaredLength = await requireContentLengthOrCancel(response, "GET");
        if (response.body === null && declaredLength > 0) {
          throw new InkadeError("INTERNAL_ERROR", "S3 GET response is missing a body");
        }
        if (declaredLength > maxBytes) {
          await cancelResponseBody(response);
          throw new InkadeError(
            "VALIDATION_ERROR",
            `Blob size ${declaredLength} exceeds max limit of ${maxBytes} bytes`,
          );
        }
        const bytes = await readBoundedBody(response, maxBytes, options.timeoutMs);
        if (bytes.byteLength !== declaredLength) {
          throw new InkadeError(
            "INTERNAL_ERROR",
            `S3 GET response ended after ${bytes.byteLength} of ${declaredLength} declared bytes`,
          );
        }
        return bytes;
      });
    },

    openReadStream(storageKey, range) {
      return run(async () => {
        const key = normalizeAndValidateStorageKey(storageKey);
        if (range === undefined) return await openFullStream(key);
        assertRequestedRange(range);
        return await openRangedStream(key, range);
      });
    },

    head(storageKey) {
      return run(async () => {
        const key = normalizeAndValidateStorageKey(storageKey);
        const response = await send({ method: "HEAD", key });
        const status = response.status;
        await cancelResponseBody(response);
        if (status === 404) return null;
        if (!isSuccessStatus(status)) {
          throw new InkadeError("INTERNAL_ERROR", `S3 HEAD failed with status ${status}`);
        }
        const size = requireContentLength(response.headers, "HEAD");
        const contentType = response.headers.get("content-type") ?? undefined;
        const etag = response.headers.get("etag") ?? undefined;
        const result: BlobObjectHead = {
          size,
          ...(contentType !== undefined ? { contentType } : {}),
          ...(etag !== undefined ? { etag } : {}),
        };
        return result;
      });
    },

    deleteObject(storageKey) {
      return run(async () => {
        const key = normalizeAndValidateStorageKey(storageKey);
        const response = await send({ method: "DELETE", key });
        const status = response.status;
        await cancelResponseBody(response);
        if (status === 404 || isSuccessStatus(status)) return;
        throw new InkadeError("INTERNAL_ERROR", `S3 DELETE failed with status ${status}`);
      });
    },
  };
}
