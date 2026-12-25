import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { InkadeError, type AttachmentRecord } from "@inkade/core";
import { resolveBlobPath } from "../blob-workspace-lock.ts";

export interface BlobObjectHead {
  readonly size: number;
  readonly contentType?: string | undefined;
  readonly etag?: string | undefined;
}

/** Inclusive byte range: `[start, end]` (HTTP Range semantics). */
export interface BlobByteRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Lazy stream result. For a zero-byte object without a range, `start = 0`, `end = -1` and
 * `totalBytes = 0` so `end - start + 1` is zero (never a misleading single-byte range).
 */
export interface BlobReadStreamResult {
  readonly stream: ReadableStream<Uint8Array>;
  readonly totalBytes: number;
  readonly start: number;
  readonly end: number;
  readonly contentType?: string | undefined;
}

export interface BlobObjectStore {
  readonly driver: "local" | "s3";
  putIfAbsent(storageKey: string, bytes: Uint8Array, contentType?: string): Promise<boolean>;
  putFileIfAbsent?(
    storageKey: string,
    filePath: string,
    byteSize: number,
    contentType?: string,
  ): Promise<boolean>;
  getBytes(storageKey: string, maxBytes: number): Promise<Uint8Array | null>;
  openReadStream(
    storageKey: string,
    range?: BlobByteRange,
  ): Promise<BlobReadStreamResult | null>;
  head(storageKey: string): Promise<BlobObjectHead | null>;
  deleteObject(storageKey: string): Promise<void>;
}

/** Route-facing resolved blob handle: no filesystem path ever leaks out of the store. */
export interface ResolvedBlobHandle {
  readonly attachment: AttachmentRecord;
  readonly storageKey: string;
  readonly store: BlobObjectStore;
  readonly head: BlobObjectHead;
}

/** Raised by `openReadStream` for an invalid/out-of-bounds range (HTTP 416 upstream). */
export class BlobRangeError extends InkadeError {
  readonly totalBytes: number;

  constructor(totalBytes: number) {
    super("VALIDATION_ERROR", "Requested range is not satisfiable", {
      rangeNotSatisfiable: true,
      totalBytes,
    });
    this.name = "BlobRangeError";
    this.totalBytes = totalBytes;
  }
}

function invalidStorageKey(): InkadeError {
  return new InkadeError("VALIDATION_ERROR", "Invalid attachment storage key");
}

/**
 * Validates a content-addressed storage key before it reaches any storage driver.
 *
 * Rejects empty keys, NUL/control characters, backslashes, `%` escapes, leading/trailing or
 * duplicate slashes and `.`/`..` segments. When `expectedWorkspaceId` is supplied the first
 * segment must match it exactly, preventing cross-workspace blob access.
 */
export function normalizeAndValidateStorageKey(
  storageKey: string,
  expectedWorkspaceId?: string,
): string {
  if (typeof storageKey !== "string" || storageKey.length === 0) {
    throw invalidStorageKey();
  }
  if (storageKey.includes("\0") || storageKey.includes("\\") || storageKey.includes("%")) {
    throw invalidStorageKey();
  }
  if (storageKey.startsWith("/") || storageKey.endsWith("/") || storageKey.includes("//")) {
    throw invalidStorageKey();
  }
  for (let index = 0; index < storageKey.length; index += 1) {
    const code = storageKey.charCodeAt(index);
    if (
      code < 0x20 ||
      code === 0x7f ||
      code === 0x3a ||
      (code >= 0x80 && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      throw invalidStorageKey();
    }
  }
  const segments = storageKey.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw invalidStorageKey();
    }
  }
  if (expectedWorkspaceId !== undefined && segments[0] !== expectedWorkspaceId) {
    throw invalidStorageKey();
  }
  return storageKey;
}

export function assertValidByteLimit(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid blob byte limit");
  }
}

function validateRange(range: BlobByteRange, totalBytes: number): void {
  if (
    !Number.isInteger(range.start) ||
    !Number.isInteger(range.end) ||
    range.start < 0 ||
    range.end < range.start ||
    range.start >= totalBytes ||
    range.end >= totalBytes
  ) {
    throw new BlobRangeError(totalBytes);
  }
}

