import type { AttachmentId, DocumentId, WorkspaceId } from "@inkade/core";
import type { CompletePendingIndexJobOutcome, InkadeDbKernel } from "@inkade/db";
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

/**
 * `fts_tokenize` API-side commit (layer 3 for `pending_index_jobs`).
 *
 * A remote worker only ever sends its tokenized text: the body that becomes the searchable row is
 * re-read from the live document under the same `target_version`, so a worker can never inject
 * arbitrary FTS content and a document edited between lease and commit cannot be indexed with an
 * older body. Version drift before this read collapses to `null` and the lease-guarded complete
 * reports `stale_version`/`stale_doc_removed` with zero writes. The envelope's workspace is
 * cross-checked against the leased row for the same reason `pdf-commit` does it: one lease may
 * only ever commit inside the workspace it was granted for.
 */
export interface CommitFtsTokenizeResultInput {
  readonly entityKey: string;
  readonly leaseToken: string;
  readonly targetVersion: number;
  readonly tokenizedText: string;
  /** Workspace the worker claims on the wire; must match the leased row before any write. */
  readonly workspaceId: WorkspaceId;
  /** API server UTC clock; the caller may freeze it in tests. */
  readonly nowIso?: string | undefined;
}

export async function commitFtsTokenizeResult(
  deps: { readonly kernel: InkadeDbKernel },
  input: CommitFtsTokenizeResultInput,
): Promise<CompletePendingIndexJobOutcome> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const lease = {
    entityKey: input.entityKey,
    leaseToken: input.leaseToken,
    targetVersion: input.targetVersion,
    nowIso,
  };
  const payload = await deps.kernel.searchRag.loadPendingIndexJobDocumentPayloadByKey(
    input.entityKey,
  );
  if (payload === null) {
    // Trashed, `system_hidden`, deleted or version-drifted: finish the lease without writing FTS.
    return deps.kernel.searchRag.completePendingIndexJobIfLeaseMatches(lease);
  }
  if (payload.workspaceId !== input.workspaceId) {
    // A lease is scoped to one workspace: a mismatched envelope is a lease error, and nothing —
    // not even the row's completion — may be written under the wrong workspace.
    return "lease_expired";
  }
  return deps.kernel.searchRag.completePendingIndexJobIfLeaseMatches({
    ...lease,
    ftsInput: {
      workspaceId: payload.workspaceId,
      entityType: payload.entityType,
      entitySubtype: payload.entitySubtype,
      entityId: payload.entityId,
      scopeRootId: payload.scopeRootId,
      spaceId: payload.spaceId,
      trustTier: payload.trustTier,
      updatedAt: payload.updatedAt,
      title: payload.title,
      body: payload.body,
    },
    precomputedTokens: input.tokenizedText,
  });
}
