import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
  AUDIT_PRINCIPAL_KINDS,
  InkadeError,
  isPlainRecord,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_BLOB_MAX_BLOBS_PER_PRINCIPAL,
  SYNC_BLOB_MAX_BYTES_PER_PRINCIPAL,
  SYNC_BLOB_MAX_CHUNKS,
  SYNC_BLOB_MAX_TOTAL_BYTES,
  type SyncBlobChunkUploadResult,
} from "@inkade/core";
import { BoundedLruCache } from "../../lib/bounded-cache.ts";
import {
  assertDirectoryEmptyOrAbsent,
  assertNoSymlinkSegments,
  assertRegularFileStat,
  cleanupWriteTempAfterError,
  isEnoentError,
  MAX_SYNC_BLOB_META_BYTES,
  readLatestDirectoryMtimeMs,
  readRegularFileIfExists,
  readRegularFileRange,
  writeAll,
  writeAtomicFile,
} from "./sync-blob-io.ts";
import type {
  PreparedSyncBlobRead,
  SyncBlobGenerationReceipt,
  SyncBlobKey,
  SyncBlobStager,
} from "./types.ts";

const DEFAULT_SYNC_BLOB_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_CACHED_PRINCIPALS = 1024;
const DEFAULT_PRINCIPAL_USAGE_TTL_MS = 60 * 60 * 1000;
const LEGACY_STAGING_DIRNAME = "sync-blobs";
const NEW_STAGING_DIRNAME = "sync-staging";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SAFE_WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHUNK_FILENAME_RE = /^chunk-(0|[1-9][0-9]*)\.bin$/;

