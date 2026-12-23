import { CORE_ENTITY_TYPES, ignoreExpectedError, sha256Hex, type EntityType } from "@inkade/core";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import {
  formatLocalVaultBlobStorageRef,
  parseLocalVaultBlobStorageRef,
  resolveLocalVaultPaths,
  type LocalVaultId,
  type LocalVaultPaths,
} from "./local-vault-id.ts";
import { runInLocalVaultTx } from "./local-vault-sqlite-ops.ts";
import { LocalVaultReadOnlyError, type LocalVaultStoreHandle } from "./local-vault-store.ts";

const DEFAULT_LOCAL_VAULT_MAX_SINGLE_BLOB_BYTES = 32 * 1024 * 1024;
const DEFAULT_LOCAL_VAULT_MAX_TOTAL_BLOB_BYTES = 256 * 1024 * 1024;

export type LocalVaultBlobEntityType =
  | Extract<EntityType, "document">
  | Extract<EntityType, "task">;

export function inferLocalVaultBlobEntityType(
  entityType: string | null | undefined,
  documentId: string | null | undefined,
): LocalVaultBlobEntityType | null {
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return CORE_ENTITY_TYPES.byKey.Document;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return CORE_ENTITY_TYPES.byKey.Task;
  }
  if (!documentId) return null;
  return documentId.startsWith("tsk_")
    ? CORE_ENTITY_TYPES.byKey.Task
    : CORE_ENTITY_TYPES.byKey.Document;
}

const migratedBlobExecutors = new WeakMap<SqliteExecutor, Promise<void>>();

/**
 * Idempotently adds the backward-compatible `entity_type TEXT` column to `local_pending_blobs`
 * so task attachments are distinguished from document attachments without modifying
 * `packages/sync-engine` schema initialization.
 */
export async function ensureLocalVaultBlobColumns(executor: SqliteExecutor): Promise<void> {
  let pending = migratedBlobExecutors.get(executor);
  if (!pending) {
    pending = (async () => {
      const columns = await executor.all<{ readonly name?: unknown }>(
        "PRAGMA table_info(local_pending_blobs)",
      );
      if (!columns.some((col) => col.name === "entity_type")) {
        await executor.exec("ALTER TABLE local_pending_blobs ADD COLUMN entity_type TEXT;");
      }
    })().catch((err) => {
      migratedBlobExecutors.delete(executor);
      throw err;
    });
    migratedBlobExecutors.set(executor, pending);
  }
  await pending;
}

export interface LocalVaultBlobRecord {
  readonly attachmentId: string;
  readonly entityType: LocalVaultBlobEntityType | null;
  readonly documentId: string | null;
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly blobStorageRef: string;
  readonly status: string;
  readonly createdAt: string;
}

export type LocalVaultBlobFailureReason = "missing_file" | "hash_mismatch" | "read_error";

export class LocalVaultBlobIntegrityError extends Error {
  readonly code: "BLOB_INTEGRITY_FAILED" | "BLOB_BUDGET_EXCEEDED";
  readonly reason: LocalVaultBlobFailureReason | "budget_exceeded";
  readonly attachmentId: string;

  constructor(
    attachmentId: string,
    reason: LocalVaultBlobFailureReason | "budget_exceeded",
    message: string,
  ) {
    super(message);
    this.name = "LocalVaultBlobIntegrityError";
    this.attachmentId = attachmentId;
    this.reason = reason;
    this.code = reason === "budget_exceeded" ? "BLOB_BUDGET_EXCEEDED" : "BLOB_INTEGRITY_FAILED";
  }
}

export interface LocalVaultFileSystem {
  ensureDir(relativeDir: string): Promise<void>;
  writeBytes(relativePath: string, bytes: Uint8Array): Promise<void>;
  readBytes(relativePath: string): Promise<Uint8Array | null>;
  getSize(relativePath: string): Promise<number | null>;
  exists(relativePath: string): Promise<boolean>;
  rename(fromRelativePath: string, toRelativePath: string): Promise<void>;
  deleteFile(relativePath: string): Promise<void>;
  listFiles(relativeDir: string): Promise<readonly string[]>;
}

