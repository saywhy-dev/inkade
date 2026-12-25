import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asSpaceId,
  type DocumentAsset,
  type DocumentRecord,
  type OutlineNode,
  type PublishableInkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, type InkadeDbKernel } from "@inkade/db";
import { createCommandPipeline } from "../../application/command-pipeline.ts";
import { createExecutionContext } from "../../application/execution-context.ts";
import { attachPdfAssetCommand } from "../pdf/commands.ts";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
} from "../../test/harness.ts";
import { MAX_SYNC_PDF_WAITERS } from "./job-notifier.ts";
import { createSqliteJobQueuePort } from "./job-queue-port.ts";
import { commitPdfExtractionResult } from "./pdf-commit.ts";
import { extractPdfTaskResult } from "./task-executors-pdf.ts";

afterEach(cleanupAllTestServers);

interface PdfUploadBody {
  readonly asset: DocumentAsset;
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
}

/** Owns a plain `ArrayBuffer` so `File`/`Blob` accept it without a type assertion. */
function ownedBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function ftsKeysFor(kernel: InkadeDbKernel, prefix: string): string[] {
  return kernel.sqlite
    .query<{ entity_key: string }, [string]>(
      "SELECT entity_key FROM search_fts WHERE entity_key LIKE ? ORDER BY entity_key ASC",
    )
    .all(`${prefix}%`)
    .map((row) => row.entity_key);
}