export interface SyncBlobStoreOptions {
  readonly maxBlobsPerPrincipal?: number | undefined;
  readonly maxBytesPerPrincipal?: number | undefined;
  readonly maxCachedPrincipals?: number | undefined;
  readonly usageCacheTtlMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface SyncBlobStoreDataDirOptions {
  readonly dataDir: string;
  readonly stagingDir?: string | undefined;
}

interface SyncBlobMetaBase {
  readonly workspaceId: string;
  readonly actorDigest: string;
  readonly sha256: string;
  readonly totalChunks: number;
  readonly chunks: Record<string, number>;
  readonly byteSize: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

type SyncBlobMeta =
  | (SyncBlobMetaBase & { readonly complete: false; readonly generation: null })
  | (SyncBlobMetaBase & { readonly complete: true; readonly generation: string });

interface ValidatedCoords {
  readonly workspaceId: string;
  readonly actorDigest: string;
  readonly sha256: string;
}

interface ValidatedBlobTarget {
  readonly key: SyncBlobKey;
  readonly coords: ValidatedCoords;
  readonly blobDir: string;
  readonly usageKey: string;
}

function assertValidActorKey(actorKey: string): void {
  if (typeof actorKey !== "string") {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync blob actorKey");
  }
  const sepIndex = actorKey.indexOf(":");
  if (sepIndex <= 0) {
    throw new InkadeError("VALIDATION_ERROR", "Sync blob actorKey must be typed");
  }
  const kind = actorKey.slice(0, sepIndex);
  const identifier = actorKey.slice(sepIndex + 1);
  if (
    !AUDIT_PRINCIPAL_KINDS.is(kind) ||
    identifier.length === 0 ||
    identifier.trim() !== identifier ||
    identifier.includes("\0")
  ) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync blob actorKey");
  }
}

function assertValidBlobKey(key: SyncBlobKey): SyncBlobKey {
  if (typeof key.workspaceId !== "string" || !SAFE_WORKSPACE_ID_RE.test(key.workspaceId)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync blob workspaceId");
  }
  assertValidActorKey(key.actorKey);
  if (typeof key.sha256 !== "string" || !SHA256_HEX_RE.test(key.sha256)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync blob sha256");
  }
  return Object.freeze({
    workspaceId: key.workspaceId,
    actorKey: key.actorKey,
    sha256: key.sha256,
  });
}

function assertValidGeneration(generation: string): void {
  if (typeof generation !== "string" || !UUID_RE.test(generation)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync blob generation");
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

function computeChunksTotalBytes(chunks: Readonly<Record<string, number>>): number {
  let sum = 0;
  for (const size of Object.values(chunks)) {
    sum += size;
  }
  return sum;
}

function parseValidatedChunks(rawChunks: unknown, totalChunks: number): Record<string, number> {
  if (!isPlainRecord(rawChunks)) {
    throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob chunk layout");
  }
  const chunks: Record<string, number> = {};
  for (const [key, value] of Object.entries(rawChunks)) {
    const index = Number(key);
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= totalChunks ||
      String(index) !== key ||
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > SYNC_BLOB_CHUNK_MAX_BYTES
    ) {
      throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob chunk entry");
    }
    chunks[key] = value;
  }
  return chunks;
}

function parseAndValidateMeta(rawText: string, expected: ValidatedCoords): SyncBlobMeta {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob metadata JSON");
  }
  if (!isPlainRecord(parsed)) {
    throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob metadata object");
  }
  if (
    parsed.workspaceId !== expected.workspaceId ||
    parsed.actorDigest !== expected.actorDigest ||
    parsed.sha256 !== expected.sha256
  ) {
    throw new InkadeError("INTERNAL_ERROR", "Sync blob metadata coordinates mismatch");
  }
  const totalChunks = parsed.totalChunks;
  if (
    typeof totalChunks !== "number" ||
    !Number.isInteger(totalChunks) ||
    totalChunks < 1 ||
    totalChunks > SYNC_BLOB_MAX_CHUNKS
  ) {
    throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob totalChunks");
  }
  const chunks = parseValidatedChunks(parsed.chunks, totalChunks);
  const expectedByteSize = computeChunksTotalBytes(chunks);
  if (
    typeof parsed.byteSize !== "number" ||
    !Number.isInteger(parsed.byteSize) ||
    parsed.byteSize < 0 ||
    parsed.byteSize > SYNC_BLOB_MAX_TOTAL_BYTES ||
    parsed.byteSize !== expectedByteSize
  ) {
    throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob byteSize");
  }
  if (
    typeof parsed.createdAt !== "string" ||
    parsed.createdAt.length === 0 ||
    typeof parsed.updatedAt !== "string" ||
    parsed.updatedAt.length === 0
  ) {
    throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob timestamps");
  }
  const base: SyncBlobMetaBase = {
    workspaceId: expected.workspaceId,
    actorDigest: expected.actorDigest,
    sha256: expected.sha256,
    totalChunks,
    chunks,
    byteSize: expectedByteSize,
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
  };
  if (parsed.complete === true) {
    if (
      Object.keys(chunks).length !== totalChunks ||
      typeof parsed.generation !== "string" ||
      !UUID_RE.test(parsed.generation)
    ) {
      throw new InkadeError("INTERNAL_ERROR", "Corrupt completed sync blob metadata");
    }
    return { ...base, complete: true, generation: parsed.generation };
  }
  if (parsed.complete === false && parsed.generation === null) {
    return { ...base, complete: false, generation: null };
  }
  throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob completion state");
}

async function readMetaIfExists(
  metaPath: string,
  expected: ValidatedCoords,
): Promise<SyncBlobMeta | null> {
  const bytes = await readRegularFileIfExists(metaPath, { maxBytes: MAX_SYNC_BLOB_META_BYTES });
  if (bytes === null) return null;
  return parseAndValidateMeta(Buffer.from(bytes).toString("utf8"), expected);
}

async function listDirEntriesOrEmpty(dirPath: string) {
  try {
    return await readdir(dirPath, { withFileTypes: true });
  } catch (err) {
    if (isEnoentError(err)) return [];
    throw err;
  }
}

async function validatePartialBlobDirectory(
  blobDir: string,
  meta: Extract<SyncBlobMeta, { complete: false }>,
): Promise<void> {
  const children = await readdir(blobDir, { withFileTypes: true });
  const seenChunks = new Set<string>();
  for (const child of children) {
    if (child.name === "meta.json") {
      if (child.isSymbolicLink() || !child.isFile()) {
        throw new InkadeError("INTERNAL_ERROR", "Sync blob metadata entry is invalid");
      }
      continue;
    }
    const match = CHUNK_FILENAME_RE.exec(child.name);
    if (!match) {
      throw new InkadeError("INTERNAL_ERROR", "Unexpected file in partial sync blob directory");
    }
    const indexKey = match[1]!;
    const expectedLen = meta.chunks[indexKey];
    if (expectedLen === undefined) {
      throw new InkadeError("INTERNAL_ERROR", "Unregistered sync blob chunk on disk");
    }
    await assertRegularFileStat(
      join(blobDir, child.name),
      expectedLen,
      "Registered sync blob chunk is missing",
      "Sync blob chunk length does not match metadata",
    );
    seenChunks.add(indexKey);
  }
  if (seenChunks.size !== Object.keys(meta.chunks).length) {
    throw new InkadeError("INTERNAL_ERROR", "Partial sync blob is missing registered chunks");
  }
}

/**
 * Stages >400KB sync markdown payloads per authenticated actor under
 * `<stagingDir>/<ws>/<sha256(actorKey)>/<sha256>/` (defaults to `<dataDir>/sync-staging/...`), with
 * one per-actor serialization lock and generation-bound consumption receipts.
 */
export class SyncBlobStore implements SyncBlobStager {
  private readonly stagingRoot: string;
  private readonly legacyRoot: string;
  private readonly maxBlobsPerPrincipal: number;
  private readonly maxBytesPerPrincipal: number;
  private readonly actorLockTails = new Map<string, Promise<void>>();
  private readonly principalUsage: BoundedLruCache<string, Map<string, number>>;

