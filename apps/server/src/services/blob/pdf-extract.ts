import {
  extractPdfDerivativesWith,
  PDF_DERIVATIVE_KIND_KEYS,
  toPdfExtractionWireResult,
  type ExtractedPdfDerivatives,
  type ExtractPdfDerivativesOptions,
  type PdfDerivativeKind,
  type PdfDerivativeOutput,
  type PdfExtractedPageItem,
  type PdfExtractionWireResult,
  type PdfTextExtraction,
  type PdfTextExtractor,
} from "./pdf-extract-pure.ts";

/**
 * Dynamic-import PDF extraction entrypoint shared by `job-pdf.ts` and `worker.ts`
 * (`task-executors.ts`).
 *
 * Deliberately free of `@inkade/core` root barrel, `zod`, `@inkade/db`, `hono`, and static
 * `unpdf` imports so `worker.js` never statically inlines `unpdf` and `job-pdf.js` stays minimal.
 */
export {
  PDF_DERIVATIVE_KIND_KEYS,
  toPdfExtractionWireResult,
  type ExtractedPdfDerivatives,
  type ExtractPdfDerivativesOptions,
  type PdfDerivativeKind,
  type PdfDerivativeOutput,
  type PdfExtractedPageItem,
  type PdfExtractionWireResult,
  type PdfTextExtraction,
  type PdfTextExtractor,
};

/**
 * Extracts PDF page text and derivative payloads under both budgets (`pdf_pages` <= 4 MiB and
 * serialized wire result <= 8 MiB) using a dynamic `import("unpdf")`.
 */
export async function extractPdfDerivatives(
  bytes: Uint8Array,
  options: ExtractPdfDerivativesOptions = {},
): Promise<ExtractedPdfDerivatives> {
  const extractor: PdfTextExtractor =
    options.extract ??
    (async (pdfBytes) => {
      const { extractText } = await import("unpdf");
      return await extractText(pdfBytes, { mergePages: false });
    });
  return await extractPdfDerivativesWith(bytes, extractor, options);
}
