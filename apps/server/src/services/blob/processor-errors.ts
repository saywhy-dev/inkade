import type { BlobExtractionErrorCode } from "@inkade/core";

/**
 * Closed extraction error class kept free of `unpdf`, `@inkade/db`, `zod`, and runtime
 * `@inkade/core` imports so lightweight worker and runner modules do not pull in parsers or schemas.
 *
 * `isClosedExtractionCode` stays in `processor-types.ts` until `BLOB_EXTRACTION_ERROR_CODES` is
 * promoted to a zod-free subpath in `@inkade/core` (avoiding duplicate domain literals in `apps/*`).
 */
export class BlobProcessorError extends Error {
  constructor(readonly code: BlobExtractionErrorCode) {
    super(code);
    this.name = "BlobProcessorError";
  }
}
