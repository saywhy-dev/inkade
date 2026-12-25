import { BLOB_EXTRACTION_ERROR_CODES } from "@inkade/core/worker-safe";
import { extractPdfDerivatives, toPdfExtractionWireResult } from "../blob/pdf-extract.ts";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import {
  COMPUTE_ERROR_CODES,
  COMPUTE_PROTOCOL_VERSION,
  guardPdfJobRequest,
  parseJsonUnknown,
  readFileNoFollowBytes,
  readFileNoFollowUtf8,
  readPeakRssBytes,
  writeComputeErrorEnvelope,
  writeEnvelopeFdOrFallback,
  writeFileMode0600,
} from "./job-protocol.ts";

/**
 * Isolated PDF extraction job entrypoint (`dist/job-pdf.js` or `inkade-compute pdf`).
 *
 * Strictly limited to `unpdf` (dynamic import via `pdf-extract.ts`) + pure protocol guards;
 * zero `docx`, `shiki`, `zod`, `hono`, or `@inkade/db`.
 */

const NON_RETRYABLE_PDF_CODES: ReadonlySet<string> = new Set([
  BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionLimitExceeded,
  BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionUnsupported,
]);

function classifyPdfJobError(err: unknown): {
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly retryable: boolean;
} {
  if (err instanceof BlobProcessorError) {
    return {
      errorCode: err.code,
      errorMessage: err.code,
      retryable: !NON_RETRYABLE_PDF_CODES.has(err.code),
    };
  }
  return {
    errorCode: COMPUTE_ERROR_CODES.ProcessFailed,
    errorMessage: err instanceof Error ? err.message : String(err),
    retryable: true,
  };
}

export async function runPdfJob(args: readonly string[]): Promise<number> {
  const startedAtMs = performance.now();
  const reqPath = args[0];
  if (reqPath === undefined || reqPath.length === 0) {
    writeComputeErrorEnvelope({
      jobId: "unknown",
      kind: "pdf",
      op: "extract",
      errorCode: COMPUTE_ERROR_CODES.InvalidRequest,
      errorMessage: "Missing PDF job request file path",
      retryable: false,
      startedAtMs,
    });
    return 2;
  }

  let jobId = "unknown";
  try {
    const rawText = readFileNoFollowUtf8(reqPath);
    const req = guardPdfJobRequest(parseJsonUnknown(rawText));
    if (req === null) {
      writeComputeErrorEnvelope({
        jobId,
        kind: "pdf",
        op: "extract",
        errorCode: COMPUTE_ERROR_CODES.InvalidRequest,
        errorMessage: "Invalid PDF job request payload",
        retryable: false,
        startedAtMs,
      });
      return 2;
    }
    jobId = req.jobId;
    const bytes = readFileNoFollowBytes(req.inputPath);
    const extracted = await extractPdfDerivatives(bytes, {
      ...(req.mimeType !== undefined ? { mimeType: req.mimeType } : {}),
    });
    const wireResult = toPdfExtractionWireResult(extracted);
    writeFileMode0600(req.outputPath, JSON.stringify(wireResult));
    writeEnvelopeFdOrFallback({
      v: COMPUTE_PROTOCOL_VERSION,
      ok: true,
      jobId: req.jobId,
      kind: "pdf",
      op: req.op,
      resultPath: req.outputPath,
      summary: {
        totalPages: extracted.totalPages,
        derivativeCount: wireResult.derivatives.length,
        hasIndexText: wireResult.indexText !== undefined,
      },
      peakRssBytes: readPeakRssBytes(),
      durationMs: Math.max(0, performance.now() - startedAtMs),
    });
    return 0;
  } catch (err) {
    const classified = classifyPdfJobError(err);
    writeComputeErrorEnvelope({
      jobId,
      kind: "pdf",
      op: "extract",
      errorCode: classified.errorCode,
      errorMessage: classified.errorMessage,
      retryable: classified.retryable,
      startedAtMs,
    });
    return 1;
  }
}

if (import.meta.main) {
  const exitCode = await runPdfJob(process.argv.slice(2));
  process.exit(exitCode);
}