interface ExpoFsLike {
  readonly Paths: { readonly document: { readonly uri: string } };
  readonly Directory: new (...parts: readonly (string | { readonly uri: string })[]) => {
    readonly exists: boolean;
    create(options?: { readonly intermediates?: boolean; readonly idempotent?: boolean }): void;
    list(): readonly { readonly name: string }[];
  };
  readonly File: new (...parts: readonly (string | { readonly uri: string })[]) => {
    readonly exists: boolean;
    readonly size: number;
    write(content: Uint8Array): void;
    bytes(): Promise<Uint8Array>;
    move(destination: unknown): void;
    delete(): void;
  };
}

function isExpoFsLike(value: unknown): value is ExpoFsLike {
  if (!value || typeof value !== "object") return false;
  return "Paths" in value && "Directory" in value && "File" in value;
}

function createExpoLocalVaultFileSystem(): LocalVaultFileSystem {
  const loadFs = async (): Promise<ExpoFsLike> => {
    const loaded: unknown = await import("expo-file-system");
    if (!isExpoFsLike(loaded)) {
      throw new Error("expo-file-system runtime unavailable");
    }
    return loaded;
  };
  const resolveParts = (relativePath: string): string[] =>
    relativePath.split("/").filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");

  return {
    async ensureDir(relativeDir: string): Promise<void> {
      const fs = await loadFs();
      const dir = new fs.Directory(fs.Paths.document, ...resolveParts(relativeDir));
      if (!dir.exists) {
        dir.create({ intermediates: true, idempotent: true });
      }
    },
    async writeBytes(relativePath: string, bytes: Uint8Array): Promise<void> {
      const fs = await loadFs();
      const file = new fs.File(fs.Paths.document, ...resolveParts(relativePath));
      file.write(bytes);
    },
    async readBytes(relativePath: string): Promise<Uint8Array | null> {
      const fs = await loadFs();
      const file = new fs.File(fs.Paths.document, ...resolveParts(relativePath));
      if (!file.exists) return null;
      return file.bytes();
    },
    async getSize(relativePath: string): Promise<number | null> {
      const fs = await loadFs();
      const file = new fs.File(fs.Paths.document, ...resolveParts(relativePath));
      if (!file.exists) return null;
      return file.size;
    },
    async exists(relativePath: string): Promise<boolean> {
      const fs = await loadFs();
      const file = new fs.File(fs.Paths.document, ...resolveParts(relativePath));
      return file.exists;
    },
    async rename(fromRelativePath: string, toRelativePath: string): Promise<void> {
      const fs = await loadFs();
      const src = new fs.File(fs.Paths.document, ...resolveParts(fromRelativePath));
      const dst = new fs.File(fs.Paths.document, ...resolveParts(toRelativePath));
      src.move(dst);
    },
    async deleteFile(relativePath: string): Promise<void> {
      const fs = await loadFs();
      const file = new fs.File(fs.Paths.document, ...resolveParts(relativePath));
      if (file.exists) {
        file.delete();
      }
    },
    async listFiles(relativeDir: string): Promise<readonly string[]> {
      const fs = await loadFs();
      const dir = new fs.Directory(fs.Paths.document, ...resolveParts(relativeDir));
      if (!dir.exists) return [];
      return dir.list().map((entry) => entry.name);
    },
  };
}

let tempPartCounter = 0;
let tempFallbackSeed = 0x85ebca6b;

function nextTempRandomHex(): string {
  const cryptoObj = (
    globalThis as {
      readonly crypto?: { readonly getRandomValues?: (array: Uint8Array) => Uint8Array };
    }
  ).crypto;
  if (typeof cryptoObj?.getRandomValues === "function") {
    const buf = new Uint8Array(8);
    cryptoObj.getRandomValues(buf);
    let out = "";
    for (let i = 0; i < buf.length; i += 1) {
      out += (buf[i] ?? 0).toString(16).padStart(2, "0");
    }
    return out;
  }
  tempFallbackSeed ^= Date.now() & 0xffffffff;
  tempFallbackSeed ^= tempPartCounter;
  tempFallbackSeed ^= tempFallbackSeed << 13;
  tempFallbackSeed ^= tempFallbackSeed >>> 17;
  tempFallbackSeed ^= tempFallbackSeed << 5;
  return (tempFallbackSeed >>> 0).toString(16).padStart(8, "0");
}

