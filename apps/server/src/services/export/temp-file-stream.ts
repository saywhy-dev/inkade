import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { open, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

type SafeReadOutcome =
  | { readonly ok: true; readonly bytesRead: number }
  | { readonly ok: false; readonly err: unknown };

/**
 * Creates a cancellable `ReadableStream<Uint8Array>` over `filePath` that reads 64 KiB chunks via
 * `FileHandle.read` and deterministically closes the descriptor and unlinks `filePath` on EOF,
 * downstream `cancel()`, or read errors.
 */
export function createTempFileReadableStream(
  filePath: string,
  options?: {
    readonly chunkSize?: number | undefined;
    readonly onCleanup?: (() => Promise<void> | void) | undefined;
  },
): ReadableStream<Uint8Array> {
  const chunkSize = Math.max(1024, options?.chunkSize ?? DEFAULT_STREAM_CHUNK_BYTES);
  let handle: FileHandle | null = null;
  let position = 0;
  let closed = false;
  let inFlightRead: Promise<SafeReadOutcome> | null = null;
  let cleanupPromise: Promise<void> | null = null;

  const cleanup = (): Promise<void> => {
    if (cleanupPromise !== null) return cleanupPromise;
    closed = true;
    cleanupPromise = (async () => {
      try {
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
    async pull(controller) {
      if (closed) {
        controller.close();
        return;
      }
      if (handle === null) {
        const opened = await open(filePath, "r").then(
          (fh) => ({ ok: true as const, fh }),
          (err: unknown) => ({ ok: false as const, err }),
        );
        if (!opened.ok) {
          await cleanup();
          controller.error(opened.err);
          return;
        }
        if (closed) {
          await opened.fh.close();
          await cleanup();
          return;
        }
        handle = opened.fh;
      }

      const active = handle;
      if (active === null || closed) {
        await cleanup();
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
      if (closed) {
        return;
      }
      if (!outcome.ok) {
        await cleanup();
        controller.error(outcome.err);
        return;
      }
      if (outcome.bytesRead <= 0) {
        await cleanup();
        controller.close();
        return;
      }
      position += outcome.bytesRead;
      const chunk =
        outcome.bytesRead === buffer.byteLength
          ? buffer
          : new Uint8Array(buffer.buffer, buffer.byteOffset, outcome.bytesRead);
      controller.enqueue(chunk);
    },
    async cancel() {
      await cleanup();
    },
  });
}
