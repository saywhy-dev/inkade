import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { asAttachmentId, tokenizeForFtsIndex } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID, type InkadeDbKernel } from "@inkade/db";
import { createInkadeApp } from "../../app.ts";
import { resolveWorkerRuntimeConfig } from "../../services/worker/worker-mode.ts";
import { extractPdfTaskResult } from "../../services/worker/task-executors-pdf.ts";
import {
  buildMinimalPdfBytes,
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  type TestAppHarness,
} from "../../test/harness.ts";

afterEach(cleanupAllTestServers);

const WORKER_SECRET = "internal-worker-test-secret-0123456789abcdef";
const SHORT_SECRET = "too-short";
const AUTH_HEADERS = { Authorization: `Bearer ${WORKER_SECRET}` } as const;
const LARGE_DOC_MIN_CHARS = 70 * 1024;

function workerUrl(path: string): string {
  return `http://localhost/internal/worker${path}`;
}

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { ...AUTH_HEADERS, "Content-Type": "application/json", ...extra };
}

async function postJson(
  app: TestAppHarness,
  path: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return await app.instance.app.request(workerUrl(path), {
    method: "POST",
    headers: jsonHeaders(extraHeaders),
    body: JSON.stringify(body),
  });
}

async function createRemoteWorkerApp(): Promise<TestAppHarness> {
  return await createTestApp({
    prefix: "inkade-internal-worker-",
    inMemory: true,
    workerMode: "remote",
    workerSecret: WORKER_SECRET,
  });
}

function buildLargeBody(marker: string): string {
  const filler = "alpha beta gamma delta epsilon zeta eta theta iota kappa ".repeat(
    Math.ceil(LARGE_DOC_MIN_CHARS / 56),
  );
  return `${filler.slice(0, LARGE_DOC_MIN_CHARS)}\n\n${marker}\n`;
}

async function uploadPdfAttachment(app: TestAppHarness, filename = "worker.pdf"): Promise<string> {
  const uploaded = await app.instance.services.attachment.uploadAttachment(makeOwnerPrincipal(), {
    filename,
    mimeType: "application/pdf",
    bytes: buildMinimalPdfBytes(["Worker blob page one", "Worker blob page two"]),
  });
  return uploaded.attachment.id;
}

async function enqueuePdfJob(
  kernel: InkadeDbKernel,
  blobId: string,
  maxAttempts?: number,
): Promise<string> {
  const result = await kernel.workerJobs.enqueueWorkerJob({
    id: randomUUID(),
    workspaceId: DEFAULT_WORKSPACE_ID,
    jobType: "blob_extract_pdf",
    dedupeKey: `pdf:${blobId}`,
    blobId,
    payloadJson: "{}",
    nowIso: new Date().toISOString(),
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
  });
  return result.job.id;
}

interface ClaimedJob {
  readonly queue: string;
  readonly jobId: string;
  readonly jobType: string;
  readonly workspaceId: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly blobId: string | null;
  readonly targetVersion: number | null;
  readonly leaseToken: string;
  readonly leaseMs: number;
}

async function claimJobs(
  app: TestAppHarness,
  body: Record<string, unknown> = {},
): Promise<readonly ClaimedJob[]> {
  const response = await postJson(app, "/claim", { workerId: "worker-test-1", ...body });
  expect(response.status).toBe(200);
  return (await response.json()) as readonly ClaimedJob[];
}

async function createLargeDocument(
  app: TestAppHarness,
  marker: string,
  title = "Worker FTS document",
): Promise<string> {
  const document = await app.instance.services.document.createDocument(makeOwnerPrincipal(), {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title,
    contentMarkdown: buildLargeBody(marker),
    tags: [],
  });
  return document.id;
}

function ftsRowCount(kernel: InkadeDbKernel, entityKey: string): number {
  const row = kernel.sqlite
    .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM search_fts WHERE entity_key = ?")
    .get(entityKey);
  return row?.n ?? 0;
}