describe("blob_extract_pdf durable job: embedded loop end-to-end", () => {
  test("POST /api/v1/pdf/upload drains real worker_jobs and returns real pages with only pdf:* FTS keys", async () => {
    const app = await createTestApp({ prefix: "inkade-s22-pdf-embedded-", inMemory: true });
    const { instance } = app;
    const pdfBytes = buildMinimalPdfBytes(["Embedded page one", "Embedded page two"]);

    const form = new FormData();
    form.set("file", new File([ownedBuffer(pdfBytes)], "embedded.pdf", { type: "application/pdf" }));
    form.set("spaceId", DEFAULT_SPACE_IDS.research);
    const response = await instance.app.request("http://localhost/api/v1/pdf/upload", {
      method: "POST",
      body: form,
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as PdfUploadBody;

    expect(body.asset.pageCount).toBe(2);
    expect(body.asset.extractedPages?.map((page) => page.page)).toEqual([1, 2]);
    expect(body.asset.extractedPages?.[0]?.text).toContain("Embedded page one");
    expect(body.document.properties?.pdfPageCount).toBe(2);
    expect(body.nodes.map((node) => node.contentMarkdown)).toContain("embedded.pdf (2p)");

    const jobs = instance.kernel.sqlite
      .query<{ job_type: string; status: string; dedupe_key: string }, []>(
        "SELECT job_type, status, dedupe_key FROM worker_jobs",
      )
      .all();
    expect(jobs).toEqual([
      {
        job_type: "blob_extract_pdf",
        status: "completed",
        dedupe_key: `pdf:${body.asset.attachmentId}`,
      },
    ]);

    // Per-page FTS only: the deprecated `att:<blob>:<doc>` duplicate must never be written for a
    // PDF that already owns `document_assets`.
    expect(ftsKeysFor(instance.kernel, `pdf:${body.asset.id}:`)).toEqual([
      `pdf:${body.asset.id}:p1`,
      `pdf:${body.asset.id}:p2`,
    ]);
    expect(ftsKeysFor(instance.kernel, `att:${body.asset.attachmentId}:`)).toEqual([]);

    const extractedText = await instance.kernel.blob.getBlobDerivative(
      body.document.workspaceId,
      asAttachmentId(body.asset.attachmentId),
      "extracted_text",
    );
    expect(extractedText?.errorCode ?? null).toBeNull();
    expect(JSON.parse(extractedText?.payloadJson ?? "null")).toContain("Embedded page one");
    const pdfPages = await instance.kernel.blob.getBlobDerivative(
      body.document.workspaceId,
      asAttachmentId(body.asset.attachmentId),
      "pdf_pages",
    );
    expect(JSON.parse(pdfPages?.payloadJson ?? "null")).toMatchObject({ totalPages: 2 });
  });
});

describe("blob_extract_pdf late completion", () => {
  test("saturated wait mounts pageCount 0, then the late commit backfills without clobbering user edits", async () => {
    const app = await createTestApp({ prefix: "inkade-s22-pdf-late-", inMemory: true });
    const { instance } = app;
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    await services.localJobLoop.stop();

    // Saturate the bounded synchronous wait so the upload degrades with zero waiting.
    const warmups = Array.from({ length: MAX_SYNC_PDF_WAITERS }, (_, index) =>
      services.jobNotifier.waitForCompletion(`warmup_${index}`, 10_000),
    );
    const pdfBytes = buildMinimalPdfBytes(["Late page one", "Late page two"]);
    const uploaded = await services.pdf.uploadPdfWorkspace(
      owner,
      {
        filename: "late.pdf",
        bytes: pdfBytes,
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      },
      createExecutionContext({ transport: "rest" }),
    );
    for (let index = 0; index < MAX_SYNC_PDF_WAITERS; index += 1) {
      services.jobNotifier.notifyJobFinished(`warmup_${index}`, "completed");
    }
    await Promise.all(warmups);

    expect(uploaded.asset.pageCount).toBe(0);
    expect(uploaded.asset.extractedPages ?? []).toEqual([]);
    expect(uploaded.document.properties?.pdfPageCount).toBe(0);
    const placeholderNodes = await kernel.proseTree.listOutlineNodes(uploaded.document.id);
    expect(placeholderNodes.map((node) => node.contentMarkdown)).toEqual(["late.pdf"]);

    // User-owned state that the worker commit must never overwrite.
    const annotation = await services.pdf.createAnnotation(owner, uploaded.asset.id, {
      page: 1,
      rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
      quote: "Late page one",
    });
    await services.document.updateDocument(owner, uploaded.document.id, {
      title: "User Renamed PDF",
    });
    await services.outline.updateNode(owner, placeholderNodes[0]!.id, {
      contentMarkdown: "user edited node",
    });

    const queue = createSqliteJobQueuePort({ kernel, leaseOwner: "s22-late-worker" });
    const claimed = await queue.claimWorkerJobs({
      limit: 1,
      jobTypes: ["blob_extract_pdf"],
    });
    expect(claimed).toHaveLength(1);
    const job = claimed[0]!;
    expect(job.dedupeKey).toBe(`pdf:${uploaded.asset.attachmentId}`);
    expect(job.leaseToken).not.toBeNull();

    const published: PublishableInkadeEvent[] = [];
    instance.sseHub.onPublish((event) => published.push(event));
    const reindexed: string[] = [];
    const result = await extractPdfTaskResult(pdfBytes);
    const outcome = await commitPdfExtractionResult(
      {
        kernel,
        sseHub: instance.sseHub,
        onDocumentChanged: (_workspaceId, documentId) => reindexed.push(documentId),
      },
      {
        jobId: job.id,
        leaseToken: job.leaseToken!,
        workspaceId: owner.workspaceId,
        blobId: asAttachmentId(job.blobId!),
        targetVersion: job.targetVersion,
        result,
      },
    );
    expect(outcome).toBe("completed");

    const asset = await kernel.blob.getDocumentAssetById(owner.workspaceId, uploaded.asset.id);
    expect(asset?.pageCount).toBe(2);
    expect(asset?.extractedPages?.map((page) => page.page)).toEqual([1, 2]);
    expect(asset?.annotations.map((entry) => entry.id)).toEqual([annotation.annotation.id]);

    const document = await kernel.proseTree.getDocumentById(owner.workspaceId, uploaded.document.id);
    expect(document?.properties?.pdfPageCount).toBe(2);
    expect(document?.title).toBe("User Renamed PDF");
    // Outline bodies live in nodes: the backfill never rewrites `contentMarkdown`.
    expect(document?.contentMarkdown).toBe("");
    const nodesAfter = await kernel.proseTree.listOutlineNodes(uploaded.document.id);
    expect(nodesAfter.find((node) => node.id === placeholderNodes[0]!.id)?.contentMarkdown).toBe(
      "user edited node",
    );
    // The annotation added exactly one quote node; the backfill must never add a second PDF node.
    expect(nodesAfter).toHaveLength(placeholderNodes.length + 1);

    expect(ftsKeysFor(kernel, `pdf:${uploaded.asset.id}:`)).toEqual([
      `pdf:${uploaded.asset.id}:p1`,
      `pdf:${uploaded.asset.id}:p2`,
    ]);
    expect(ftsKeysFor(kernel, `att:${uploaded.asset.attachmentId}:`)).toEqual([]);

    const pokes = published.filter((event) => event.type === "sync.poke");
    expect(pokes.some((event) => event.payload.reason === "system_write")).toBe(true);
    const assetEvents = published.filter(
      (event) =>
        event.type === "entity.changed" &&
        event.payload.entity === "document_asset" &&
        event.payload.action === "updated",
    );
    expect(assetEvents.length).toBeGreaterThan(0);
    expect(reindexed).toContain(uploaded.document.id);

    const completedJob = await kernel.workerJobs.getWorkerJobById(job.id);
    expect(completedJob?.status).toBe("completed");
  });
});

describe("attach command re-reads pdf_pages inside its own commit (timeout→complete race)", () => {
  test("an already-committed derivative lands real page counts instead of the placeholder", async () => {
    const app = await createTestApp({ prefix: "inkade-s22-pdf-toctou-", inMemory: true });
    const { instance } = app;
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const pipeline = createCommandPipeline({ kernel, sseHub: instance.sseHub });
    const document = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "outline",
      title: "TOCTOU Host",
      contentMarkdown: "",
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: document.id, role: "source_pdf" },
      filename: "race.pdf",
      mimeType: "application/pdf",
      bytes: buildMinimalPdfBytes("race"),
    });
    const payloadJson = JSON.stringify({
      totalPages: 3,
      pages: [
        { page: 1, text: "race one" },
        { page: 2, text: "race two" },
        { page: 3, text: "race three" },
      ],
    });
    await kernel.blob.upsertBlobDerivative(owner.workspaceId, {
      blobId: uploaded.attachment.id,
      kind: "pdf_pages",
      payloadJson,
      byteSize: Buffer.byteLength(payloadJson, "utf8"),
    });

    const attached = await pipeline.run(
      attachPdfAssetCommand({
        kernel,
        documentService: services.document,
        outlineService: services.outline,
      }),
      owner,
      {
        companionDocumentId: document.id,
        attachmentId: uploaded.attachment.id,
        filename: "race.pdf",
      },
      createExecutionContext({ transport: "rest" }),
    );

    expect(attached.asset.pageCount).toBe(3);
    expect(attached.asset.extractedPages?.map((page) => page.page)).toEqual([1, 2, 3]);
    expect(attached.document?.properties?.pdfPageCount).toBe(3);
    expect(attached.nodes.map((node) => node.contentMarkdown)).toEqual(["race.pdf (3p)"]);
    expect(ftsKeysFor(kernel, `pdf:${attached.asset.id}:`)).toEqual([
      `pdf:${attached.asset.id}:p1`,
      `pdf:${attached.asset.id}:p2`,
      `pdf:${attached.asset.id}:p3`,
    ]);
  });

  test("no committed derivative mounts the pageCount 0 placeholder with a bare filename node", async () => {
    const app = await createTestApp({ prefix: "inkade-s22-pdf-placeholder-", inMemory: true });
    const { instance } = app;
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    const pipeline = createCommandPipeline({ kernel, sseHub: instance.sseHub });
    const document = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "outline",
      title: "Placeholder Host",
      contentMarkdown: "",
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: document.id, role: "source_pdf" },
      filename: "pending.pdf",
      mimeType: "application/pdf",
      bytes: buildMinimalPdfBytes("pending"),
    });

    const attached = await pipeline.run(
      attachPdfAssetCommand({
        kernel,
        documentService: services.document,
        outlineService: services.outline,
      }),
      owner,
      {
        companionDocumentId: document.id,
        attachmentId: uploaded.attachment.id,
        filename: "pending.pdf",
      },
      createExecutionContext({ transport: "rest" }),
    );

    expect(attached.asset.pageCount).toBe(0);
    expect(attached.asset.extractedPages ?? []).toEqual([]);
    expect(attached.document?.properties?.pdfPageCount).toBe(0);
    expect(attached.nodes.map((node) => node.contentMarkdown)).toEqual(["pending.pdf"]);
  });
});

