import { basename, extname } from "node:path";
import type { ImportFormat, ImportPreviewInput } from "@inkade/core";
import { safeUnzipEntries } from "../../lib/safe-unzip.ts";
import type { ZipEntryFile } from "./types.ts";

const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024;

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

/** Unzips with the shared entry/byte budget and drops editor metadata folders. */
export function extractZipEntries(bytes: Uint8Array): ZipEntryFile[] {
  const entries = safeUnzipEntries(bytes, {
    maxEntries: MAX_ZIP_ENTRIES,
    maxTotalBytes: MAX_ZIP_TOTAL_BYTES,
    archiveLabel: "ZIP",
  });
  return entries.filter(
    (entry) =>
      !entry.path.startsWith("__MACOSX/") &&
      !entry.path.startsWith(".obsidian/") &&
      !entry.path.includes("/.obsidian/") &&
      !entry.path.startsWith(".trash/") &&
      !entry.path.includes("/.trash/"),
  );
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
    return extractZipEntries(bytes);
  }
  const contentBytes = bytes ?? new TextEncoder().encode(text ?? "");
  const defaultExt = defaultExtensionFor(input.format, text);
  const safeName = filename.includes(".") ? basename(filename) : `${filename}${defaultExt}`;
  return [{ path: safeName, bytes: contentBytes }];
}
