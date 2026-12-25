import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { asSpaceId, type AttachmentId, type DocumentId, type WorkspaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, type InkadeDbKernel } from "@inkade/db";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
} from "../../test/harness.ts";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import { createJobActivityNotifier } from "./job-notifier.ts";
import { createSqliteJobQueuePort } from "./job-queue-port.ts";
import { LocalJobLoop, type LocalJobLoopOptions } from "./local-job-loop.ts";
import type { PdfExtractionTaskResult } from "./task-specs.ts";

afterEach(cleanupAllTestServers);

interface LoopProbe {
  readonly kernel: InkadeDbKernel;
  readonly workspaceId: WorkspaceId;
  readonly attachmentId: AttachmentId;
  readonly documentId: DocumentId;
  readonly bytes: Uint8Array;
  readonly jobId: string;
}

async function seedPendingPdfJob(options: { readonly jobType?: string } = {}): Promise<LoopProbe> {
  const app = await createTestApp({ prefix: "inkade-s22-loop-", inMemory: true });
  const { kernel, services } = app.instance;
  // The app's own embedded loop is stopped: each test owns the only consumer.
  await services.localJobLoop.stop();
  const owner = makeOwnerPrincipal();
  const document = await services.document.createDocument(owner, {
    spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
    kind: "outline",
    title: "Loop Probe Host",
    contentMarkdown: "",
  });
  const bytes = buildMinimalPdfBytes("loop probe page");
  const uploaded = await services.attachment.uploadAttachment(owner, {
    bindTarget: { entityType: "document", entityId: document.id, role: "source_pdf" },
    filename: "loop-probe.pdf",
    mimeType: "application/pdf",
    bytes,
  });
  const jobId = randomUUID();
  await kernel.workerJobs.enqueueWorkerJob({
    id: jobId,
    workspaceId: owner.workspaceId,
    jobType: options.jobType ?? "blob_extract_pdf",
    dedupeKey: `loop:${jobId}`,
    blobId: uploaded.attachment.id,
    entityType: "document",
    entityId: document.id,
    payloadJson: JSON.stringify({ blobId: uploaded.attachment.id }),
    nowIso: new Date().toISOString(),
  });
  return {
    kernel,
    workspaceId: owner.workspaceId,
    attachmentId: uploaded.attachment.id,
    documentId: document.id,
    bytes,
    jobId,
  };
}

/** Runs one deterministic pump pass: no poll timer, no waiting for a real clock. */
async function runLoopOnce(
  probe: LoopProbe,
  overrides: Partial<LocalJobLoopOptions> = {},
): Promise<{ readonly loop: LocalJobLoop }> {
  const loop = new LocalJobLoop({
    kernel: probe.kernel,
    notifier: createJobActivityNotifier(),
    blobStore: { getBytes: () => Promise.resolve(probe.bytes) },
    pdfExtract: () => Promise.reject(new Error("probe extracted nothing")),
    pollIntervalMs: 0,
    // A retried job must not become due again inside the same pump pass: the assertions below
    // count exactly one attempt per test.
    baseBackoffMs: 60_000,
    maxBackoffMs: 60_000,
    yieldFn: () => Promise.resolve(),
    ...overrides,
  });
  loop.start();
  await loop.drain();
  await loop.stop();
  return { loop };
}

describe("LocalJobLoop payload loading", () => {
  test("live blob row with missing object-store bytes retries instead of silently completing", async () => {
    const probe = await seedPendingPdfJob();
    let extractCalls = 0;
    const { loop } = await runLoopOnce(probe, {
      // The DB row is alive (the attachment exists); only the bytes are absent.
      blobStore: { getBytes: () => Promise.resolve(null) },
      pdfExtract: () => {
        extractCalls += 1;
        return Promise.resolve({ status: "ready", derivatives: [] } satisfies PdfExtractionTaskResult);
      },
    });

    expect(extractCalls).toBe(0);
    const job = await probe.kernel.workerJobs.getWorkerJobById(probe.jobId);
    expect(job?.status).toBe("pending");
    expect(job?.attempts).toBe(1);
    expect(job?.lastError).toContain("blob bytes are unavailable");
    expect(job?.leaseToken).toBeNull();
    const derivative = await probe.kernel.blob.getBlobDerivative(
      probe.workspaceId,
      probe.attachmentId,
      "extracted_text",
    );
    expect(derivative).toBeNull();
    expect(loop.getStats()).toMatchObject({ completed: 0, retried: 1, failed: 0 });
  });

  test("a deleted blob row still finishes the lease without a result", async () => {
    const probe = await seedPendingPdfJob();
    // Soft-delete the blob row: this is "deleted", not "bytes temporarily unavailable".
    await probe.kernel.blob.deleteAttachment(probe.workspaceId, probe.attachmentId);
    const { loop } = await runLoopOnce(probe);

    const job = await probe.kernel.workerJobs.getWorkerJobById(probe.jobId);
    expect(job?.status).toBe("completed");
    expect(loop.getStats()).toMatchObject({ completed: 1, retried: 0, failed: 0 });
  });
});

