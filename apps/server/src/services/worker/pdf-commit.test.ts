import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asWorkspaceId,
  type AttachmentId,
  type DocumentId,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, type InkadeDbKernel, type WorkerJobRow } from "@inkade/db";
import { createCommandPipeline } from "../../application/command-pipeline.ts";
import { createExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
} from "../../test/harness.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { attachPdfAssetCommand } from "../pdf/commands.ts";
import { createSqliteJobQueuePort } from "./job-queue-port.ts";
import { commitPdfExtractionResult } from "./pdf-commit.ts";
import { extractPdfTaskResult } from "./task-executors-pdf.ts";

afterEach(cleanupAllTestServers);

interface ClaimedJobFixture {
  readonly kernel: InkadeDbKernel;
  readonly services: InkadeServices;
  readonly sseHub: SseHub;
  readonly owner: Principal;
  readonly attachmentId: AttachmentId;
  readonly documentId: DocumentId;
  readonly bytes: Uint8Array;
  readonly job: WorkerJobRow & { readonly leaseToken: string };
}

interface SeedOptions {
  readonly jobType?: string;
  readonly targetVersion?: number;
  /** Mounts a real `document_assets` row through the production attach command. */
  readonly mountAsset?: boolean;
  readonly trashCompanionDocument?: boolean;
}

function countDerivatives(kernel: InkadeDbKernel): number {
  const row = kernel.sqlite
    .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM blob_derivatives")
    .get();
  return row?.n ?? 0;
}

/**
 * Seeds one `worker_jobs` row for a real attachment bound to a real document and claims it, so
 * every test starts from a genuine `(jobId, leaseToken)` pair rather than a hand-built row.
 */
async function seedClaimedJob(options: SeedOptions = {}): Promise<ClaimedJobFixture> {
  const app = await createTestApp({ prefix: "inkade-s22-pdf-commit-", inMemory: true });
  const { kernel, services, sseHub } = app.instance;
  // The embedded loop is stopped: the test drives claim/commit itself, so nothing races the lease.
  await services.localJobLoop.stop();
  const owner = makeOwnerPrincipal();
  const document = await services.document.createDocument(owner, {
    spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    kind: "outline",
    title: "Commit Probe Host",
    contentMarkdown: "",
  });
  const bytes = buildMinimalPdfBytes(["commit probe page one", "commit probe page two"]);
  const uploaded = await services.attachment.uploadAttachment(owner, {
    bindTarget: { entityType: "document", entityId: document.id, role: "source_pdf" },
    filename: "commit-probe.pdf",
    mimeType: "application/pdf",
    bytes,
  });

  if (options.mountAsset === true) {
    const pipeline = createCommandPipeline({ kernel, sseHub });
    await pipeline.run(
      attachPdfAssetCommand({
        kernel,
        documentService: services.document,
        outlineService: services.outline,
      }),
      owner,
      {
        companionDocumentId: document.id,
        attachmentId: uploaded.attachment.id,
        filename: "commit-probe.pdf",
      },
      createExecutionContext({ transport: "rest" }),
    );
  }
  if (options.trashCompanionDocument === true) {
    await services.document.trashDocument(owner, document.id);
  }

  const jobType = options.jobType ?? "blob_extract_pdf";
  const jobId = randomUUID();
  await kernel.workerJobs.enqueueWorkerJob({
    id: jobId,
    workspaceId: owner.workspaceId,
    jobType,
    dedupeKey: `probe:${jobId}`,
    blobId: uploaded.attachment.id,
    entityType: "document",
    entityId: document.id,
    ...(options.targetVersion !== undefined ? { targetVersion: options.targetVersion } : {}),
    payloadJson: JSON.stringify({ blobId: uploaded.attachment.id }),
    nowIso: new Date().toISOString(),
  });
  const queue = createSqliteJobQueuePort({ kernel, leaseOwner: "s22-pdf-commit-probe" });
  const [claimed] = await queue.claimWorkerJobs({ limit: 1, jobTypes: [jobType] });
  if (!claimed?.leaseToken) throw new Error(`probe job ${jobId} was not claimable`);
  return {
    kernel,
    services,
    sseHub,
    owner,
    attachmentId: uploaded.attachment.id,
    documentId: document.id,
    bytes,
    job: { ...claimed, leaseToken: claimed.leaseToken },
  };
}

