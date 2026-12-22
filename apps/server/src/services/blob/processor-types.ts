import { extractText } from "unpdf";
import {
  BLOB_EXTRACTION_ERROR_CODES,
  type BlobDerivativeKind,
  type BlobExtractionErrorCode,
} from "@inkade/core";
import type { AiSettingsSecretRecord } from "@inkade/db";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_AUDIO_PROCESSOR_BYTES,
  MAX_PDF_BYTES,
} from "./blob-limits.ts";

/** Closed, redacted failure surface: no path, stack, secret or third-party message escapes. */
export class BlobProcessorError extends Error {
  constructor(readonly code: BlobExtractionErrorCode) {
    super(code);
    this.name = "BlobProcessorError";
  }
}

export function isClosedExtractionCode(value: unknown): value is BlobExtractionErrorCode {
  return typeof value === "string" && (BLOB_EXTRACTION_ERROR_CODES.values as readonly string[]).includes(value);
}

export type WorkspaceImageOcrSettings = Pick<
  AiSettingsSecretRecord,
  "enabled" | "provider" | "baseUrl" | "model" | "apiKey"
>;

export interface BlobProcessorContext {
  readonly workspaceId: string;
  readonly blobId: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  /** Caller-supplied transcript for audio/*; the default hook is offline and network-free. */
  readonly audioTranscript?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Pre-fetched workspace AI settings so one OCR run queries the secret at most once. */
  readonly imageOcrSettings?: WorkspaceImageOcrSettings | undefined;
}

export interface BlobDerivativePayload {
  readonly kind: BlobDerivativeKind;
  readonly payloadJson: string;
  readonly byteSize: number;
  readonly errorCode?: BlobExtractionErrorCode | null | undefined;
}

export interface BlobProcessorResult {
  readonly derivatives: readonly BlobDerivativePayload[];
  /** Plain text that should be projected into scoped `search_fts`. */
  readonly indexText?: string | undefined;
}

export interface BlobProcessor {
  readonly kind: BlobDerivativeKind;
  readonly maxBytes: number;
  readonly timeoutMs: number;
  match(mimeType: string): boolean;
  process(ctx: BlobProcessorContext): Promise<BlobProcessorResult> | BlobProcessorResult;
}

function jsonPayload(value: unknown): { readonly payloadJson: string; readonly byteSize: number } {
  const payloadJson = JSON.stringify(value);
  return { payloadJson, byteSize: Buffer.byteLength(payloadJson, "utf8") };
}

function baseMime(mimeType: string): string {
  return (mimeType.toLowerCase().split(";")[0] ?? "").trim();
}

function fail(code: BlobExtractionErrorCode): never {
  throw new BlobProcessorError(code);
}

function assertDeadline(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) fail("EXTRACTION_TIMEOUT");
}

const PDF_MAX_BYTES = MAX_PDF_BYTES;
const PDF_MAX_PAGES = 500;
const PDF_TIMEOUT_MS = 15_000;

interface PdfProcessorOptions {
  /** Injectable extraction seam; production uses `unpdf`. */
  readonly extract?: (bytes: Uint8Array) => Promise<{ text: string[]; totalPages: number }>;
}

export function createPdfProcessor(options: PdfProcessorOptions = {}): BlobProcessor {
  return {
    kind: "pdf_pages",
    maxBytes: PDF_MAX_BYTES,
    timeoutMs: PDF_TIMEOUT_MS,
    match: (mimeType) => baseMime(mimeType) === "application/pdf",
    async process(ctx) {
      if (ctx.bytes.byteLength === 0 || ctx.bytes.byteLength > PDF_MAX_BYTES) {
        fail("EXTRACTION_LIMIT_EXCEEDED");
      }
      assertDeadline(ctx.signal);
      let raw: { text: string[]; totalPages: number };
      try {
        const bytes = new Uint8Array(ctx.bytes.byteLength);
        bytes.set(ctx.bytes);
        const extracted = options.extract
          ? await options.extract(bytes)
          : await extractText(bytes, { mergePages: false });
        raw = {
          text: Array.isArray(extracted.text) ? extracted.text : [String(extracted.text ?? "")],
          totalPages: extracted.totalPages ?? 0,
        };
      } catch (err) {
        if (err instanceof BlobProcessorError) throw err;
        fail("EXTRACTION_FAILED");
      }
      assertDeadline(ctx.signal);
      const totalPages = Math.max(raw.totalPages, raw.text.length);
      if (totalPages > PDF_MAX_PAGES || raw.text.length > PDF_MAX_PAGES) {
        fail("EXTRACTION_LIMIT_EXCEEDED");
      }
      const pages = raw.text.map((text, index) => ({
        page: index + 1,
        text: String(text ?? "").trim(),
      }));
      const extractedText = pages
        .map((page) => page.text)
        .filter((text) => text.length > 0)
        .join("\n\n")
        .slice(0, 500_000);
      const pagePayload = jsonPayload({ totalPages, pages });
      const metadataPayload = jsonPayload({
        pageCount: totalPages,
        byteSize: ctx.bytes.byteLength,
        mimeType: ctx.mimeType,
      });
      return {
        derivatives: [
          { kind: "pdf_pages", ...pagePayload },
          { kind: "metadata", ...metadataPayload },
          { kind: "extracted_text", payloadJson: JSON.stringify(extractedText), byteSize: Buffer.byteLength(extractedText, "utf8") },
        ],
        ...(extractedText ? { indexText: extractedText } : {}),
      };
    },
  };
}

