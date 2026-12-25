import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { BLOB_EXTRACTION_ERROR_CODES, tokenizeForFtsIndex } from "@inkade/core";
import {
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  type InkadeDbKernel,
} from "@inkade/db";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  makeOwnerPrincipal,
  startTestServer,
  waitForCondition,
  type TestServerHarness,
} from "../../test/harness.ts";
import { RemoteWorkerClient, RemoteWorkerHttpError } from "./remote-worker-client.ts";
import {
  createRemoteWorkerRunner,
  type RemoteWorkerClientPort,
  type RemoteWorkerRunner,
} from "./remote-worker-runner.ts";
import { BlobProcessorError } from "../blob/processor-errors.ts";
import type {
  RemoteWorkerBlobRequest,
  RemoteWorkerClaimRequest,
  RemoteWorkerCompleteRequest,
  RemoteWorkerDocumentRequest,
  RemoteWorkerFailRequest,
} from "./remote-worker-client.ts";
import type { WorkerClaimedJob, WorkerDocumentPayload } from "./task-specs.ts";
import { extractPdfTaskResult } from "./task-executors-pdf.ts";
import { resolveWorkerBootstrapConfig } from "../../worker.ts";

afterEach(cleanupAllTestServers);

const WORKER_SECRET = "remote-worker-test-secret-0123456789abcdef";
const LARGE_DOC_MIN_CHARS = 70 * 1024;

interface ClaimedJobWire {
  readonly jobId: string;
  readonly jobType: string;
  readonly leaseToken: string;
  readonly attempts: number;
  readonly targetVersion: number | null;
}

function buildLargeBody(marker: string): string {
  const filler = "remote worker tokenization filler alpha beta gamma delta ".repeat(
    Math.ceil(LARGE_DOC_MIN_CHARS / 54),
  );
  return `${filler.slice(0, LARGE_DOC_MIN_CHARS)}\n\n${marker}\n`;
}

function createRunner(harness: TestServerHarness, workerId: string, claimWaitMs: number): RemoteWorkerRunner {
  const client = new RemoteWorkerClient({
    baseUrl: harness.baseUrl,
    secret: WORKER_SECRET,
    workerId,
  });
  return createRemoteWorkerRunner({
    client,
    leaseMs: 10_000,
    claimWaitMs,
    deps: {
      tokenizeFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)),
      extractPdf: (bytes) => extractPdfTaskResult(bytes),
    },
  });
}

async function createRemoteModeServer(
  prefix: string,
  now?: () => number,
): Promise<TestServerHarness> {
  return await startTestServer({
    prefix,
    inMemory: true,
    workerMode: "remote",
    workerSecret: WORKER_SECRET,
    ...(now !== undefined ? { now } : {}),
  });
}

function ftsBody(kernel: InkadeDbKernel, entityKey: string): string | null {
  const row = kernel.sqlite
    .query<{ body: string }, [string]>("SELECT body FROM search_fts WHERE entity_key = ?")
    .get(entityKey);
  return row?.body ?? null;
}

async function enqueuePdfJob(
  kernel: InkadeDbKernel,
  blobId: string,
  options: { readonly maxAttempts?: number | undefined; readonly nowIso?: string | undefined } = {},
): Promise<string> {
  const result = await kernel.workerJobs.enqueueWorkerJob({
    id: randomUUID(),
    workspaceId: DEFAULT_WORKSPACE_ID,
    jobType: "blob_extract_pdf",
    dedupeKey: `pdf:${blobId}`,
    blobId,
    payloadJson: "{}",
    nowIso: options.nowIso ?? new Date().toISOString(),
    ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
  });
  return result.job.id;
}

