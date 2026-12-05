import { basename, extname, posix } from "node:path";
import { InkadeError, type ImportFormat, type ImportPreviewInput } from "@inkade/core";
import { safeUnzipEntries } from "../../lib/safe-unzip.ts";
import type { ZipEntryFile } from "./types.ts";

const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_NESTING_DEPTH = 3;

export interface ExtractZipOptions {
  readonly maxEntries?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
  readonly maxNestingDepth?: number | undefined;
  readonly expandNestedZips?: boolean | undefined;
}

interface ZipExtractionBudget {
  remainingEntries: number;
  remainingBytes: number;
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  readonly maxNestingDepth: number;
}

export function guessMimeType(filename: string): string {
  const ext = extname(filename).toLowerCase();
  switch (ext) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".svg":
      return "image/svg+xml";
    case ".pdf":
      return "application/pdf";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".m4a":
      return "audio/mp4";
    case ".webm":
      return "audio/webm";
    default:
      return "application/octet-stream";
  }
}

export function isZipBytes(bytes: Uint8Array, filename?: string): boolean {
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

function createZipBudget(options?: ExtractZipOptions): ZipExtractionBudget {
  const maxEntries = options?.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxTotalBytes = options?.maxTotalBytes ?? MAX_ZIP_TOTAL_BYTES;
  const maxNestingDepth = options?.maxNestingDepth ?? MAX_ZIP_NESTING_DEPTH;
  return {
    remainingEntries: maxEntries,
    remainingBytes: maxTotalBytes,
    maxEntries,
    maxTotalBytes,
    maxNestingDepth,
  };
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
        archiveLabel: `Nested ZIP "${fullPath}"`,
      });
      budget.remainingEntries -= nestedEntries.length;
      for (const nested of nestedEntries) {
        budget.remainingBytes -= nested.bytes.byteLength;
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
  const budget = createZipBudget(options);
  const entries = safeUnzipEntries(bytes, {
    maxEntries: budget.remainingEntries,
    maxTotalBytes: budget.remainingBytes,
    archiveLabel: "ZIP",
  });
  budget.remainingEntries -= entries.length;
  for (const entry of entries) {
    budget.remainingBytes -= entry.bytes.byteLength;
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
  const budget = createZipBudget(options);
  budget.remainingEntries -= entries.length;
  for (const entry of entries) {
    budget.remainingBytes -= entry.bytes.byteLength;
  }
  return expandEntriesRecursive(entries, "", 0, true, budget);
}

function decodePayload(input: ImportPreviewInput): {
  readonly bytes: Uint8Array | null;
  readonly text: string | null;
  readonly filename: string;
} {
  const filename = input.filename?.trim() || "import";
  if (input.payloadBase64) {
    const cleanB64 = input.payloadBase64.includes(",")
      ? input.payloadBase64.slice(input.payloadBase64.indexOf(",") + 1)
      : input.payloadBase64;
    const buf = Buffer.from(cleanB64, "base64");
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    return {
      bytes,
      text: isZipBytes(bytes, filename) ? null : buf.toString("utf8"),
      filename,
    };
  }
  const text = input.payloadText ?? "";
  return {
    bytes: new TextEncoder().encode(text),
    text,
    filename,
  };
}

function defaultExtensionFor(format: ImportFormat, text: string | null): string {
  if (format === "html") return ".html";
  if (format === "readwise" && (text ?? "").includes(",")) return ".csv";
  return ".md";
}

/**
 * Turns an import payload into the entry list every parser reads: a ZIP is unpacked, anything else
 * becomes one synthetic entry named after the payload's format.
 */
export function collectPayloadEntries(input: ImportPreviewInput): ZipEntryFile[] {
  const { bytes, text, filename } = decodePayload(input);
  if (bytes && isZipBytes(bytes, filename)) {
    return extractZipEntries(bytes, {
      expandNestedZips: input.format === "notion",
    });
  }
  const contentBytes = bytes ?? new TextEncoder().encode(text ?? "");
  const defaultExt = defaultExtensionFor(input.format, text);
  const safeName = filename.includes(".") ? basename(filename) : `${filename}${defaultExt}`;
  return [{ path: safeName, bytes: contentBytes }];
}