const TEXT_MAX_CHARS = 500_000;
const TEXT_MAX_BYTES = 500_000;

export function createTextProcessor(): BlobProcessor {
  return {
    kind: "extracted_text",
    maxBytes: TEXT_MAX_BYTES,
    timeoutMs: 15_000,
    match: (mimeType) => {
      const normalized = baseMime(mimeType);
      return (
        normalized.startsWith("text/") ||
        normalized === "application/xml" ||
        normalized === "text/xml"
      );
    },
    process(ctx) {
      // XML is deliberately decoded as opaque UTF-8 characters: no DOM, DTD or entity expansion.
      if (ctx.bytes.byteLength === 0 || ctx.bytes.byteLength > TEXT_MAX_BYTES) {
        fail("EXTRACTION_LIMIT_EXCEEDED");
      }
      assertDeadline(ctx.signal);
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: false }).decode(ctx.bytes).replace(/^\uFEFF/, "");
      } catch {
        fail("EXTRACTION_FAILED");
      }
      if (text.length > TEXT_MAX_CHARS) fail("EXTRACTION_LIMIT_EXCEEDED");
      const clipped = text.slice(0, TEXT_MAX_CHARS);
      return {
        derivatives: [{ kind: "extracted_text", payloadJson: JSON.stringify(clipped), byteSize: Buffer.byteLength(clipped, "utf8") }],
        ...(clipped ? { indexText: clipped } : {}),
      };
    },
  };
}

const IMAGE_HEADER_LIMIT = 64 * 1024;
const IMAGE_OCR_MAX_BYTES = MAX_ATTACHMENT_BYTES;
const AUTO_IMAGE_OCR_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
]);

export function isAutoImageOcrMime(mimeType: string): boolean {
  return AUTO_IMAGE_OCR_MIMES.has(baseMime(mimeType));
}

export interface ImageDimensions {
  readonly format: "png" | "jpeg" | "gif" | "webp";
  readonly width: number;
  readonly height: number;
}

function readPng(header: Uint8Array): ImageDimensions | null {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (sig.some((byte, index) => header[index] !== byte) || header.length < 24) return null;
  const width = readU32BE(header, 16);
  const height = readU32BE(header, 20);
  return width > 0 && height > 0 ? { format: "png", width, height } : null;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) << 24) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)
  ) >>> 0;
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset + 1] ?? 0) << 8) | (bytes[offset] ?? 0);
}

function readGif(header: Uint8Array): ImageDimensions | null {
  const tag = String.fromCharCode(...header.subarray(0, 6));
  if ((tag !== "GIF87a" && tag !== "GIF89a") || header.length < 10) return null;
  const width = readU16LE(header, 6);
  const height = readU16LE(header, 8);
  return width > 0 && height > 0 ? { format: "gif", width, height } : null;
}

