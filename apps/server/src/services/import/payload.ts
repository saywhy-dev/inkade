import { lstatSync, readFileSync } from "node:fs";
import { basename, extname, posix } from "node:path";
import {
  decodeStrictBase64,
  IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
  IMPORT_ARCHIVE_MAX_COMPRESSION_RATIO,
  IMPORT_ARCHIVE_MAX_ENTRIES,
  IMPORT_ARCHIVE_MAX_NESTING_DEPTH,
  IMPORT_ARCHIVE_MAX_TOTAL_BYTES,
  IMPORT_ARCHIVE_RATIO_EXEMPT_BYTES,
  IMPORT_FORMATS,
  InkadeError,
  type ImportFormat,
} from "@inkade/core";
import { safeUnzipEntries } from "../../lib/safe-unzip.ts";
import type { InternalImportPreviewInput, ZipEntryFile } from "./types.ts";

export interface ExtractZipOptions {
  readonly maxEntries?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
  readonly maxCompressedBytes?: number | undefined;
  readonly maxNestingDepth?: number | undefined;
  readonly maxCompressionRatio?: number | undefined;
  readonly expandNestedZips?: boolean | undefined;
}

interface ZipExtractionBudget {
  remainingEntries: number;
  remainingBytes: number;
  expandedTotalBytes: number;
  readonly initialCompressedBytes: number;
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  readonly maxCompressedBytes: number;
  readonly maxNestingDepth: number;
  readonly maxCompressionRatio: number;
}

function isZipBytes(bytes: Uint8Array, filename?: string): boolean {
  if (bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    return true;
  }
  return Boolean(filename && filename.toLowerCase().endsWith(".zip"));
}

function isIgnoredArchiveEntry(path: string): boolean {
  return (
    path.startsWith("__MACOSX/") ||
    path.includes("/__MACOSX/") ||
    path.startsWith(".obsidian/") ||
    path.includes("/.obsidian/") ||
    path.startsWith(".trash/") ||
    path.includes("/.trash/")
  );
}

function createZipBudget(
  options: ExtractZipOptions | undefined,
  initialCompressedBytes: number,
): ZipExtractionBudget {
  const maxEntries = options?.maxEntries ?? IMPORT_ARCHIVE_MAX_ENTRIES;
  const maxTotalBytes = options?.maxTotalBytes ?? IMPORT_ARCHIVE_MAX_TOTAL_BYTES;
  const maxCompressedBytes = options?.maxCompressedBytes ?? IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES;
  const maxNestingDepth = options?.maxNestingDepth ?? IMPORT_ARCHIVE_MAX_NESTING_DEPTH;
  const maxCompressionRatio = options?.maxCompressionRatio ?? IMPORT_ARCHIVE_MAX_COMPRESSION_RATIO;
  return {
    remainingEntries: maxEntries,
    remainingBytes: maxTotalBytes,
    expandedTotalBytes: 0,
    initialCompressedBytes,
    maxEntries,
    maxTotalBytes,
    maxCompressedBytes,
    maxNestingDepth,
    maxCompressionRatio,
  };
}

function recordExpandedBytes(budget: ZipExtractionBudget, byteLength: number): void {
  budget.remainingBytes -= byteLength;
  budget.expandedTotalBytes += byteLength;
  if (
    budget.initialCompressedBytes > 0 &&
    budget.expandedTotalBytes > IMPORT_ARCHIVE_RATIO_EXEMPT_BYTES &&
    budget.expandedTotalBytes > budget.initialCompressedBytes * budget.maxCompressionRatio
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `ZIP archive expanded past the maximum compression ratio of ${budget.maxCompressionRatio}`,
    );
  }
}

