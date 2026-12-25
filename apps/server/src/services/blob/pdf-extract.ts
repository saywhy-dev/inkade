import { ATTACHMENT_EXTRACTION_STATUSES } from "@inkade/core/pure";
import type { BlobExtractionErrorCode } from "@inkade/core/worker-safe";
import { MAX_PDF_BYTES } from "./blob-limits.ts";
import { BlobProcessorError } from "./processor-errors.ts";
import {
  PDF_PAGES_PAYLOAD_MAX_BYTES,
  WORKER_TASK_RESULT_MAX_BYTES,
} from "../worker/task-kinds-pure.ts";

/**
 * Pure dynamic-import PDF extraction core shared by `job-pdf.ts` and `worker.ts`
 * (`task-executors.ts`).
 *
 * Deliberately free of `@inkade/core` root barrel, `zod`, `@inkade/db`, `hono`, and static
 * `unpdf` imports so `worker.js` never statically inlines `unpdf` and `job-pdf.js` stays minimal.
 */

export const PDF_DERIVATIVE_KIND_KEYS = {
  PdfPages: "pdf_pages",
  Metadata: "metadata",
  ExtractedText: "extracted_text",
} as const;

export type PdfDerivativeKind =
  (typeof PDF_DERIVATIVE_KIND_KEYS)[keyof typeof PDF_DERIVATIVE_KIND_KEYS];

export interface PdfExtractedPageItem {
  readonly page: number;
  readonly text: string;
}

export interface PdfDerivativeOutput {
  readonly kind: PdfDerivativeKind;
  readonly payloadJson: string;
  readonly byteSize: number;
  readonly errorCode?: BlobExtractionErrorCode | null | undefined;
}

export interface PdfTextExtraction {
  readonly text: readonly string[];
  readonly totalPages: number;
}

export type PdfTextExtractor = (bytes: Uint8Array) => Promise<PdfTextExtraction>;

export interface ExtractPdfDerivativesOptions {
  /** Injectable extraction seam; production dynamically imports `unpdf`. */
  readonly extract?: PdfTextExtractor | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Recorded in the `metadata` derivative; isolated jobs default to `application/pdf`. */
  readonly mimeType?: string | undefined;
}

export interface ExtractedPdfDerivatives {
  readonly totalPages: number;
  readonly pages: readonly PdfExtractedPageItem[];
  readonly derivatives: readonly PdfDerivativeOutput[];
  readonly indexText: string | undefined;
}

export interface PdfExtractionWireResult {
  readonly status: typeof ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready;
  readonly derivatives: readonly PdfDerivativeOutput[];
  readonly indexText?: string | undefined;
}

const PDF_MAX_BYTES = MAX_PDF_BYTES;
const PDF_MAX_PAGES = 500;
const PDF_EXTRACTED_TEXT_MAX_CHARS = 500_000;
const PDF_PAGES_PAYLOAD_MIN_BYTES = 64 * 1024;

function jsonPayload(value: unknown): { readonly payloadJson: string; readonly byteSize: number } {
  const payloadJson = JSON.stringify(value);
  return { payloadJson, byteSize: Buffer.byteLength(payloadJson, "utf8") };
}

function fail(code: BlobExtractionErrorCode): never {
  throw new BlobProcessorError(code);
}

function assertDeadline(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) fail("EXTRACTION_TIMEOUT");
}

function encodedTextBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), "utf8") - 2;
}

function truncateToEncodedBudget(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (encodedTextBytes(text) <= maxBytes) return text;
  const points = Array.from(text);
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encodedTextBytes(points.slice(0, mid).join("")) <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return points.slice(0, low).join("");
}

