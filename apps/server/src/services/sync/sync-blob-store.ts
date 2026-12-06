import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
  InkadeError,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  type SyncBlobChunkUploadResult,
} from "@inkade/core";
import type { SyncBlobStager } from "./types.ts";

export const SYNC_BLOB_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
export const SYNC_BLOB_MAX_CHUNKS = 4096;
export const DEFAULT_SYNC_BLOB_TTL_MS = 24 * 60 * 60 * 1000;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SAFE_WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

interface SyncBlobMeta {
  readonly workspaceId: string;
  readonly sha256: string;
  readonly totalChunks: number;
  readonly chunks: Record<string, number>;
  readonly complete: boolean;
  readonly byteSize: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

function assertValidBlobCoordinates(workspaceId: string, sha256: string): void {
  if (!SAFE_WORKSPACE_ID_RE.test(workspaceId)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync blob workspaceId");
  }
  if (!SHA256_HEX_RE.test(sha256)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync blob sha256");
  }
}

function assertValidChunkBounds(
  chunkIndex: number,
  totalChunks: number,
  chunkBytes: Uint8Array,
): void {
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > SYNC_BLOB_MAX_CHUNKS) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `totalChunks must be an integer between 1 and ${SYNC_BLOB_MAX_CHUNKS}`,
    );
  }
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `chunkIndex must be an integer between 0 and ${totalChunks - 1}`,
    );
  }
  if (chunkBytes.byteLength > SYNC_BLOB_CHUNK_MAX_BYTES) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Sync blob chunk exceeds maximum ${SYNC_BLOB_CHUNK_MAX_BYTES} bytes`,
    );
  }
}

function isEnoentError(err: unknown): boolean {
  return (
    err instanceof Error &&
    "code" in err &&
    (err as { readonly code?: unknown }).code === "ENOENT"
  );
}

async function readMetaIfExists(metaPath: string): Promise<SyncBlobMeta | null> {
  try {
    const raw = await readFile(metaPath, "utf8");
    return JSON.parse(raw) as SyncBlobMeta;
  } catch (err) {
    if (isEnoentError(err)) {
      return null;
    }
    throw err;
  }
}

async function writeAtomicFile(targetPath: string, data: Uint8Array | string): Promise<void> {
  const tmpPath = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  await writeFile(tmpPath, data);
  await rename(tmpPath, targetPath);
}

function computeChunksTotalBytes(chunks: Readonly<Record<string, number>>): number {
  let sum = 0;
  for (const size of Object.values(chunks)) {
    sum += size;
  }
  return sum;
}

/**
 * Stages >400KB sync markdown payloads as chunked uploads under `<dataDir>/sync-blobs/<ws>/<sha256>/`
 * and atomically assembles + SHA-256 verifies them once all chunks arrive.
 */
export class SyncBlobStore implements SyncBlobStager {
  private readonly blobsRoot: string;
  private readonly lockTails = new Map<string, Promise<void>>();

  constructor(dataDir: string) {
    this.blobsRoot = resolve(dataDir, "sync-blobs");
  }

  private resolveSafeBlobDir(workspaceId: string, sha256: string): string {
    assertValidBlobCoordinates(workspaceId, sha256);
    const target = resolve(this.blobsRoot, workspaceId, sha256);
    const rootWithSep = this.blobsRoot.endsWith(sep) ? this.blobsRoot : `${this.blobsRoot}${sep}`;
    if (!target.startsWith(rootWithSep)) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid sync blob storage path");
    }
    return target;
  }

  private async runWithBlobLock<T>(
    workspaceId: string,
    sha256: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const key = `${workspaceId}:${sha256}`;
    const prev = this.lockTails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });
    const nextTail = prev.then(
      () => gate,
      () => gate,
    );
    this.lockTails.set(key, nextTail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.lockTails.get(key) === nextTail) {
        this.lockTails.delete(key);
      }
    }
  }

  async putChunk(
    workspaceId: string,
    sha256: string,
    chunkIndex: number,
    totalChunks: number,
    bytes: Uint8Array,
  ): Promise<SyncBlobChunkUploadResult> {
    const blobDir = this.resolveSafeBlobDir(workspaceId, sha256);
    assertValidChunkBounds(chunkIndex, totalChunks, bytes);

    return this.runWithBlobLock(workspaceId, sha256, async () => {
      const metaPath = join(blobDir, "meta.json");
      const assembledPath = join(blobDir, "assembled.bin");

      const existingMeta = await readMetaIfExists(metaPath);
      if (existingMeta && existingMeta.totalChunks !== totalChunks) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Sync blob totalChunks mismatch: expected ${existingMeta.totalChunks}, got ${totalChunks}`,
        );
      }

      if (existingMeta?.complete) {
        try {
          const assembledStat = await stat(assembledPath);
          return {
            sha256,
            chunkIndex,
            totalChunks,
            receivedChunks: totalChunks,
            complete: true,
            byteSize: assembledStat.size,
          };
        } catch (err) {
          if (!isEnoentError(err)) throw err;
        }
      }

      const priorChunks = existingMeta?.chunks ?? {};
      const nextChunks: Record<string, number> = {
        ...priorChunks,
        [String(chunkIndex)]: bytes.byteLength,
      };
      const nextByteSize = computeChunksTotalBytes(nextChunks);
      if (nextByteSize > SYNC_BLOB_MAX_TOTAL_BYTES) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Assembled sync blob exceeds maximum ${SYNC_BLOB_MAX_TOTAL_BYTES} bytes`,
        );
      }

      await mkdir(blobDir, { recursive: true });
      const chunkPath = join(blobDir, `chunk-${chunkIndex}.bin`);
      await writeAtomicFile(chunkPath, bytes);

      const now = new Date().toISOString();
      const updatedMeta: SyncBlobMeta = {
        workspaceId,
        sha256,
        totalChunks,
        chunks: nextChunks,
        complete: false,
        byteSize: nextByteSize,
        createdAt: existingMeta?.createdAt ?? now,
        updatedAt: now,
      };
      await writeAtomicFile(metaPath, JSON.stringify(updatedMeta));

      const receivedChunks = Object.keys(nextChunks).length;
      if (receivedChunks < totalChunks) {
        return {
          sha256,
          chunkIndex,
          totalChunks,
          receivedChunks,
          complete: false,
          byteSize: nextByteSize,
        };
      }

      for (let i = 0; i < totalChunks; i += 1) {
        if (nextChunks[String(i)] === undefined) {
          return {
            sha256,
            chunkIndex,
            totalChunks,
            receivedChunks,
            complete: false,
            byteSize: nextByteSize,
          };
        }
      }

      const assembledTmpPath = `${assembledPath}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
      const assembledByteSize = await this.assembleChunksStreaming(
        blobDir,
        totalChunks,
        assembledTmpPath,
      );

      const assembledBuffer = await readFile(assembledTmpPath);
      const actualSha256 = sha256Hex(
        new Uint8Array(assembledBuffer.buffer, assembledBuffer.byteOffset, assembledBuffer.byteLength),
      );
      if (actualSha256 !== sha256) {
        await rm(blobDir, { recursive: true, force: true });
        throw new InkadeError("VALIDATION_ERROR", "Assembled blob SHA-256 mismatch");
      }

      await rename(assembledTmpPath, assembledPath);
      const completedMeta: SyncBlobMeta = {
        ...updatedMeta,
        complete: true,
        byteSize: assembledByteSize,
        updatedAt: new Date().toISOString(),
      };
      await writeAtomicFile(metaPath, JSON.stringify(completedMeta));

      for (let i = 0; i < totalChunks; i += 1) {
        await rm(join(blobDir, `chunk-${i}.bin`), { force: true });
      }

      return {
        sha256,
        chunkIndex,
        totalChunks,
        receivedChunks: totalChunks,
        complete: true,
        byteSize: assembledByteSize,
      };
    });
  }

  private async assembleChunksStreaming(
    blobDir: string,
    totalChunks: number,
    assembledTmpPath: string,
  ): Promise<number> {
    let totalBytes = 0;
    const outHandle = await open(assembledTmpPath, "w");
    try {
      for (let i = 0; i < totalChunks; i += 1) {
        const chunkBytes = await readFile(join(blobDir, `chunk-${i}.bin`));
        totalBytes += chunkBytes.byteLength;
        if (totalBytes > SYNC_BLOB_MAX_TOTAL_BYTES) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            `Assembled sync blob exceeds maximum ${SYNC_BLOB_MAX_TOTAL_BYTES} bytes`,
          );
        }
        await outHandle.write(chunkBytes, 0, chunkBytes.byteLength);
      }
    } catch (err) {
      await outHandle.close().catch(() => {
        // close best-effort before removing failed temporary assembly file
      });
      await rm(assembledTmpPath, { force: true }).catch(() => {
        // best-effort temp cleanup
      });
      throw err;
    }
    await outHandle.close();
    return totalBytes;
  }

  async readAssembledUtf8(workspaceId: string, sha256: string): Promise<string | null> {
    const blobDir = this.resolveSafeBlobDir(workspaceId, sha256);
    return this.runWithBlobLock(workspaceId, sha256, async () => {
      try {
        return await readFile(join(blobDir, "assembled.bin"), "utf8");
      } catch (err) {
        if (isEnoentError(err)) {
          return null;
        }
        throw err;
      }
    });
  }

  async pruneExpiredBlobs(maxAgeMs = DEFAULT_SYNC_BLOB_TTL_MS): Promise<number> {
    if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
      throw new InkadeError("VALIDATION_ERROR", "maxAgeMs must be a non-negative finite number");
    }

    let workspaceEntries;
    try {
      workspaceEntries = await readdir(this.blobsRoot, { withFileTypes: true });
    } catch (err) {
      if (isEnoentError(err)) {
        return 0;
      }
      throw err;
    }

    const nowMs = Date.now();
    let prunedCount = 0;

    for (const wsEntry of workspaceEntries) {
      if (!wsEntry.isDirectory() || !SAFE_WORKSPACE_ID_RE.test(wsEntry.name)) continue;
      const wsDir = join(this.blobsRoot, wsEntry.name);
      const blobEntries = await readdir(wsDir, { withFileTypes: true }).catch((err) => {
        if (isEnoentError(err)) return [];
        throw err;
      });

      for (const blobEntry of blobEntries) {
        if (!blobEntry.isDirectory() || !SHA256_HEX_RE.test(blobEntry.name)) continue;
        const removed = await this.runWithBlobLock(wsEntry.name, blobEntry.name, async () => {
          const blobDir = join(wsDir, blobEntry.name);
          const latestMtimeMs = await this.readLatestDirectoryMtimeMs(blobDir);
          if (latestMtimeMs === null) return false;
          if (nowMs - latestMtimeMs < maxAgeMs) return false;
          await rm(blobDir, { recursive: true, force: true });
          return true;
        });
        if (removed) {
          prunedCount += 1;
        }
      }
    }

    return prunedCount;
  }

  private async readLatestDirectoryMtimeMs(blobDir: string): Promise<number | null> {
    try {
      const dirStat = await stat(blobDir);
      let latest = dirStat.mtimeMs;
      const children = await readdir(blobDir, { withFileTypes: true });
      for (const child of children) {
        const childStat = await stat(join(blobDir, child.name)).catch(() => null);
        if (childStat && childStat.mtimeMs > latest) {
          latest = childStat.mtimeMs;
        }
      }
      return latest;
    } catch (err) {
      if (isEnoentError(err)) {
        return null;
      }
      throw err;
    }
  }
}
