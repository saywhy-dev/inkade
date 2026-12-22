import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tokenizeForFtsIndex } from "@inkade/core";
import {
  ASYNC_FTS_THRESHOLD_CHARS,
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type InkadeDbKernel,
} from "@inkade/db";
import { createSqliteJobQueuePort, type JobQueuePort } from "./job-queue-port.ts";

const openBundles: Array<{ close(): void }> = [];
const tempDirs: string[] = [];

const FIXED_NOW_MS = Date.parse("2030-01-01T00:00:00.000Z");
const SEEDED_NOW = "2026-01-01T00:00:00.000Z";
const PROBE_BLOB_ID = "att_port_probe";

function createTestKernel(): InkadeDbKernel {
  const dir = mkdtempSync(join(tmpdir(), "inkade-job-queue-port-"));
  tempDirs.push(dir);
  const bundle = createSqliteDatabase(join(dir, "test.sqlite"), { useInlineMigrations: true });
  openBundles.push(bundle.sqlite);
  return createInkadeDbKernel(bundle.sqlite, bundle.db);
}

function buildLargeBody(marker: string): string {
  const filler = "alpha beta gamma delta epsilon zeta eta theta ".repeat(
    Math.ceil((ASYNC_FTS_THRESHOLD_CHARS + 4_096) / 46),
  );
  return `${filler.slice(0, ASYNC_FTS_THRESHOLD_CHARS + 4_096)}\n\nTAIL_MARKER_${marker}\n`;
}

function insertProbeBlob(kernel: InkadeDbKernel): void {
  kernel.sqlite
    .query(
      `INSERT INTO blobs (
         id, workspace_id, lifecycle, mime_type, byte_size, sha256, storage_key, filename,
         created_at, updated_at
       ) VALUES (?, ?, 'live', 'application/pdf', 10, ?, ?, 'probe.pdf', ?, ?)`,
    )
    .run(
      PROBE_BLOB_ID,
      DEFAULT_WORKSPACE_ID,
      "b".repeat(64),
      `${DEFAULT_WORKSPACE_ID}/${PROBE_BLOB_ID}.pdf`,
      SEEDED_NOW,
      SEEDED_NOW,
    );
}

function createPort(kernel: InkadeDbKernel): JobQueuePort {
  return createSqliteJobQueuePort({
    kernel,
    leaseOwner: "api:test",
    leaseMs: 15_000,
    now: () => FIXED_NOW_MS,
  });
}

