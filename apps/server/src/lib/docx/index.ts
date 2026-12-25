import { InkadeError, type MarkdownToDocxOptions } from "@inkade/core";
import { safeUnzipEntries } from "../safe-unzip.ts";

const DEFAULT_MAX_DOCX_ENTRIES = 2000;
const DEFAULT_MAX_DOCX_BYTES = 50 * 1024 * 1024;

/**
 * Extracts and validates a `.docx` ZIP archive safely using `fflate`, guarding against zip bombs and path traversal.
 */
export function decodeDocxArchive(
  bytes: Uint8Array,
  options?: {
    readonly maxEntries?: number | undefined;
    readonly maxTotalBytes?: number | undefined;
  },
): Map<string, Uint8Array> {
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid DOCX file: expected ZIP archive signature");
  }

  const entries = safeUnzipEntries(bytes, {
    maxEntries: options?.maxEntries ?? DEFAULT_MAX_DOCX_ENTRIES,
    maxTotalBytes: options?.maxTotalBytes ?? DEFAULT_MAX_DOCX_BYTES,
    archiveLabel: "DOCX",
  });

  const files = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.path.startsWith("__MACOSX/")) continue;
    files.set(entry.path, entry.bytes);
  }

  return files;
}

/**
 * Convenience codec helper converting Markdown + optional embedded media directly into `.docx` bytes.
 */
export async function buildDocxBytesFromMarkdown(options: MarkdownToDocxOptions): Promise<{
  readonly bytes: Uint8Array;
  readonly mediaCount: number;
  readonly hyperlinkCount: number;
}> {
  const { markdownToDocxBytes } = await import("./export.ts");
  return markdownToDocxBytes(options);
}