describe("worker process bootstrap config", () => {
  const baseEnv = {
    INKADE_API_BASE_URL: "http://127.0.0.1:3456",
    INKADE_WORKER_SECRET: WORKER_SECRET,
  };

  test("defaults kinds and cadences, and fails closed on a bad URL, short secret or unknown kind", () => {
    const config = resolveWorkerBootstrapConfig(baseEnv);
    expect(config.kinds).toEqual(["fts_tokenize", "blob_extract_pdf"]);
    expect(config.leaseMs).toBe(30_000);
    expect(config.claimWaitMs).toBe(15_000);
    expect(config.workerId).toMatch(/^worker-/);
    expect(config.maxConcurrentBackgroundCompute).toBeGreaterThanOrEqual(1);
    expect(config.maxRssMb).toBeGreaterThanOrEqual(128);

    const microConfig = resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_MEMORY_PROFILE: "micro" });
    expect(microConfig.memoryProfile).toBe("micro");
    expect(microConfig.maxConcurrentBackgroundCompute).toBe(1);
    expect(microConfig.maxRssMb).toBe(512);

    const standardConfig = resolveWorkerBootstrapConfig({
      ...baseEnv,
      INKADE_MEMORY_PROFILE: "standard",
      INKADE_WORKER_MAX_RSS_MB: "",
    });
    expect(standardConfig.memoryProfile).toBe("standard");
    expect(standardConfig.maxConcurrentBackgroundCompute).toBe(1);
    expect(standardConfig.maxRssMb).toBe(768);

    const largeConfig = resolveWorkerBootstrapConfig({
      ...baseEnv,
      INKADE_MEMORY_PROFILE: "large",
    });
    expect(largeConfig.memoryProfile).toBe("large");
    expect(largeConfig.maxConcurrentBackgroundCompute).toBe(3);
    expect(largeConfig.maxRssMb).toBe(1536);

    const disabledRssConfig = resolveWorkerBootstrapConfig({
      ...baseEnv,
      INKADE_MEMORY_PROFILE: "standard",
      INKADE_WORKER_MAX_RSS_MB: "0",
    });
    expect(disabledRssConfig.maxRssMb).toBeNull();

    const explicitRssConfig = resolveWorkerBootstrapConfig({
      ...baseEnv,
      INKADE_MEMORY_PROFILE: "standard",
      INKADE_WORKER_MAX_RSS_MB: "1024",
    });
    expect(explicitRssConfig.maxRssMb).toBe(1024);

    const narrowed = resolveWorkerBootstrapConfig({
      ...baseEnv,
      INKADE_WORKER_ID: " worker-a ",
      INKADE_WORKER_KINDS: "blob_extract_pdf",
      INKADE_WORKER_LEASE_MS: "20000",
      INKADE_WORKER_CLAIM_WAIT_MS: "0",
    });
    expect(narrowed.workerId).toBe("worker-a");
    expect(narrowed.kinds).toEqual(["blob_extract_pdf"]);
    expect(narrowed.leaseMs).toBe(20_000);
    expect(narrowed.claimWaitMs).toBe(0);

    expect(() => resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_API_BASE_URL: "" })).toThrow(
      /INKADE_API_BASE_URL is required/,
    );
    expect(() =>
      resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_API_BASE_URL: "ftp://api" }),
    ).toThrow(/http\(s\)/);
    expect(() =>
      resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_API_BASE_URL: "http://user:pass@api:3456" }),
    ).toThrow(/must not embed credentials/);
    expect(() =>
      resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_API_BASE_URL: "http://api:3456/?x=1" }),
    ).toThrow(/query string or fragment/);
    expect(() =>
      resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_API_BASE_URL: "not a url" }),
    ).toThrow(/not a valid URL/);
    expect(() =>
      resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_WORKER_SECRET: "short" }),
    ).toThrow(/at least 32 characters/);
    expect(() =>
      resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_WORKER_KINDS: "blob_extract_pdf,nope" }),
    ).toThrow(/unknown kind "nope"/);
    expect(() =>
      resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_WORKER_LEASE_MS: "999" }),
    ).toThrow(/INKADE_WORKER_LEASE_MS/);
    expect(() =>
      resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_WORKER_CLAIM_WAIT_MS: "20000" }),
    ).toThrow(/INKADE_WORKER_CLAIM_WAIT_MS/);
    expect(() =>
      resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_MEMORY_PROFILE: "huge" }),
    ).toThrow(/Invalid INKADE_MEMORY_PROFILE/);
    for (const invalidRss of ["00", "127", "65537", "-1", "128.5", "0x100", "1e3", "+512", "NaN", "Infinity", "abc"]) {
      expect(() =>
        resolveWorkerBootstrapConfig({ ...baseEnv, INKADE_WORKER_MAX_RSS_MB: invalidRss }),
      ).toThrow(/INKADE_WORKER_MAX_RSS_MB/);
    }
  });
});

