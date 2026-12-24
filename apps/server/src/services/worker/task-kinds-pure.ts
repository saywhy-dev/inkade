/**
 * Pure worker task metadata and wire types.
 *
 * Deliberately free of `zod`, `@inkade/core`, `@inkade/db`, `hono` and `unpdf` so standalone
 * worker entrypoints and tooling can share the canonical task constants with zero heavy imports.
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

/**
 * The two honestly-supported task types. Adding a task means adding its kind here, one entry in
 * `WORKER_TASK_SPECS`, one executor in `task-executors.ts` and (when it writes rows) one
 * committer in `job-committers.ts` — no migration, no new route, no table rebuild.
 */
export const WORKER_TASK_KINDS = ["fts_tokenize", "blob_extract_pdf"] as const;
export type WorkerJobType = (typeof WORKER_TASK_KINDS)[number];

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