function pendingJobStatus(kernel: InkadeDbKernel, entityKey: string): string | null {
  const row = kernel.sqlite
    .query<{ status: string }, [string]>(
      "SELECT status FROM pending_index_jobs WHERE entity_key = ?",
    )
    .get(entityKey);
  return row?.status ?? null;
}

describe("internal worker router authentication order", () => {
  test("an unconfigured secret answers 404 on every endpoint before cookie/bearer checks", async () => {
    const app = await createTestApp({ prefix: "inkade-internal-worker-off-", inMemory: true });
    const probes: Array<{ method: string; path: string; body?: string }> = [
      { method: "POST", path: "/claim", body: "{}" },
      { method: "GET", path: `/blobs/${DEFAULT_WORKSPACE_ID}/att_missing` },
      { method: "GET", path: `/documents/${DEFAULT_WORKSPACE_ID}/document/doc_missing` },
      { method: "POST", path: "/jobs/heartbeat", body: "{}" },
      { method: "POST", path: "/jobs/complete", body: "{}" },
      { method: "POST", path: "/jobs/fail", body: "{}" },
    ];
    for (const probe of probes) {
      for (const headers of [
        {},
        { Cookie: "inkade_session=abc" },
        AUTH_HEADERS,
        { ...AUTH_HEADERS, Cookie: "inkade_session=abc" },
      ]) {
        const response = await app.instance.app.request(workerUrl(probe.path), {
          method: probe.method,
          headers,
          ...(probe.body !== undefined ? { body: probe.body } : {}),
        });
        expect(response.status).toBe(404);
        const payload = (await response.json()) as { error?: { code?: string } };
        expect(payload.error?.code).toBe("NOT_FOUND");
      }
    }
  });

  test("remote mode fails closed without a >= 32 character secret", () => {
    const base = { dbPath: ":memory:", dataDir: "/tmp/inkade-worker-mode-probe" } as const;
    expect(() => createInkadeApp({ ...base, workerMode: "remote" })).toThrow(
      /INKADE_WORKER_SECRET is required/,
    );
    expect(() =>
      createInkadeApp({ ...base, workerMode: "remote", workerSecret: SHORT_SECRET }),
    ).toThrow(/at least 32 characters/);
    expect(() => createInkadeApp({ ...base, workerSecret: SHORT_SECRET })).toThrow(
      /at least 32 characters/,
    );
    expect(resolveWorkerRuntimeConfig({ env: {}, mode: "embedded" })).toEqual({
      mode: "embedded",
      secret: undefined,
    });
    expect(() => resolveWorkerRuntimeConfig({ env: { INKADE_WORKER_MODE: "banana" } })).toThrow(
      /Invalid INKADE_WORKER_MODE/,
    );
    const remote = resolveWorkerRuntimeConfig({
      env: { INKADE_WORKER_MODE: "remote", INKADE_WORKER_SECRET: `  ${WORKER_SECRET}  ` },
    });
    expect(remote).toEqual({ mode: "remote", secret: WORKER_SECRET });
  });

  test("cookies are rejected with 403, missing or wrong bearer with 401, never SPA fallback", async () => {
    const app = await createRemoteWorkerApp();
    const cookieOnly = await app.instance.app.request(workerUrl("/claim"), {
      method: "POST",
      headers: { Cookie: "inkade_session=abc", "Content-Type": "application/json" },
      body: JSON.stringify({ workerId: "w" }),
    });
    expect(cookieOnly.status).toBe(403);
    expect(((await cookieOnly.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");

    // A bearer plus a cookie is still refused: the cookie check runs before bearer verification.
    const cookieAndBearer = await postJson(app, "/claim", { workerId: "w" }, {
      Cookie: "inkade_session=abc",
    });
    expect(cookieAndBearer.status).toBe(403);

    const missingBearer = await app.instance.app.request(workerUrl("/claim"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workerId: "w" }),
    });
    expect(missingBearer.status).toBe(401);
    expect(((await missingBearer.json()) as { error: { code: string } }).error.code).toBe(
      "UNAUTHORIZED",
    );

    const wrongBearer = await app.instance.app.request(workerUrl("/claim"), {
      method: "POST",
      headers: { Authorization: "Bearer nope", "Content-Type": "application/json" },
      body: JSON.stringify({ workerId: "w" }),
    });
    expect(wrongBearer.status).toBe(401);

    // The bearer grammar is exactly one space: padding is not a valid credential.
    for (const authorization of [
      `Bearer  ${WORKER_SECRET}`,
      `Bearer\t${WORKER_SECRET}`,
      `bearer ${WORKER_SECRET}`,
    ]) {
      const padded = await app.instance.app.request(workerUrl("/claim"), {
        method: "POST",
        headers: { Authorization: authorization, "Content-Type": "application/json" },
        body: JSON.stringify({ workerId: "w" }),
      });
      expect(padded.status).toBe(401);
    }

    const unknownPath = await app.instance.app.request(workerUrl("/not-a-route"), {
      headers: AUTH_HEADERS,
    });
    expect(unknownPath.status).toBe(404);
    const html = await unknownPath.text();
    expect(html).not.toContain("<!doctype html");
  });

  test("an embedded app locks the worker surface even when the host exports worker env", async () => {
    const previousMode = process.env.INKADE_WORKER_MODE;
    const previousSecret = process.env.INKADE_WORKER_SECRET;
    process.env.INKADE_WORKER_MODE = "remote";
    process.env.INKADE_WORKER_SECRET = WORKER_SECRET;
    try {
      // The desktop sidecar passes exactly these coordinates: explicit `embedded` and a `null`
      // secret, which must outrank the inherited environment instead of falling back to it.
      const app = await createTestApp({
        prefix: "inkade-sidecar-embedded-lock-",
        inMemory: true,
        workerMode: "embedded",
        workerSecret: null,
      });
      const claim = await app.instance.app.request(workerUrl("/claim"), {
        method: "POST",
        headers: { ...AUTH_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({ workerId: "w" }),
      });
      expect(claim.status).toBe(404);
      const blob = await app.instance.app.request(
        workerUrl(`/blobs/${DEFAULT_WORKSPACE_ID}/att_missing`),
        { headers: AUTH_HEADERS },
      );
      expect(blob.status).toBe(404);
      expect(app.instance.services.ftsIndexJobRunner.isPaused()).toBe(false);
    } finally {
      if (previousMode === undefined) delete process.env.INKADE_WORKER_MODE;
      else process.env.INKADE_WORKER_MODE = previousMode;
      if (previousSecret === undefined) delete process.env.INKADE_WORKER_SECRET;
      else process.env.INKADE_WORKER_SECRET = previousSecret;
    }
  });
});

describe("GET /internal/worker/blobs/:workspaceId/:blobId", () => {
  test("streams live bytes for a valid lease and rejects every drift with 403", async () => {
    const app = await createRemoteWorkerApp();
    const { kernel } = app.instance;
    const blobId = await uploadPdfAttachment(app);
    const jobId = await enqueuePdfJob(kernel, blobId);
    const jobs = await claimJobs(app, { kinds: ["blob_extract_pdf"] });
    expect(jobs).toHaveLength(1);
    const claimed = jobs[0]!;
    expect(claimed.jobId).toBe(jobId);
    const headers = {
      ...AUTH_HEADERS,
      "X-Inkade-Job-Id": claimed.jobId,
      "X-Inkade-Lease-Token": claimed.leaseToken,
    };

    const ok = await app.instance.app.request(
      workerUrl(`/blobs/${claimed.workspaceId}/${blobId}`),
      { headers },
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/octet-stream");
    const bytes = new Uint8Array(await ok.arrayBuffer());
    expect(ok.headers.get("content-length")).toBe(String(bytes.byteLength));
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");

    const forbiddenAttempts: Array<{ path: string; headers: Record<string, string> }> = [
      { path: `/blobs/${claimed.workspaceId}/${blobId}`, headers: { ...headers, "X-Inkade-Job-Id": "job_other" } },
      { path: `/blobs/${claimed.workspaceId}/${blobId}`, headers: { ...headers, "X-Inkade-Lease-Token": "token_other" } },
      { path: `/blobs/${claimed.workspaceId}/att_other`, headers },
      { path: `/blobs/ws_other/${blobId}`, headers },
      { path: `/blobs/${claimed.workspaceId}/${blobId}`, headers: { ...AUTH_HEADERS } },
    ];
    for (const attempt of forbiddenAttempts) {
      const denied = await app.instance.app.request(workerUrl(attempt.path), {
        headers: attempt.headers,
      });
      expect(denied.status).toBe(403);
    }

    // Query-string credentials are never read: only the headers count.
    const queryOnly = await app.instance.app.request(
      workerUrl(
        `/blobs/${claimed.workspaceId}/${blobId}?jobId=${claimed.jobId}&leaseToken=${claimed.leaseToken}`,
      ),
      { headers: { ...AUTH_HEADERS } },
    );
    expect(queryOnly.status).toBe(403);

    // A lease past `lease_until` is rejected even when the id/token pair is intact.
    kernel.sqlite
      .query("UPDATE worker_jobs SET lease_until = ? WHERE id = ?")
      .run("2000-01-01T00:00:00.000Z", claimed.jobId);
    const expired = await app.instance.app.request(
      workerUrl(`/blobs/${claimed.workspaceId}/${blobId}`),
      { headers },
    );
    expect(expired.status).toBe(403);

    // Re-lease, then soft-delete the blob: the INNER JOIN must fail closed.
    kernel.sqlite
      .query("UPDATE worker_jobs SET lease_until = ? WHERE id = ?")
      .run(new Date(Date.now() + 60_000).toISOString(), claimed.jobId);
    await kernel.blob.deleteAttachment(DEFAULT_WORKSPACE_ID, asAttachmentId(blobId));
    const softDeleted = await app.instance.app.request(
      workerUrl(`/blobs/${claimed.workspaceId}/${blobId}`),
      { headers },
    );
    expect(softDeleted.status).toBe(403);
  });
});

describe("GET /internal/worker/documents/:workspaceId/:entityType/:entityId", () => {
  test("serves a leased live body and refuses wrong keys plus trashed/system_hidden documents", async () => {
    const app = await createRemoteWorkerApp();
    const { kernel } = app.instance;
    const documentId = await createLargeDocument(app, "DOCUMENT_BODY_MARKER_LEASE");
    const jobs = await claimJobs(app, { kinds: ["fts_tokenize"] });
    expect(jobs).toHaveLength(1);
    const claimed = jobs[0]!;
    expect(claimed.jobId).toBe(`doc:${documentId}`);
    expect(claimed.entityType).toBe("document");
    const headers = {
      ...AUTH_HEADERS,
      "X-Inkade-Job-Key": claimed.jobId,
      "X-Inkade-Lease-Token": claimed.leaseToken,
    };
    const documentPath = `/documents/${claimed.workspaceId}/document/${documentId}`;

    const ok = await app.instance.app.request(workerUrl(documentPath), { headers });
    expect(ok.status).toBe(200);
    // A leased body is per-worker data: no shared cache may replay it to another lease holder.
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const payload = (await ok.json()) as { title: string; body: string; version: number };
    expect(payload.title).toBe("Worker FTS document");
    expect(payload.body).toContain("DOCUMENT_BODY_MARKER_LEASE");

    const missingLeaseHeaders = await app.instance.app.request(workerUrl(documentPath), {
      headers: { ...AUTH_HEADERS },
    });
    expect(missingLeaseHeaders.status).toBe(403);
    const wrongKey = await app.instance.app.request(workerUrl(documentPath), {
      headers: { ...headers, "X-Inkade-Job-Key": "doc_other" },
    });
    expect(wrongKey.status).toBe(403);
    const wrongToken = await app.instance.app.request(workerUrl(documentPath), {
      headers: { ...headers, "X-Inkade-Lease-Token": "token_other" },
    });
    expect(wrongToken.status).toBe(403);
    const wrongEntityType = await app.instance.app.request(
      workerUrl(`/documents/${claimed.workspaceId}/task/${documentId}`),
      { headers },
    );
    expect(wrongEntityType.status).toBe(404);

    // Trashed after the claim: the lease is still live but the body must never be served.
    kernel.sqlite
      .query("UPDATE documents SET trashed_at = ? WHERE id = ?")
      .run(new Date().toISOString(), documentId);
    const trashed = await app.instance.app.request(workerUrl(documentPath), { headers });
    expect(trashed.status).toBe(404);
    expect(await trashed.text()).not.toContain("DOCUMENT_BODY_MARKER_LEASE");

    kernel.sqlite.query("UPDATE documents SET trashed_at = NULL WHERE id = ?").run(documentId);
    kernel.sqlite
      .query("UPDATE documents SET visibility = 'system_hidden' WHERE id = ?")
      .run(documentId);
    const hidden = await app.instance.app.request(workerUrl(documentPath), { headers });
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).not.toContain("DOCUMENT_BODY_MARKER_LEASE");
  });
});

describe("POST /internal/worker/jobs/complete", () => {
  test("a body above 8 MiB answers 413 with Connection: close", async () => {
    const app = await createRemoteWorkerApp();
    const huge = "x".repeat(9 * 1024 * 1024);
    const response = await app.instance.app.request(workerUrl("/jobs/complete"), {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ padding: huge }),
    });
    expect(response.status).toBe(413);
    expect(response.headers.get("connection")).toBe("close");
    await response.arrayBuffer();
  });

  test("queue mismatch, duplicate derivative kinds and an oversized pdf_pages payload answer 400", async () => {
    const app = await createRemoteWorkerApp();
    const pdfResult = await extractPdfTaskResult(
      buildMinimalPdfBytes(["Complete page one"]),
    );
    const base = {
      jobId: "job_any",
      workspaceId: DEFAULT_WORKSPACE_ID,
      leaseToken: "token_any",
      targetVersion: null,
    };
    const mismatch = await postJson(app, "/jobs/complete", {
      ...base,
      queue: "fts_index",
      jobType: "blob_extract_pdf",
      blobId: "att_any",
      result: pdfResult,
    });
    expect(mismatch.status).toBe(400);

    const duplicateKinds = await postJson(app, "/jobs/complete", {
      ...base,
      queue: "worker_jobs",
      jobType: "blob_extract_pdf",
      blobId: "att_any",
      result: {
        status: "ready",
        derivatives: [
          { kind: "metadata", payloadJson: "{}", byteSize: 2 },
          { kind: "metadata", payloadJson: "{}", byteSize: 2 },
        ],
      },
    });
    expect(duplicateKinds.status).toBe(400);

    const oversizedPages = "y".repeat(4 * 1024 * 1024 + 1);
    const oversized = await postJson(app, "/jobs/complete", {
      ...base,
      queue: "worker_jobs",
      jobType: "blob_extract_pdf",
      blobId: "att_any",
      result: {
        status: "ready",
        derivatives: [
          {
            kind: "pdf_pages",
            payloadJson: oversizedPages,
            byteSize: oversizedPages.length,
          },
        ],
      },
    });
    expect(oversized.status).toBe(400);

    const missingBlob = await postJson(app, "/jobs/complete", {
      ...base,
      queue: "worker_jobs",
      jobType: "blob_extract_pdf",
      result: pdfResult,
    });
    expect(missingBlob.status).toBe(400);
  });

  test("commits a leased fts_tokenize result and refuses stale tokens or versions with 409", async () => {
    const app = await createRemoteWorkerApp();
    const { kernel } = app.instance;
    const documentId = await createLargeDocument(app, "FTS_COMMIT_MARKER", "FTS commit document");
    const claimed = (await claimJobs(app, { kinds: ["fts_tokenize"] }))[0]!;
    const documentPath = `/documents/${claimed.workspaceId}/document/${documentId}`;
    const document = (await (
      await app.instance.app.request(workerUrl(documentPath), {
        headers: {
          "X-Inkade-Job-Key": claimed.jobId,
          "X-Inkade-Lease-Token": claimed.leaseToken,
        },
      })
    ).json()) as { title: string; body: string };

    const staleToken = await postJson(app, "/jobs/complete", {
      queue: "fts_index",
      jobType: "fts_tokenize",
      jobId: claimed.jobId,
      workspaceId: claimed.workspaceId,
      leaseToken: "token_stale",
      targetVersion: claimed.targetVersion,
      result: { tokenizedText: "stale" },
    });
    expect(staleToken.status).toBe(409);
    expect(pendingJobStatus(kernel, claimed.jobId)).toBe("pending");
    expect(ftsRowCount(kernel, claimed.jobId)).toBe(0);

    const staleVersion = await postJson(app, "/jobs/complete", {
      queue: "fts_index",
      jobType: "fts_tokenize",
      jobId: claimed.jobId,
      workspaceId: claimed.workspaceId,
      leaseToken: claimed.leaseToken,
      targetVersion: (claimed.targetVersion ?? 0) - 1,
      result: { tokenizedText: "stale" },
    });
    expect(staleVersion.status).toBe(409);
    expect(pendingJobStatus(kernel, claimed.jobId)).toBe("pending");

    const foreignWorkspace = await postJson(app, "/jobs/complete", {
      queue: "fts_index",
      jobType: "fts_tokenize",
      jobId: claimed.jobId,
      workspaceId: "ws_other_workspace",
      leaseToken: claimed.leaseToken,
      targetVersion: claimed.targetVersion,
      result: { tokenizedText: "foreign workspace tokens" },
    });
    expect(foreignWorkspace.status).toBe(409);
    expect((await foreignWorkspace.json()) as { outcome: string }).toEqual({
      outcome: "lease_expired",
    });
    expect(pendingJobStatus(kernel, claimed.jobId)).toBe("pending");
    expect(ftsRowCount(kernel, claimed.jobId)).toBe(0);

    const tokens = tokenizeForFtsIndex(`${document.title} ${document.body}`);
    const completed = await postJson(app, "/jobs/complete", {
      queue: "fts_index",
      jobType: "fts_tokenize",
      jobId: claimed.jobId,
      workspaceId: claimed.workspaceId,
      leaseToken: claimed.leaseToken,
      targetVersion: claimed.targetVersion,
      result: { tokenizedText: tokens },
    });
    expect(completed.status).toBe(200);
    expect((await completed.json()) as { outcome: string }).toEqual({ outcome: "completed" });
    expect(pendingJobStatus(kernel, claimed.jobId)).toBeNull();
    expect(ftsRowCount(kernel, claimed.jobId)).toBe(1);

  });
});