  constructor(
    dataDirOrOptions: string | SyncBlobStoreDataDirOptions,
    options?: SyncBlobStoreOptions,
  ) {
    const dataDir =
      typeof dataDirOrOptions === "string" ? dataDirOrOptions : dataDirOrOptions.dataDir;
    const stagingDir =
      typeof dataDirOrOptions === "string" ? undefined : dataDirOrOptions.stagingDir;
    this.stagingRoot = resolve(stagingDir ?? join(dataDir, NEW_STAGING_DIRNAME));
    this.legacyRoot = resolve(dataDir, LEGACY_STAGING_DIRNAME);
    this.maxBlobsPerPrincipal =
      options?.maxBlobsPerPrincipal ?? SYNC_BLOB_MAX_BLOBS_PER_PRINCIPAL;
    this.maxBytesPerPrincipal =
      options?.maxBytesPerPrincipal ?? SYNC_BLOB_MAX_BYTES_PER_PRINCIPAL;
    this.principalUsage = new BoundedLruCache<string, Map<string, number>>({
      maxEntries: options?.maxCachedPrincipals ?? DEFAULT_MAX_CACHED_PRINCIPALS,
      ttlMs: options?.usageCacheTtlMs ?? DEFAULT_PRINCIPAL_USAGE_TTL_MS,
      ...(options?.now !== undefined ? { now: options.now } : {}),
    });
  }

