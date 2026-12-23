import {
  asAttachmentId,
  ATTACHMENT_EXTRACTION_STATUSES,
  BLOB_DERIVATIVE_KINDS,
  DOCUMENT_VISIBILITIES,
  type AttachmentId,
  type BlobDerivativeKind,
  type DocumentAsset,
  type DocumentRecord,
  type WorkspaceId,
  ACTOR_TYPES,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { PostCommitQueue } from "../../application/post-commit.ts";
import { documentEntityChanged, workspaceEntityChanged } from "../../realtime/entity-events.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import { indexBoundObjects } from "../blob/derivative-commands.ts";
import { decodePdfPagesPayload, type DecodedPdfPages } from "../pdf/page-payload.ts";
import type { PdfExtractionTaskResult } from "./task-specs.ts";

/**
 * Layer 3 of the three-layer worker registry, `blob_extract_pdf` only: the API-side commit.
 *
 * This is pure internal kernel maintenance, so it never fabricates a `Principal` and never calls
 * a user-scoped service: the short `runInTx` writes the local-only derivatives, the late backfill
 * rows and the per-page FTS keys, and every outward signal (`sync.poke`, `document_asset` SSE,
 * document reindex) is published strictly after that transaction commits.
 */

export interface PdfCommitDeps {
  readonly kernel: InkadeDbKernel;
  readonly sseHub?: Pick<SseHub, "publish"> | undefined;
  readonly onDocumentChanged?:
    | ((workspaceId: WorkspaceId, documentId: DocumentRecord["id"]) => void)
    | undefined;
}

export interface CommitPdfExtractionResultInput {
  readonly jobId: string;
  readonly leaseToken: string;
  readonly workspaceId: WorkspaceId;
  readonly blobId: AttachmentId;
  readonly targetVersion?: number | null | undefined;
  readonly result: PdfExtractionTaskResult;
  /** API server UTC clock; the caller may freeze it in tests. */
  readonly nowIso?: string | undefined;
}

export type PdfCommitOutcome = "completed" | "lease_expired" | "stale_version";

/** The only job type this committer owns; also the lease binding checked inside the transaction. */
const PDF_EXTRACTION_JOB_TYPE = "blob_extract_pdf";

/** Documents without any properties keep an empty map; a late backfill only adds `pdfPageCount`. */
const EMPTY_DOCUMENT_PROPERTIES: Readonly<Record<string, unknown>> = {};

function findDerivative(
  result: PdfExtractionTaskResult,
  kind: Exclude<BlobDerivativeKind, "transcript">,
): string | null {
  const entry = result.derivatives.find((derivative) => derivative.kind === kind);
  return entry?.payloadJson ?? null;
}

async function backfillDocumentAsset(
  deps: PdfCommitDeps,
  queue: PostCommitQueue,
  input: {
    readonly workspaceId: WorkspaceId;
    readonly asset: DocumentAsset;
    readonly pages: DecodedPdfPages;
  },
): Promise<boolean> {
  const { kernel } = deps;
  const { workspaceId, asset, pages } = input;
  const companionDocumentId = asset.companionDocumentId;
  // `emitDocumentAssetSync` skips the `put` changelog row when the companion document is gone or
  // trashed, so a backfill that only touches such an asset must not publish a `sync.poke` either.
  const companion = companionDocumentId
    ? await kernel.proseTree.getDocumentById(workspaceId, companionDocumentId)
    : null;
  const assetChangelogWritten =
    companionDocumentId === null || (companion !== null && companion.trashedAt === null);
  // `annotations` is intentionally absent from the patch: user annotations survive verbatim.
  const updated = await kernel.blob.updateDocumentAsset(workspaceId, asset.id, {
    pageCount: pages.totalPages,
    extractedPages: [...pages.pages],
  });

  if (companionDocumentId === null) {
    queue.enqueueEntityEvent(
      workspaceEntityChanged(
        { workspaceId, actorType: ACTOR_TYPES.byKey.System },
        { entity: "document_asset", action: "updated", entityId: updated.id },
      ),
    );
    return assetChangelogWritten;
  }
  if (companion === null || companion.trashedAt !== null) return assetChangelogWritten;

  // Only `pdfPageCount` is patched: title/content/outline nodes belong to the user and are never
  // rewritten by a late worker completion.
  const document = await kernel.proseTree.updateDocument(workspaceId, companionDocumentId, {
    properties: {
      ...(companion.properties ?? EMPTY_DOCUMENT_PROPERTIES),
      pdfPageCount: pages.totalPages,
    },
  });
  // `updateDocument` always records its own `document` changelog row, even for `SystemHidden`.
  if (document.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) return true;

  // The asset now owns per-page keys; drop any `att:` projection written before it existed.
  await kernel.searchRag.deleteFtsByEntityKeyPrefix(`att:${asset.attachmentId}:`);
  for (const page of pages.pages) {
    if (page.text.trim().length === 0) continue;
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `pdf:${asset.id}:p${page.page}`,
      workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtype: document.kind,
      entityId: document.id,
      scopeRootId: document.id,
      spaceId: document.spaceId,
      trustTier: document.trustTier,
      trashedAt: document.trashedAt,
      updatedAt: document.updatedAt,
      title: `${document.title} (Page ${page.page})`,
      body: page.text,
    });
  }

  queue.enqueueEntityEvent(documentEntityChanged(
    { workspaceId, actorType: ACTOR_TYPES.byKey.System },
    document,
    {
      entity: "document_asset",
      action: "updated",
      entityId: updated.id,
      relatedDocumentId: document.id,
    },
  ));
  queue.enqueueDocumentIndex(workspaceId, document.id);
  return true;
}

