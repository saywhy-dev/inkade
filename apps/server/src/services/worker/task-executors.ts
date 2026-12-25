import { BLOB_EXTRACTION_ERROR_CODES, type BlobExtractionErrorCode, ATTACHMENT_EXTRACTION_STATUSES } from "@inkade/core";
import type { PdfExtractionTaskResult } from "./task-specs.ts";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import type { ExtractedPdfDerivatives } from "../blob/pdf-extract-pure.ts";

/**
 * Layer 2 of the three-layer worker registry: pure, stateless executors.
 *
 * Only the API process (`LocalJobLoop`, embedded mode) and the standalone worker (`worker.ts`,
 * S2-3) may import this module. PDF `unpdf` extraction lives in `task-executors-pdf.ts` so
 * `index.js` never bundles `pdf-extract.ts` or `unpdf`.
 */

export interface FtsTokenizeTaskPayload {
  readonly text: string;
}

/** PDF bytes are handed over exactly as loaded from `BlobObjectStore`; no copy is made here. */
export interface BlobExtractPdfTaskPayload {
  readonly bytes: Uint8Array;
}

/** Capabilities an executor may call: all off-thread, all bounded by the caller. */
export interface WorkerExecutorDeps {
  /** `ComputeJobRunner.extractPdf` in API, worker lane in `worker.ts`. */
  readonly extractPdf: (
    bytes: Uint8Array,
    options?: { readonly signal?: AbortSignal | undefined },
  ) => Promise<PdfExtractionTaskResult>;
  readonly tokenizeFts: (text: string) => Promise<string>;
}

export interface WorkerTaskPayloads {
  readonly fts_tokenize: FtsTokenizeTaskPayload;
  readonly blob_extract_pdf: BlobExtractPdfTaskPayload;
}

export interface WorkerTaskResults {
  readonly fts_tokenize: { readonly tokenizedText: string };
  readonly blob_extract_pdf: PdfExtractionTaskResult;
}

export type WorkerExecutor<JobType extends keyof WorkerTaskPayloads> = (
  payload: WorkerTaskPayloads[JobType],
  deps: WorkerExecutorDeps,
  signal?: AbortSignal,
) => Promise<WorkerTaskResults[JobType]>;

/**
 * The single executor table. Adding a task type means adding its spec (`task-specs.ts`), one
 * entry here and, for DB-writing jobs, one committer (`job-committers.ts`).
 */
export const WORKER_EXECUTORS = {
  fts_tokenize: async (payload, deps) => ({
    tokenizedText: await deps.tokenizeFts(payload.text),
  }),
  blob_extract_pdf: async (payload, deps, signal) =>
    await deps.extractPdf(payload.bytes, signal !== undefined ? { signal } : undefined),
} satisfies { readonly [K in keyof WorkerTaskPayloads]: WorkerExecutor<K> };

/**
 * Adapts the pure extraction result to the validated task result shape. The result is already
 * budget-checked inside `extractPdfDerivatives` (<= 8 MiB serialized), so this stays allocation
 * free instead of re-encoding the page payload.
 */
export function toPdfExtractionTaskResult(
  extracted: {
    readonly derivatives: ExtractedPdfDerivatives["derivatives"];
    readonly indexText?: string | undefined;
  },
): PdfExtractionTaskResult {
  return {
    status: ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready,
    derivatives: [...extracted.derivatives],
    ...(extracted.indexText !== undefined ? { indexText: extracted.indexText } : {}),
  };
}

/** Closed extraction codes that can never succeed on retry (limits and unsupported payloads). */
const NON_RETRYABLE_EXTRACTION_CODES: readonly BlobExtractionErrorCode[] = [
  BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionLimitExceeded,
  BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionUnsupported,
];

/**
 * A closed, non-retryable extraction code, or `null` for anything transient. Accepts both a
 * direct `BlobProcessorError` and a plain `Error` carrying the closed code message. Shared by
 * the embedded loop and the remote runner so both report the exact same terminal outcome.
 */
export function nonRetryableExtractionCode(err: unknown): BlobExtractionErrorCode | null {
  const candidate =
    err instanceof BlobProcessorError ? err.code : err instanceof Error ? err.message : null;
  if (candidate === null) return null;
  return NON_RETRYABLE_EXTRACTION_CODES.find((code) => code === candidate) ?? null;
}