describe("remote worker runner over a real HTTP API", () => {
  test("saves a 64+ KiB document, lets the remote worker tokenize it, and lands search_fts", async () => {
    const harness = await createRemoteModeServer("inkade-remote-worker-doc-");
    const runner = createRunner(harness, "worker-remote-doc", 5_000);
    runner.start();
    try {
      // The API must own the queue without draining it in `remote` mode.
      expect(harness.instance.services.ftsIndexJobRunner.isPaused()).toBe(true);
      expect(harness.instance.services.localJobLoop.isRunning()).toBe(false);

      const marker = "REMOTE_WORKER_FTS_MARKER";
      const response = await fetch(`${harness.baseUrl}/api/v1/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Remote worker document",
          contentMarkdown: buildLargeBody(marker),
          tags: [],
        }),
      });
      expect(response.status).toBe(201);
      const created = (await response.json()) as { document: { id: string } };
      const entityKey = `doc:${created.document.id}`;

      const body = await waitForCondition(
        () => {
          const text = ftsBody(harness.instance.kernel, entityKey);
          return text && runner.getStats().completed >= 1 ? text : null;
        },
        { timeoutMs: 10_000, label: "remote fts_tokenize commit" },
      );
      expect(body).toContain(marker);
      expect(runner.getStats().claimed).toBeGreaterThanOrEqual(1);
      expect(runner.getStats().completed).toBeGreaterThanOrEqual(1);
    } finally {
      await runner.stop();
    }
  });

  test("POST /api/v1/pdf/upload streams through a remote worker and returns real pages", async () => {
    const harness = await createRemoteModeServer("inkade-remote-worker-pdf-");
    const runner = createRunner(harness, "worker-remote-pdf", 5_000);
    runner.start();
    try {
      expect(harness.instance.services.localJobLoop.isRunning()).toBe(false);
      const pdfBytes = buildMinimalPdfBytes(["Remote PDF page one", "Remote PDF page two"]);
      const form = new FormData();
      form.set(
        "file",
        new File([new Uint8Array(pdfBytes)], "remote-worker.pdf", { type: "application/pdf" }),
      );
      form.set("spaceId", DEFAULT_SPACE_IDS.research);

      const response = await fetch(`${harness.baseUrl}/api/v1/pdf/upload`, {
        method: "POST",
        body: form,
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        asset: { id: string; pageCount: number; extractedPages: Array<{ page: number; text: string }> };
        document: { properties?: Record<string, unknown> };
        nodes: Array<{ contentMarkdown: string }>;
      };
      expect(body.asset.pageCount).toBe(2);
      expect(body.asset.extractedPages.map((page) => page.page)).toEqual([1, 2]);
      expect(body.asset.extractedPages[0]?.text).toContain("Remote PDF page one");
      expect(body.document.properties?.pdfPageCount).toBe(2);
      expect(body.nodes.map((node) => node.contentMarkdown)).toContain("remote-worker.pdf (2p)");

      const pageKeys = harness.instance.kernel.sqlite
        .query<{ entity_key: string }, [string]>(
          "SELECT entity_key FROM search_fts WHERE entity_key LIKE ? ORDER BY entity_key ASC",
        )
        .all(`pdf:${body.asset.id}:%`)
        .map((row) => row.entity_key);
      expect(pageKeys).toEqual([`pdf:${body.asset.id}:p1`, `pdf:${body.asset.id}:p2`]);
      expect(runner.getStats().completed).toBeGreaterThanOrEqual(1);
    } finally {
      await runner.stop();
    }
  });

  test("an abandoned lease is reclaimed after expiry, and exhausted attempts dead-letter", async () => {
    const clock = { now: Date.now() };
    const harness = await createRemoteModeServer(
      "inkade-remote-worker-takeover-",
      () => clock.now,
    );
    const { kernel } = harness.instance;
    const uploaded = await harness.instance.services.attachment.uploadAttachment(
      makeOwnerPrincipal(),
      {
        filename: "takeover.pdf",
        mimeType: "application/pdf",
        bytes: buildMinimalPdfBytes(["Takeover page"]),
      },
    );
    const blobId = uploaded.attachment.id;
    const jobId = await enqueuePdfJob(kernel, blobId, {
      maxAttempts: 2,
      nowIso: new Date(clock.now).toISOString(),
    });

    const crashClient = new RemoteWorkerClient({
      baseUrl: harness.baseUrl,
      secret: WORKER_SECRET,
      workerId: "crashed-worker",
    });
    const crashed = (await crashClient.claim({
      kinds: ["blob_extract_pdf"],
      maxJobs: 1,
      leaseMs: 10_000,
      waitMs: 0,
    })) as readonly ClaimedJobWire[];
    expect(crashed).toHaveLength(1);
    expect(crashed[0]?.jobId).toBe(jobId);
    expect(crashed[0]?.attempts).toBe(1);

    // The API keeps answering while the lease sits abandoned on a dead worker.
    const health = await fetch(`${harness.baseUrl}/api/v1/health`);
    expect(health.status).toBe(200);

    clock.now += 60_000;
    const takeoverRunner = createRunner(harness, "takeover-worker", 0);
    takeoverRunner.start();
    try {
      const takenOver = await waitForCondition(
        async () => {
          const row = await kernel.workerJobs.getWorkerJobById(jobId);
          return row?.status === "completed" && takeoverRunner.getStats().completed >= 1
            ? row
            : null;
        },
        { timeoutMs: 10_000, label: "takeover completion" },
      );
      expect(takenOver.attempts).toBe(2);
      expect(takeoverRunner.getStats().completed).toBe(1);
    } finally {
      await takeoverRunner.stop();
    }

    // One attempt left: a second abandonment exhausts `max_attempts` into a dead letter.
    const secondUpload = await harness.instance.services.attachment.uploadAttachment(
      makeOwnerPrincipal(),
      {
        filename: "dead-letter.pdf",
        mimeType: "application/pdf",
        bytes: buildMinimalPdfBytes(["Dead letter"]),
      },
    );
    const deadJobId = await enqueuePdfJob(kernel, secondUpload.attachment.id, {
      maxAttempts: 1,
      nowIso: new Date(clock.now).toISOString(),
    });
    const crashedAgain = (await crashClient.claim({
      kinds: ["blob_extract_pdf"],
      maxJobs: 1,
      leaseMs: 10_000,
      waitMs: 0,
    })) as readonly ClaimedJobWire[];
    expect(crashedAgain.map((job) => job.jobId)).toContain(deadJobId);

    clock.now += 60_000;
    const recoveryRunner = createRunner(harness, "recovery-worker", 0);
    recoveryRunner.start();
    try {
      const deadRow = await waitForCondition(
        async () => {
          const row = await kernel.workerJobs.getWorkerJobById(deadJobId);
          return row?.status === "failed" ? row : null;
        },
        { timeoutMs: 10_000, label: "lease expiry dead letter" },
      );
      expect(deadRow.lastError).toBe("LEASE_EXPIRED_MAX_ATTEMPTS");
      expect(deadRow.leaseToken).toBeNull();
    } finally {
      await recoveryRunner.stop();
    }
  });
});

interface FakeClientOptions {
  readonly jobs?: readonly (readonly WorkerClaimedJob[])[] | undefined;
  readonly claim?:
    | ((
        input: RemoteWorkerClaimRequest,
        signal: AbortSignal | undefined,
      ) => Promise<readonly WorkerClaimedJob[]>)
    | undefined;
  readonly fetchBlob?:
    | ((input: RemoteWorkerBlobRequest, signal: AbortSignal | undefined) => Promise<Uint8Array>)
    | undefined;
  readonly fetchDocument?:
    | ((
        input: RemoteWorkerDocumentRequest,
        signal: AbortSignal | undefined,
      ) => Promise<WorkerDocumentPayload>)
    | undefined;
  readonly heartbeat?: (() => Promise<void>) | undefined;
}

/** In-memory `RemoteWorkerClientPort`: every runner wiring test runs without a socket. */
class FakeRemoteWorkerClient implements RemoteWorkerClientPort {
  readonly completeCalls: RemoteWorkerCompleteRequest[] = [];
  readonly failCalls: RemoteWorkerFailRequest[] = [];
  claimCalls = 0;
  heartbeatCalls = 0;
  private readonly options: FakeClientOptions;
  private readonly pending: (readonly WorkerClaimedJob[])[];

  constructor(options: FakeClientOptions = {}) {
    this.options = options;
    this.pending = [...(options.jobs ?? [])];
  }

  async claim(
    input: RemoteWorkerClaimRequest,
    signal?: AbortSignal,
  ): Promise<readonly WorkerClaimedJob[]> {
    this.claimCalls += 1;
    const handler = this.options.claim;
    if (handler !== undefined) return await handler(input, signal);
    return this.pending.shift() ?? [];
  }

  async heartbeat(): Promise<void> {
    this.heartbeatCalls += 1;
    await this.options.heartbeat?.();
  }

  complete(input: RemoteWorkerCompleteRequest): Promise<{ readonly outcome: string }> {
    this.completeCalls.push(input);
    return Promise.resolve({ outcome: "completed" });
  }

  fail(input: RemoteWorkerFailRequest): Promise<{ readonly outcome: string }> {
    this.failCalls.push(input);
    return Promise.resolve({ outcome: "retried" });
  }

  async fetchBlob(
    input: RemoteWorkerBlobRequest,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const handler = this.options.fetchBlob;
    if (handler === undefined) throw new Error("fake client has no fetchBlob handler");
    return await handler(input, signal);
  }

  async fetchDocument(
    input: RemoteWorkerDocumentRequest,
    signal?: AbortSignal,
  ): Promise<WorkerDocumentPayload> {
    const handler = this.options.fetchDocument;
    if (handler === undefined) throw new Error("fake client has no fetchDocument handler");
    return await handler(input, signal);
  }
}

function pdfClaim(overrides: Partial<WorkerClaimedJob> = {}): WorkerClaimedJob {
  return {
    queue: "worker_jobs",
    jobId: "job_pdf_fake_1",
    jobType: "blob_extract_pdf",
    workspaceId: DEFAULT_WORKSPACE_ID,
    entityType: null,
    entityId: null,
    blobId: "att_fake_blob",
    targetVersion: null,
    leaseToken: "lease_fake_pdf",
    leaseMs: 10_000,
    attempts: 1,
    maxAttempts: 3,
    ...overrides,
  };
}

function ftsClaim(overrides: Partial<WorkerClaimedJob> = {}): WorkerClaimedJob {
  return {
    queue: "fts_index",
    jobId: "doc:doc_fake_1",
    jobType: "fts_tokenize",
    workspaceId: DEFAULT_WORKSPACE_ID,
    entityType: "document",
    entityId: "doc_fake_1",
    blobId: null,
    targetVersion: 1,
    leaseToken: "lease_fake_fts",
    leaseMs: 10_000,
    attempts: 1,
    maxAttempts: 5,
    ...overrides,
  };
}

/** A body read that only settles when the runner aborts it. */
function pendingUntilAborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (signal === undefined) return;
    const abort = (): void => {
      reject(
        signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"),
      );
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

describe("remote worker runner wiring (in-memory client)", () => {
  test("an early empty claim backs off instead of hot-spinning the API", async () => {
    const client = new FakeRemoteWorkerClient({ claim: () => Promise.resolve([]) });
    const runner = createRemoteWorkerRunner({
      client,
      claimWaitMs: 5_000,
      backoffMs: [1_000],
      random: () => 0,
    });
    runner.start();
    try {
      await waitForCondition(() => (client.claimCalls >= 1 ? true : null), {
        timeoutMs: 1_000,
        label: "first empty claim",
      });
      await Bun.sleep(150);
      // One 800 ms backoff (1 s base × 0.8 jitter) is already in flight: no second claim yet.
      expect(client.claimCalls).toBe(1);
    } finally {
      await runner.stop();
    }
  });

  test("a missing-bytes 404 on /blobs reports a retryable failure, never a terminal one", async () => {
    const client = new FakeRemoteWorkerClient({
      jobs: [[pdfClaim()]],
      fetchBlob: () => Promise.reject(new RemoteWorkerHttpError(404, "NOT_FOUND", "Blob object not found")),
    });
    const runner = createRemoteWorkerRunner({ client, claimWaitMs: 0, leaseMs: 10_000 });
    runner.start();
    try {
      await waitForCondition(() => (client.failCalls.length > 0 ? true : null), {
        timeoutMs: 2_000,
        label: "retryable blob failure",
      });
      expect(client.completeCalls).toHaveLength(0);
      expect(client.failCalls[0]?.errorCode).toBe("WORKER_TASK_FAILED");
      expect(runner.getStats().retried).toBe(1);
      expect(runner.getStats().failed).toBe(0);
    } finally {
      await runner.stop();
    }
  });

  test("a 403 on /blobs abandons the lease without reporting a failure", async () => {
    const client = new FakeRemoteWorkerClient({
      jobs: [[pdfClaim()]],
      fetchBlob: () =>
        Promise.reject(new RemoteWorkerHttpError(403, "FORBIDDEN", "worker lease is invalid")),
    });
    const runner = createRemoteWorkerRunner({ client, claimWaitMs: 0, leaseMs: 10_000 });
    runner.start();
    try {
      await waitForCondition(() => (runner.getStats().leaseLost > 0 ? true : null), {
        timeoutMs: 2_000,
        label: "abandoned lease",
      });
      expect(client.failCalls).toHaveLength(0);
      expect(client.completeCalls).toHaveLength(0);
    } finally {
      await runner.stop();
    }
  });

  test("a heartbeat 409 aborts the in-flight read and skips /complete and /fail", async () => {
    let fetches = 0;
    const client = new FakeRemoteWorkerClient({
      jobs: [[pdfClaim()]],
      heartbeat: () => Promise.reject(new RemoteWorkerHttpError(409, "CONFLICT", "lease expired")),
      fetchBlob: (_input, signal) => {
        fetches += 1;
        return pendingUntilAborted(signal);
      },
    });
    const runner = createRemoteWorkerRunner({ client, claimWaitMs: 0, leaseMs: 40 });
    runner.start();
    try {
      await waitForCondition(() => (runner.getStats().leaseLost > 0 ? true : null), {
        timeoutMs: 2_000,
        label: "heartbeat-driven abort",
      });
      expect(fetches).toBe(1);
      expect(client.completeCalls).toHaveLength(0);
      expect(client.failCalls).toHaveLength(0);
    } finally {
      await runner.stop();
    }
  });

  test("a graceful stop aborts an in-flight read without spending an attempt", async () => {
    let fetches = 0;
    const client = new FakeRemoteWorkerClient({
      jobs: [[pdfClaim()]],
      fetchBlob: (_input, signal) => {
        fetches += 1;
        return pendingUntilAborted(signal);
      },
    });
    const runner = createRemoteWorkerRunner({ client, claimWaitMs: 0, leaseMs: 10_000 });
    runner.start();
    await waitForCondition(() => (fetches > 0 ? true : null), {
      timeoutMs: 2_000,
      label: "in-flight blob read",
    });
    await runner.stop();
    expect(client.failCalls).toHaveLength(0);
    expect(client.completeCalls).toHaveLength(0);
    expect(runner.getStats().failed).toBe(0);
  });

  test("a /documents 404 completes the lease with an empty token set", async () => {
    const client = new FakeRemoteWorkerClient({
      jobs: [[ftsClaim()]],
      fetchDocument: () =>
        Promise.reject(new RemoteWorkerHttpError(404, "NOT_FOUND", "Document not found")),
    });
    const runner = createRemoteWorkerRunner({ client, claimWaitMs: 0, leaseMs: 10_000 });
    runner.start();
    try {
      await waitForCondition(() => (client.completeCalls.length > 0 ? true : null), {
        timeoutMs: 2_000,
        label: "stale document completion",
      });
      expect(client.completeCalls[0]?.result).toEqual({ tokenizedText: "" });
      expect(client.failCalls).toHaveLength(0);
    } finally {
      await runner.stop();
    }
  });

  test("a closed extraction code commits a terminal failure instead of retrying", async () => {
    const client = new FakeRemoteWorkerClient({
      jobs: [[pdfClaim()]],
      fetchBlob: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    });
    const runner = createRemoteWorkerRunner({
      client,
      claimWaitMs: 0,
      leaseMs: 10_000,
      deps: {
        extractPdf: () =>
          Promise.reject(new BlobProcessorError(BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionUnsupported)),
      },
    });
    runner.start();
    try {
      await waitForCondition(() => (client.completeCalls.length > 0 ? true : null), {
        timeoutMs: 2_000,
        label: "terminal extraction failure",
      });
      expect(client.completeCalls[0]?.result).toMatchObject({
        status: "failed",
        derivatives: [],
        failureErrorCode: BLOB_EXTRACTION_ERROR_CODES.byKey.ExtractionUnsupported,
      });
      expect(client.failCalls).toHaveLength(0);
    } finally {
      await runner.stop();
    }
  });

  test("beginDrain stops claiming new jobs while letting in-flight work complete and report", async () => {
    const gate: { releaseJob: () => void; allowFinish: () => void } = {
      releaseJob: () => undefined,
      allowFinish: () => undefined,
    };
    const jobStarted = new Promise<void>((resolve) => {
      gate.releaseJob = resolve;
    });
    const gatePromise = new Promise<void>((resolve) => {
      gate.allowFinish = resolve;
    });
    const claimMaxJobs: number[] = [];
    const client = new FakeRemoteWorkerClient({
      claim: (input) => {
        claimMaxJobs.push(input.maxJobs);
        if (claimMaxJobs.length === 1) return Promise.resolve([pdfClaim()]);
        return Promise.resolve([]);
      },
      fetchBlob: async () => {
        gate.releaseJob();
        await gatePromise;
        return new Uint8Array([1, 2, 3]);
      },
    });
    const runner = createRemoteWorkerRunner({
      client,
      kinds: ["fts_tokenize", "blob_extract_pdf"],
      maxConcurrentBackgroundCompute: 1,
      claimWaitMs: 0,
      leaseMs: 10_000,
      deps: {
        extractPdf: (_bytes, opts) => {
          expect(opts?.signal?.aborted).toBe(false);
          return Promise.resolve({
            status: "ready",
            derivatives: [
              {
                kind: "pdf_pages",
                payloadJson: JSON.stringify({ totalPages: 1, pages: [{ page: 1, text: "ok" }] }),
                byteSize: Buffer.byteLength(
                  JSON.stringify({ totalPages: 1, pages: [{ page: 1, text: "ok" }] }),
                  "utf8",
                ),
              },
            ],
            indexText: "ok",
          });
        },
      },
    });
    runner.start();
    await jobStarted;
    runner.beginDrain();
    expect(runner.isDraining()).toBe(true);
    gate.allowFinish();
    await runner.waitForDrain();
    expect(claimMaxJobs).toEqual([3]);
    expect(client.completeCalls).toHaveLength(1);
    expect(client.failCalls).toHaveLength(0);
    expect(runner.getStats().completed).toBe(1);
  });

  test("maxRssMb high-water mark triggers automatic beginDrain, waits for in-flight jobs, and fires onDrained", async () => {
    let rssBytes = 64 * 1024 * 1024;
    const drainedSnapshots: Array<ReturnType<RemoteWorkerRunner["getStats"]>> = [];
    const gate: { releaseSecond: () => void; allowSecond: () => void } = {
      releaseSecond: () => undefined,
      allowSecond: () => undefined,
    };
    const secondStarted = new Promise<void>((resolve) => {
      gate.releaseSecond = resolve;
    });
    const secondBarrier = new Promise<void>((resolve) => {
      gate.allowSecond = resolve;
    });
    const client = new FakeRemoteWorkerClient({
      claim: () => Promise.resolve([pdfClaim(), ftsClaim()]),
      fetchBlob: () => Promise.resolve(new Uint8Array([1, 2, 3])),
      fetchDocument: async () => {
        gate.releaseSecond();
        await secondBarrier;
        return {
          workspaceId: DEFAULT_WORKSPACE_ID,
          entityType: "document",
          entityId: "doc_fake_1",
          version: 1,
          title: "In-flight",
          body: "Still finishing after RSS waterline hit",
        };
      },
    });
    const runner = createRemoteWorkerRunner({
      client,
      maxRssMb: 128,
      getRssBytes: () => rssBytes,
      onDrained: (stats) => {
        drainedSnapshots.push(stats);
      },
      claimWaitMs: 0,
      leaseMs: 10_000,
      deps: {
        extractPdf: () => {
          rssBytes = 200 * 1024 * 1024;
          const payloadJson = JSON.stringify({ totalPages: 1, pages: [{ page: 1, text: "rss" }] });
          return Promise.resolve({
            status: "ready",
            derivatives: [
              {
                kind: "pdf_pages",
                payloadJson,
                byteSize: Buffer.byteLength(payloadJson, "utf8"),
              },
            ],
            indexText: "rss",
          });
        },
        tokenizeFts: (text) => Promise.resolve(text.toLowerCase()),
      },
    });
    runner.start();
    await secondStarted;
    await waitForCondition(() => (runner.isDraining() ? true : null), {
      timeoutMs: 2_000,
      label: "RSS waterline drain",
    });
    // Drain callback must NOT fire before the in-flight fts_tokenize task finishes reporting.
    expect(drainedSnapshots).toHaveLength(0);
    gate.allowSecond();
    await runner.waitForCompletion();
    expect(client.claimCalls).toBe(1);
    expect(client.completeCalls).toHaveLength(2);
    expect(runner.getStats().completed).toBe(2);
    expect(drainedSnapshots).toEqual([runner.getStats()]);
  });

  test("explicit maxRssMb: null disables RSS drain and stop() never fires onDrained", async () => {
    let onDrainedCalled = false;
    const client = new FakeRemoteWorkerClient({
      claim: () => Promise.resolve([]),
    });
    const runner = createRemoteWorkerRunner({
      client,
      maxRssMb: null,
      getRssBytes: () => 2048 * 1024 * 1024,
      onDrained: () => {
        onDrainedCalled = true;
      },
      claimWaitMs: 5_000,
      backoffMs: [1_000],
      random: () => 0,
    });
    runner.start();
    await waitForCondition(() => (client.claimCalls >= 1 ? true : null), {
      timeoutMs: 1_000,
      label: "claim with disabled maxRssMb",
    });
    expect(runner.isDraining()).toBe(false);
    await runner.stop();
    await runner.waitForCompletion();
    expect(onDrainedCalled).toBe(false);
  });

  test("createRemoteWorkerRunner enforces strict INKADE_WORKER_MAX_RSS_MB validation for options and env", () => {
    const client = new FakeRemoteWorkerClient();
    for (const invalidExplicit of [1, 127, 128.5, 65_537, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createRemoteWorkerRunner({ client, maxRssMb: invalidExplicit })).toThrow(
        /INKADE_WORKER_MAX_RSS_MB/,
      );
    }

    const previous = process.env.INKADE_WORKER_MAX_RSS_MB;
    try {
      for (const invalidEnv of ["00", "127", "128.5", "0x100", "1e3", "+512", "-1", "NaN", "Infinity", "65537"]) {
        process.env.INKADE_WORKER_MAX_RSS_MB = invalidEnv;
        expect(() => createRemoteWorkerRunner({ client })).toThrow(/INKADE_WORKER_MAX_RSS_MB/);
      }
      // Explicit null disables RSS recycling without reading an invalid ambient env var.
      process.env.INKADE_WORKER_MAX_RSS_MB = "invalid";
      expect(() => createRemoteWorkerRunner({ client, maxRssMb: null })).not.toThrow();
      process.env.INKADE_WORKER_MAX_RSS_MB = "0";
      expect(() => createRemoteWorkerRunner({ client })).not.toThrow();
      expect(() => createRemoteWorkerRunner({ client, maxRssMb: 0 })).not.toThrow();
    } finally {
      if (previous === undefined) delete process.env.INKADE_WORKER_MAX_RSS_MB;
      else process.env.INKADE_WORKER_MAX_RSS_MB = previous;
    }
  });
});
