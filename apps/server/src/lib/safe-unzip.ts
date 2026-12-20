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
// High compression ratios above 64 KiB are classic zip bombs; legitimate compressed prose and
// structured exports stay well below 100:1 while per-entry/total byte caps bound worst-case memory.
const DEFAULT_MAX_COMPRESSION_RATIO = 100;
// Small entries are exempt from the ratio ceiling: an all-blank 40 KB note compresses
// past ratio 200 legitimately, while bombs are always far larger than this.
const RATIO_EXEMPT_BYTES = 64 * 1024;
// DEFLATE cannot beat ~1032:1, so a declared size below `compressedSize / 2048` is forged.
const IMPOSSIBLE_RATIO_DIVISOR = 2048;
// Compressed input is fed to the inflater in small slices so one inflate call can emit at
// most ~1 MB, which lets the real-byte accounting below abort a forged header early.
const INPUT_SLICE_BYTES = 1024;
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_EOCD_MIN_BYTES = 22;
const ZIP_MAX_COMMENT_BYTES = 0xffff;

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
interface UnzipLimits {
  readonly label: string;
  readonly compressedBytes: number;
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  readonly maxEntryBytes: number;
  readonly maxCompressionRatio: number;
}

/** Mutable cursor shared between the entry-header and data callbacks of one extraction. */
interface ExtractionState {
  entries: SafeUnzipEntry[];
  entryCount: number;
  declaredTotalBytes: number;
  totalBytes: number;
  entryBytes: number;
  declaredEntryBytes: number;
  currentPath: string;
  skipEntry: boolean;
  chunks: Uint8Array[];
}

/** Verifies the ZIP end-of-central-directory record so a truncated header cannot parse as empty. */
function hasValidZipEndOfCentralDirectory(bytes: Uint8Array): boolean {
  if (bytes.byteLength < ZIP_EOCD_MIN_BYTES) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const searchStart = Math.max(
    0,
    bytes.byteLength - (ZIP_EOCD_MIN_BYTES + ZIP_MAX_COMMENT_BYTES),
  );
  for (let offset = bytes.byteLength - ZIP_EOCD_MIN_BYTES; offset >= searchStart; offset--) {
    if (view.getUint32(offset, true) !== ZIP_EOCD_SIGNATURE) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + ZIP_EOCD_MIN_BYTES + commentLength !== bytes.byteLength) continue;
    const centralDirectorySize = view.getUint32(offset + 12, true);
    const centralDirectoryOffset = view.getUint32(offset + 16, true);
    if (centralDirectoryOffset + centralDirectorySize <= offset) return true;
  }
  return false;
}

/** Rejects empty input, truncated archives, and archives larger than the compressed-size ceiling. */
function assertArchiveEnvelope(bytes: Uint8Array, maxCompressed: number, label: string): void {
  if (bytes.byteLength === 0) {
    throw invalid(`${label} is empty`);
  }
  if (bytes.byteLength > maxCompressed) {
    throw invalid(`${label} compressed size exceeds ${maxCompressed} bytes`);
  }
  if (!hasValidZipEndOfCentralDirectory(bytes)) {
    throw invalid(`${label} archive is corrupt`);
  }
}

/**
 * Checks the sizes declared in one entry's header before any of its data inflates: per-entry byte
 * budget, physically impossible DEFLATE ratios, and the configured compression-ratio ceiling.
 */
function assertDeclaredEntryLimits(
  file: UnzipFile,
  path: string,
  state: ExtractionState,
  limits: UnzipLimits,
): void {
  const declaredCompressed = file.size;
  const declaredOriginal = file.originalSize;
  if (typeof declaredOriginal === "number" && declaredOriginal > 0) {
    if (declaredOriginal > limits.maxEntryBytes) {
      throw invalid(
        `${limits.label} entry "${path}" declares an uncompressed size above the ${limits.maxEntryBytes} byte per-entry limit`,
      );
    }
    state.declaredTotalBytes += declaredOriginal;
    if (state.declaredTotalBytes > limits.maxTotalBytes) {
      throw invalid(
        `${limits.label} declared uncompressed size exceeds ${limits.maxTotalBytes} bytes`,
      );
    }
  }
  if (
    typeof declaredCompressed !== "number" ||
    typeof declaredOriginal !== "number" ||
    declaredCompressed <= 0 ||
    declaredOriginal <= 0
  ) {
    return;
  }
  if (
    declaredCompressed >= IMPOSSIBLE_RATIO_DIVISOR &&
    declaredOriginal * IMPOSSIBLE_RATIO_DIVISOR < declaredCompressed
  ) {
    throw invalid(`${limits.label} entry "${path}" declares an impossible compression ratio`);
  }
  if (
    declaredOriginal > RATIO_EXEMPT_BYTES &&
    declaredOriginal > declaredCompressed * limits.maxCompressionRatio
  ) {
    throw invalid(
      `${limits.label} entry "${path}" exceeds the maximum compression ratio of ${limits.maxCompressionRatio}`,
    );
  }
}