  private async runWithActorLock<T>(usageKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.actorLockTails.get(usageKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });
    const nextTail = prev.then(
      () => gate,
      () => gate,
    );
    this.actorLockTails.set(usageKey, nextTail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.actorLockTails.get(usageKey) === nextTail) {
        this.actorLockTails.delete(usageKey);
      }
    }
  }

  private resolveTarget(rawKey: SyncBlobKey): ValidatedBlobTarget {
    const key = assertValidBlobKey(rawKey);
    const actorDigest = sha256Hex(key.actorKey);
    const blobDir = resolve(this.stagingRoot, key.workspaceId, actorDigest, key.sha256);
    const rootWithSep = this.stagingRoot.endsWith(sep)
      ? this.stagingRoot
      : `${this.stagingRoot}${sep}`;
    if (!blobDir.startsWith(rootWithSep)) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid sync blob storage path");
    }
    return {
      key,
      coords: { workspaceId: key.workspaceId, actorDigest, sha256: key.sha256 },
      blobDir,
      usageKey: `${key.workspaceId}\0${actorDigest}`,
    };
  }

  private async loadActorUsage(
    workspaceId: string,
    actorDigest: string,
    usageKey: string,
  ): Promise<Map<string, number>> {
    const cached = this.principalUsage.get(usageKey);
    if (cached !== undefined) return cached;
    const scanned = await this.scanActorStagingUsage(workspaceId, actorDigest);
    this.principalUsage.set(usageKey, scanned);
    return scanned;
  }

  private async scanActorStagingUsage(
    workspaceId: string,
    actorDigest: string,
  ): Promise<Map<string, number>> {
    await assertNoSymlinkSegments(this.stagingRoot, [workspaceId, actorDigest]);
    const usage = new Map<string, number>();
    const actorDir = join(this.stagingRoot, workspaceId, actorDigest);
    const entries = await listDirEntriesOrEmpty(actorDir);

    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory() || !SHA256_HEX_RE.test(entry.name)) {
        throw new InkadeError("INTERNAL_ERROR", "Unexpected entry in sync staging actor directory");
      }
      const blobDir = join(actorDir, entry.name);
      const coords: ValidatedCoords = { workspaceId, actorDigest, sha256: entry.name };
      const meta = await readMetaIfExists(join(blobDir, "meta.json"), coords);
      if (meta === null) {
        const children = await readdir(blobDir);
        if (children.length > 0) {
          throw new InkadeError(
            "INTERNAL_ERROR",
            "Occupied sync blob directory is missing metadata",
          );
        }
        continue;
      }
      if (meta.complete) {
        await assertRegularFileStat(
          join(blobDir, "assembled.bin"),
          meta.byteSize,
          "Completed sync blob payload is missing",
          "Completed sync blob payload is invalid",
        );
      } else {
        await validatePartialBlobDirectory(blobDir, meta);
      }
      usage.set(entry.name, meta.byteSize);
    }
    return usage;
  }

  private async handleCompletedRetry(
    target: ValidatedBlobTarget,
    existingMeta: Extract<SyncBlobMeta, { complete: true }>,
    chunkIndex: number,
    totalChunks: number,
    bytes: Uint8Array,
  ): Promise<SyncBlobChunkUploadResult> {
    let chunkOffset = 0;
    for (let i = 0; i < chunkIndex; i += 1) {
      const len = existingMeta.chunks[String(i)];
      if (len === undefined) {
        throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob chunk layout");
      }
      chunkOffset += len;
    }
    const expectedLen = existingMeta.chunks[String(chunkIndex)];
    if (expectedLen === undefined) {
      throw new InkadeError("INTERNAL_ERROR", "Corrupt sync blob chunk layout");
    }
    if (bytes.byteLength !== expectedLen) {
      throw new InkadeError("VALIDATION_ERROR", `Sync blob chunk ${chunkIndex} length mismatch`);
    }
    const existingBytes = await readRegularFileRange(join(target.blobDir, "assembled.bin"), {
      expectedTotalSize: existingMeta.byteSize,
      maxTotalSize: SYNC_BLOB_MAX_TOTAL_BYTES,
      offset: chunkOffset,
      length: expectedLen,
      maxLength: SYNC_BLOB_CHUNK_MAX_BYTES,
    });
    if (Buffer.compare(existingBytes, bytes) !== 0) {
      throw new InkadeError("VALIDATION_ERROR", "Sync blob chunk content mismatch");
    }
    const renewedMeta: SyncBlobMeta = {
      ...existingMeta,
      generation: randomUUID(),
      updatedAt: new Date().toISOString(),
    };
    try {
      await writeAtomicFile(join(target.blobDir, "meta.json"), JSON.stringify(renewedMeta));
    } catch (err) {
      this.principalUsage.delete(target.usageKey);
      throw err;
    }
    return {
      sha256: target.coords.sha256,
      chunkIndex,
      totalChunks,
      receivedChunks: totalChunks,
      complete: true,
      byteSize: existingMeta.byteSize,
    };
  }

  async putChunk(
    rawKey: SyncBlobKey,
    chunkIndex: number,
    totalChunks: number,
    bytes: Uint8Array,
  ): Promise<SyncBlobChunkUploadResult> {
    const target = this.resolveTarget(rawKey);
    assertValidChunkBounds(chunkIndex, totalChunks, bytes);

    return this.runWithActorLock(target.usageKey, async () => {
      await assertNoSymlinkSegments(this.stagingRoot, [
        target.coords.workspaceId,
        target.coords.actorDigest,
        target.coords.sha256,
      ]);
      const metaPath = join(target.blobDir, "meta.json");
      const assembledPath = join(target.blobDir, "assembled.bin");

      const existingMeta = await readMetaIfExists(metaPath, target.coords);
      if (existingMeta && existingMeta.totalChunks !== totalChunks) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Sync blob totalChunks mismatch: expected ${existingMeta.totalChunks}, got ${totalChunks}`,
        );
      }
      if (existingMeta?.complete) {
        return this.handleCompletedRetry(target, existingMeta, chunkIndex, totalChunks, bytes);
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

      const cachedUsage = await this.loadActorUsage(
        target.coords.workspaceId,
        target.coords.actorDigest,
        target.usageKey,
      );
      let projectedBytes = nextByteSize;
      let projectedBlobs = 1;
      for (const [entrySha, entryBytes] of cachedUsage) {
        if (entrySha === target.coords.sha256) continue;
        projectedBlobs += 1;
        projectedBytes += entryBytes;
      }
      if (
        projectedBlobs > this.maxBlobsPerPrincipal ||
        projectedBytes > this.maxBytesPerPrincipal
      ) {
        throw new InkadeError(
          "RATE_LIMITED",
          "Per-principal sync blob staging quota exceeded",
        );
      }

      let invalidDigestCleaned = false;
      try {
        await mkdir(target.blobDir, { recursive: true, mode: 0o700 });
        await writeAtomicFile(join(target.blobDir, `chunk-${chunkIndex}.bin`), bytes);

        const now = new Date().toISOString();
        const updatedMeta: SyncBlobMeta = {
          workspaceId: target.coords.workspaceId,
          actorDigest: target.coords.actorDigest,
          sha256: target.coords.sha256,
          totalChunks,
          chunks: nextChunks,
          complete: false,
          generation: null,
          byteSize: nextByteSize,
          createdAt: existingMeta?.createdAt ?? now,
          updatedAt: now,
        };
        await writeAtomicFile(metaPath, JSON.stringify(updatedMeta));
        cachedUsage.set(target.coords.sha256, nextByteSize);

        const receivedChunks = Object.keys(nextChunks).length;
        if (receivedChunks < totalChunks) {
          return {
            sha256: target.coords.sha256,
            chunkIndex,
            totalChunks,
            receivedChunks,
            complete: false,
            byteSize: nextByteSize,
          };
        }

        const assembledTmpPath = `${assembledPath}.${process.pid}.${randomUUID()}.tmp`;
        const { totalBytes: assembledByteSize, actualSha256 } = await this.assembleChunksStreaming(
          target.blobDir,
          totalChunks,
          nextChunks,
          assembledTmpPath,
        );
        if (actualSha256 !== target.coords.sha256) {
          await rm(target.blobDir, { recursive: true, force: true });
          cachedUsage.delete(target.coords.sha256);
          invalidDigestCleaned = true;
          throw new InkadeError("VALIDATION_ERROR", "Assembled blob SHA-256 mismatch");
        }

        await rename(assembledTmpPath, assembledPath);
        const completedMeta: SyncBlobMeta = {
          workspaceId: target.coords.workspaceId,
          actorDigest: target.coords.actorDigest,
          sha256: target.coords.sha256,
          totalChunks,
          chunks: nextChunks,
          complete: true,
          generation: randomUUID(),
          byteSize: assembledByteSize,
          createdAt: updatedMeta.createdAt,
          updatedAt: new Date().toISOString(),
        };
        await writeAtomicFile(metaPath, JSON.stringify(completedMeta));
        cachedUsage.set(target.coords.sha256, assembledByteSize);

        for (let i = 0; i < totalChunks; i += 1) {
          await rm(join(target.blobDir, `chunk-${i}.bin`), { force: true });
        }
        return {
          sha256: target.coords.sha256,
          chunkIndex,
          totalChunks,
          receivedChunks: totalChunks,
          complete: true,
          byteSize: assembledByteSize,
        };
      } catch (err) {
        if (!invalidDigestCleaned) {
          this.principalUsage.delete(target.usageKey);
        }
        throw err;
      }
    });
  }

  private async assembleChunksStreaming(
    blobDir: string,
    totalChunks: number,
    expectedChunks: Readonly<Record<string, number>>,
    assembledTmpPath: string,
  ): Promise<{ readonly totalBytes: number; readonly actualSha256: string }> {
    let totalBytes = 0;
    const hasher = createHash("sha256");
    const outHandle = await open(
      assembledTmpPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      for (let i = 0; i < totalChunks; i += 1) {
        const expectedLen = expectedChunks[String(i)];
        if (expectedLen === undefined) {
          throw new InkadeError("INTERNAL_ERROR", `Missing registered length for chunk ${i}`);
        }
        const chunkBytes = await readRegularFileIfExists(join(blobDir, `chunk-${i}.bin`), {
          maxBytes: SYNC_BLOB_CHUNK_MAX_BYTES,
          expectedSize: expectedLen,
        });
        if (chunkBytes === null) {
          throw new InkadeError("INTERNAL_ERROR", `Missing sync blob chunk ${i}`);
        }
        totalBytes += chunkBytes.byteLength;
        if (totalBytes > SYNC_BLOB_MAX_TOTAL_BYTES) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            `Assembled sync blob exceeds maximum ${SYNC_BLOB_MAX_TOTAL_BYTES} bytes`,
          );
        }
        hasher.update(chunkBytes);
        await writeAll(outHandle, chunkBytes);
      }
      await outHandle.close();
    } catch (err) {
      await cleanupWriteTempAfterError(assembledTmpPath, outHandle);
      throw err;
    }
    return { totalBytes, actualSha256: hasher.digest("hex") };
  }

  async readAssembledUtf8(rawKey: SyncBlobKey): Promise<PreparedSyncBlobRead | null> {
    const target = this.resolveTarget(rawKey);
    return this.runWithActorLock(target.usageKey, async () => {
      await assertNoSymlinkSegments(this.stagingRoot, [
        target.coords.workspaceId,
        target.coords.actorDigest,
        target.coords.sha256,
      ]);
      const meta = await readMetaIfExists(join(target.blobDir, "meta.json"), target.coords);
      if (!meta || !meta.complete) return null;

      const bytes = await readRegularFileIfExists(join(target.blobDir, "assembled.bin"), {
        maxBytes: SYNC_BLOB_MAX_TOTAL_BYTES,
        expectedSize: meta.byteSize,
      });
      if (bytes === null) {
        throw new InkadeError("INTERNAL_ERROR", "Completed sync blob payload is missing or corrupt");
      }
      if (sha256Hex(bytes) !== target.coords.sha256) {
        throw new InkadeError("INTERNAL_ERROR", "Completed sync blob SHA-256 verification failed");
      }
      return {
        markdown: Buffer.from(bytes).toString("utf8"),
        receipt: Object.freeze({ key: target.key, generation: meta.generation }),
      };
    });
  }

  async releaseAssembledBlob(receipt: SyncBlobGenerationReceipt): Promise<boolean> {
    const target = this.resolveTarget(receipt.key);
    assertValidGeneration(receipt.generation);
    return this.runWithActorLock(target.usageKey, async () => {
      await assertNoSymlinkSegments(this.stagingRoot, [
        target.coords.workspaceId,
        target.coords.actorDigest,
        target.coords.sha256,
      ]);
      const meta = await readMetaIfExists(join(target.blobDir, "meta.json"), target.coords);
      if (!meta || !meta.complete || meta.generation !== receipt.generation) {
        return false;
      }
      try {
        await rm(target.blobDir, { recursive: true, force: true });
      } catch (err) {
        this.principalUsage.delete(target.usageKey);
        throw err;
      }
      this.principalUsage.get(target.usageKey, { touchLru: false })?.delete(target.coords.sha256);
      return true;
    });
  }

  async pruneExpiredBlobs(maxAgeMs = DEFAULT_SYNC_BLOB_TTL_MS): Promise<number> {
    if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
      throw new InkadeError("VALIDATION_ERROR", "maxAgeMs must be a non-negative finite number");
    }

    let workspaceEntries;
    try {
      await assertNoSymlinkSegments(this.stagingRoot, []);
      workspaceEntries = await readdir(this.stagingRoot, { withFileTypes: true });
    } catch (err) {
      if (isEnoentError(err)) return 0;
      throw err;
    }

    let prunedCount = 0;
    let firstError: Error | undefined;
    for (const wsEntry of workspaceEntries) {
      if (
        wsEntry.isSymbolicLink() ||
        !wsEntry.isDirectory() ||
        !SAFE_WORKSPACE_ID_RE.test(wsEntry.name)
      ) {
        continue;
      }
      const actorEntries = await listDirEntriesOrEmpty(join(this.stagingRoot, wsEntry.name));
      for (const actorEntry of actorEntries) {
        if (
          actorEntry.isSymbolicLink() ||
          !actorEntry.isDirectory() ||
          !SHA256_HEX_RE.test(actorEntry.name)
        ) {
          continue;
        }
        try {
          prunedCount += await this.pruneActorDirectory(
            wsEntry.name,
            actorEntry.name,
            maxAgeMs,
          );
        } catch (err) {
          if (firstError === undefined) {
            firstError = err instanceof Error ? err : new Error("Sync staging prune failed");
          }
        }
      }
    }
    if (firstError !== undefined) throw firstError;
    return prunedCount;
  }

  private async pruneActorDirectory(
    workspaceId: string,
    actorDigest: string,
    maxAgeMs: number,
  ): Promise<number> {
    const usageKey = `${workspaceId}\0${actorDigest}`;
    return this.runWithActorLock(usageKey, async () => {
      await assertNoSymlinkSegments(this.stagingRoot, [workspaceId, actorDigest]);
      const actorDir = join(this.stagingRoot, workspaceId, actorDigest);
      const blobEntries = await listDirEntriesOrEmpty(actorDir);
      let prunedCount = 0;
      for (const blobEntry of blobEntries) {
        if (
          blobEntry.isSymbolicLink() ||
          !blobEntry.isDirectory() ||
          !SHA256_HEX_RE.test(blobEntry.name)
        ) {
          continue;
        }
        const blobDir = join(actorDir, blobEntry.name);
        const latestMtimeMs = await readLatestDirectoryMtimeMs(blobDir);
        if (latestMtimeMs === null) continue;
        if (Date.now() - latestMtimeMs < maxAgeMs) continue;
        try {
          await rm(blobDir, { recursive: true, force: true });
        } catch (err) {
          this.principalUsage.delete(usageKey);
          throw err;
        }
        this.principalUsage.get(usageKey, { touchLru: false })?.delete(blobEntry.name);
        prunedCount += 1;
      }
      return prunedCount;
    });
  }

  assertLegacyStagingDrained(): Promise<void> {
    return assertDirectoryEmptyOrAbsent(this.legacyRoot);
  }
}