describe("POST /internal/worker/jobs/complete stale document handling", () => {
  test("a document trashed after the claim completes the lease with stale_doc_removed and no FTS row", async () => {
    const app = await createRemoteWorkerApp();
    const { kernel } = app.instance;
    const documentId = await createLargeDocument(app, "STALE_DOC_MARKER", "Stale document");
    const claimed = (await claimJobs(app, { kinds: ["fts_tokenize"] }))[0]!;
    kernel.sqlite
      .query("UPDATE documents SET trashed_at = ? WHERE id = ?")
      .run(new Date().toISOString(), documentId);

    const completed = await postJson(app, "/jobs/complete", {
      queue: "fts_index",
      jobType: "fts_tokenize",
      jobId: claimed.jobId,
      workspaceId: claimed.workspaceId,
      leaseToken: claimed.leaseToken,
      targetVersion: claimed.targetVersion,
      result: { tokenizedText: "stale body tokens" },
    });
    expect(completed.status).toBe(200);
    expect((await completed.json()) as { outcome: string }).toEqual({
      outcome: "stale_doc_removed",
    });
    expect(pendingJobStatus(kernel, claimed.jobId)).toBeNull();
    expect(ftsRowCount(kernel, claimed.jobId)).toBe(0);
  });
});

describe("POST /internal/worker/jobs/fail and heartbeat", () => {
  test("heartbeat 409s on a drifted lease and fail records the attempt exactly once", async () => {
    const app = await createRemoteWorkerApp();
    const { kernel } = app.instance;
    const blobId = await uploadPdfAttachment(app, "heartbeat.pdf");
    const jobId = await enqueuePdfJob(kernel, blobId);
    const claimed = (await claimJobs(app, { kinds: ["blob_extract_pdf"] }))[0]!;

    const heartbeat = await postJson(app, "/jobs/heartbeat", {
      queue: "worker_jobs",
      jobId,
      leaseToken: claimed.leaseToken,
      targetVersion: claimed.targetVersion,
      leaseMs: 20_000,
    });
    expect(heartbeat.status).toBe(200);
    const drift = await postJson(app, "/jobs/heartbeat", {
      queue: "worker_jobs",
      jobId,
      leaseToken: "token_other",
      leaseMs: 20_000,
    });
    expect(drift.status).toBe(409);

    const failed = await postJson(app, "/jobs/fail", {
      queue: "worker_jobs",
      jobType: "blob_extract_pdf",
      jobId,
      leaseToken: claimed.leaseToken,
      targetVersion: claimed.targetVersion,
      errorCode: "EXTRACTION_FAILED",
      errorMessage: `unparseable PDF with secret ${WORKER_SECRET}`,
    });
    expect(failed.status).toBe(200);
    expect((await failed.json()) as { outcome: string }).toEqual({ outcome: "retried" });
    const row = kernel.sqlite
      .query<{ status: string; attempts: number; last_error: string }, [string]>(
        "SELECT status, attempts, last_error FROM worker_jobs WHERE id = ?",
      )
      .get(jobId);
    expect(row?.status).toBe("pending");
    expect(row?.attempts).toBe(1);
    expect(row?.last_error).not.toContain(WORKER_SECRET);
    expect(row?.last_error).toContain("[REDACTED]");

    const stale = await postJson(app, "/jobs/fail", {
      queue: "worker_jobs",
      jobType: "blob_extract_pdf",
      jobId,
      leaseToken: claimed.leaseToken,
      targetVersion: claimed.targetVersion,
      errorCode: "EXTRACTION_FAILED",
      errorMessage: "late failure",
    });
    expect(stale.status).toBe(409);
    const afterStale = kernel.sqlite
      .query<{ attempts: number }, [string]>("SELECT attempts FROM worker_jobs WHERE id = ?")
      .get(jobId);
    expect(afterStale?.attempts).toBe(1);
  });
});

