import {
  BLOB_EXTRACTION_ERROR_CODES,
  type BlobExtractionErrorCode,
} from "@inkade/core/worker-safe";

/**
 * Closed extraction error class and guard kept free of `unpdf`, `@inkade/db`, `hono`,
 * `drizzle-orm`, `zod`, and runtime `@inkade/core` root imports so lightweight worker
 * and runner modules do not pull in parsers or schemas.
 */
export class BlobProcessorError extends Error {
  constructor(readonly code: BlobExtractionErrorCode) {
    super(code);
    this.name = "BlobProcessorError";
  }
}

export function isClosedExtractionCode(value: unknown): value is BlobExtractionErrorCode {
  return BLOB_EXTRACTION_ERROR_CODES.is(value);
}