function expandEntriesRecursive(
  entries: readonly ZipEntryFile[],
  prefix: string,
  depth: number,
  expandNestedZips: boolean,
  budget: ZipExtractionBudget,
): ZipEntryFile[] {
  const out: ZipEntryFile[] = [];

  for (const entry of entries) {
    if (isIgnoredArchiveEntry(entry.path)) continue;
    const fullPath = prefix ? posix.join(prefix, entry.path) : entry.path;

    if (expandNestedZips && extname(entry.path).toLowerCase() === ".zip") {
      if (depth >= budget.maxNestingDepth) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Nested ZIP "${fullPath}" exceeds maximum nesting depth of ${budget.maxNestingDepth}`,
        );
      }
      if (budget.remainingEntries <= 0) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Nested ZIP "${fullPath}" exceeds cumulative ${budget.maxEntries} entry limit`,
        );
      }
      if (budget.remainingBytes <= 0) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Nested ZIP "${fullPath}" exceeds cumulative ${budget.maxTotalBytes} byte limit`,
        );
      }
      const nestedEntries = safeUnzipEntries(entry.bytes, {
        maxEntries: budget.remainingEntries,
        maxTotalBytes: budget.remainingBytes,
        maxCompressedBytes: budget.maxCompressedBytes,
        maxCompressionRatio: budget.maxCompressionRatio,
        archiveLabel: `Nested ZIP "${fullPath}"`,
      });
      budget.remainingEntries -= nestedEntries.length;
      for (const nested of nestedEntries) {
        recordExpandedBytes(budget, nested.bytes.byteLength);
      }
      const nestedPrefix = fullPath.replace(/\.zip$/i, "");
      out.push(
        ...expandEntriesRecursive(
          nestedEntries,
          nestedPrefix,
          depth + 1,
          true,
          budget,
        ),
      );
      continue;
    }

    out.push({ path: fullPath, bytes: entry.bytes });
  }

  return out;
}

/** Unzips with shared entry/byte/depth budgets and drops editor metadata folders. */
export function extractZipEntries(
  bytes: Uint8Array,
  options?: ExtractZipOptions,
): ZipEntryFile[] {
  const budget = createZipBudget(options, bytes.byteLength);
  const entries = safeUnzipEntries(bytes, {
    maxEntries: budget.remainingEntries,
    maxTotalBytes: budget.remainingBytes,
    maxCompressedBytes: budget.maxCompressedBytes,
    maxCompressionRatio: budget.maxCompressionRatio,
    archiveLabel: "ZIP",
  });
  budget.remainingEntries -= entries.length;
  for (const entry of entries) {
    recordExpandedBytes(budget, entry.bytes.byteLength);
  }

  return expandEntriesRecursive(
    entries,
    "",
    0,
    Boolean(options?.expandNestedZips),
    budget,
  );
}

/**
 * Expands any nested `.zip` entries in an already-unpacked entry list (used when
 * Notion bundle parsing is invoked directly with raw archive entries).
 */
export function expandNestedZipEntries(
  entries: readonly ZipEntryFile[],
  options?: Omit<ExtractZipOptions, "expandNestedZips">,
): ZipEntryFile[] {
  const hasNestedZip = entries.some((entry) => extname(entry.path).toLowerCase() === ".zip");
  if (!hasNestedZip) {
    return entries.filter((entry) => !isIgnoredArchiveEntry(entry.path));
  }
  const initialBytes = entries.reduce((sum, entry) => sum + entry.bytes.byteLength, 0);
  const budget = createZipBudget(options, initialBytes);
  budget.remainingEntries -= entries.length;
  for (const entry of entries) {
    budget.remainingBytes -= entry.bytes.byteLength;
  }
  return expandEntriesRecursive(entries, "", 0, true, budget);
}

function decodeBinaryPayload(
  bytes: Uint8Array,
  filename: string,
): {
  readonly bytes: Uint8Array;
  readonly text: string | null;
  readonly filename: string;
} {
  if (bytes.byteLength > IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Import file size (${bytes.byteLength} bytes) exceeds maximum ${IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES} bytes`,
    );
  }
  return {
    bytes,
    text: isZipBytes(bytes, filename)
      ? null
      : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"),
    filename,
  };
}

function decodePayload(input: InternalImportPreviewInput): {
  readonly bytes: Uint8Array | null;
  readonly text: string | null;
  readonly filename: string;
} {
  const filename = input.filename?.trim() || "import";
  if (input.payloadFilePath !== undefined) {
    const stat = lstatSync(input.payloadFilePath);
    if (!stat.isFile()) {
      throw new InkadeError("VALIDATION_ERROR", "Import payload temp path is not a regular file");
    }
    if (stat.size > IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Import file size (${stat.size} bytes) exceeds maximum ${IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES} bytes`,
      );
    }
    const raw = readFileSync(input.payloadFilePath);
    return decodeBinaryPayload(
      new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      filename,
    );
  }
  if (input.payloadBytes !== undefined) {
    return decodeBinaryPayload(input.payloadBytes, filename);
  }
  if (input.payloadBase64 !== undefined) {
    const bytes = decodeStrictBase64(input.payloadBase64, "Import payloadBase64");
    return decodeBinaryPayload(bytes, filename);
  }
  const text = input.payloadText ?? "";
  return {
    bytes: new TextEncoder().encode(text),
    text,
    filename,
  };
}

function defaultExtensionFor(format: ImportFormat, text: string | null): string {
  if (format === IMPORT_FORMATS.byKey.Html) return ".html";
  if (format === IMPORT_FORMATS.byKey.Readwise && (text ?? "").includes(",")) return ".csv";
  return ".md";
}

/**
 * Turns an import payload into the entry list every parser reads: a ZIP is unpacked, anything else
 * becomes one synthetic entry named after the payload's format.
 */
export function collectPayloadEntries(input: InternalImportPreviewInput): ZipEntryFile[] {
  const { bytes, text, filename } = decodePayload(input);
  if (bytes && isZipBytes(bytes, filename)) {
    return extractZipEntries(bytes, {
      expandNestedZips: input.format === IMPORT_FORMATS.byKey.Notion,
    });
  }
  const contentBytes = bytes ?? new TextEncoder().encode(text ?? "");
  const defaultExt = defaultExtensionFor(input.format, text);
  const safeName = filename.includes(".") ? basename(filename) : `${filename}${defaultExt}`;
  return [{ path: safeName, bytes: contentBytes }];
}
