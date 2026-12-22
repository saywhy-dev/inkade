import { z } from "zod";
import {
  ATTACHMENT_EXTRACTION_STATUSES,
  BLOB_DERIVATIVE_KINDS,
  BLOB_EXTRACTION_ERROR_CODES,
} from "@inkade/core";

/**
 * Layer 1 of the three-layer worker registry: pure metadata and Zod result schemas.
 *
 * This module is deliberately free of `unpdf`, `@inkade/db` and every runtime dependency, so the
 * API process, the standalone worker and every tooling script can import the exact same contract
 * without dragging a parser or a SQLite store into their bundle.
 */

/** Honest physical home of a job type: FTS tokenization never shares a table with blob work. */
export const WORKER_TASK_QUEUES = {
  byKey: { FtsIndex: "fts_index", WorkerJobs: "worker_jobs" },
  values: ["fts_index", "worker_jobs"],
} as const;
export type WorkerTaskQueue = (typeof WORKER_TASK_QUEUES.values)[number];

export const WORKER_TASK_RESULT_MAX_BYTES = 8 * 1024 * 1024;
/** `pdf_pages` payload budget (inner JSON, before the outer wire envelope is built). */
export const PDF_PAGES_PAYLOAD_MAX_BYTES = 4 * 1024 * 1024;
export const MAX_PDF_DERIVATIVE_COUNT = 4;

const blobDerivativeKindSchema = z.enum(BLOB_DERIVATIVE_KINDS.values);
const blobExtractionErrorCodeSchema = z.enum(BLOB_EXTRACTION_ERROR_CODES.values);
/** The only two statuses a finished extraction can report (never `none`/`pending`). */
const pdfExtractionResultStatusSchema = z.union([
  z.literal(ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready),
  z.literal(ATTACHMENT_EXTRACTION_STATUSES.byKey.Failed),
]);

/**
 * One derivative as it crosses a process boundary. `byteSize` is not decorative: it is the only
 * cheap way for the receiving side to reject a payload whose declared length and real UTF-8
 * length disagree (truncation, double JSON-encoding, silent re-serialization bugs).
 */
const workerBlobDerivativeSchema = z
  .strictObject({
    kind: blobDerivativeKindSchema,
    payloadJson: z.string(),
    byteSize: z.number().int().nonnegative(),
    errorCode: blobExtractionErrorCodeSchema.nullable().optional(),
  })
  .refine((value) => value.byteSize === Buffer.byteLength(value.payloadJson, "utf8"), {
    message: "byteSize must equal Buffer.byteLength(payloadJson, 'utf8')",
    path: ["byteSize"],
  })
  // The producer truncates to this budget, but the receiving side is the security boundary: a
  // hand-built 5 MiB page payload must never reach SQLite just because the outer envelope fits.
  .refine(
    (value) =>
      value.kind !== BLOB_DERIVATIVE_KINDS.byKey.PdfPages ||
      value.byteSize <= PDF_PAGES_PAYLOAD_MAX_BYTES,
    {
      message: `a pdf_pages derivative must stay within ${PDF_PAGES_PAYLOAD_MAX_BYTES} bytes`,
      path: ["byteSize"],
    },
  );

/**
 * One derivative per kind: `pdf-commit` reads the first `pdf_pages` entry for the asset backfill
 * but writes every entry, so a duplicate kind would let a broken second copy overwrite a healthy
 * first one (and split `blob_derivatives` from `document_assets`/`search_fts`).
 */
const derivativesSchema = z
  .array(workerBlobDerivativeSchema)
  .max(MAX_PDF_DERIVATIVE_COUNT, `derivatives must contain at most ${MAX_PDF_DERIVATIVE_COUNT} entries`)
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      if (seen.has(entry.kind)) {
        ctx.addIssue({
          code: "custom",
          message: `derivative kind "${entry.kind}" appears more than once`,
          path: [index, "kind"],
        });
        continue;
      }
      seen.add(entry.kind);
    }
  });

/** `fts_tokenize` result: exactly one tokenized body, nothing else. */
const ftsTokenizeResultSchema = z.strictObject({
  tokenizedText: z.string(),
});

/**
 * `blob_extract_pdf` result. A `ready` result must carry a healthy `pdf_pages` derivative (the
 * single source of truth the API committer reads back), a `failed` result must name a closed
 * extraction code so the failure surface never leaks a third-party message.
 */