describe("commitPdfExtractionResult lease binding", () => {
  test("rejects a mismatched workspaceId with zero writes and keeps the lease leased", async () => {
    const fixture = await seedClaimedJob();
    const outcome = await commitPdfExtractionResult(
      { kernel: fixture.kernel },
      {
        jobId: fixture.job.id,
        leaseToken: fixture.job.leaseToken,
        workspaceId: asWorkspaceId("ws_some_other_workspace"),
        blobId: fixture.attachmentId,
        targetVersion: fixture.job.targetVersion,
        result: await extractPdfTaskResult(fixture.bytes),
      },
    );
    expect(outcome).toBe("lease_expired");
    expect(countDerivatives(fixture.kernel)).toBe(0);
    const reloaded = await fixture.kernel.workerJobs.getWorkerJobById(fixture.job.id);
    expect(reloaded?.status).toBe("leased");
    expect(reloaded?.leaseToken).toBe(fixture.job.leaseToken);
  });

  test("rejects a mismatched blobId even when the presented blob exists", async () => {
    const fixture = await seedClaimedJob();
    const other = await fixture.services.attachment.uploadAttachment(fixture.owner, {
      bindTarget: { entityType: "document", entityId: fixture.documentId, role: "source_pdf" },
      filename: "other.pdf",
      mimeType: "application/pdf",
      bytes: buildMinimalPdfBytes("unrelated page"),
    });
    expect(other.attachment.id).not.toBe(fixture.attachmentId);

    const outcome = await commitPdfExtractionResult(
      { kernel: fixture.kernel },
      {
        jobId: fixture.job.id,
        leaseToken: fixture.job.leaseToken,
        workspaceId: fixture.owner.workspaceId,
        blobId: other.attachment.id,
        targetVersion: fixture.job.targetVersion,
        result: await extractPdfTaskResult(fixture.bytes),
      },
    );
    expect(outcome).toBe("lease_expired");
    expect(countDerivatives(fixture.kernel)).toBe(0);
    const reloaded = await fixture.kernel.workerJobs.getWorkerJobById(fixture.job.id);
    expect(reloaded?.status).toBe("leased");
    expect(reloaded?.leaseToken).toBe(fixture.job.leaseToken);
  });

  test("rejects a job that is not a blob_extract_pdf row", async () => {
    const fixture = await seedClaimedJob({ jobType: "blob_image_ocr" });
    const outcome = await commitPdfExtractionResult(
      { kernel: fixture.kernel },
      {
        jobId: fixture.job.id,
        leaseToken: fixture.job.leaseToken,
        workspaceId: fixture.owner.workspaceId,
        blobId: fixture.attachmentId,
        targetVersion: fixture.job.targetVersion,
        result: await extractPdfTaskResult(fixture.bytes),
      },
    );
    expect(outcome).toBe("lease_expired");
    expect(countDerivatives(fixture.kernel)).toBe(0);
    const reloaded = await fixture.kernel.workerJobs.getWorkerJobById(fixture.job.id);
    expect(reloaded?.status).toBe("leased");
    expect(reloaded?.leaseToken).toBe(fixture.job.leaseToken);
  });
});

describe("commitPdfExtractionResult targetVersion fence", () => {
  test("an omitted caller version never skips a stored fence", async () => {
    const fixture = await seedClaimedJob({ targetVersion: 7 });
    expect(fixture.job.targetVersion).toBe(7);
    const result = await extractPdfTaskResult(fixture.bytes);

    const omitted = await commitPdfExtractionResult(
      { kernel: fixture.kernel },
      {
        jobId: fixture.job.id,
        leaseToken: fixture.job.leaseToken,
        workspaceId: fixture.owner.workspaceId,
        blobId: fixture.attachmentId,
        result,
      },
    );
    expect(omitted).toBe("stale_version");
    expect(countDerivatives(fixture.kernel)).toBe(0);

    const matched = await commitPdfExtractionResult(
      { kernel: fixture.kernel },
      {
        jobId: fixture.job.id,
        leaseToken: fixture.job.leaseToken,
        workspaceId: fixture.owner.workspaceId,
        blobId: fixture.attachmentId,
        targetVersion: 7,
        result,
      },
    );
    expect(matched).toBe("completed");
    expect(countDerivatives(fixture.kernel)).toBeGreaterThan(0);
    const reloaded = await fixture.kernel.workerJobs.getWorkerJobById(fixture.job.id);
    expect(reloaded?.status).toBe("completed");
    expect(reloaded?.leaseToken).toBeNull();
  });
});

describe("commitPdfExtractionResult sync.poke scope", () => {
  test("a real asset backfill on a live document pokes sync exactly once", async () => {
    const fixture = await seedClaimedJob({ mountAsset: true });
    const published: InkadeEvent[] = [];
    const unsubscribe = fixture.sseHub.onPublish((event) => published.push(event));
    const outcome = await commitPdfExtractionResult(
      { kernel: fixture.kernel, sseHub: fixture.sseHub },
      {
        jobId: fixture.job.id,
        leaseToken: fixture.job.leaseToken,
        workspaceId: fixture.owner.workspaceId,
        blobId: fixture.attachmentId,
        targetVersion: fixture.job.targetVersion,
        result: await extractPdfTaskResult(fixture.bytes),
      },
    );
    unsubscribe();
    expect(outcome).toBe("completed");
    expect(published.filter((event) => event.type === "sync.poke")).toHaveLength(1);
  });

  test("a backfill that cannot write a changelog row (trashed companion) never pokes sync", async () => {
    const fixture = await seedClaimedJob({ mountAsset: true, trashCompanionDocument: true });
    const published: InkadeEvent[] = [];
    const unsubscribe = fixture.sseHub.onPublish((event) => published.push(event));
    const outcome = await commitPdfExtractionResult(
      { kernel: fixture.kernel, sseHub: fixture.sseHub },
      {
        jobId: fixture.job.id,
        leaseToken: fixture.job.leaseToken,
        workspaceId: fixture.owner.workspaceId,
        blobId: fixture.attachmentId,
        targetVersion: fixture.job.targetVersion,
        result: await extractPdfTaskResult(fixture.bytes),
      },
    );
    unsubscribe();
    expect(outcome).toBe("completed");
    expect(published).toEqual([]);
    // Derivatives still land: only the outward signal is suppressed, never the local extraction.
    const pages = await fixture.kernel.blob.getBlobDerivative(
      fixture.owner.workspaceId,
      fixture.attachmentId,
      "pdf_pages",
    );
    expect(pages?.payloadJson).toBeDefined();
  });
});
