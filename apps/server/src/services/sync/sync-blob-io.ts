import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { ignoreExpectedError, InkadeError } from "@inkade/core";

export const MAX_SYNC_BLOB_META_BYTES = 256 * 1024;

export interface WritableSyncBlobHandle {
  write(
    buffer: Uint8Array,
    offset?: number,
    length?: number,
  ): Promise<{ readonly bytesWritten: number }>;
}

export interface ReadRegularFileLimits {
  readonly maxBytes: number;
  readonly expectedSize?: number | undefined;
}

export interface ReadRegularFileRangeBounds {
  readonly expectedTotalSize: number;
  readonly maxTotalSize: number;
  readonly offset: number;
  readonly length: number;
  readonly maxLength: number;
}

function isErrnoCode(err: unknown, code: string): boolean {
  return (
    err instanceof Error &&
    "code" in err &&
    (err as { readonly code?: unknown }).code === code
  );
}

export function isEnoentError(err: unknown): boolean {
  return isErrnoCode(err, "ENOENT");
}

function createEisdirError(): Error {
  return Object.assign(new Error("EISDIR: illegal operation on a directory"), { code: "EISDIR" });
}

function isNonNegativeSafeInt(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

async function runCleanupStep(fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (cleanupErr) {
    ignoreExpectedError(cleanupErr, "cleanup_best_effort");
  }
}

/** Best-effort cleanup after a primary write error; secondary cleanup failures never mask it. */
export async function cleanupWriteTempAfterError(
  tmpPath: string,
  handle?: { close(): Promise<void> },
): Promise<void> {
  if (handle !== undefined) {
    await runCleanupStep(() => handle.close());
  }
  await runCleanupStep(() => rm(tmpPath, { force: true }));
}

/** Loops until every byte is written; fails closed on zero-byte writes or invalid offsets. */
export async function writeAll(
  handle: WritableSyncBlobHandle,
  payload: Uint8Array,
): Promise<void> {
  let written = 0;
  while (written < payload.byteLength) {
    const remaining = payload.byteLength - written;
    const { bytesWritten } = await handle.write(payload, written, remaining);
    if (!Number.isInteger(bytesWritten) || bytesWritten <= 0 || bytesWritten > remaining) {
      throw new InkadeError("INTERNAL_ERROR", "Incomplete write while persisting sync blob file");
    }
    written += bytesWritten;
  }
}

export async function assertNoSymlinkSegments(
  rootDir: string,
  segments: readonly string[],
): Promise<void> {
  let current = rootDir;
  for (let i = -1; i < segments.length; i += 1) {
    if (i >= 0) {
      current = join(current, segments[i]!);
    }
    let info;
    try {
      info = await lstat(current);
    } catch (err) {
      if (isEnoentError(err)) return;
      throw err;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new InkadeError("VALIDATION_ERROR", "Symlink or non-directory in sync staging path");
    }
  }
}

export async function assertRegularFileStat(
  filePath: string,
  expectedByteSize: number,
  missingMessage: string,
  invalidMessage: string,
): Promise<void> {
  let info;
  try {
    info = await lstat(filePath);
  } catch (err) {
    if (isEnoentError(err)) {
      throw new InkadeError("INTERNAL_ERROR", missingMessage);
    }
    throw err;
  }
  if (info.isSymbolicLink() || !info.isFile() || info.size !== expectedByteSize) {
    throw new InkadeError("INTERNAL_ERROR", invalidMessage);
  }
}

export async function readRegularFileIfExists(
  filePath: string,
  limits: ReadRegularFileLimits,
): Promise<Uint8Array | null> {
  if (
    !isNonNegativeSafeInt(limits.maxBytes) ||
    (limits.expectedSize !== undefined &&
      (!isNonNegativeSafeInt(limits.expectedSize) || limits.expectedSize > limits.maxBytes))
  ) {
    throw new InkadeError("INTERNAL_ERROR", "Invalid sync blob read bounds");
  }
  let handle;
  try {
    handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (err) {
    if (isEnoentError(err)) return null;
    if (isErrnoCode(err, "ELOOP")) {
      throw new InkadeError("VALIDATION_ERROR", "Symlink not permitted in sync staging");
    }
    throw err;
  }
  try {
    const info = await handle.stat();
    if (info.isDirectory()) throw createEisdirError();
    if (!info.isFile()) {
      throw new InkadeError("VALIDATION_ERROR", "Sync blob entry must be a regular file");
    }
    if (info.size < 0 || info.size > limits.maxBytes) {
      throw new InkadeError("INTERNAL_ERROR", "Sync blob file exceeds permitted size bound");
    }
    if (limits.expectedSize !== undefined && info.size !== limits.expectedSize) {
      throw new InkadeError("INTERNAL_ERROR", "Sync blob file size does not match metadata");
    }
    const buf = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < info.size) {
      const { bytesRead } = await handle.read(buf, offset, info.size - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== info.size) {
      throw new InkadeError("INTERNAL_ERROR", "Unexpected short read on sync blob file");
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } finally {
    await handle.close();
  }
}

export async function readRegularFileRange(
  filePath: string,
  bounds: ReadRegularFileRangeBounds,
): Promise<Uint8Array> {
  if (
    !isNonNegativeSafeInt(bounds.maxTotalSize) ||
    !isNonNegativeSafeInt(bounds.expectedTotalSize) ||
    bounds.expectedTotalSize > bounds.maxTotalSize ||
    !isNonNegativeSafeInt(bounds.maxLength) ||
    !isNonNegativeSafeInt(bounds.offset) ||
    !isNonNegativeSafeInt(bounds.length) ||
    bounds.length > bounds.maxLength ||
    bounds.offset > bounds.expectedTotalSize ||
    bounds.length > bounds.expectedTotalSize - bounds.offset
  ) {
    throw new InkadeError("INTERNAL_ERROR", "Invalid sync blob chunk range bounds");
  }
  let handle;
  try {
    handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (err) {
    if (isEnoentError(err)) {
      throw new InkadeError("INTERNAL_ERROR", "Completed sync blob payload is missing");
    }
    if (isErrnoCode(err, "ELOOP")) {
      throw new InkadeError("VALIDATION_ERROR", "Symlink not permitted in sync staging");
    }
    throw err;
  }
  try {
    const info = await handle.stat();
    if (info.isDirectory()) throw createEisdirError();
    if (!info.isFile()) {
      throw new InkadeError("VALIDATION_ERROR", "Sync blob entry must be a regular file");
    }
    if (info.size !== bounds.expectedTotalSize) {
      throw new InkadeError("INTERNAL_ERROR", "Completed sync blob payload size mismatch");
    }
    const buf = Buffer.allocUnsafe(bounds.length);
    let readSoFar = 0;
    while (readSoFar < bounds.length) {
      const { bytesRead } = await handle.read(
        buf,
        readSoFar,
        bounds.length - readSoFar,
        bounds.offset + readSoFar,
      );
      if (bytesRead === 0) break;
      readSoFar += bytesRead;
    }
    if (readSoFar !== bounds.length) {
      throw new InkadeError("INTERNAL_ERROR", "Unexpected short read on sync blob chunk range");
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } finally {
    await handle.close();
  }
}

export async function writeAtomicFile(targetPath: string, data: Uint8Array | string): Promise<void> {
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  const payload = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const handle = await open(
    tmpPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  let handleToClose: typeof handle | undefined = handle;
  try {
    await writeAll(handle, payload);
    await handle.close();
    handleToClose = undefined;
    await rename(tmpPath, targetPath);
  } catch (err) {
    await cleanupWriteTempAfterError(tmpPath, handleToClose);
    throw err;
  }
}

export async function readLatestDirectoryMtimeMs(blobDir: string): Promise<number | null> {
  let dirStat;
  try {
    dirStat = await lstat(blobDir);
  } catch (err) {
    if (isEnoentError(err)) return null;
    throw err;
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
  let latest = dirStat.mtimeMs;
  const children = await readdir(blobDir, { withFileTypes: true });
  for (const child of children) {
    let childStat;
    try {
      childStat = await lstat(join(blobDir, child.name));
    } catch (err) {
      if (isEnoentError(err)) continue;
      throw err;
    }
    if (childStat.mtimeMs > latest) {
      latest = childStat.mtimeMs;
    }
  }
  return latest;
}

export async function assertDirectoryEmptyOrAbsent(dirPath: string): Promise<void> {
  let info;
  try {
    info = await lstat(dirPath);
  } catch (err) {
    if (isEnoentError(err)) return;
    throw new InkadeError(
      "CONFLICT",
      "Legacy sync staging directory is unreadable and must be drained offline before startup",
    );
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new InkadeError(
      "CONFLICT",
      "Legacy sync staging contains unresolved entries and must be drained offline before startup",
    );
  }
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    throw new InkadeError(
      "CONFLICT",
      "Legacy sync staging directory is unreadable and must be drained offline before startup",
    );
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new InkadeError(
        "CONFLICT",
        "Legacy sync staging contains unresolved entries and must be drained offline before startup",
      );
    }
    await assertDirectoryEmptyOrAbsent(join(dirPath, entry.name));
  }
}
