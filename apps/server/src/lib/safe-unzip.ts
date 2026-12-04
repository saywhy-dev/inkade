import { InkadeError } from "@inkade/core";
import { Unzip, UnzipInflate, type FlateError, type UnzipFile } from "fflate";

/** Budget for a single archive extraction. All limits are mandatory except the optional caps. */
export interface SafeUnzipOptions {
  /** Maximum number of file entries the archive may declare. */
  readonly maxEntries: number;
  /** Maximum number of bytes the archive may inflate to, summed over all entries. */
  readonly maxTotalBytes: number;
  /** Maximum compressed archive size accepted before any parsing happens. */
  readonly maxCompressedBytes?: number | undefined;
  /** Maximum inflated size of one entry. Defaults to `maxTotalBytes`. */
  readonly maxEntryBytes?: number | undefined;
  /** Maximum `originalSize / compressedSize` ratio for entries above the ratio-exempt size. */
  readonly maxCompressionRatio?: number | undefined;
  /** Human readable archive kind used in error messages, e.g. `"ZIP"` or `"DOCX"`. */
  readonly archiveLabel?: string | undefined;
}

export interface SafeUnzipEntry {
  readonly path: string;
  readonly bytes: Uint8Array;
}

const DEFAULT_MAX_COMPRESSED_BYTES = 64 * 1024 * 1024;
// DEFLATE tops out near 1032:1, so this ceiling only rejects physically implausible archives;
// declared per-entry/total byte budgets are what stop a real bomb.
const DEFAULT_MAX_COMPRESSION_RATIO = 1000;
// Small entries are exempt from the ratio ceiling: an all-blank 40 KB note compresses
// past ratio 200 legitimately, while bombs are always far larger than this.
const RATIO_EXEMPT_BYTES = 64 * 1024;
// DEFLATE cannot beat ~1032:1, so a declared size below `compressedSize / 2048` is forged.
const IMPOSSIBLE_RATIO_DIVISOR = 2048;
// Compressed input is fed to the inflater in small slices so one inflate call can emit at
// most ~1 MB, which lets the real-byte accounting below abort a forged header early.
const INPUT_SLICE_BYTES = 1024;

function invalid(message: string): InkadeError {
  return new InkadeError("VALIDATION_ERROR", message);
}

/**
 * Rejects archive entry paths that could escape the extraction root or alias a
 * platform-specific absolute path: traversal, absolute paths, Windows drive prefixes,
 * backslash separators and control characters. A trailing slash marks a directory entry and
 * is judged by the same segment rules; extractors skip those instead of throwing.
 */
export function isSafeArchiveEntryPath(rawPath: string): boolean {
  const path = rawPath.trim().replace(/\/+$/, "");
  if (!path) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  if (path.includes("\\")) return false;
  if (path.startsWith("/")) return false;
  if (/^[a-zA-Z]:/.test(path)) return false;
  return path.split("/").every((segment) => segment && segment !== "." && segment !== "..");
}

/**
 * The single safe ZIP/DOCX decompression primitive in the server.
 *
 * Two independent defenses run for every archive:
 * 1. Before inflating, the declared entry count, compressed size, per-entry size and
 *    compression ratio are checked, and a declared size that DEFLATE could not possibly
 *    produce is rejected.
 * 2. While inflating, the real byte count is accounted per entry and in total against the
 *    declared size and the budgets, so a forged (too small) `originalSize` header aborts
 *    the inflate instead of expanding a zip bomb.
 */
