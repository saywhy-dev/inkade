import type { PdfTextExtraction } from "../blob/pdf-extract-pure.ts";
import { toPdfExtractionTaskResult } from "./task-executors.ts";
import type { PdfExtractionTaskResult } from "./task-specs.ts";

/**
 * Worker-only PDF task executor wrapper kept separate from `task-executors.ts` so `index.js`
 * (which imports `LocalJobLoop` -> `task-executors.ts`) never pulls `pdf-extract.ts` or `unpdf`.
 */
export async function extractPdfTaskResult(
  bytes: Uint8Array,
  options: {
    readonly extract?: ((bytes: Uint8Array) => Promise<PdfTextExtraction>) | undefined;
    readonly signal?: AbortSignal | undefined;
  } = {},
): Promise<PdfExtractionTaskResult> {
  const { extractPdfDerivatives } = await import("../blob/pdf-extract.ts");
  const extracted = await extractPdfDerivatives(bytes, {
    ...(options.extract ? { extract: options.extract } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return toPdfExtractionTaskResult(extracted);
}
