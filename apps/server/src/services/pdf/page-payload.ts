import { ignoreExpectedError, isPlainRecord, type PdfExtractedPage } from "@inkade/core";

/**
 * Single decoder for the `pdf_pages` derivative payload.
 *
 * Both the worker committer (`worker/pdf-commit.ts`) and the attach command
 * (`pdf/commands.ts`, which re-reads the derivative inside its own commit transaction) must agree
 * byte-for-byte on this shape; a malformed payload is treated as "not extracted yet", never as a
 * partial page set.
 */
export interface DecodedPdfPages {
  readonly totalPages: number;
  readonly pages: readonly PdfExtractedPage[];
}

export function decodePdfPagesPayload(
  payloadJson: string | null | undefined,
): DecodedPdfPages | null {
  if (typeof payloadJson !== "string" || payloadJson.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch (err) {
    // A malformed/partial derivative is indistinguishable from "not extracted yet".
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
  if (!isPlainRecord(parsed)) return null;
  const totalPages = parsed.totalPages;
  const rawPages = parsed.pages;
  if (typeof totalPages !== "number" || !Number.isSafeInteger(totalPages) || totalPages < 0) {
    return null;
  }
  if (!Array.isArray(rawPages)) return null;
  const pages: PdfExtractedPage[] = [];
  for (const entry of rawPages) {
    if (!isPlainRecord(entry)) return null;
    const page = entry.page;
    const text = entry.text;
    if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1) return null;
    if (typeof text !== "string") return null;
    pages.push({ page, text });
  }
  return { totalPages, pages };
}

/** True when a `pdf_pages` row holds a real extraction (never the `pageCount: 0` placeholder). */
export function hasRealPdfPages(decoded: DecodedPdfPages | null): decoded is DecodedPdfPages {
  return decoded !== null && decoded.totalPages > 0;
}