function isAlreadyExtracted(asset: DocumentAsset): boolean {
  return asset.pageCount !== 0 || (asset.extractedPages?.length ?? 0) > 0;
}

/**
 * Commits one `blob_extract_pdf` result. The lease is re-validated inside the write transaction
 * (an expired or superseded lease returns `lease_expired`/`stale_version` with zero writes), then
 * derivatives, asset backfill, document properties, per-page FTS and the changelog rows land in
 * the same short transaction.
 */
export async function commitPdfExtractionResult(
  deps: PdfCommitDeps,
  input: CommitPdfExtractionResultInput,
): Promise<PdfCommitOutcome> {
  const { kernel } = deps;
  const nowIso = input.nowIso ?? new Date().toISOString();
  const queue = new PostCommitQueue(kernel.tx);

  const outcome = await kernel.tx.runInTx(async (): Promise<PdfCommitOutcome> => {
    const job = await kernel.workerJobs.getWorkerJobById(input.jobId);
    if (!job) return "lease_expired";
    // The lease is bound to exactly one (job type, workspace, blob): a caller presenting a valid
    // `(jobId, leaseToken)` pair for a different row must never write through this one, or a late
    // completion could overwrite another workspace's derivatives, asset rows and FTS keys.
    if (job.jobType !== PDF_EXTRACTION_JOB_TYPE) return "lease_expired";
    if (job.workspaceId !== input.workspaceId) return "lease_expired";
    if (job.blobId === null || job.blobId !== input.blobId) return "lease_expired";
    // A stored version fence can never be skipped by omitting the caller's version: `null` only
    // matches a job that carries no fence at all.
    if ((input.targetVersion ?? null) !== job.targetVersion) return "stale_version";
    if (
      job.status !== "leased" ||
      job.leaseToken !== input.leaseToken ||
      job.leaseUntil === null ||
      job.leaseUntil <= nowIso
    ) {
      return "lease_expired";
    }

    // From here on the job row is the single source of truth for every write below.
    const workspaceId = job.workspaceId;
    const blobId = asAttachmentId(job.blobId);
    const targetVersion = job.targetVersion;

    const blob = await kernel.blob.getAttachmentById(workspaceId, blobId, {
      includeDeleted: true,
    });
    if (!blob || blob.deletedAt !== null) {
      // The asset was hard-deleted while the job was leased: finish the lease without resurrecting
      // derivative rows for a blob that no longer exists.
      const completed = await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
        jobId: input.jobId,
        leaseToken: input.leaseToken,
        targetVersion,
        nowIso,
      });
      return completed === "completed" ? "completed" : "lease_expired";
    }

    for (const derivative of input.result.derivatives) {
      await kernel.blob.upsertBlobDerivative(workspaceId, {
        blobId,
        kind: derivative.kind,
        payloadJson: derivative.payloadJson,
        byteSize: derivative.byteSize,
        errorCode: derivative.errorCode ?? null,
      });
    }
    if (input.result.status === ATTACHMENT_EXTRACTION_STATUSES.byKey.Failed) {
      await kernel.blob.upsertBlobDerivative(workspaceId, {
        blobId,
        kind: BLOB_DERIVATIVE_KINDS.byKey.ExtractedText,
        payloadJson: null,
        byteSize: 0,
        errorCode: input.result.failureErrorCode ?? "EXTRACTION_FAILED",
      });
    }

    const pages =
      input.result.status === ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready
        ? decodePdfPagesPayload(findDerivative(input.result, BLOB_DERIVATIVE_KINDS.byKey.PdfPages))
        : null;
    const assets = await kernel.blob.listDocumentAssetsByAttachment(workspaceId, blobId);
    if (assets.length === 0) {
      // Standalone blob: keep the historical `att:<blobId>:<docId>` projection (comment inline
      // refs are still skipped by `indexBoundObjects`).
      await indexBoundObjects(kernel, {
        workspaceId,
        blobId,
        ...(input.result.indexText !== undefined ? { indexText: input.result.indexText } : {}),
      });
    } else if (pages !== null && pages.totalPages > 0) {
      for (const asset of assets) {
        if (isAlreadyExtracted(asset)) continue;
        const backfilled = await backfillDocumentAsset(deps, queue, { workspaceId, asset, pages });
        // Only a backfill that actually wrote a `sync_changelog` row needs a client poke.
        if (backfilled) queue.enqueueSyncPoke({ workspaceId, reason: "system_write" });
      }
    }

    const completed = await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
      jobId: input.jobId,
      leaseToken: input.leaseToken,
      targetVersion,
      nowIso,
    });
    if (completed !== "completed") {
      throw new Error(
        `blob_extract_pdf commit expected a live lease, got ${completed} for job ${input.jobId}`,
      );
    }
    return "completed";
  });

  if (outcome === "completed" && !queue.isEmpty()) {
    await queue.flush({
      syncAudit: kernel.syncAudit,
      publish: (event) => {
        deps.sseHub?.publish(event);
      },
      ...(deps.onDocumentChanged !== undefined
        ? { onDocumentChanged: deps.onDocumentChanged }
        : {}),
    });
  }
  return outcome;
}