describe("fts lease renewal, failure reporting and envelope validation", () => {
  test("renews an fts lease, reports a redacted retry, and rejects malformed control envelopes", async () => {
    const app = await createRemoteWorkerApp();
    const { kernel } = app.instance;
    await createLargeDocument(app, "FTS_FAIL_MARKER", "FTS fail document");
    const claimed = (await claimJobs(app, { kinds: ["fts_tokenize"] }))[0]!;

    const heartbeat = await postJson(app, "/jobs/heartbeat", {
      queue: "fts_index",
      jobId: claimed.jobId,
      leaseToken: claimed.leaseToken,
      targetVersion: claimed.targetVersion,
      leaseMs: 20_000,
    });
    expect(heartbeat.status).toBe(200);
    expect((await heartbeat.json()) as { renewed: boolean }).toEqual({ renewed: true });

    const staleVersion = await postJson(app, "/jobs/heartbeat", {
      queue: "fts_index",
      jobId: claimed.jobId,
      leaseToken: claimed.leaseToken,
      targetVersion: (claimed.targetVersion ?? 0) - 1,
    });
    expect(staleVersion.status).toBe(409);

    const failed = await postJson(app, "/jobs/fail", {
      queue: "fts_index",
      jobType: "fts_tokenize",
      jobId: claimed.jobId,
      leaseToken: claimed.leaseToken,
      targetVersion: claimed.targetVersion,
      errorCode: "TOKENIZE_FAILED",
      errorMessage: `tokenizer exploded with ${WORKER_SECRET}`,
    });
    expect(failed.status).toBe(200);
    expect((await failed.json()) as { outcome: string }).toEqual({ outcome: "retried" });
    const row = kernel.sqlite
      .query<{ status: string; attempts: number; last_error: string }, [string]>(
        "SELECT status, attempts, last_error FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(claimed.jobId);
    expect(row?.status).toBe("pending");
    expect(row?.attempts).toBe(1);
    expect(row?.last_error).toContain("TOKENIZE_FAILED");
    expect(row?.last_error).not.toContain(WORKER_SECRET);

    const missingVersion = await postJson(app, "/jobs/complete", {
      queue: "fts_index",
      jobType: "fts_tokenize",
      jobId: claimed.jobId,
      workspaceId: claimed.workspaceId,
      leaseToken: claimed.leaseToken,
      result: { tokenizedText: "x" },
    });
    expect(missingVersion.status).toBe(400);

    const badMaxJobs = await postJson(app, "/claim", { workerId: "w", maxJobs: 0 });
    expect(badMaxJobs.status).toBe(400);
    const unknownKind = await postJson(app, "/claim", { workerId: "w", kinds: ["nope"] });
    expect(unknownKind.status).toBe(400);
    const invalidJson = await app.instance.app.request(workerUrl("/claim"), {
      method: "POST",
      headers: jsonHeaders(),
      body: "{not json",
    });
    expect(invalidJson.status).toBe(400);
  });
});

describe("POST /internal/worker/claim long polling", () => {
  test("wakes within milliseconds when a job commits after the wait started", async () => {
    const app = await createRemoteWorkerApp();
    const startedAt = performance.now();
    const pending = postJson(app, "/claim", {
      workerId: "worker-long-poll",
      kinds: ["fts_tokenize"],
      waitMs: 5_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await createLargeDocument(app, "LONG_POLL_WAKE_MARKER", "Long poll wake document");
    const response = await pending;
    const elapsed = performance.now() - startedAt;
    expect(response.status).toBe(200);
    const jobs = (await response.json()) as readonly ClaimedJob[];
    expect(jobs).toHaveLength(1);
    expect(elapsed).toBeLessThan(1_500);
  });

  test("app.shutdown() aborts a parked claim immediately instead of waiting out waitMs", async () => {
    const app = await createRemoteWorkerApp();
    const startedAt = performance.now();
    const pending = postJson(app, "/claim", {
      workerId: "worker-shutdown-poll",
      kinds: ["fts_tokenize"],
      waitMs: 12_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await app.instance.shutdown({ graceMs: 500 });
    const response = await pending;
    const elapsed = performance.now() - startedAt;
    expect(response.status).toBe(200);
    expect((await response.json()) as readonly ClaimedJob[]).toEqual([]);
    expect(elapsed).toBeLessThan(2_000);
  });
});

describe("GET /api/v1/health with a worker backlog", () => {
  test("stays fast while jobs are pending and dead-lettered", async () => {
    const app = await createRemoteWorkerApp();
    const { kernel } = app.instance;
    for (let index = 0; index < 3; index += 1) {
      await createLargeDocument(app, `HEALTH_BACKLOG_${index}`, `Backlog ${index}`);
    }
    const deadKey = `doc:${await createLargeDocument(app, "HEALTH_DEAD", "Dead letter")}`;
    const claimed = await claimJobs(app, { kinds: ["fts_tokenize"] });
    const deadLetter = claimed.find((job) => job.jobId === deadKey);
    expect(deadLetter).toBeDefined();
    kernel.sqlite
      .query("UPDATE pending_index_jobs SET status = 'failed', last_error = 'LEASE_EXPIRED_MAX_ATTEMPTS' WHERE entity_key = ?")
      .run(deadKey);

    const startedAt = performance.now();
    const response = await app.instance.app.request("http://localhost/api/v1/health");
    const elapsed = performance.now() - startedAt;
    expect(response.status).toBe(200);
    expect(elapsed).toBeLessThan(1_000);
  });
});