describe("LocalJobLoop closed-code failures", () => {
  test("a non-retryable extraction code filters the job terminally in one attempt", async () => {
    const probe = await seedPendingPdfJob();
    let extractCalls = 0;
    const { loop } = await runLoopOnce(probe, {
      pdfExtract: () => {
        extractCalls += 1;
        return Promise.reject(new BlobProcessorError("EXTRACTION_LIMIT_EXCEEDED"));
      },
    });

    expect(extractCalls).toBe(1);
    const job = await probe.kernel.workerJobs.getWorkerJobById(probe.jobId);
    expect(job?.status).toBe("completed");
    expect(job?.attempts).toBe(1);
    expect(job?.lastError).toBeNull();
    const derivative = await probe.kernel.blob.getBlobDerivative(
      probe.workspaceId,
      probe.attachmentId,
      "extracted_text",
    );
    expect(derivative?.errorCode).toBe("EXTRACTION_LIMIT_EXCEEDED");
    expect(loop.getStats()).toMatchObject({ completed: 0, retried: 0, failed: 1 });
  });

  test("a transient extraction failure still backs off and retries", async () => {
    const probe = await seedPendingPdfJob();
    const { loop } = await runLoopOnce(probe, {
      pdfExtract: () => Promise.reject(new Error("EXTRACTION_TIMEOUT")),
    });

    const job = await probe.kernel.workerJobs.getWorkerJobById(probe.jobId);
    expect(job?.status).toBe("pending");
    expect(job?.attempts).toBe(1);
    expect(job?.lastError).toBe("EXTRACTION_TIMEOUT");
    expect(loop.getStats()).toMatchObject({ completed: 0, retried: 1, failed: 0 });
  });
});

describe("LocalJobLoop claim scope", () => {
  test("never claims a worker_jobs type it cannot commit", async () => {
    const probe = await seedPendingPdfJob({ jobType: "blob_image_ocr" });
    let extractCalls = 0;
    await runLoopOnce(probe, {
      pdfExtract: () => {
        extractCalls += 1;
        return Promise.resolve({ status: "ready", derivatives: [] } satisfies PdfExtractionTaskResult);
      },
    });

    expect(extractCalls).toBe(0);
    const job = await probe.kernel.workerJobs.getWorkerJobById(probe.jobId);
    expect(job?.status).toBe("pending");
    expect(job?.attempts).toBe(0);
    expect(job?.leaseOwner).toBeNull();
  });
});

describe("LocalJobLoop concurrency override and lease-loss abort", () => {
  test("accepts maxConcurrentBackgroundCompute override and aborts AbortSignal immediately when heartbeat returns false", async () => {
    const probe = await seedPendingPdfJob();
    let aborted = false;
    let heartbeatCalls = 0;
    const realQueue = createSqliteJobQueuePort({
      kernel: probe.kernel,
      leaseOwner: "lease-abort-probe",
      leaseMs: 40,
    });
    let claimedOnce = false;
    const baseQueue = {
      ...realQueue,
      claimWorkerJobs: async (opts: Parameters<typeof realQueue.claimWorkerJobs>[0]) => {
        if (claimedOnce) return [];
        claimedOnce = true;
        return await realQueue.claimWorkerJobs({ ...opts, leaseMs: 10_000 });
      },
      heartbeatWorkerJob: () => {
        heartbeatCalls += 1;
        return Promise.resolve(false);
      },
      failWorkerJob: () => {
        throw new Error("failWorkerJob must not be called after lease loss abort");
      },
    };
    const { loop } = await runLoopOnce(probe, {
      jobQueue: baseQueue,
      maxConcurrentBackgroundCompute: 1,
      pdfExtract: (_bytes, opts) =>
        new Promise<PdfExtractionTaskResult>((_resolve, reject) => {
          const signal = opts?.signal;
          if (!signal) {
            reject(new Error("missing AbortSignal"));
            return;
          }
          const onAbort = (): void => {
            aborted = true;
            reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
          };
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }),
    });
    expect(heartbeatCalls).toBeGreaterThanOrEqual(1);
    expect(aborted).toBe(true);
    expect(loop.getStats()).toMatchObject({ completed: 0, retried: 0, failed: 0, leaseExpired: 1 });
  });
});
