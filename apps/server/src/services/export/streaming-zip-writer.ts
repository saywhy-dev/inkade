import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, rm, type FileHandle } from "node:fs/promises";
import { posix } from "node:path";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import {
  IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
  IMPORT_ARCHIVE_MAX_ENTRIES,
  IMPORT_ARCHIVE_MAX_TOTAL_BYTES,
  INKADE_ERROR_CODES,
  InkadeError,
  type AttachmentRecord,
  type WorkspaceAttachmentMissingReason,
} from "@inkade/core";
import type { ResolvedBlobHandle } from "../blob/object-store.ts";
import { createPrivateExportTempPath } from "./temp-file-stream.ts";

const STREAM_CHUNK_BYTES = 64 * 1024;
const DEFAULT_DEFLATE_LEVEL = 6 as const;

const STORE_ONLY_EXTENSIONS: ReadonlySet<string> = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".gif",
  ".pdf",
  ".zip",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".zst",
  ".7z",
  ".mp4",
  ".webm",
  ".mov",
  ".mp3",
  ".aac",
  ".ogg",
  ".opus",
  ".flac",
  ".m4a",
  ".woff",
  ".woff2",
  ".docx",
  ".xlsx",
  ".pptx",
]);

const STORE_ONLY_MIME_PREFIXES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/gif",
  "application/pdf",
  "application/zip",
  "application/gzip",
  "application/x-gzip",
  "video/mp4",
  "video/webm",
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/opus",
  "audio/flac",
  "application/vnd.openxmlformats-officedocument.",
];

export interface ZipEntryMetadata {
  readonly filename?: string | undefined;
  readonly mimeType?: string | undefined;
}

export interface ExportTotalByteBudget {
  readonly currentUncompressedBytes: number;
  readonly maxTotalBytes: number;
}

/**
 * Selects Store-only (level 0 `ZipPassThrough`) for already-compressed binary formats so large
 * media/archives incur zero CPU and deflate-buffer overhead, and `ZipDeflate` for text/JSON.
 */
function shouldStoreUncompressed(
  entryPath: string,
  metadata?: ZipEntryMetadata,
): boolean {
  const pathExt = posix.extname(entryPath).toLowerCase();
  if (STORE_ONLY_EXTENSIONS.has(pathExt)) return true;
  if (metadata?.filename) {
    const fileExt = posix.extname(metadata.filename).toLowerCase();
    if (STORE_ONLY_EXTENSIONS.has(fileExt)) return true;
  }
  if (metadata?.mimeType) {
    const mime = metadata.mimeType.toLowerCase();
    if (STORE_ONLY_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) return true;
  }
  return false;
}

export interface StreamingZipWriterOptions {
  readonly filePath: string;
  readonly maxEntries?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
  readonly maxCompressedBytes?: number | undefined;
  /** Deterministic entry mtime (e.g. workspace snapshot timestamp) for reproducible archives. */
  readonly entryMtime?: Date | undefined;
}

async function writeAllToHandle(handle: FileHandle, bytes: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset);
    if (bytesWritten <= 0) {
      throw new InkadeError("INTERNAL_ERROR", "Short write while streaming ZIP archive");
    }
    offset += bytesWritten;
  }
}

/**
 * Sequential streaming ZIP writer backed by `fflate.Zip` writing incrementally to a private
 * `0600` temp file with strict entry, uncompressed-byte, and compressed-byte budget enforcement.
 */
export class StreamingZipWriter {
  readonly filePath: string;
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly maxCompressedBytes: number;
  private readonly entryMtime: Date | undefined;
  private readonly encoder = new TextEncoder();
  private readonly pendingChunks: Uint8Array[] = [];
  private readonly zip: Zip;
  private handle: FileHandle | null = null;
  private entryCount = 0;
  private uncompressedBytes = 0;
  private compressedBytes = 0;
  private callbackError: Error | null = null;
  private finished = false;
  private cleaned = false;