function nextTempPartName(): string {
  tempPartCounter += 1;
  return `${Date.now().toString(16)}-${tempPartCounter}-${nextTempRandomHex()}.part`;
}

export interface LocalVaultBlobStoreOptions {
  readonly handle: LocalVaultStoreHandle;
  readonly fs?: LocalVaultFileSystem | undefined;
  readonly isWriteAllowed?: (() => boolean) | undefined;
  readonly maxSingleBlobBytes?: number | undefined;
  readonly maxTotalBlobBytes?: number | undefined;
}

export interface PutLocalVaultBlobInput {
  readonly attachmentId: string;
  readonly entityType?: LocalVaultBlobEntityType | null | undefined;
  readonly documentId?: string | null | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly createdAt?: string | undefined;
}

interface PendingBlobRow {
  readonly attachment_id: string;
  readonly entity_type?: string | null | undefined;
  readonly document_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly sha256: string;
  readonly blob_storage_ref: string | null;
  readonly status: string;
  readonly created_at: string;
}

function mapBlobRow(row: PendingBlobRow): LocalVaultBlobRecord {
  return {
    attachmentId: row.attachment_id,
    entityType: inferLocalVaultBlobEntityType(row.entity_type, row.document_id),
    documentId: row.document_id,
    filename: row.filename,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size),
    sha256: row.sha256,
    blobStorageRef: row.blob_storage_ref !== null ? row.blob_storage_ref : "",
    status: row.status,
    createdAt: row.created_at,
  };
}

/**
 * Sidecar content-addressed attachment store for standalone local vaults.
 * Strictly enforces write-ahead ordering:
 *   budget check + sha256 -> write tmp/<uuid>.part -> read back & verify
 *   -> dedupe or atomic rename to attachments/<sha256>
 *   -> single SQLite tx writing `local_pending_blobs` with `blob_storage_ref = "local-fs:..."`
 */
export class LocalVaultBlobStore {
  readonly vaultId: LocalVaultId;
  readonly paths: LocalVaultPaths;
  private readonly handle: LocalVaultStoreHandle;
  private readonly executor: SqliteExecutor;
  private readonly fs: LocalVaultFileSystem;
  private readonly isWriteAllowed: (() => boolean) | undefined;
  private readonly maxSingleBlobBytes: number;
  private readonly maxTotalBlobBytes: number;
  private mutationTail: Promise<void> = Promise.resolve();
  private readonly inFlightTempParts = new Set<string>();
  private closed = false;

  constructor(options: LocalVaultBlobStoreOptions) {
    this.handle = options.handle;
    this.vaultId = options.handle.vaultId;
    this.paths = resolveLocalVaultPaths(this.vaultId);
    this.executor = options.handle.stores.executor;
    this.fs = options.fs ?? createExpoLocalVaultFileSystem();
    this.isWriteAllowed = options.isWriteAllowed;
    this.maxSingleBlobBytes =
      options.maxSingleBlobBytes ?? DEFAULT_LOCAL_VAULT_MAX_SINGLE_BLOB_BYTES;
    this.maxTotalBlobBytes = options.maxTotalBlobBytes ?? DEFAULT_LOCAL_VAULT_MAX_TOTAL_BLOB_BYTES;
  }