function truncateAtCodePointBoundary(text: string, maxUnits: number): string {
  if (text.length <= maxUnits) return text;
  let end = Math.max(0, maxUnits);
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

function fitPdfPagesPayload(
  totalPages: number,
  pages: readonly PdfExtractedPageItem[],
  budgetBytes: number,
): { readonly payloadJson: string; readonly pages: readonly PdfExtractedPageItem[] } {
  const skeletonBytes = Buffer.byteLength(
    JSON.stringify({ totalPages, pages: pages.map((page) => ({ page: page.page, text: "" })) }),
    "utf8",
  );
  if (skeletonBytes > budgetBytes) fail("EXTRACTION_LIMIT_EXCEEDED");
  const remaining = budgetBytes - skeletonBytes;
  const texts = pages.map((page) => page.text);
  let used = 0;
  for (let index = 0; index < texts.length; index += 1) {
    const current = texts[index] ?? "";
    const encoded = encodedTextBytes(current);
    if (used + encoded <= remaining) {
      used += encoded;
      continue;
    }
    const truncated = truncateToEncodedBudget(current, remaining - used);
    texts[index] = truncated;
    used += encodedTextBytes(truncated);
    for (let tail = index + 1; tail < texts.length; tail += 1) texts[tail] = "";
    break;
  }
  const fitted = pages.map((page, index) => ({ page: page.page, text: texts[index] ?? "" }));
  const payloadJson = JSON.stringify({ totalPages, pages: fitted });
  if (Buffer.byteLength(payloadJson, "utf8") > budgetBytes) fail("EXTRACTION_LIMIT_EXCEEDED");
  return { payloadJson, pages: fitted };
}

/**
 * Extracts PDF page text and derivative payloads under both budgets (`pdf_pages` <= 4 MiB and
 * serialized wire result <= 8 MiB) using a dynamic `import("unpdf")`.
 */
export async function extractPdfDerivatives(
  bytes: Uint8Array,
  options: ExtractPdfDerivativesOptions = {},
): Promise<ExtractedPdfDerivatives> {
  if (bytes.byteLength === 0 || bytes.byteLength > PDF_MAX_BYTES) {
    fail("EXTRACTION_LIMIT_EXCEEDED");
  }
  assertDeadline(options.signal);
  let raw: PdfTextExtraction;
  try {
    let extracted: PdfTextExtraction;
    if (options.extract) {
      extracted = await options.extract(bytes);
    } else {
      const { extractText } = await import("unpdf");
      extracted = await extractText(bytes, { mergePages: false });
    }
    raw = {
      text: Array.isArray(extracted.text) ? extracted.text : [String(extracted.text ?? "")],
      totalPages: extracted.totalPages ?? 0,
    };
  } catch (err) {
    if (err instanceof BlobProcessorError) throw err;
    fail("EXTRACTION_FAILED");
  }
  assertDeadline(options.signal);
  const totalPages = Math.max(raw.totalPages, raw.text.length);
  if (totalPages > PDF_MAX_PAGES || raw.text.length > PDF_MAX_PAGES) {
    fail("EXTRACTION_LIMIT_EXCEEDED");
  }
  const extractedPages: PdfExtractedPageItem[] = raw.text.map((text, index) => ({
    page: index + 1,
    text: String(text ?? "").trim(),
  }));
  const metadataPayload = jsonPayload({
    pageCount: totalPages,
    byteSize: bytes.byteLength,
    mimeType: options.mimeType ?? "application/pdf",
  });

  let pagesBudget = PDF_PAGES_PAYLOAD_MAX_BYTES;
  for (;;) {
    const pagePayload = fitPdfPagesPayload(totalPages, extractedPages, pagesBudget);
    const extractedText = truncateAtCodePointBoundary(
      pagePayload.pages
        .map((page) => page.text)
        .filter((text) => text.length > 0)
        .join("\n\n"),
      PDF_EXTRACTED_TEXT_MAX_CHARS,
    );
    const derivatives: PdfDerivativeOutput[] = [
      {
        kind: PDF_DERIVATIVE_KIND_KEYS.PdfPages,
        payloadJson: pagePayload.payloadJson,
        byteSize: Buffer.byteLength(pagePayload.payloadJson, "utf8"),
      },
      { kind: PDF_DERIVATIVE_KIND_KEYS.Metadata, ...metadataPayload },
      { kind: PDF_DERIVATIVE_KIND_KEYS.ExtractedText, ...jsonPayload(extractedText) },
    ];
    const indexText = extractedText.length > 0 ? extractedText : undefined;
    const wireBytes = Buffer.byteLength(
      JSON.stringify({
        status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready,
        derivatives,
        ...(indexText !== undefined ? { indexText } : {}),
      }),
      "utf8",
    );
    if (wireBytes <= WORKER_TASK_RESULT_MAX_BYTES) {
      return { totalPages, pages: pagePayload.pages, derivatives, indexText };
    }
    if (pagesBudget <= PDF_PAGES_PAYLOAD_MIN_BYTES) fail("EXTRACTION_LIMIT_EXCEEDED");
    pagesBudget = Math.max(PDF_PAGES_PAYLOAD_MIN_BYTES, Math.floor(pagesBudget / 2));
  }
}

export function toPdfExtractionWireResult(
  extracted: ExtractedPdfDerivatives,
): PdfExtractionWireResult {
  return {
    status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready,
    derivatives: [...extracted.derivatives],
    ...(extracted.indexText !== undefined ? { indexText: extracted.indexText } : {}),
  };
}