describe("LocalJobLoop claim filtering and shutdown lease release", () => {
  test("claims only registered worker_jobs types and gives an unstarted lease back without spending attempts", async () => {
    const app = await createTestApp({ prefix: "inkade-s22-loop-claim-", inMemory: true });
    const { instance } = app;
    const { kernel, services } = instance;
    const owner = makeOwnerPrincipal();
    await services.localJobLoop.stop();
    const document = await services.document.createDocument(owner, {
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      kind: "outline",
      title: "Claim Host",
      contentMarkdown: "",
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: document.id, role: "source_pdf" },
      filename: "claim.pdf",
      mimeType: "application/pdf",
      bytes: buildMinimalPdfBytes("claim"),
    });
    const nowIso = new Date().toISOString();
    await kernel.workerJobs.enqueueWorkerJob({
      id: randomUUID(),
      workspaceId: owner.workspaceId,
      jobType: "blob_image_ocr",
      dedupeKey: `ocr:${uploaded.attachment.id}`,
      blobId: uploaded.attachment.id,
      entityType: "document",
      entityId: document.id,
      payloadJson: JSON.stringify({ blobId: uploaded.attachment.id }),
      nowIso,
    });
    await kernel.workerJobs.enqueueWorkerJob({
      id: randomUUID(),
      workspaceId: owner.workspaceId,
      jobType: "blob_extract_pdf",
      dedupeKey: `pdf:${uploaded.attachment.id}`,
      blobId: uploaded.attachment.id,
      entityType: "document",
      entityId: document.id,
      payloadJson: JSON.stringify({ blobId: uploaded.attachment.id }),
      nowIso,
    });

    const queue = createSqliteJobQueuePort({ kernel, leaseOwner: "s22-claim-probe" });
    const claimed = await queue.claimWorkerJobs({
      limit: 5,
      jobTypes: ["blob_extract_pdf"],
    });
    expect(claimed.map((job) => job.jobType)).toEqual(["blob_extract_pdf"]);
    const [job] = claimed;
    expect(job?.attempts).toBe(1);
    expect(job?.status).toBe("leased");

    const released = await queue.releaseUnstartedWorkerJobLease({
      jobId: job!.id,
      leaseToken: job!.leaseToken!,
      targetVersion: job!.targetVersion,
    });
    expect(released).toBe(true);
    const reloaded = await kernel.workerJobs.getWorkerJobById(job!.id);
    expect(reloaded?.status).toBe("pending");
    expect(reloaded?.attempts).toBe(0);
    expect(reloaded?.leaseToken).toBeNull();

    // The unsupported type stayed untouched: it was never claimable by this loop.
    const others = kernel.sqlite
      .query<{ job_type: string; status: string }, []>(
        "SELECT job_type, status FROM worker_jobs WHERE job_type = 'blob_image_ocr'",
      )
      .all();
    expect(others).toEqual([{ job_type: "blob_image_ocr", status: "pending" }]);
  });
});

describe("worker-mode switch", () => {
  test("defaults to embedded and fails closed on an unknown mode", async () => {
    const { resolveWorkerModeFromEnv, WORKER_MODES } = await import("./worker-mode.ts");
    expect(resolveWorkerModeFromEnv({})).toBe(WORKER_MODES.byKey.Embedded);
    expect(resolveWorkerModeFromEnv({ INKADE_WORKER_MODE: "remote" })).toBe(
      WORKER_MODES.byKey.Remote,
    );
    expect(() => resolveWorkerModeFromEnv({ INKADE_WORKER_MODE: "banana" })).toThrow(
      /Invalid INKADE_WORKER_MODE/,
    );
  });
});