  markClosed(): void {
    this.closed = true;
  }

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.mutationTail.then(task, task);
    this.mutationTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private assertWritable(): void {
    if (this.closed) {
      throw new LocalVaultReadOnlyError(
        this.vaultId,
        "VAULT_CLOSED",
        `Local vault "${this.vaultId}" is closed`,
      );
    }
    if (this.handle.readOnlyDueToSchemaMismatch) {
      throw new LocalVaultReadOnlyError(
        this.vaultId,
        "SCHEMA_MISMATCH_READ_ONLY",
        `Local vault "${this.vaultId}" is read-only due to schema mismatch`,
      );
    }
    if (this.handle.isFrozen()) {
      throw new LocalVaultReadOnlyError(
        this.vaultId,
        "VAULT_FROZEN",
        `Local vault "${this.vaultId}" is frozen during migration`,
      );
    }
    if (this.isWriteAllowed && !this.isWriteAllowed()) {
      throw new LocalVaultReadOnlyError(
        this.vaultId,
        "WRITE_FENCED",
        `Local vault "${this.vaultId}" write blocked by session fence`,
      );
    }
  }

  private async verifyFileAtPath(
    relativePath: string,
    expectedByteSize: number,
    expectedSha256: string,
    attachmentId: string,
  ): Promise<Uint8Array> {
    let bytes: Uint8Array | null;
    try {
      bytes = await this.fs.readBytes(relativePath);
    } catch (err) {
      throw new LocalVaultBlobIntegrityError(
        attachmentId,
        "read_error",
        `Failed reading blob "${attachmentId}" at "${relativePath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (bytes === null) {
      throw new LocalVaultBlobIntegrityError(
        attachmentId,
        "missing_file",
        `Sidecar blob file missing for "${attachmentId}" at "${relativePath}"`,
      );
    }
    if (bytes.byteLength !== expectedByteSize) {
      throw new LocalVaultBlobIntegrityError(
        attachmentId,
        "hash_mismatch",
        `Blob byte size mismatch for "${attachmentId}": expected ${expectedByteSize}, got ${bytes.byteLength}`,
      );
    }
    const actualSha = sha256Hex(bytes);
    if (actualSha !== expectedSha256) {
      throw new LocalVaultBlobIntegrityError(
        attachmentId,
        "hash_mismatch",
        `Blob sha256 mismatch for "${attachmentId}": expected ${expectedSha256}, got ${actualSha}`,
      );
    }
    return bytes;
  }

  private async stageAndCommitSidecarFile(
    tmpRelPath: string,
    finalRelPath: string,
    bytes: Uint8Array,
    byteSize: number,
    sha256: string,
    attachmentId: string,
  ): Promise<void> {
    await this.fs.writeBytes(tmpRelPath, bytes);
    try {
      const stagedSize = await this.fs.getSize(tmpRelPath);
      if (stagedSize !== byteSize) {
        throw new LocalVaultBlobIntegrityError(
          attachmentId,
          "hash_mismatch",
          `Staged blob size mismatch for "${attachmentId}": expected ${byteSize}, got ${String(stagedSize)}`,
        );
      }
      await this.verifyFileAtPath(tmpRelPath, byteSize, sha256, attachmentId);

      const finalExists = await this.fs.exists(finalRelPath);
      if (finalExists) {
        let finalValid = false;
        try {
          await this.verifyFileAtPath(finalRelPath, byteSize, sha256, attachmentId);
          finalValid = true;
        } catch (err) {
          if (err instanceof LocalVaultBlobIntegrityError && err.reason === "hash_mismatch") {
            finalValid = false;
          } else {
            throw err;
          }
        }
        if (finalValid) {
          await this.fs.deleteFile(tmpRelPath);
        } else {
          // Self-heal a corrupted final sidecar with the verified staged temp file (`EXT-20`).
          try {
            await this.fs.rename(tmpRelPath, finalRelPath);
          } catch (renameErr) {
            ignoreExpectedError(renameErr, "cleanup_best_effort");
            await this.fs.deleteFile(finalRelPath);
            await this.fs.rename(tmpRelPath, finalRelPath);
          }
        }
      } else {
        await this.fs.rename(tmpRelPath, finalRelPath);
      }
    } catch (err) {
      try {
        await this.fs.deleteFile(tmpRelPath);
      } catch (cleanupErr) {
        ignoreExpectedError(cleanupErr, "cleanup_best_effort");
      }
      throw err;
    }
  }

  putBlob(input: PutLocalVaultBlobInput): Promise<LocalVaultBlobRecord> {
    return this.runExclusive(async () => {
      this.assertWritable();
      await ensureLocalVaultBlobColumns(this.executor);
      const byteSize = input.bytes.byteLength;
      if (byteSize > this.maxSingleBlobBytes) {
        throw new LocalVaultBlobIntegrityError(
          input.attachmentId,
          "budget_exceeded",
          `Blob "${input.attachmentId}" (${byteSize} bytes) exceeds single blob budget ${this.maxSingleBlobBytes}`,
        );
      }
      const sha256 = sha256Hex(input.bytes);
      const existingSameSha = await this.executor.get<{ readonly ok: number }>(
        "SELECT 1 AS ok FROM local_pending_blobs WHERE sha256 = ? LIMIT 1",
        [sha256],
      );
      if (!existingSameSha) {
        const usedRow = await this.executor.get<{ readonly total: number | null }>(
          "SELECT COALESCE(SUM(byte_size), 0) AS total FROM (SELECT DISTINCT sha256, byte_size FROM local_pending_blobs)",
        );
        const usedBytes = Number(usedRow?.total ?? 0);
        if (usedBytes + byteSize > this.maxTotalBlobBytes) {
          throw new LocalVaultBlobIntegrityError(
            input.attachmentId,
            "budget_exceeded",
            `Adding blob "${input.attachmentId}" (${byteSize} bytes) exceeds vault blob budget ${this.maxTotalBlobBytes}`,
          );
        }
      }

      await this.fs.ensureDir(this.paths.tmpDir);
      await this.fs.ensureDir(this.paths.attachmentsDir);

      const tmpName = nextTempPartName();
      const tmpRelPath = `${this.paths.tmpDir}/${tmpName}`;
      const finalRelPath = `${this.paths.attachmentsDir}/${sha256}`;
      this.inFlightTempParts.add(tmpName);
      try {
        await this.stageAndCommitSidecarFile(
          tmpRelPath,
          finalRelPath,
          input.bytes,
          byteSize,
          sha256,
          input.attachmentId,
        );
      } finally {
        this.inFlightTempParts.delete(tmpName);
      }

      const blobStorageRef = formatLocalVaultBlobStorageRef(this.vaultId, sha256);
      const createdAt = input.createdAt ?? new Date().toISOString();
      const targetId = input.documentId ?? null;
      const entityType = targetId ? inferLocalVaultBlobEntityType(input.entityType, targetId) : null;
      await runInLocalVaultTx(this.executor, async (tx) => {
        await tx.run(
          `INSERT INTO local_pending_blobs (
            attachment_id, entity_type, document_id, filename, mime_type, byte_size, sha256,
            bytes_blob, status, created_at, orphaned_at, last_error, blob_storage_ref
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'local_ready', ?, NULL, NULL, ?)
          ON CONFLICT(attachment_id) DO UPDATE SET
            entity_type = excluded.entity_type,
            document_id = excluded.document_id,
            filename = excluded.filename,
            mime_type = excluded.mime_type,
            byte_size = excluded.byte_size,
            sha256 = excluded.sha256,
            bytes_blob = excluded.bytes_blob,
            status = 'local_ready',
            orphaned_at = NULL,
            last_error = NULL,
            blob_storage_ref = excluded.blob_storage_ref`,
          [
            input.attachmentId,
            entityType,
            targetId,
            input.filename,
            input.mimeType,
            byteSize,
            sha256,
            new Uint8Array(0),
            createdAt,
            blobStorageRef,
          ],
        );
      });

      return {
        attachmentId: input.attachmentId,
        entityType,
        documentId: targetId,
        filename: input.filename,
        mimeType: input.mimeType,
        byteSize,
        sha256,
        blobStorageRef,
        status: "local_ready",
        createdAt,
      };
    });
  }

  bindBlobToEntity(
    attachmentId: string,
    entityType: LocalVaultBlobEntityType,
    entityId: string,
  ): Promise<void> {
    return this.runExclusive(async () => {
      this.assertWritable();
      await ensureLocalVaultBlobColumns(this.executor);
      await runInLocalVaultTx(this.executor, async (tx) => {
        const res = await tx.run(
          "UPDATE local_pending_blobs SET entity_type = ?, document_id = ? WHERE attachment_id = ?",
          [entityType, entityId, attachmentId],
        );
        if (res.changes !== 1) {
          throw new LocalVaultBlobIntegrityError(
            attachmentId,
            "missing_file",
            `Cannot bind missing blob "${attachmentId}" to ${entityType} "${entityId}"`,
          );
        }
      });
    });
  }

  bindBlobToDocument(attachmentId: string, documentId: string): Promise<void> {
    return this.bindBlobToEntity(attachmentId, "document", documentId);
  }

  async getBlobRecord(attachmentId: string): Promise<LocalVaultBlobRecord | null> {
    await ensureLocalVaultBlobColumns(this.executor);
    const row = await this.executor.get<PendingBlobRow>(
      `SELECT attachment_id, entity_type, document_id, filename, mime_type, byte_size, sha256,
              blob_storage_ref, status, created_at
       FROM local_pending_blobs WHERE attachment_id = ?`,
      [attachmentId],
    );
    return row ? mapBlobRow(row) : null;
  }

  async listBlobs(): Promise<LocalVaultBlobRecord[]> {
    await ensureLocalVaultBlobColumns(this.executor);
    const rows = await this.executor.all<PendingBlobRow>(
      `SELECT attachment_id, entity_type, document_id, filename, mime_type, byte_size, sha256,
              blob_storage_ref, status, created_at
       FROM local_pending_blobs ORDER BY created_at ASC, attachment_id ASC`,
    );
    return rows.map(mapBlobRow);
  }

  async readVerifiedBlob(attachmentId: string): Promise<{
    readonly record: LocalVaultBlobRecord;
    readonly bytes: Uint8Array;
  }> {
    const record = await this.getBlobRecord(attachmentId);
    if (!record) {
      throw new LocalVaultBlobIntegrityError(
        attachmentId,
        "missing_file",
        `Blob record "${attachmentId}" not found`,
      );
    }
    const parsedRef = parseLocalVaultBlobStorageRef(record.blobStorageRef);
    if (!parsedRef || parsedRef.vaultId !== this.vaultId || parsedRef.sha256 !== record.sha256) {
      throw new LocalVaultBlobIntegrityError(
        attachmentId,
        "read_error",
        `Invalid sidecar storage ref "${record.blobStorageRef}" for blob "${attachmentId}"`,
      );
    }
    const bytes = await this.verifyFileAtPath(
      parsedRef.relativePath,
      record.byteSize,
      record.sha256,
      attachmentId,
    );
    return { record, bytes };
  }

  deleteBlob(attachmentId: string): Promise<void> {
    return this.runExclusive(async () => {
      this.assertWritable();
      const record = await this.getBlobRecord(attachmentId);
      if (!record) return;
      const shouldRemoveFile = await runInLocalVaultTx(this.executor, async (tx) => {
        await tx.run("DELETE FROM local_pending_blobs WHERE attachment_id = ?", [attachmentId]);
        const otherRef = await tx.get<{ readonly ok: number }>(
          "SELECT 1 AS ok FROM local_pending_blobs WHERE sha256 = ? LIMIT 1",
          [record.sha256],
        );
        return !otherRef;
      });
      if (shouldRemoveFile) {
        await this.fs.deleteFile(`${this.paths.attachmentsDir}/${record.sha256}`);
      }
    });
  }

  cleanupOrphanTempParts(): Promise<number> {
    return this.runExclusive(async () => {
      const names = await this.fs.listFiles(this.paths.tmpDir);
      let removed = 0;
      for (const name of names) {
        if (!name.endsWith(".part") || this.inFlightTempParts.has(name)) continue;
        await this.fs.deleteFile(`${this.paths.tmpDir}/${name}`);
        removed += 1;
      }
      return removed;
    });
  }
}
