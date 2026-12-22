import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InkadeError, type WorkspaceId } from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  type ClaimDueWorkerJobsInput,
  type EnqueueWorkerJobInput,
  type InkadeDbKernel,
} from "@inkade/db";

const openBundles: Array<{ close(): void }> = [];
const tempDirs: string[] = [];

const PROBE_WS = "ws_worker_probe" as WorkspaceId;
const PROBE_SPACE = "spc_worker_probe";
const PROBE_DOC = "doc_worker_probe";
const PROBE_BLOB = "att_worker_probe";
const OTHER_WS = "ws_worker_other" as WorkspaceId;
const OTHER_SPACE = "spc_worker_other";
const OTHER_DOC = "doc_worker_other";
const OTHER_BLOB = "att_worker_other";
const T0 = "2026-01-02T00:00:00.000Z";

function iso(offsetMs: number): string {
  return new Date(Date.parse(T0) + offsetMs).toISOString();
}

function createTestKernel(): InkadeDbKernel {
  const dir = mkdtempSync(join(tmpdir(), "inkade-worker-jobs-"));
  tempDirs.push(dir);
  const bundle = createSqliteDatabase(join(dir, "test.sqlite"), { useInlineMigrations: true });
  openBundles.push(bundle.sqlite);
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  seedProbeGraph(kernel);
  return kernel;
}

/** Minimal graph: one workspace, space, document object, and PDF blob for FK-covered jobs. */
function seedProbeGraph(kernel: InkadeDbKernel): void {
  const sqlite = kernel.sqlite;
  sqlite
    .query(
      `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
       VALUES (?, 'probe', 'Probe Workspace', 'usr_probe', ?, ?)`,
    )
    .run(PROBE_WS, T0, T0);
  sqlite
    .query(
      `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
       VALUES (?, 'other', 'Other Workspace', 'usr_probe', ?, ?)`,
    )
    .run(OTHER_WS, T0, T0);
  sqlite
    .query(
      `INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
       VALUES (?, ?, 'general', 'General', 0, ?, ?)`,
    )
    .run(PROBE_SPACE, PROBE_WS, T0, T0);
  sqlite
    .query(
      `INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
       VALUES (?, ?, 'general', 'General', 0, ?, ?)`,
    )
    .run(OTHER_SPACE, OTHER_WS, T0, T0);
  sqlite
    .query(
      `INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
       VALUES (?, 'document', 'Document', 'Documents', ?, ?)`,
    )
    .run(PROBE_WS, T0, T0);
  sqlite
    .query(
      `INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
       VALUES (?, 'document', 'Document', 'Documents', ?, ?)`,
    )
    .run(OTHER_WS, T0, T0);
  sqlite
    .query(
      `INSERT INTO objects (id, type_id, workspace_id, space_id, title, summary, created_at, updated_at)
       VALUES (?, 'document', ?, ?, 'Probe Doc', '', ?, ?)`,
    )
    .run(PROBE_DOC, PROBE_WS, PROBE_SPACE, T0, T0);
  sqlite
    .query(
      `INSERT INTO objects (id, type_id, workspace_id, space_id, title, summary, created_at, updated_at)
       VALUES (?, 'document', ?, ?, 'Other Doc', '', ?, ?)`,
    )
    .run(OTHER_DOC, OTHER_WS, OTHER_SPACE, T0, T0);
  sqlite
    .query(
      `INSERT INTO blobs (
         id, workspace_id, lifecycle, mime_type, byte_size, sha256, storage_key, filename,
         created_at, updated_at
       ) VALUES (?, ?, 'live', 'application/pdf', 10, ?, ?, 'probe.pdf', ?, ?)`,
    )
    .run(PROBE_BLOB, PROBE_WS, "a".repeat(64), `${PROBE_WS}/${PROBE_BLOB}.pdf`, T0, T0);
  sqlite
    .query(
      `INSERT INTO blobs (
         id, workspace_id, lifecycle, mime_type, byte_size, sha256, storage_key, filename,
         created_at, updated_at
       ) VALUES (?, ?, 'live', 'application/pdf', 10, ?, ?, 'other.pdf', ?, ?)`,
    )
    .run(OTHER_BLOB, OTHER_WS, "b".repeat(64), `${OTHER_WS}/${OTHER_BLOB}.pdf`, T0, T0);
}