export function safeUnzipEntries(
  bytes: Uint8Array,
  options: SafeUnzipOptions,
): SafeUnzipEntry[] {
  const label = options.archiveLabel?.trim() || "Archive";
  const maxCompressed = options.maxCompressedBytes ?? DEFAULT_MAX_COMPRESSED_BYTES;
  const maxEntryBytes = options.maxEntryBytes ?? options.maxTotalBytes;
  const maxCompressionRatio = options.maxCompressionRatio ?? DEFAULT_MAX_COMPRESSION_RATIO;

  if (bytes.byteLength === 0) {
    throw invalid(`${label} is empty`);
  }
  if (bytes.byteLength > maxCompressed) {
    throw invalid(`${label} compressed size exceeds ${maxCompressed} bytes`);
  }

  const entries: SafeUnzipEntry[] = [];
  let entryCount = 0;
  let totalBytes = 0;
  let entryBytes = 0;
  let declaredEntryBytes = 0;
  let currentPath = "";
  let skipEntry = false;
  let chunks: Uint8Array[] = [];

  const unzip = new Unzip((file: UnzipFile) => {
    entryCount += 1;
    if (entryCount > options.maxEntries) {
      throw invalid(`${label} exceeds maximum ${options.maxEntries} entries`);
    }
    if (!isSafeArchiveEntryPath(file.name)) {
      throw invalid(`${label} contains an unsafe entry path "${file.name}"`);
    }

    const path = file.name.trim();
    const declaredCompressed = file.size;
    const declaredOriginal = file.originalSize;    if (
      typeof declaredCompressed === "number" &&
      typeof declaredOriginal === "number" &&
      declaredCompressed > 0 &&
      declaredOriginal > 0
    ) {
      if (declaredOriginal > maxEntryBytes) {
        throw invalid(
          `${label} entry "${path}" declares an uncompressed size above the ${maxEntryBytes} byte per-entry limit`,
        );
      }
      if (
        declaredCompressed >= IMPOSSIBLE_RATIO_DIVISOR &&
        declaredOriginal * IMPOSSIBLE_RATIO_DIVISOR < declaredCompressed
      ) {
        throw invalid(`${label} entry "${path}" declares an impossible compression ratio`);
      }
      if (
        declaredOriginal > RATIO_EXEMPT_BYTES &&
        declaredOriginal > declaredCompressed * maxCompressionRatio
      ) {
        throw invalid(
          `${label} entry "${path}" exceeds the maximum compression ratio of ${maxCompressionRatio}`,
        );
      }
    }

    currentPath = path;
    skipEntry = path.endsWith("/");
    entryBytes = 0;
    declaredEntryBytes = declaredOriginal ?? 0;
    chunks = [];

    // `final` is the only completion signal: the first entry's data is delivered after
    // `start()` returns, so entries are finalized here rather than right after starting.
    file.ondata = (err: FlateError | null, chunk: Uint8Array, final: boolean) => {
      if (err) {
        throw err instanceof InkadeError ? err : invalid(`${label} archive is corrupt: ${err.message}`);
      }
      if (!chunk || chunk.byteLength === 0) {
        if (final) finishEntry();
        return;
      }

      entryBytes += chunk.byteLength;
      if (declaredEntryBytes > 0 && entryBytes > declaredEntryBytes) {
        throw invalid(
          `${label} entry "${path}" inflated past its declared uncompressed size, refusing the archive`,
        );
      }
      if (entryBytes > maxEntryBytes) {
        throw invalid(
          `${label} entry "${path}" inflated past the ${maxEntryBytes} byte per-entry limit`,
        );
      }
      totalBytes += chunk.byteLength;
      if (totalBytes > options.maxTotalBytes) {
        throw invalid(
          `${label} uncompressed size exceeds ${options.maxTotalBytes} bytes`,
        );
      }
      chunks.push(chunk);
      if (final) finishEntry();
    };

    file.start();
  });

  function finishEntry(): void {
    // Directory entries carry no payload; they still go through the byte accounting above.
    if (skipEntry) {
      chunks = [];
      return;
    }
    const entry = new Uint8Array(entryBytes);
    let offset = 0;
    for (const chunk of chunks) {
      entry.set(chunk, offset);
      offset += chunk.byteLength;
    }
    entries.push({ path: currentPath, bytes: entry });
    chunks = [];
  }

  unzip.register(UnzipInflate);
  try {
    for (let offset = 0; offset < bytes.byteLength; offset += INPUT_SLICE_BYTES) {
      const end = Math.min(offset + INPUT_SLICE_BYTES, bytes.byteLength);
      unzip.push(bytes.subarray(offset, end), end === bytes.byteLength);
    }
  } catch (err) {
    throw err instanceof InkadeError
      ? err
      : invalid(`${label} archive is corrupt: ${err instanceof Error ? err.message : String(err)}`);
  }

  return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