  private constructor(
    handle: FileHandle,
    options: StreamingZipWriterOptions,
  ) {
    this.handle = handle;
    this.filePath = options.filePath;
    this.maxEntries = options.maxEntries ?? IMPORT_ARCHIVE_MAX_ENTRIES;
    this.maxTotalBytes = options.maxTotalBytes ?? IMPORT_ARCHIVE_MAX_TOTAL_BYTES;
    this.maxCompressedBytes = options.maxCompressedBytes ?? IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES;
    this.entryMtime = options.entryMtime;
    this.zip = new Zip((err, chunk) => {
      if (err) {
        this.callbackError = err instanceof Error ? err : new Error(String(err));
        return;
      }
      if (!chunk || chunk.byteLength === 0 || this.callbackError !== null) return;
      this.compressedBytes += chunk.byteLength;
      if (this.compressedBytes > this.maxCompressedBytes) {
        this.callbackError = new InkadeError(
          "VALIDATION_ERROR",
          `Workspace export compressed size (${this.compressedBytes} bytes) exceeds the single-ZIP import budget of ${this.maxCompressedBytes}; use scoped export or SQLite backup.`,
          {
            compressedBytes: this.compressedBytes,
            maxCompressedBytes: this.maxCompressedBytes,
          },
        );
        return;
      }
      this.pendingChunks.push(chunk);
    });
  }

  static async create(options: StreamingZipWriterOptions): Promise<StreamingZipWriter> {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
    const handle = await open(options.filePath, flags, 0o600);
    return new StreamingZipWriter(handle, options);
  }

  getUncompressedBytes(): number {
    return this.uncompressedBytes;
  }

  getRemainingTotalBytes(): number {
    return Math.max(0, this.maxTotalBytes - this.uncompressedBytes);
  }

  getTotalByteBudget(): ExportTotalByteBudget {
    return {
      currentUncompressedBytes: this.uncompressedBytes,
      maxTotalBytes: this.maxTotalBytes,
    };
  }