afterEach(() => {
  while (openBundles.length > 0) openBundles.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("createSqliteJobQueuePort", () => {
  test("owns the UTC lease clock for worker_jobs and drives claim → heartbeat → complete", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const port = createPort(kernel);
    await kernel.workerJobs.enqueueWorkerJob({
      id: "job_port_probe",
      workspaceId: DEFAULT_WORKSPACE_ID,
      jobType: "doc_summarize",
      dedupeKey: "doc:summarize",
      payloadJson: '{"reason":"port"}',
      nowIso: SEEDED_NOW,
    });

    const claimed = await port.claimWorkerJobs({ limit: 5 });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.leaseOwner).toBe("api:test");
    expect(claimed[0]?.leaseUntil).toBe("2030-01-01T00:00:15.000Z");
    const leaseToken = claimed[0]?.leaseToken ?? "";
    expect(leaseToken.length).toBeGreaterThan(0);

    expect(await port.heartbeatWorkerJob({ jobId: "job_port_probe", leaseToken })).toBe(true);
    expect(await port.completeWorkerJob({ jobId: "job_port_probe", leaseToken })).toBe("completed");
    expect(await port.getWorkerJob("job_port_probe")).toMatchObject({
      status: "completed",
      attempts: 1,
      leaseToken: null,
    });

    // Completed rows older than the cutoff are pruned through the portable subquery.
    kernel.sqlite
      .query("UPDATE worker_jobs SET updated_at = ? WHERE id = ?")
      .run("2020-01-01T00:00:00.000Z", "job_port_probe");
    expect(await port.pruneCompletedWorkerJobs("2025-01-01T00:00:00.000Z")).toBe(1);
    expect(await port.getWorkerJob("job_port_probe")).toBeNull();
  });

  test("failWorkerJob computes next_retry_at from the API clock and never double-counts attempts", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const port = createPort(kernel);
    await kernel.workerJobs.enqueueWorkerJob({
      id: "job_port_retry",
      workspaceId: DEFAULT_WORKSPACE_ID,
      jobType: "doc_summarize",
      dedupeKey: "doc:retry",
      payloadJson: "{}",
      nowIso: SEEDED_NOW,
    });

    const claimed = await port.claimWorkerJobs({ limit: 1 });
    const leaseToken = claimed[0]?.leaseToken ?? "";
    expect(
      await port.failWorkerJob({
        jobId: "job_port_retry",
        leaseToken,
        errorMessage: "transient",
        backoffMs: 2_500,
      }),
    ).toBe("retried");
    expect(await port.getWorkerJob("job_port_retry")).toMatchObject({
      status: "pending",
      attempts: 1,
      nextRetryAt: "2030-01-01T00:00:02.500Z",
      lastError: "transient",
    });
  });

  test("releaseUnstartedFtsJobLease gives a claimed row back without spending attempts", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const port = createPort(kernel);
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Port Release Doc",
      contentMarkdown: buildLargeBody("PORT_RELEASE"),
    });

    const claimed = (await port.claimFtsJobs({ limit: 1, maxAttempts: 3 }))[0]!;
    expect(claimed.attempts).toBe(1);
    const lease = {
      entityKey: claimed.entityKey,
      leaseToken: claimed.leaseToken ?? "",
      targetVersion: claimed.targetVersion,
    };
    expect(await port.releaseUnstartedFtsJobLease({ ...lease, leaseToken: "wrong-token" })).toBe(
      false,
    );
    expect(await port.releaseUnstartedFtsJobLease(lease)).toBe(true);
    expect(
      kernel.sqlite
        .query<{ status: string; attempts: number; lease_token: string | null }, [string]>(
          "SELECT status, attempts, lease_token FROM pending_index_jobs WHERE entity_key = ?",
        )
        .get(claimed.entityKey),
    ).toEqual({ status: "pending", attempts: 0, lease_token: null });

    const reclaimed = (await port.claimFtsJobs({ limit: 1, maxAttempts: 3 }))[0]!;
    expect(reclaimed.entityKey).toBe(claimed.entityKey);
    expect(reclaimed.attempts).toBe(1);
  });

  test("drives the pending_index_jobs lease machine and blob lease assertions", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    insertProbeBlob(kernel);
    const port = createPort(kernel);

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Port Large Doc",
      contentMarkdown: buildLargeBody("PORT_LARGE"),
    });

    const ftsJobs = await port.claimFtsJobs({ limit: 4, maxAttempts: 4 });
    expect(ftsJobs.map((job) => job.entityKey)).toEqual([`doc:${doc.id}`]);
    const ftsJob = ftsJobs[0]!;
    const ftsLease = {
      entityKey: ftsJob.entityKey,
      leaseToken: ftsJob.leaseToken ?? "",
      targetVersion: ftsJob.targetVersion,
    };
    const payload = (await kernel.searchRag.loadPendingIndexJobDocumentPayload(ftsJob))!;
    expect(
      await port.completeFtsJob({
        ...ftsLease,
        ftsInput: payload,
        precomputedTokens: tokenizeForFtsIndex(`${payload.title} ${payload.body}`),
      }),
    ).toBe("completed");
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);

    await kernel.workerJobs.enqueueWorkerJob({
      id: "job_port_blob",
      workspaceId: DEFAULT_WORKSPACE_ID,
      jobType: "blob_extract_pdf",
      dedupeKey: `blob:${PROBE_BLOB_ID}`,
      blobId: PROBE_BLOB_ID,
      payloadJson: "{}",
      nowIso: SEEDED_NOW,
    });
    const blobJob = (await port.claimWorkerJobs({ limit: 1 }))[0]!;
    const blobLease = { jobId: blobJob.id, leaseToken: blobJob.leaseToken ?? "" };
    expect(
      await port.assertValidBlobJobLease({
        lease: blobLease,
        workspaceId: DEFAULT_WORKSPACE_ID,
        blobId: PROBE_BLOB_ID,
      }),
    ).toBe(true);
    kernel.sqlite
      .query("UPDATE blobs SET deleted_at = ? WHERE id = ?")
      .run(SEEDED_NOW, PROBE_BLOB_ID);
    expect(
      await port.assertValidBlobJobLease({
        lease: blobLease,
        workspaceId: DEFAULT_WORKSPACE_ID,
        blobId: PROBE_BLOB_ID,
      }),
    ).toBe(false);
  });
});