function readJpeg(header: Uint8Array): ImageDimensions | null {
  if (header.length < 4 || header[0] !== 0xff || header[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < header.length) {
    if (header[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = header[offset + 1];
    if (marker === undefined || marker === 0xd9 || marker === 0xda) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = ((header[offset + 5] ?? 0) << 8) | (header[offset + 6] ?? 0);
      const width = ((header[offset + 7] ?? 0) << 8) | (header[offset + 8] ?? 0);
      return width > 0 && height > 0 ? { format: "jpeg", width, height } : null;
    }
    const length = ((header[offset + 2] ?? 0) << 8) | (header[offset + 3] ?? 0);
    if (length < 2) return null;
    offset += 2 + length;
  }
  return null;
}

function readWebp(header: Uint8Array): ImageDimensions | null {
  const riff = String.fromCharCode(...header.subarray(0, 4));
  const webp = String.fromCharCode(...header.subarray(8, 12));
  if (riff !== "RIFF" || webp !== "WEBP" || header.length < 20) return null;
  const chunk = String.fromCharCode(...header.subarray(12, 16));
  if (chunk === "VP8X") {
    const width = 1 + (((header[24] ?? 0) | ((header[25] ?? 0) << 8) | ((header[26] ?? 0) << 16)) >>> 0);
    const height = 1 + (((header[27] ?? 0) | ((header[28] ?? 0) << 8) | ((header[29] ?? 0) << 16)) >>> 0);
    return width > 0 && height > 0 ? { format: "webp", width, height } : null;
  }
  if (chunk === "VP8 " && header.length >= 30) {
    const width = readU16LE(header, 26) & 0x3fff;
    const height = readU16LE(header, 28) & 0x3fff;
    return width > 0 && height > 0 ? { format: "webp", width, height } : null;
  }
  if (chunk === "VP8L" && header.length >= 25) {
    const bits = readU32LE(header, 21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return { format: "webp", width, height };
  }
  return null;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>> 0
  );
}

export type ImageOcrExtractor = (
  ctx: BlobProcessorContext,
  metadata: ImageDimensions,
) => Promise<string | null | undefined> | string | null | undefined;

export interface ImageProcessorOptions {
  /** Optional async vision/OCR extraction seam; runs strictly outside `kernel.withTx`. */
  readonly ocrExtract?: ImageOcrExtractor | undefined;
  readonly maxOcrBytes?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

function isAbortLikeError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  );
}

async function runImageOcrExtraction(
  ctx: BlobProcessorContext,
  metadata: ImageDimensions,
  options: ImageProcessorOptions,
): Promise<string | null> {
  if (!options.ocrExtract) return null;
  const maxOcrBytes = options.maxOcrBytes ?? IMAGE_OCR_MAX_BYTES;
  if (ctx.bytes.byteLength > maxOcrBytes) {
    fail("EXTRACTION_LIMIT_EXCEEDED");
  }
  assertDeadline(ctx.signal);
  let rawText: string | null | undefined;
  try {
    rawText = await options.ocrExtract(ctx, metadata);
  } catch (err) {
    if (err instanceof BlobProcessorError) throw err;
    if (ctx.signal?.aborted || isAbortLikeError(err)) {
      fail("EXTRACTION_TIMEOUT");
    }
    fail("EXTRACTION_FAILED");
  }
  assertDeadline(ctx.signal);
  if (typeof rawText !== "string") return null;
  const clipped = rawText.trim().slice(0, TEXT_MAX_CHARS);
  return clipped.length > 0 ? clipped : null;
}

export function createImageProcessor(options: ImageProcessorOptions = {}): BlobProcessor {
  return {
    kind: "metadata",
    maxBytes: options.maxOcrBytes ?? IMAGE_OCR_MAX_BYTES,
    timeoutMs: options.timeoutMs ?? 30_000,
    match: (mimeType) => baseMime(mimeType).startsWith("image/"),
    async process(ctx) {
      assertDeadline(ctx.signal);
      if (ctx.bytes.byteLength === 0) fail("EXTRACTION_FAILED");
      const header = ctx.bytes.subarray(0, Math.min(ctx.bytes.byteLength, IMAGE_HEADER_LIMIT));
      const parsed =
        readPng(header) ?? readJpeg(header) ?? readGif(header) ?? readWebp(header);
      if (!parsed) fail("EXTRACTION_FAILED");
      const payload = jsonPayload({
        ...parsed,
        byteSize: ctx.bytes.byteLength,
        mimeType: ctx.mimeType,
      });
      const derivatives: BlobDerivativePayload[] = [{ kind: "metadata", ...payload }];
      const ocrText = await runImageOcrExtraction(ctx, parsed, options);
      if (ocrText) {
        derivatives.push({
          kind: "extracted_text",
          payloadJson: JSON.stringify(ocrText),
          byteSize: Buffer.byteLength(ocrText, "utf8"),
        });
      }
      return {
        derivatives,
        ...(ocrText ? { indexText: ocrText } : {}),
      };
    },
  };
}

export interface AudioProcessorHookResult {
  readonly transcript?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export function createAudioProcessor(
  hook?: (ctx: BlobProcessorContext) => Promise<AudioProcessorHookResult> | AudioProcessorHookResult,
): BlobProcessor {
  return {
    kind: "transcript",
    maxBytes: MAX_AUDIO_PROCESSOR_BYTES,
    timeoutMs: 15_000,
    match: (mimeType) => baseMime(mimeType).startsWith("audio/"),
    async process(ctx) {
      assertDeadline(ctx.signal);
      if (ctx.bytes.byteLength === 0) fail("EXTRACTION_FAILED");
      let result: AudioProcessorHookResult = {};
      try {
        if (hook) result = await hook(ctx);
      } catch (err) {
        if (err instanceof BlobProcessorError) throw err;
        fail("EXTRACTION_FAILED");
      }
      const metadata = jsonPayload({
        ...(ctx.metadata ?? {}),
        ...(result.metadata ?? {}),
        mimeType: ctx.mimeType,
        byteSize: ctx.bytes.byteLength,
      });
      const derivatives: Array<{ kind: BlobDerivativeKind; payloadJson: string; byteSize: number }> = [
        { kind: "metadata", ...metadata },
      ];
      const transcript = result.transcript ?? ctx.audioTranscript;
      if (transcript) {
        derivatives.push({
          kind: "transcript",
          payloadJson: JSON.stringify(transcript),
          byteSize: Buffer.byteLength(transcript, "utf8"),
        });
      }
      return {
        derivatives,
        ...(transcript ? { indexText: transcript.slice(0, TEXT_MAX_CHARS) } : {}),
      };
    },
  };
}