  private assertCanAddEntry(expectedBytes: number): void {
    if (this.entryCount + 1 > this.maxEntries) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Workspace export has ${this.entryCount + 1} archive entries, exceeding the single-ZIP import budget of ${this.maxEntries}; use scoped export or SQLite backup.`,
        { entryCount: this.entryCount + 1, maxEntries: this.maxEntries },
      );
    }
    if (this.uncompressedBytes + expectedBytes > this.maxTotalBytes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Workspace export totals ${this.uncompressedBytes + expectedBytes} uncompressed bytes, exceeding the single-ZIP import budget of ${this.maxTotalBytes}; use scoped export or SQLite backup.`,
        {
          uncompressedBytes: this.uncompressedBytes + expectedBytes,
          maxTotalBytes: this.maxTotalBytes,
        },
      );
    }
  }

  private beginEntry(entryPath: string, metadata?: ZipEntryMetadata): ZipPassThrough | ZipDeflate {
    this.assertCanAddEntry(0);
    this.entryCount += 1;
    const entry = shouldStoreUncompressed(entryPath, metadata)
      ? new ZipPassThrough(entryPath)
      : new ZipDeflate(entryPath, {
          level: DEFAULT_DEFLATE_LEVEL,
          ...(this.entryMtime !== undefined ? { mtime: this.entryMtime } : {}),
        });
    if (this.entryMtime !== undefined) {
      entry.mtime = this.entryMtime;
    }
    this.zip.add(entry);
    return entry;
  }

  private accountUncompressedBytes(addedBytes: number): void {
    this.uncompressedBytes += addedBytes;
    if (this.uncompressedBytes > this.maxTotalBytes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Workspace export totals ${this.uncompressedBytes} uncompressed bytes, exceeding the single-ZIP import budget of ${this.maxTotalBytes}; use scoped export or SQLite backup.`,
        { uncompressedBytes: this.uncompressedBytes, maxTotalBytes: this.maxTotalBytes },
      );
    }
  }

  private async flushPending(): Promise<void> {
    if (this.callbackError !== null) {
      this.pendingChunks.length = 0;
      throw this.callbackError;
    }
    const active = this.handle;
    if (active === null) {
      throw new InkadeError("INTERNAL_ERROR", "ZIP writer handle is already closed");
    }
    while (this.pendingChunks.length > 0) {
      const chunk = this.pendingChunks.shift();
      if (chunk && chunk.byteLength > 0) {
        await writeAllToHandle(active, chunk);
      }
    }
  }

  async addBytesEntry(
    entryPath: string,
    bytes: Uint8Array,
    metadata?: ZipEntryMetadata,
  ): Promise<void> {
    this.assertCanAddEntry(bytes.byteLength);
    const entry = this.beginEntry(entryPath, metadata);
    if (bytes.byteLength === 0) {
      entry.push(bytes, true);
      await this.flushPending();
      return;
    }
    let offset = 0;
    while (offset < bytes.byteLength) {
      const end = Math.min(offset + STREAM_CHUNK_BYTES, bytes.byteLength);
      const slice = bytes.subarray(offset, end);
      this.accountUncompressedBytes(slice.byteLength);
      entry.push(slice, end === bytes.byteLength);
      await this.flushPending();
      offset = end;
    }
  }

  async addTextEntry(entryPath: string, text: string): Promise<void> {
    await this.addBytesEntry(entryPath, this.encoder.encode(text));
  }

  async addFileHandleEntry(
    entryPath: string,
    sourceHandle: FileHandle,
    byteSize: number,
    metadata?: ZipEntryMetadata,
  ): Promise<void> {
    this.assertCanAddEntry(byteSize);
    const entry = this.beginEntry(entryPath, metadata);
    if (byteSize === 0) {
      entry.push(new Uint8Array(0), true);
      await this.flushPending();
      return;
    }
    const buffer = new Uint8Array(Math.min(STREAM_CHUNK_BYTES, byteSize));
    let position = 0;
    while (position < byteSize) {
      const toRead = Math.min(buffer.byteLength, byteSize - position);
      const { bytesRead } = await sourceHandle.read(buffer, 0, toRead, position);
      if (bytesRead <= 0) {
        throw new InkadeError(
          "INTERNAL_ERROR",
          `Staged attachment truncated while writing "${entryPath}" (${position}/${byteSize} bytes)`,
        );
      }
      position += bytesRead;
      this.accountUncompressedBytes(bytesRead);
      const slice = buffer.subarray(0, bytesRead);
      entry.push(slice, position === byteSize);
      await this.flushPending();
    }
  }

  async finish(): Promise<{ readonly filePath: string; readonly byteLength: number }> {
    if (this.finished) {
      return { filePath: this.filePath, byteLength: this.compressedBytes };
    }
    this.zip.end();
    await this.flushPending();
    const active = this.handle;
    this.handle = null;
    if (active !== null) {
      await active.close();
    }
    this.finished = true;
    return { filePath: this.filePath, byteLength: this.compressedBytes };
  }

  async abortAndCleanup(): Promise<void> {
    if (this.cleaned) return;
    this.cleaned = true;
    this.pendingChunks.length = 0;
    this.zip.terminate();
    try {
      if (this.handle !== null) {
        const active = this.handle;
        this.handle = null;
        await active.close();
      }
    } finally {
      if (!this.finished) {
        await rm(this.filePath, { force: true });
      }
    }
  }
}

export type VerifiedAttachmentStageResult =
  | {
      readonly ok: true;
      readonly attachment: AttachmentRecord;
      readonly byteSize: number;
      readonly sha256: string;
      readonly stageHandle: FileHandle;
    }
  | {
      readonly ok: false;
      readonly reason: WorkspaceAttachmentMissingReason;
    };

/** Classifies a blob open/read error into a closed manifest missing reason. */
export function classifyAttachmentStreamFailure(err: unknown): WorkspaceAttachmentMissingReason {
  if (err instanceof InkadeError && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
    return "missing_file";
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/SHA-256/i.test(message)) return "hash_mismatch";
  if (/missing on disk/i.test(message)) return "missing_file";
  return "read_error";
}

function isBudgetExceededError(err: unknown): boolean {
  return (
    err instanceof InkadeError &&
    err.code === INKADE_ERROR_CODES.byKey.ValidationError &&
    typeof err.details === "object" &&
    err.details !== null &&
    ("maxTotalBytes" in err.details || "maxEntries" in err.details || "maxCompressedBytes" in err.details)
  );
}

/**
 * Reuses a single private `0600` staging file across all exported attachments so each blob is
 * streamed chunk-by-chunk, hashed with SHA-256, and size-verified BEFORE entering the ZIP stream.
 * Corrupted or truncated streams never pollute the ZIP archive.
 */
export class AttachmentStageSession {
  private readonly stagePath: string;
  private stageHandle: FileHandle | null = null;

  constructor(tempDir: string) {
    this.stagePath = createPrivateExportTempPath(tempDir, "inkade-stage", ".bin");
  }

  private async ensureHandle(): Promise<FileHandle> {
    if (this.stageHandle !== null) return this.stageHandle;
    const flags = constants.O_RDWR | constants.O_CREAT | constants.O_EXCL;
    this.stageHandle = await open(this.stagePath, flags, 0o600);
    return this.stageHandle;
  }

  async stageFromBlobHandle(
    resolved: ResolvedBlobHandle,
    budgetOrMaxAllowedBytes: number | ExportTotalByteBudget,
  ): Promise<VerifiedAttachmentStageResult> {
    const budget: ExportTotalByteBudget =
      typeof budgetOrMaxAllowedBytes === "number"
        ? { currentUncompressedBytes: 0, maxTotalBytes: budgetOrMaxAllowedBytes }
        : budgetOrMaxAllowedBytes;
    const maxAllowedTotalBytes = Math.max(
      0,
      budget.maxTotalBytes - budget.currentUncompressedBytes,
    );
    const { attachment, storageKey, store, head } = resolved;
    if (head.size !== attachment.byteSize) {
      return { ok: false, reason: "byte_size_mismatch" };
    }
    if (head.size > maxAllowedTotalBytes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Workspace export exceeds the single-ZIP import budget of ${budget.maxTotalBytes} uncompressed bytes; use scoped export or SQLite backup.`,
        {
          uncompressedBytes: budget.currentUncompressedBytes + head.size,
          maxTotalBytes: budget.maxTotalBytes,
        },
      );
    }

    const streamResult = await store.openReadStream(storageKey);
    if (streamResult === null) {
      return { ok: false, reason: "missing_file" };
    }

    const handle = await this.ensureHandle();
    await handle.truncate(0);
    const hash = createHash("sha256");
    const reader = streamResult.stream.getReader();
    let bytesWritten = 0;
    let reachedEof = false;

    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) {
          reachedEof = true;
          break;
        }
        const chunk = next.value;
        if (!chunk || chunk.byteLength === 0) continue;
        if (bytesWritten + chunk.byteLength > attachment.byteSize) {
          return { ok: false, reason: "byte_size_mismatch" };
        }
        hash.update(chunk);
        let offset = 0;
        while (offset < chunk.byteLength) {
          const { bytesWritten: writtenNow } = await handle.write(
            chunk,
            offset,
            chunk.byteLength - offset,
            bytesWritten + offset,
          );
          if (writtenNow <= 0) {
            throw new InkadeError("INTERNAL_ERROR", "Short write to attachment stage file");
          }
          offset += writtenNow;
        }
        bytesWritten += chunk.byteLength;
      }
    } catch (err) {
      if (isBudgetExceededError(err)) throw err;
      console.warn("Attachment stream stage failed:", attachment.id, err);
      return { ok: false, reason: classifyAttachmentStreamFailure(err) };
    } finally {
      if (!reachedEof) {
        await reader.cancel().then(undefined, () => undefined);
      }
      reader.releaseLock();
    }

    if (bytesWritten !== attachment.byteSize) {
      return { ok: false, reason: "byte_size_mismatch" };
    }
    const sha256 = hash.digest("hex");
    if (sha256 !== attachment.sha256) {
      return { ok: false, reason: "hash_mismatch" };
    }
    return {
      ok: true,
      attachment,
      byteSize: bytesWritten,
      sha256,
      stageHandle: handle,
    };
  }

  async close(): Promise<void> {
    try {
      if (this.stageHandle !== null) {
        const active = this.stageHandle;
        this.stageHandle = null;
        await active.close();
      }
    } finally {
      await rm(this.stagePath, { force: true });
    }
  }
}