let jobSeq = 0;

function enqueue(
  kernel: InkadeDbKernel,
  overrides: Partial<EnqueueWorkerJobInput> = {},
) {
  jobSeq += 1;
  return kernel.workerJobs.enqueueWorkerJob({
    id: `job_${jobSeq}`,
    workspaceId: PROBE_WS,
    jobType: "blob_extract_pdf",
    dedupeKey: `blob:${PROBE_BLOB}`,
    blobId: PROBE_BLOB,
    payloadJson: "{}",
    nowIso: T0,
    ...overrides,
  });
}

function claim(
  kernel: InkadeDbKernel,
  overrides: Partial<ClaimDueWorkerJobsInput> = {},
) {
  return kernel.workerJobs.claimDueWorkerJobs({
    leaseOwner: "worker-a",
    nowIso: T0,
    leaseUntilIso: iso(30_000),
    limit: 10,
    ...overrides,
  });
}

function jobIds(rows: readonly { readonly id: string }[]): string[] {
  return rows.map((row) => row.id);
}

afterEach(() => {
  while (openBundles.length > 0) openBundles.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("worker_jobs lease state machine", () => {
  test("claims are mutually exclusive across workers and ordered by priority DESC", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel, { dedupeKey: "low", priority: 0, payloadJson: '{"page":1}' });
    await enqueue(kernel, { dedupeKey: "high", priority: 10, payloadJson: '{"page":2}' });

    const first = await claim(kernel, { leaseOwner: "worker-a", limit: 1 });
    expect(first.map((job) => job.dedupeKey)).toEqual(["high"]);
    expect(first[0]?.status).toBe("leased");
    expect(first[0]?.attempts).toBe(1);

    const second = await claim(kernel, { leaseOwner: "worker-b", limit: 10 });
    expect(second.map((job) => job.dedupeKey)).toEqual(["low"]);

    const third = await claim(kernel, { leaseOwner: "worker-c", limit: 10 });
    expect(third).toEqual([]);
  });

  test("expired leases are reclaimed and poison jobs become LEASE_EXPIRED_MAX_ATTEMPTS dead letters", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel, { maxAttempts: 2 });

    const firstClaim = await claim(kernel);
    expect(firstClaim).toHaveLength(1);
    const jobId = firstClaim[0]!.id;

    // Lease expires with attempts = 1 < max_attempts: reclaimed back to pending, not failed.
    const reclaim = await claim(kernel, { nowIso: iso(31_000), leaseUntilIso: iso(61_000) });
    expect(jobIds(reclaim)).toEqual([jobId]);
    expect(reclaim[0]?.attempts).toBe(2);

    // Second lease also expires, attempts (2) now hit max_attempts: terminal dead letter.
    const deadLetterPass = await claim(kernel, {
      nowIso: iso(62_000),
      leaseUntilIso: iso(92_000),
    });
    expect(deadLetterPass).toEqual([]);
    const dead = await kernel.workerJobs.getWorkerJobById(jobId);
    expect(dead?.status).toBe("failed");
    expect(dead?.lastError).toBe("LEASE_EXPIRED_MAX_ATTEMPTS");
    expect(dead?.leaseToken).toBeNull();

    // Never loops again: repeated claims stay empty.
    expect(await claim(kernel, { nowIso: iso(93_000), leaseUntilIso: iso(123_000) })).toEqual([]);
  });

  test("attempts is spent exactly once per claim and a lease failure never double-counts", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel, { maxAttempts: 3 });
    const attemptsSeen: number[] = [];
    const outcomes: string[] = [];
    let jobId = "";

    for (let round = 1; round <= 3; round += 1) {
      const claimed = await claim(kernel, {
        nowIso: iso(round * 1_000),
        leaseUntilIso: iso(round * 1_000 + 30_000),
      });
      expect(claimed).toHaveLength(1);
      jobId = claimed[0]!.id;
      attemptsSeen.push(claimed[0]!.attempts);
      const outcome = await kernel.workerJobs.failWorkerJobLease({
        jobId: claimed[0]!.id,
        leaseToken: claimed[0]!.leaseToken ?? "",
        nowIso: iso(round * 1_000 + 10),
        errorMessage: `boom-${round}`,
        nextRetryAt: iso(round * 1_000 + 20),
      });
      outcomes.push(outcome);
      const stored = await kernel.workerJobs.getWorkerJobById(claimed[0]!.id);
      expect(stored?.attempts).toBe(round);
    }

    expect(attemptsSeen).toEqual([1, 2, 3]);
    expect(outcomes).toEqual(["retried", "retried", "failed"]);
    const terminal = await kernel.workerJobs.getWorkerJobById(jobId);
    expect(terminal?.status).toBe("failed");
    expect(terminal?.leaseUntil).toBeNull();
    expect(
      await claim(kernel, { nowIso: iso(10_000), leaseUntilIso: iso(40_000) }),
    ).toEqual([]);
  });

  test("an out-of-order older target_version enqueue keeps the newer version and its active lease", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel, { targetVersion: 5, payloadJson: '{"v":5}' });
    const claimed = await claim(kernel);
    const leaseToken = claimed[0]?.leaseToken ?? "";
    expect(leaseToken).not.toBe("");

    const stale = await enqueue(kernel, { targetVersion: 4, payloadJson: '{"v":4}' });
    expect(stale.applied).toBe(false);
    expect(stale.job.targetVersion).toBe(5);
    expect(stale.job.status).toBe("leased");
    expect(stale.job.leaseToken).toBe(leaseToken);
    expect(stale.job.payloadJson).toBe('{"v":5}');

    const newer = await enqueue(kernel, { targetVersion: 6, payloadJson: '{"v":6}' });
    expect(newer.applied).toBe(true);
    expect(newer.job.targetVersion).toBe(6);
    expect(newer.job.status).toBe("pending");
    expect(newer.job.attempts).toBe(0);
    expect(newer.job.leaseToken).toBeNull();
    expect(newer.job.payloadJson).toBe('{"v":6}');
  });

  test("an unversioned enqueue never clobbers a versioned row or steals its active lease", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel, { targetVersion: 5, payloadJson: '{"v":5}' });
    const claimed = await claim(kernel);
    const leaseToken = claimed[0]?.leaseToken ?? "";

    const downgrade = await enqueue(kernel, { targetVersion: null, payloadJson: '{"v":null}' });
    expect(downgrade.applied).toBe(false);
    expect(downgrade.job.targetVersion).toBe(5);
    expect(downgrade.job.status).toBe("leased");
    expect(downgrade.job.attempts).toBe(1);
    expect(downgrade.job.leaseToken).toBe(leaseToken);
    expect(downgrade.job.payloadJson).toBe('{"v":5}');

    // The fence survives the rejected downgrade: an older version still cannot overwrite it.
    const stale = await enqueue(kernel, { targetVersion: 3, payloadJson: '{"v":3}' });
    expect(stale.applied).toBe(false);
    expect(stale.job.targetVersion).toBe(5);
    expect(stale.job.leaseToken).toBe(leaseToken);
  });

  test("an unversioned re-enqueue is idempotent while pending/leased and a version upgrades it", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel);
    const pending = await enqueue(kernel, { payloadJson: '{"v":2}' });
    expect(pending.applied).toBe(false);
    expect(pending.job.status).toBe("pending");
    expect(pending.job.attempts).toBe(0);
    expect(pending.job.payloadJson).toBe("{}");

    const claimed = await claim(kernel);
    const leaseToken = claimed[0]?.leaseToken ?? "";
    const leased = await enqueue(kernel, { payloadJson: '{"v":3}' });
    expect(leased.applied).toBe(false);
    expect(leased.job.status).toBe("leased");
    expect(leased.job.attempts).toBe(1);
    expect(leased.job.leaseToken).toBe(leaseToken);
    expect(leased.job.payloadJson).toBe("{}");

    // The untouched lease is still complete-able: the duplicate event stole nothing.
    expect(
      await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
        jobId: claimed[0]!.id,
        leaseToken,
        nowIso: iso(1_000),
      }),
    ).toBe("completed");

    // A versioned enqueue now upgrades the terminal, still unversioned row.
    const versioned = await enqueue(kernel, {
      targetVersion: 5,
      payloadJson: '{"v":5}',
      nowIso: iso(2_000),
    });
    expect(versioned.applied).toBe(true);
    expect(versioned.job.targetVersion).toBe(5);
    expect(versioned.job.status).toBe("pending");
    expect(versioned.job.attempts).toBe(0);
    expect(versioned.job.leaseToken).toBeNull();
    expect(versioned.job.payloadJson).toBe('{"v":5}');
  });

  test("unversioned jobs revive only from a terminal state", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel, { maxAttempts: 1 });
    const claimed = (await claim(kernel))[0]!;

    await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
      jobId: claimed.id,
      leaseToken: claimed.leaseToken ?? "",
      nowIso: iso(1_000),
    });
    const revivedAfterComplete = await enqueue(kernel, { maxAttempts: 1, payloadJson: '{"retry":2}' });
    expect(revivedAfterComplete.applied).toBe(true);
    expect(revivedAfterComplete.job.status).toBe("pending");
    expect(revivedAfterComplete.job.attempts).toBe(0);
    expect(revivedAfterComplete.job.payloadJson).toBe('{"retry":2}');

    const second = (
      await claim(kernel, { nowIso: iso(2_000), leaseUntilIso: iso(32_000) })
    )[0]!;
    expect(
      await kernel.workerJobs.failWorkerJobLease({
        jobId: second.id,
        leaseToken: second.leaseToken ?? "",
        nowIso: iso(2_100),
        errorMessage: "terminal",
        nextRetryAt: iso(2_200),
      }),
    ).toBe("failed");
    const revivedAfterFailure = await enqueue(kernel, { payloadJson: '{"retry":3}' });
    expect(revivedAfterFailure.applied).toBe(true);
    expect(revivedAfterFailure.job.status).toBe("pending");
    expect(revivedAfterFailure.job.attempts).toBe(0);
    expect(revivedAfterFailure.job.lastError).toBeNull();
  });

  test("lease_until === now is expired for heartbeat, complete, and reclaim alike", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel);
    const claimed = (await claim(kernel))[0]!;
    expect(claimed.leaseUntil).toBe(iso(30_000));

    expect(
      await kernel.workerJobs.heartbeatWorkerJobLease({
        jobId: claimed.id,
        leaseToken: claimed.leaseToken ?? "",
        nowIso: iso(30_000),
        leaseUntilIso: iso(60_000),
      }),
    ).toBe(false);
    expect(
      await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
        jobId: claimed.id,
        leaseToken: claimed.leaseToken ?? "",
        nowIso: iso(30_000),
      }),
    ).toBe("lease_expired");

    const reclaimed = await claim(kernel, { nowIso: iso(30_000), leaseUntilIso: iso(60_000) });
    expect(jobIds(reclaimed)).toEqual([claimed.id]);
    expect(reclaimed[0]?.attempts).toBe(2);
  });

  test("cross-workspace blob/object references and half entity pairs are rejected before any write", async () => {
    const kernel = createTestKernel();
    expect(enqueue(kernel, { dedupeKey: "cross-blob", blobId: OTHER_BLOB })).rejects.toThrow(
      /NOT_FOUND|is not a live blob/,
    );
    expect(
      enqueue(kernel, {
        dedupeKey: "cross-entity",
        blobId: null,
        entityType: "document",
        entityId: OTHER_DOC,
      }),
    ).rejects.toThrow(/NOT_FOUND|is not an object of workspace/);
    expect(
      enqueue(kernel, { dedupeKey: "half-pair", blobId: null, entityType: "document" }),
    ).rejects.toThrow(/provided together/);

    // Positive control: the same-workspace references still enqueue normally.
    const sameWorkspace = await enqueue(kernel, {
      dedupeKey: "same-workspace",
      entityType: "document",
      entityId: PROBE_DOC,
    });
    expect(sameWorkspace.applied).toBe(true);
    expect(
      kernel.sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM worker_jobs").get()?.cnt,
    ).toBe(1);
  });

  test("payload_json is bounded by UTF-8 bytes rather than UTF-16 code units", async () => {
    const kernel = createTestKernel();
    // 5,462 CJK characters = 16,386 UTF-8 bytes but only 5,462 UTF-16 code units.
    expect(enqueue(kernel, { payloadJson: "字".repeat(5_462) })).rejects.toThrow(
      /16384 UTF-8 bytes/,
    );
    const accepted = await enqueue(kernel, { payloadJson: "字".repeat(5_000) });
    expect(accepted.applied).toBe(true);
  });

  test("stale lease tokens, expired leases, and moved target_version are zero-write outcomes", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel, { targetVersion: 3 });
    const claimed = await claim(kernel);
    const jobId = claimed[0]!.id;
    const leaseToken = claimed[0]!.leaseToken ?? "";

    expect(
      await kernel.workerJobs.heartbeatWorkerJobLease({
        jobId,
        leaseToken: "wrong-token",
        nowIso: iso(1_000),
        leaseUntilIso: iso(40_000),
      }),
    ).toBe(false);
    expect(
      await kernel.workerJobs.heartbeatWorkerJobLease({
        jobId,
        leaseToken,
        targetVersion: 99,
        nowIso: iso(1_000),
        leaseUntilIso: iso(40_000),
      }),
    ).toBe(false);
    // Omitting the stored version must never skip the fence: an unstamped stale lease cannot renew.
    expect(
      await kernel.workerJobs.heartbeatWorkerJobLease({
        jobId,
        leaseToken,
        nowIso: iso(1_000),
        leaseUntilIso: iso(40_000),
      }),
    ).toBe(false);
    expect(
      await kernel.workerJobs.heartbeatWorkerJobLease({
        jobId,
        leaseToken,
        targetVersion: 3,
        nowIso: iso(1_000),
        leaseUntilIso: iso(40_000),
      }),
    ).toBe(true);

    expect(
      await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
        jobId,
        leaseToken: "wrong-token",
        targetVersion: 3,
        nowIso: iso(2_000),
      }),
    ).toBe("lease_expired");
    expect(
      await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
        jobId,
        leaseToken,
        targetVersion: 99,
        nowIso: iso(2_000),
      }),
    ).toBe("stale_version");
    // Same fence for an unstamped completion: `null` only matches an unversioned row.
    expect(
      await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
        jobId,
        leaseToken,
        nowIso: iso(2_000),
      }),
    ).toBe("stale_version");
    expect(
      await kernel.workerJobs.failWorkerJobLease({
        jobId,
        leaseToken: "wrong-token",
        targetVersion: 3,
        nowIso: iso(2_000),
        errorMessage: "nope",
        nextRetryAt: iso(3_000),
      }),
    ).toBe("stale");
    expect(
      await kernel.workerJobs.failWorkerJobLease({
        jobId,
        leaseToken,
        nowIso: iso(2_000),
        errorMessage: "unstamped failure",
        nextRetryAt: iso(3_000),
      }),
    ).toBe("stale");
    expect(
      await kernel.workerJobs.releaseUnstartedWorkerJobLease({
        jobId,
        leaseToken,
        nowIso: iso(2_000),
      }),
    ).toBe(false);

    const untouched = await kernel.workerJobs.getWorkerJobById(jobId);
    expect(untouched?.status).toBe("leased");
    expect(untouched?.attempts).toBe(1);
    expect(untouched?.lastError).toBeNull();
    expect(untouched?.leaseToken).toBe(leaseToken);

    // Expired lease can no longer complete, even with the right token and version.
    expect(
      await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
        jobId,
        leaseToken,
        targetVersion: 3,
        nowIso: iso(120_000),
      }),
    ).toBe("lease_expired");
    expect((await kernel.workerJobs.getWorkerJobById(jobId))?.status).toBe("leased");

    expect(
      await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
        jobId,
        leaseToken,
        targetVersion: 3,
        nowIso: iso(3_000),
      }),
    ).toBe("completed");
    const completed = await kernel.workerJobs.getWorkerJobById(jobId);
    expect(completed?.status).toBe("completed");
    expect(completed?.leaseToken).toBeNull();
    expect(completed?.leaseOwner).toBeNull();
  });

  test("assertValidBlobJobLease fails closed for soft-deleted blobs, wrong ids, and expired leases", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel);
    const claimed = await claim(kernel);
    const leaseToken = claimed[0]?.leaseToken ?? "";
    const jobId = claimed[0]!.id;
    const check = (overrides: Partial<{
      jobId: string;
      leaseToken: string;
      workspaceId: WorkspaceId;
      blobId: string;
      nowIso: string;
    }> = {}) =>
      kernel.workerJobs.assertValidBlobJobLease({
        jobId,
        leaseToken,
        workspaceId: PROBE_WS,
        blobId: PROBE_BLOB,
        nowIso: iso(5_000),
        ...overrides,
      });

    expect(await check()).toBe(true);
    expect(await check({ blobId: "att_other" })).toBe(false);
    expect(await check({ workspaceId: "ws_other" as WorkspaceId })).toBe(false);
    expect(await check({ leaseToken: "wrong-token" })).toBe(false);
    expect(await check({ nowIso: iso(90_000) })).toBe(false);

    kernel.sqlite
      .query("UPDATE blobs SET deleted_at = ? WHERE id = ?")
      .run(iso(1_000), PROBE_BLOB);
    expect(await check()).toBe(false);
  });

  test("getWorkerJobStatusCounts counts pending, leased, and failed jobs per workspace", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel, { dedupeKey: "leased", priority: 20 });
    await enqueue(kernel, { dedupeKey: "failed", priority: 10, maxAttempts: 1 });
    await enqueue(kernel, { dedupeKey: "pending-a", priority: 0 });
    await enqueue(kernel, { dedupeKey: "pending-b", priority: 0 });
    await enqueue(kernel, {
      workspaceId: OTHER_WS,
      blobId: OTHER_BLOB,
      dedupeKey: "other-pending",
      priority: 0,
    });

    const leased = await claim(kernel, { limit: 1 });
    expect(leased.map((job) => job.dedupeKey)).toEqual(["leased"]);
    const failing = await claim(kernel, { limit: 1 });
    expect(failing.map((job) => job.dedupeKey)).toEqual(["failed"]);
    expect(
      await kernel.workerJobs.failWorkerJobLease({
        jobId: failing[0]!.id,
        leaseToken: failing[0]!.leaseToken ?? "",
        nowIso: iso(1_000),
        errorMessage: "count-boom",
        nextRetryAt: iso(2_000),
      }),
    ).toBe("failed");

    expect(await kernel.workerJobs.getWorkerJobStatusCounts(PROBE_WS)).toEqual({
      pending: 2,
      leased: 1,
      failed: 1,
    });
    expect(await kernel.workerJobs.getWorkerJobStatusCounts(OTHER_WS)).toEqual({
      pending: 1,
      leased: 0,
      failed: 0,
    });
  });

  test("pruneCompletedWorkerJobs deletes only stale completed rows in one portable subquery", async () => {
    const kernel = createTestKernel();
    await enqueue(kernel, { dedupeKey: "old-completed", entityType: "document", entityId: PROBE_DOC });
    await enqueue(kernel, { dedupeKey: "recent-completed" });
    await enqueue(kernel, { dedupeKey: "still-failed", maxAttempts: 1 });
    await enqueue(kernel, { dedupeKey: "still-leased" });

    // Complete the two candidates at distinct timestamps.
    const firstPass = await claim(kernel, { limit: 10 });
    const byDedupe = new Map(firstPass.map((job) => [job.dedupeKey, job]));
    const oldCompleted = byDedupe.get("old-completed")!;
    const recentCompleted = byDedupe.get("recent-completed")!;
    await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
      jobId: oldCompleted.id,
      leaseToken: oldCompleted.leaseToken ?? "",
      nowIso: iso(1_000),
    });
    kernel.sqlite
      .query("UPDATE worker_jobs SET updated_at = ? WHERE id = ?")
      .run("2026-01-01T00:00:00.000Z", oldCompleted.id);
    await kernel.workerJobs.completeWorkerJobIfLeaseMatches({
      jobId: recentCompleted.id,
      leaseToken: recentCompleted.leaseToken ?? "",
      nowIso: iso(1_000),
    });
    kernel.sqlite
      .query("UPDATE worker_jobs SET updated_at = ? WHERE id = ?")
      .run(iso(1_000), recentCompleted.id);

    // One job is terminally failed, one stays pending (enqueued after the claim pass), one leased.
    const failedJob = byDedupe.get("still-failed")!;
    await kernel.workerJobs.failWorkerJobLease({
      jobId: failedJob.id,
      leaseToken: failedJob.leaseToken ?? "",
      nowIso: iso(2_000),
      errorMessage: "terminal",
      nextRetryAt: iso(3_000),
    });
    await enqueue(kernel, { dedupeKey: "still-pending" });
    kernel.sqlite
      .query("UPDATE worker_jobs SET updated_at = ? WHERE dedupe_key IN ('still-pending', 'still-leased')")
      .run("2026-01-01T00:00:00.000Z");

    const deleted = await kernel.workerJobs.pruneCompletedWorkerJobs(iso(0), 10);
    expect(deleted).toBe(1);
    const remaining = kernel.sqlite
      .query<{ dedupe_key: string; status: string }, []>(
        "SELECT dedupe_key, status FROM worker_jobs ORDER BY dedupe_key ASC",
      )
      .all();
    expect(remaining.map((row) => row.dedupe_key)).toEqual([
      "recent-completed",
      "still-failed",
      "still-leased",
      "still-pending",
    ]);
    expect(remaining.find((row) => row.dedupe_key === "recent-completed")?.status).toBe("completed");
    expect(remaining.find((row) => row.dedupe_key === "still-failed")?.status).toBe("failed");
    expect(remaining.find((row) => row.dedupe_key === "still-pending")?.status).toBe("pending");
    expect(remaining.find((row) => row.dedupe_key === "still-leased")?.status).toBe("leased");
  });

  test("fts_tokenize is rejected, blob jobs require a blob id, and cascade deletes leave zero orphans", async () => {
    const kernel = createTestKernel();
    expect(
      enqueue(kernel, { jobType: "fts_tokenize", dedupeKey: "fts" }),
    ).rejects.toBeInstanceOf(InkadeError);
    expect(
      enqueue(kernel, { jobType: "blob_extract_pdf", dedupeKey: "no-blob", blobId: null }),
    ).rejects.toThrow(/chk_worker_jobs_blob_prefix|CHECK/i);
    expect(
      enqueue(kernel, { jobType: "BLOB_extract_pdf", dedupeKey: "no-blob-uppercase", blobId: null }),
    ).rejects.toThrow(/chk_worker_jobs_blob_prefix|CHECK/i);

    await enqueue(kernel, { dedupeKey: "blob-cascade", entityType: "document", entityId: PROBE_DOC });
    await enqueue(kernel, {
      dedupeKey: "doc-cascade",
      jobType: "doc_summarize",
      blobId: null,
      entityType: "document",
      entityId: PROBE_DOC,
    });

    // The DB itself — not just the store guard — forbids a second FTS queue.
    expect(() =>
      kernel.sqlite
        .query("UPDATE worker_jobs SET job_type = 'fts_tokenize' WHERE dedupe_key = ?")
        .run("doc-cascade"),
    ).toThrow(/chk_worker_jobs_no_fts/);

    kernel.sqlite.query("DELETE FROM blobs WHERE id = ?").run(PROBE_BLOB);
    const afterBlobDelete = kernel.sqlite
      .query<{ dedupe_key: string }, []>("SELECT dedupe_key FROM worker_jobs ORDER BY dedupe_key ASC")
      .all();
    expect(afterBlobDelete.map((row) => row.dedupe_key)).toEqual(["doc-cascade"]);

    kernel.sqlite.query("DELETE FROM objects WHERE id = ?").run(PROBE_DOC);
    expect(
      kernel.sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM worker_jobs").get()?.cnt,
    ).toBe(0);

    await enqueue(kernel, { dedupeKey: "workspace-cascade", jobType: "doc_summarize", blobId: null });
    kernel.sqlite.query("DELETE FROM workspaces WHERE id = ?").run(PROBE_WS);
    expect(
      kernel.sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM worker_jobs").get()?.cnt,
    ).toBe(0);
    expect(kernel.sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