/** Pushes the fully assembled entry (unless it was a directory) and resets the per-entry buffers. */
function finishEntry(state: ExtractionState): void {
  // Directory entries carry no payload; they still go through the byte accounting above.
  if (state.skipEntry) {
    state.chunks = [];
    return;
  }
  const entry = new Uint8Array(state.entryBytes);
  let offset = 0;
  for (const chunk of state.chunks) {
    entry.set(chunk, offset);
    offset += chunk.byteLength;
  }
  state.entries.push({ path: state.currentPath, bytes: entry });
  state.chunks = [];
}

/**
 * Builds the per-entry `ondata` callback: accounts the real bytes of every inflated chunk against
 * the declared size and both budgets, so a forged header aborts before a zip bomb expands.
 */
function createEntryDataHandler(
  state: ExtractionState,
  limits: UnzipLimits,
  path: string,
): (err: FlateError | null, chunk: Uint8Array, final: boolean) => void {
  return (err, chunk, final) => {
    if (err) {
      throw err instanceof InkadeError
        ? err
        : invalid(`${limits.label} archive is corrupt: ${err.message}`);
    }
    if (!chunk || chunk.byteLength === 0) {
      if (final) finishEntry(state);
      return;
    }

    state.entryBytes += chunk.byteLength;
    if (state.declaredEntryBytes > 0 && state.entryBytes > state.declaredEntryBytes) {
      throw invalid(
        `${limits.label} entry "${path}" inflated past its declared uncompressed size, refusing the archive`,
      );
    }
    if (state.entryBytes > limits.maxEntryBytes) {
      throw invalid(
        `${limits.label} entry "${path}" inflated past the ${limits.maxEntryBytes} byte per-entry limit`,
      );
    }
    state.totalBytes += chunk.byteLength;
    if (state.totalBytes > limits.maxTotalBytes) {
      throw invalid(`${limits.label} uncompressed size exceeds ${limits.maxTotalBytes} bytes`);
    }
    if (
      state.totalBytes > RATIO_EXEMPT_BYTES &&
      state.totalBytes > limits.compressedBytes * limits.maxCompressionRatio
    ) {
      throw invalid(
        `${limits.label} aggregate compression ratio exceeds the maximum of ${limits.maxCompressionRatio}`,
      );
    }
    state.chunks.push(chunk);
    if (final) finishEntry(state);
  };
}

/** Builds the entry-start callback: validates count, path and declared sizes, then starts inflate. */
function createEntryHandler(
  state: ExtractionState,
  limits: UnzipLimits,
): (file: UnzipFile) => void {
  return (file) => {
    state.entryCount += 1;
    if (state.entryCount > limits.maxEntries) {
      throw invalid(`${limits.label} exceeds maximum ${limits.maxEntries} entries`);
    }
    if (!isSafeArchiveEntryPath(file.name)) {
      throw invalid(`${limits.label} contains an unsafe entry path "${file.name}"`);
    }

    const path = file.name.trim();
    assertDeclaredEntryLimits(file, path, state, limits);

    state.currentPath = path;
    state.skipEntry = path.endsWith("/");
    state.entryBytes = 0;
    state.declaredEntryBytes = file.originalSize ?? 0;
    state.chunks = [];

    // `final` is the only completion signal: the first entry's data is delivered after
    // `start()` returns, so entries are finalized here rather than right after starting.
    file.ondata = createEntryDataHandler(state, limits, path);
    file.start();
  };
}

/** Feeds the compressed archive to the inflater in bounded slices, normalizing corrupt errors. */
function inflateArchive(unzip: Unzip, bytes: Uint8Array, label: string): void {
  try {
    for (let offset = 0; offset < bytes.byteLength; offset += INPUT_SLICE_BYTES) {
      const end = Math.min(offset + INPUT_SLICE_BYTES, bytes.byteLength);
      unzip.push(bytes.subarray(offset, end), end === bytes.byteLength);
    }
  } catch (err) {
    throw err instanceof InkadeError
      ? err
      : invalid(
          `${label} archive is corrupt: ${err instanceof Error ? err.message : String(err)}`,
        );
  }
}

export function safeUnzipEntries(
  bytes: Uint8Array,
  options: SafeUnzipOptions,
): SafeUnzipEntry[] {
  const label = options.archiveLabel?.trim() || "Archive";
  const maxCompressed = options.maxCompressedBytes ?? DEFAULT_MAX_COMPRESSED_BYTES;
  const limits: UnzipLimits = {
    label,
    compressedBytes: bytes.byteLength,
    maxEntries: options.maxEntries,
    maxTotalBytes: options.maxTotalBytes,
    maxEntryBytes: options.maxEntryBytes ?? options.maxTotalBytes,
    maxCompressionRatio: options.maxCompressionRatio ?? DEFAULT_MAX_COMPRESSION_RATIO,
  };

  assertArchiveEnvelope(bytes, maxCompressed, label);

  const state: ExtractionState = {
    entries: [],
    entryCount: 0,
    declaredTotalBytes: 0,
    totalBytes: 0,
    entryBytes: 0,
    declaredEntryBytes: 0,
    currentPath: "",
    skipEntry: false,
    chunks: [],
  };

  const unzip = new Unzip(createEntryHandler(state, limits));
  unzip.register(UnzipInflate);
  inflateArchive(unzip, bytes, label);

  return state.entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