const pdfExtractionResultSchema = z
  .strictObject({
    status: pdfExtractionResultStatusSchema,
    derivatives: derivativesSchema,
    indexText: z.string().optional(),
    failureErrorCode: blobExtractionErrorCodeSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.status === ATTACHMENT_EXTRACTION_STATUSES.byKey.Failed &&
      value.failureErrorCode === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message: "a failed extraction result must carry failureErrorCode",
        path: ["failureErrorCode"],
      });
    }
    if (value.status === ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready) {
      if (value.failureErrorCode !== undefined) {
        ctx.addIssue({
          code: "custom",
          message: "a ready extraction result must not carry failureErrorCode",
          path: ["failureErrorCode"],
        });
      }
      const pages = value.derivatives.find(
        (entry) => entry.kind === BLOB_DERIVATIVE_KINDS.byKey.PdfPages,
      );
      if (pages === undefined || pages.errorCode !== undefined && pages.errorCode !== null) {
        ctx.addIssue({
          code: "custom",
          message: "a ready extraction result must carry a healthy pdf_pages derivative",
          path: ["derivatives"],
        });
      }
    }
  });

export type PdfExtractionTaskResult = z.infer<typeof pdfExtractionResultSchema>;

export interface WorkerTaskSpec<JobType extends string, ResultSchema extends z.ZodType> {
  readonly jobType: JobType;
  readonly queue: WorkerTaskQueue;
  /** In-process lane concurrency; the dispatcher never exceeds it per host. */
  readonly concurrency: number;
  readonly maxAttempts: number;
  readonly timeoutMs: number;
  /** Hard ceiling for `Buffer.byteLength(JSON.stringify(result), "utf8")`. */
  readonly maxResultBytes: number;
  readonly resultSchema: ResultSchema;
}

/**
 * The two honestly-supported task types. Adding a task means adding its kind here, one entry in
 * `WORKER_TASK_SPECS`, one executor in `task-executors.ts` and (when it writes rows) one
 * committer in `job-committers.ts` — no migration, no new route, no table rebuild. The tuple is
 * the single source of the wire kind enum, and `satisfies Record<WorkerJobType, ...>` makes a
 * kind/spec drift a compile error in both directions.
 */
export const WORKER_TASK_KINDS = ["fts_tokenize", "blob_extract_pdf"] as const;
export type WorkerJobType = (typeof WORKER_TASK_KINDS)[number];

export const WORKER_TASK_SPECS = {
  fts_tokenize: {
    jobType: "fts_tokenize",
    queue: WORKER_TASK_QUEUES.byKey.FtsIndex,
    concurrency: 2,
    maxAttempts: 5,
    timeoutMs: 30_000,
    maxResultBytes: WORKER_TASK_RESULT_MAX_BYTES,
    resultSchema: ftsTokenizeResultSchema,
  },
  blob_extract_pdf: {
    jobType: "blob_extract_pdf",
    queue: WORKER_TASK_QUEUES.byKey.WorkerJobs,
    concurrency: 1,
    maxAttempts: 3,
    timeoutMs: 15_000,
    maxResultBytes: WORKER_TASK_RESULT_MAX_BYTES,
    resultSchema: pdfExtractionResultSchema,
  },
} as const satisfies Record<WorkerJobType, WorkerTaskSpec<WorkerJobType, z.ZodType>>;

/**
 * One claimed job as it crosses `/internal/worker/claim`: lease metadata only. Bodies, attachment
 * bytes and AI keys are fetched through their own lease-bound endpoints, never carried here.
 */
export interface WorkerClaimedJob {
  readonly queue: WorkerTaskQueue;
  /** `worker_jobs.id`, or `pending_index_jobs.entity_key` for `fts_index`. */
  readonly jobId: string;
  readonly jobType: WorkerJobType;
  readonly workspaceId: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly blobId: string | null;
  readonly targetVersion: number | null;
  readonly leaseToken: string;
  readonly leaseMs: number;
  readonly attempts: number;
  readonly maxAttempts: number;
}

/** Body returned by `/internal/worker/documents` for one leased `fts_tokenize` job. */
export interface WorkerDocumentPayload {
  readonly workspaceId: string;
  readonly entityType: "document";
  readonly entityId: string;
  readonly title: string;
  readonly body: string;
  readonly version: number;
}

/**
 * Rejects a result that would fail the API envelope limit before it is ever posted. The check is
 * byte-exact on the serialized result, so no worker can send a body that is guaranteed to 413.
 */
export function assertWorkerTaskResultWithinBudget(
  jobType: WorkerJobType,
  result: unknown,
): void {
  const maxBytes = WORKER_TASK_SPECS[jobType].maxResultBytes;
  const actualBytes = Buffer.byteLength(JSON.stringify(result), "utf8");
  if (actualBytes > maxBytes) {
    throw new Error(
      `worker result for ${jobType} exceeds ${maxBytes} UTF-8 bytes (got ${actualBytes})`,
    );
  }
}

