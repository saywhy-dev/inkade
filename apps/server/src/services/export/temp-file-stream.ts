import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { open, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ignoreExpectedError } from "@inkade/core";

const DEFAULT_STREAM_CHUNK_BYTES = 64 * 1024;

/**
 * Ensures and returns a private directory (`0700`) used for temporary export ZIP and staging
 * files. Uses `<dataDir>/tmp` when configured so large exports stay off small `/tmp` tmpfs, or
 * a dedicated `mkdtempSync` directory when `dataDir` is omitted (avoiding shared predictable paths).
 */
export function resolveExportTempDir(dataDir?: string): string {
  if (dataDir && dataDir.trim().length > 0) {
    const dir = join(dataDir, "tmp");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }
  return mkdtempSync(join(tmpdir(), "inkade-export-"));
}

/** Creates a unique path inside `tempDir` for a private `0600` export artifact. */
export function createPrivateExportTempPath(
  tempDir: string,
  prefix: string,
  extension: string,
): string {
  return join(tempDir, `${prefix}-${randomUUID()}${extension}`);
}

/**
 * Returns a zero-copy `BodyInit` view over `bytes` when backed by a standard `ArrayBuffer`,
 * copying only if backed by a `SharedArrayBuffer`.
 */
export function toZeroCopyResponseBody(bytes: Uint8Array): BodyInit {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return new Uint8Array(bytes);
}

type SafeOpenOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly err: unknown };

type SafeReadOutcome =
  | { readonly ok: true; readonly bytesRead: number }
  | { readonly ok: false; readonly err: unknown };

/**
 * Creates a cancellable `ReadableStream<Uint8Array>` over `filePath` that reads 64 KiB chunks via
 * `FileHandle.read` and deterministically closes the descriptor and unlinks `filePath` on EOF,
 * downstream `cancel()`, `AbortSignal` abort, or read errors.
 */
export function createTempFileReadableStream(
  filePath: string,
  options?: {
    readonly chunkSize?: number | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly onCleanup?: (() => Promise<void> | void) | undefined;
  },
): ReadableStream<Uint8Array> {
  const chunkSize = Math.max(1024, options?.chunkSize ?? DEFAULT_STREAM_CHUNK_BYTES);
  const signal = options?.signal;
  let handle: FileHandle | null = null;
  let position = 0;
  let closed = false;
  let inFlightOpen: Promise<SafeOpenOutcome> | null = null;
  let inFlightRead: Promise<SafeReadOutcome> | null = null;
  let cleanupPromise: Promise<void> | null = null;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let streamSettled = false;

  const invokeStreamController = (
    fn: (controller: ReadableStreamDefaultController<Uint8Array>) => void,
  ): boolean => {
    if (streamController === null) return false;
    try {
      fn(streamController);
      return true;
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
      return false;
    }
  };

  const closeStreamSafely = (): void => {
    if (streamSettled) return;
    streamSettled = true;
    invokeStreamController((controller) => controller.close());
  };

  const errorStreamSafely = (err: unknown): void => {
    if (streamSettled) return;
    streamSettled = true;
    invokeStreamController((controller) => controller.error(err));
  };

  const onAbort = (): void => {
    closed = true;
    void cleanup().then(closeStreamSafely, closeStreamSafely);
  };

  const cleanup = (): Promise<void> => {
    if (cleanupPromise !== null) return cleanupPromise;
    closed = true;
    signal?.removeEventListener("abort", onAbort);
    cleanupPromise = (async () => {
      try {
        if (inFlightOpen !== null) {
          await inFlightOpen;
        }
        if (inFlightRead !== null) {
          await inFlightRead;
        }
      } finally {
        try {
          if (handle !== null) {
            const active = handle;
            handle = null;
            await active.close();
          }
        } finally {
          try {
            await rm(filePath, { force: true });
          } finally {
            await options?.onCleanup?.();
          }
        }
      }
    })();
    return cleanupPromise;
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      if (signal?.aborted) {
        closed = true;
        void cleanup().then(closeStreamSafely, closeStreamSafely);
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
    },
    async pull(controller) {
      streamController = controller;
      if (closed || signal?.aborted) {
        await cleanup();
        closeStreamSafely();
        return;
      }
      if (handle === null) {
        const openOp = open(filePath, "r").then(
          (fh): SafeOpenOutcome => {
            handle = fh;
            return { ok: true };
          },
          (err: unknown): SafeOpenOutcome => ({ ok: false, err }),
        );
        inFlightOpen = openOp;
        const opened = await openOp;
        if (inFlightOpen === openOp) {
          inFlightOpen = null;
        }
        if (closed || signal?.aborted) {
          await cleanup();
          closeStreamSafely();
          return;
        }
        if (!opened.ok) {
          await cleanup();
          errorStreamSafely(opened.err);
          return;
        }
      }

      const active = handle;
      if (active === null || closed || signal?.aborted) {
        await cleanup();
        closeStreamSafely();
        return;
      }
      const buffer = new Uint8Array(chunkSize);
      const readOp = active.read(buffer, 0, chunkSize, position).then(
        (result): SafeReadOutcome => ({ ok: true, bytesRead: result.bytesRead }),
        (err: unknown): SafeReadOutcome => ({ ok: false, err }),
      );
      inFlightRead = readOp;
      const outcome = await readOp;
      if (inFlightRead === readOp) {
        inFlightRead = null;
      }
      if (closed || signal?.aborted) {
        await cleanup();
        closeStreamSafely();
        return;
      }
      if (!outcome.ok) {
        await cleanup();
        errorStreamSafely(outcome.err);
        return;
      }
      if (outcome.bytesRead <= 0) {
        await cleanup();
        closeStreamSafely();
        return;
      }
      position += outcome.bytesRead;
      const chunk =
        outcome.bytesRead === buffer.byteLength
          ? buffer
          : new Uint8Array(buffer.buffer, buffer.byteOffset, outcome.bytesRead);
      if (!invokeStreamController((ctrl) => ctrl.enqueue(chunk))) {
        await cleanup();
      }
    },
    async cancel() {
      streamSettled = true;
      await cleanup();
    },
  });
}