async function copyFileToSiblingAndLink(
  filePath: string,
  blobPath: string,
  byteSize: number,
  linkFn: typeof link,
): Promise<boolean> {
  const tmpSibling = `${blobPath}.tmp-${randomUUID()}`;
  try {
    const src = await open(filePath, "r");
    let dst: Awaited<ReturnType<typeof open>> | null = null;
    try {
      dst = await open(tmpSibling, "wx", 0o600);
      const buffer = Buffer.allocUnsafe(64 * 1024);
      let copied = 0;
      for (;;) {
        const { bytesRead } = await src.read(buffer, 0, buffer.byteLength, null);
        if (bytesRead === 0) break;
        copied += bytesRead;
        if (copied > byteSize) {
          throw new InkadeError("VALIDATION_ERROR", "Upload source grew past declared byte size");
        }
        let offset = 0;
        while (offset < bytesRead) {
          const { bytesWritten } = await dst.write(buffer, offset, bytesRead - offset);
          offset += bytesWritten;
        }
      }
      if (copied !== byteSize) {
        throw new InkadeError("VALIDATION_ERROR", "Upload source byte size mismatch");
      }
    } finally {
      await dst?.close().then(undefined, () => undefined);
      await src.close().then(undefined, () => undefined);
    }
    try {
      await linkFn(tmpSibling, blobPath);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
  } finally {
    await rm(tmpSibling, { force: true }).then(undefined, () => undefined);
  }
}

async function putLocalFileIfAbsent(
  blobPath: string,
  filePath: string,
  byteSize: number,
  assertSafeLocalPath: (path: string) => Promise<void>,
  linkFn: typeof link,
): Promise<boolean> {
  assertValidByteLimit(byteSize);
  const sourceStat = await lstat(filePath);
  if (!sourceStat.isFile()) {
    throw new InkadeError("VALIDATION_ERROR", "Upload source path is not a regular file");
  }
  if (sourceStat.size !== byteSize) {
    throw new InkadeError("VALIDATION_ERROR", "Upload source byte size mismatch");
  }
  await assertSafeLocalPath(blobPath);
  await mkdir(dirname(blobPath), { recursive: true });
  await assertSafeLocalPath(blobPath);
  try {
    await linkFn(filePath, blobPath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return false;
    if (code !== "EXDEV" && code !== "EPERM" && code !== "ENOTSUP" && code !== "EMLINK") {
      throw err;
    }
  }
  return copyFileToSiblingAndLink(filePath, blobPath, byteSize, linkFn);
}

/**
 * Local NVMe implementation of `BlobObjectStore` rooted at `<dataDir>/attachments`.
 * Reads are lazy and bounded; `putIfAbsent` uses atomic `wx` creation so identical hashes dedupe.
 * Every path is checked against symlink escapes and non-regular-file targets before IO.
 */
export function createLocalBlobObjectStore(
  attachmentsRoot: string,
  deps?: { readonly linkFn?: typeof link },
): BlobObjectStore {
  const linkFn = deps?.linkFn ?? link;
  const rootAbsolute = resolve(attachmentsRoot);
  const invalidPath = (): InkadeError =>
    new InkadeError("VALIDATION_ERROR", "Invalid attachment storage path");
  const notRegularFile = (): InkadeError =>
    new InkadeError("VALIDATION_ERROR", "Attachment blob path is not a regular file");

  const pathFor = (storageKey: string): string => {
    const normalized = normalizeAndValidateStorageKey(storageKey);
    return resolveBlobPath(rootAbsolute, normalized);
  };

  /**
   * Rejects a symlink final component and any existing ancestor directory whose realpath escapes
   * `realpath(attachmentsRoot)`. Missing ancestors are allowed (they will be created under root).
   */
  const assertSafeLocalPath = async (blobPath: string): Promise<void> => {
    try {
      const linkStat = await lstat(blobPath);
      if (linkStat.isSymbolicLink()) throw invalidPath();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    let rootReal: string;
    try {
      rootReal = await realpath(rootAbsolute);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    const rootWithSep = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
    let ancestor = dirname(blobPath);
    for (;;) {
      try {
        const ancestorReal = await realpath(ancestor);
        if (ancestorReal !== rootReal && !ancestorReal.startsWith(rootWithSep)) {
          throw invalidPath();
        }
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        const parent = dirname(ancestor);
        if (parent === ancestor) return;
        ancestor = parent;
      }
    }
  };

  return {
    driver: "local",

    async putIfAbsent(storageKey, bytes, _contentType) {
      const blobPath = pathFor(storageKey);
      await assertSafeLocalPath(blobPath);
      await mkdir(dirname(blobPath), { recursive: true });
      await assertSafeLocalPath(blobPath);
      try {
        await writeFile(blobPath, bytes, { flag: "wx" });
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw err;
      }
    },

    putFileIfAbsent(storageKey, filePath, byteSize, _contentType) {
      return putLocalFileIfAbsent(
        pathFor(storageKey),
        filePath,
        byteSize,
        assertSafeLocalPath,
        linkFn,
      );
    },

    async getBytes(storageKey, maxBytes) {
      assertValidByteLimit(maxBytes);
      const blobPath = pathFor(storageKey);
      await assertSafeLocalPath(blobPath);
      let handle: Awaited<ReturnType<typeof open>>;
      try {
        handle = await open(blobPath, "r");
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return null;
        if (code === "EISDIR") throw notRegularFile();
        throw err;
      }
      try {
        const fileStat = await handle.stat();
        if (!fileStat.isFile()) throw notRegularFile();
        if (fileStat.size > maxBytes) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            `Blob size ${fileStat.size} exceeds max limit of ${maxBytes} bytes`,
          );
        }
        const chunks: Uint8Array[] = [];
        let total = 0;
        const chunkSize = 64 * 1024;
        while (total <= maxBytes) {
          const remaining = maxBytes + 1 - total;
          const buffer = Buffer.allocUnsafe(Math.min(chunkSize, remaining));
          const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, null);
          if (bytesRead === 0) break;
          total += bytesRead;
          if (total > maxBytes) {
            throw new InkadeError(
              "VALIDATION_ERROR",
              `Blob size exceeds max limit of ${maxBytes} bytes`,
            );
          }
          chunks.push(buffer.subarray(0, bytesRead));
        }
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return out;
      } finally {
        await handle.close();
      }
    },

    async openReadStream(storageKey, range) {
      const blobPath = pathFor(storageKey);
      await assertSafeLocalPath(blobPath);
      let fileStat: Awaited<ReturnType<typeof stat>>;
      try {
        fileStat = await stat(blobPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
      if (!fileStat.isFile()) throw notRegularFile();
      const totalBytes = fileStat.size;
      if (range !== undefined) {
        validateRange(range, totalBytes);
      }
      const start = range?.start ?? 0;
      const end = range?.end ?? totalBytes - 1;
      let handle: Awaited<ReturnType<typeof open>> | null = await open(blobPath, "r");
      let position = start;
      let closed = false;
      const closeHandle = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        const current = handle;
        handle = null;
        if (current) {
          await current.close().then(undefined, () => undefined);
        }
      };
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (position > end) {
            await closeHandle();
            controller.close();
            return;
          }
          const remaining = end - position + 1;
          const chunkSize = Math.min(64 * 1024, remaining);
          const buffer = Buffer.allocUnsafe(chunkSize);
          const current = handle;
          if (!current) {
            controller.close();
            return;
          }
          const readResult = await current.read(buffer, 0, chunkSize, position).then(
            (result) => ({ ok: true as const, result }),
            (err: unknown) => ({ ok: false as const, err }),
          );
          if (closed) {
            return;
          }
          if (!readResult.ok) {
            await closeHandle();
            controller.error(readResult.err);
            return;
          }
          const { bytesRead } = readResult.result;
          if (bytesRead <= 0) {
            await closeHandle();
            controller.close();
            return;
          }
          position += bytesRead;
          controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
          if (position > end) {
            await closeHandle();
            controller.close();
          }
        },
        async cancel() {
          await closeHandle();
        },
      });
      return {
        stream,
        totalBytes,
        start,
        end,
      };
    },

    async head(storageKey) {
      const blobPath = pathFor(storageKey);
      await assertSafeLocalPath(blobPath);
      try {
        const fileStat = await stat(blobPath);
        if (!fileStat.isFile()) throw notRegularFile();
        return { size: fileStat.size };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },

    async deleteObject(storageKey) {
      const blobPath = pathFor(storageKey);
      await assertSafeLocalPath(blobPath);
      await rm(blobPath, { force: true });
    },
  };
}
