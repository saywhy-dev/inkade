import type { SqliteRepoContext } from "../helpers/common.ts";
import { createWorkerJobsOps } from "./search-rag/worker-jobs-ops.ts";

export type {
  ClaimDueWorkerJobsInput,
  CompleteWorkerJobOutcome,
  EnqueueWorkerJobInput,
  EnqueueWorkerJobResult,
  FailWorkerJobLeaseInput,
  FailWorkerJobOutcome,
  WorkerJobLeaseRef,
  WorkerJobRow,
  WorkerJobStatus,
} from "./search-rag/worker-jobs-ops.ts";

/**
 * Durable generic job queue (`worker_jobs`). It never owns FTS tokenization — `pending_index_jobs`
 * remains the single honest queue for that — so the two tables can never double-schedule work.
 */
export function createWorkerJobsStore(ctx: SqliteRepoContext) {
  return {
    ...createWorkerJobsOps(ctx),
  };
}

export type WorkerJobsStore = ReturnType<typeof createWorkerJobsStore>;
