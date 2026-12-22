import type { AttachmentId, DocumentId, WorkspaceId } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { SseHub } from "../../realtime/sse-hub.ts";
import { commitPdfExtractionResult, type PdfCommitOutcome } from "./pdf-commit.ts";
import type { PdfExtractionTaskResult } from "./task-specs.ts";

/**
 * Layer 3 of the three-layer worker registry: API-side committers.
 *
 * Imported only by `LocalJobLoop` (`embedded` mode) and, in `remote` mode, exclusively by
 * `inkade-api` when it accepts `/internal/worker/jobs/complete`. It is deliberately the only layer
 * that touches `@inkade/db`, so neither the spec layer nor the executor layer ever pulls a SQLite
 * store into a worker thread.
 */

export interface JobCommitDeps {
  readonly kernel: InkadeDbKernel;
  readonly sseHub?: Pick<SseHub, "publish"> | undefined;
  readonly onDocumentChanged?:
    | ((workspaceId: WorkspaceId, documentId: DocumentId) => void)
    | undefined;
}

export interface JobCommitInput {
  readonly jobId: string;
  readonly leaseToken: string;
  readonly workspaceId: WorkspaceId;
  readonly blobId: string | null;
  readonly entityId: string | null;
  readonly targetVersion: number | null;
}

/**
 * Per-job commit inputs. Adding a committer means adding its narrowed input here, which keeps the
 * dispatcher's switch exhaustive with no type escapes.
 */
export interface WorkerJobCommitInputs {
  readonly blob_extract_pdf: JobCommitInput & {
    readonly blobId: AttachmentId;
    readonly result: PdfExtractionTaskResult;
  };
}

export type CommittedJobType = keyof WorkerJobCommitInputs;
export type JobCommitOutcome = PdfCommitOutcome;

export type JobCommitter<JobType extends CommittedJobType> = (
  deps: JobCommitDeps,
  input: WorkerJobCommitInputs[JobType],
) => Promise<JobCommitOutcome>;

export const API_JOB_COMMITTERS = {
  blob_extract_pdf: async (deps, input) =>
    await commitPdfExtractionResult(deps, {
      jobId: input.jobId,
      leaseToken: input.leaseToken,
      workspaceId: input.workspaceId,
      blobId: input.blobId,
      targetVersion: input.targetVersion,
      result: input.result,
    }),
} satisfies { readonly [K in CommittedJobType]: JobCommitter<K> };

export const API_COMMITTED_JOB_TYPES = Object.keys(API_JOB_COMMITTERS) as readonly CommittedJobType[];

export function isCommittedJobType(value: string): value is CommittedJobType {
  return Object.hasOwn(API_JOB_COMMITTERS, value);
}
