import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asWorkspaceId, tokenizeForFtsIndex } from "@inkade/core";
import {
  ASYNC_FTS_THRESHOLD_CHARS,
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type ClaimDuePendingIndexJobsInput,
  type InkadeDbKernel,
  type PendingIndexJobRow,
} from "@inkade/db";
import { enqueuePendingIndexJobSync } from "../../helpers/fts.ts";

const openBundles: Array<{ close(): void }> = [];
const tempDirs: string[] = [];

const T0 = "2999-01-01T00:00:00.000Z";

function iso(offsetMs: number): string {
  return new Date(Date.parse(T0) + offsetMs).toISOString();
}

function createTestKernel(): InkadeDbKernel {
  const dir = mkdtempSync(join(tmpdir(), "inkade-index-jobs-lease-"));
  tempDirs.push(dir);
  const bundle = createSqliteDatabase(join(dir, "test.sqlite"), { useInlineMigrations: true });
  openBundles.push(bundle.sqlite);
  return createInkadeDbKernel(bundle.sqlite, bundle.db);
}

function buildLargeBody(marker: string, minChars = ASYNC_FTS_THRESHOLD_CHARS + 4_096): string {
  const filler = "alpha beta gamma delta epsilon zeta eta theta ".repeat(
    Math.ceil(minChars / 46),
  );
  return `${filler.slice(0, minChars)}\n\nTAIL_MARKER_${marker}\n`;
}

function claim(
  kernel: InkadeDbKernel,
  overrides: Partial<ClaimDuePendingIndexJobsInput> = {},
) {
  return kernel.searchRag.claimDuePendingIndexJobs({
    leaseOwner: "api-test",
    nowIso: T0,
    leaseUntilIso: iso(30_000),
    limit: 10,
    maxAttempts: 3,
    ...overrides,
  });
}

function leaseOf(job: PendingIndexJobRow) {
  return {
    entityKey: job.entityKey,
    targetVersion: job.targetVersion,
    leaseToken: job.leaseToken ?? "",
  };
}

afterEach(() => {
  while (openBundles.length > 0) openBundles.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("pending_index_jobs lease state machine", () => {
  test("claims are exclusive and leased rows disappear from the due list", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Lease Doc A",
      contentMarkdown: buildLargeBody("LEASE_A"),
    });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Lease Doc B",
      contentMarkdown: buildLargeBody("LEASE_B"),
    });

    const firstPass = await claim(kernel, { leaseOwner: "api-a", limit: 10 });
    expect(firstPass).toHaveLength(2);
    expect(firstPass.every((job) => job.status === "pending")).toBe(true);
    expect(firstPass.every((job) => job.attempts === 1)).toBe(true);
    expect(firstPass.every((job) => (job.leaseToken ?? "").length > 0)).toBe(true);

    expect(await kernel.searchRag.listDuePendingIndexJobs(T0, 10)).toEqual([]);
    expect(await claim(kernel, { leaseOwner: "api-b", limit: 10 })).toEqual([]);
    // Leased rows still count as pending so idle FTS merges never run mid-flight.
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(2);
  });

  test("attempts is spent exactly once per claim and the third failure is terminal", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attempts Doc",
      contentMarkdown: buildLargeBody("ATTEMPTS_DOC"),
    });

    const attemptsSeen: number[] = [];
    const outcomes: string[] = [];
    for (let round = 1; round <= 3; round += 1) {
      const claimed = await claim(kernel, {
        nowIso: iso(round * 1_000),
        leaseUntilIso: iso(round * 1_000 + 30_000),
      });
      expect(claimed).toHaveLength(1);
      attemptsSeen.push(claimed[0]!.attempts);
      outcomes.push(
        await kernel.searchRag.failPendingIndexJobLease({
          ...leaseOf(claimed[0]!),
          nowIso: iso(round * 1_000 + 100),
          errorMessage: `attempt ${round} failed`,
          nextRetryAt: iso(round * 1_000 + 200),
          maxAttempts: 3,
        }),
      );
      const stored = (
        await kernel.searchRag.listDuePendingIndexJobs(iso(round * 1_000 + 300), 10)
      )[0];
      if (round < 3) {
        expect(stored?.attempts).toBe(round);
      } else {
        expect(stored).toBeUndefined();
      }
    }

    expect(attemptsSeen).toEqual([1, 2, 3]);
    expect(outcomes).toEqual(["retried", "retried", "failed"]);
    const finalRow = kernel.sqlite
      .query<{ status: string; attempts: number; last_error: string | null }, [string]>(
        "SELECT status, attempts, last_error FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(`doc:${doc.id}`);
    expect(finalRow?.status).toBe("failed");
    expect(finalRow?.attempts).toBe(3);
    expect(finalRow?.last_error).toBe("attempt 3 failed");
    expect(await claim(kernel, { nowIso: iso(10_000), leaseUntilIso: iso(40_000) })).toEqual([]);
  });

  test("assertValidFtsJobLease binds the exact entity_key triple and the live document payload", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Lease payload doc",
      contentMarkdown: buildLargeBody("LEASE_PAYLOAD"),
    });
    const [claimed] = await claim(kernel);
    expect(claimed).toBeDefined();
    const leaseInput = {
      entityKey: claimed!.entityKey,
      leaseToken: claimed!.leaseToken ?? "",
      workspaceId: DEFAULT_WORKSPACE_ID,
      entityType: "document" as const,
      entityId: doc.id,
      nowIso: iso(1),
    };
    expect(await kernel.searchRag.assertValidFtsJobLease(leaseInput)).toBe(true);
    expect(
      await kernel.searchRag.assertValidFtsJobLease({ ...leaseInput, leaseToken: "other" }),
    ).toBe(false);
    expect(
      await kernel.searchRag.assertValidFtsJobLease({ ...leaseInput, entityId: "doc_other" }),
    ).toBe(false);
    expect(
      await kernel.searchRag.assertValidFtsJobLease({ ...leaseInput, nowIso: iso(60_000) }),
    ).toBe(false);

    const payload = await kernel.searchRag.loadPendingIndexJobDocumentPayloadByKey(
      claimed!.entityKey,
    );
    expect(payload?.title).toBe("Lease payload doc");
    expect(payload?.version).toBe(claimed!.targetVersion);
    expect(payload?.body).toContain("LEASE_PAYLOAD");

    // Trashed / hidden / deleted documents never yield a payload, even while still leased.
    kernel.sqlite.query("UPDATE documents SET trashed_at = ? WHERE id = ?").run(T0, doc.id);
    expect(
      await kernel.searchRag.loadPendingIndexJobDocumentPayloadByKey(claimed!.entityKey),
    ).toBeNull();
    kernel.sqlite.query("UPDATE documents SET trashed_at = NULL WHERE id = ?").run(doc.id);
    kernel.sqlite
      .query("UPDATE documents SET visibility = 'system_hidden' WHERE id = ?")
      .run(doc.id);
    expect(
      await kernel.searchRag.loadPendingIndexJobDocumentPayloadByKey(claimed!.entityKey),
    ).toBeNull();
    expect(
      await kernel.searchRag.loadPendingIndexJobDocumentPayloadByKey("doc_missing"),
    ).toBeNull();
  });

  test("expired leases are reclaimed and exhausted jobs stop looping as dead letters", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Poison Doc",
      contentMarkdown: buildLargeBody("POISON_DOC"),
    });

    const first = await claim(kernel, { maxAttempts: 2 });
    expect(first[0]?.attempts).toBe(1);

    // attempts = 1 < 2: lease expiry releases the job back to pending.
    const reclaimed = await claim(kernel, {
      maxAttempts: 2,
      nowIso: iso(31_000),
      leaseUntilIso: iso(61_000),
    });
    expect(reclaimed.map((job) => job.entityKey)).toEqual([`doc:${doc.id}`]);
    expect(reclaimed[0]?.attempts).toBe(2);

    // attempts = 2 >= 2: the poisoned job becomes a terminal dead letter.
    const deadLetterPass = await claim(kernel, {
      maxAttempts: 2,
      nowIso: iso(62_000),
      leaseUntilIso: iso(92_000),
    });
    expect(deadLetterPass).toEqual([]);
    const dead = kernel.sqlite
      .query<{ status: string; last_error: string | null; lease_token: string | null }, [string]>(
        "SELECT status, last_error, lease_token FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(`doc:${doc.id}`);
    expect(dead?.status).toBe("failed");
    expect(dead?.last_error).toBe("LEASE_EXPIRED_MAX_ATTEMPTS");
    expect(dead?.lease_token).toBeNull();
    expect(await claim(kernel, { maxAttempts: 2, nowIso: iso(93_000), leaseUntilIso: iso(123_000) })).toEqual([]);
  });

  test("an out-of-order older target_version enqueue keeps the newer version and its lease", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Fence Doc",
      contentMarkdown: buildLargeBody("FENCE_DOC"),
    });
    const entityKey = `doc:${doc.id}`;

    enqueuePendingIndexJobSync(kernel.sqlite, {
      entityKey,
      workspaceId: DEFAULT_WORKSPACE_ID,
      entityType: "document",
      entityId: doc.id,
      scopeRootId: doc.id,
      spaceId: DEFAULT_SPACE_IDS.research,
      targetVersion: 5,
      trashedAt: null,
      updatedAt: iso(5_000),
      nextRetryAt: iso(5_000),
    });
    const claimed = await claim(kernel, { nowIso: iso(10_000), leaseUntilIso: iso(40_000) });
    const activeToken = claimed[0]?.leaseToken ?? "";
    expect(activeToken.length).toBeGreaterThan(0);

    enqueuePendingIndexJobSync(kernel.sqlite, {
      entityKey,
      workspaceId: DEFAULT_WORKSPACE_ID,
      entityType: "document",
      entityId: doc.id,
      scopeRootId: doc.id,
      spaceId: DEFAULT_SPACE_IDS.research,
      targetVersion: 4,
      trashedAt: null,
      updatedAt: iso(6_000),
      nextRetryAt: iso(6_000),
    });
    const fenced = kernel.sqlite
      .query<{ target_version: number; attempts: number; lease_token: string | null; next_retry_at: string }, [string]>(
        "SELECT target_version, attempts, lease_token, next_retry_at FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(entityKey);
    expect(fenced?.target_version).toBe(5);
    expect(fenced?.attempts).toBe(1);
    expect(fenced?.lease_token).toBe(activeToken);
    expect(fenced?.next_retry_at).toBe(iso(5_000));

    // Same version re-enqueue is a legitimate refresh: lease cleared, attempts reset.
    enqueuePendingIndexJobSync(kernel.sqlite, {
      entityKey,
      workspaceId: DEFAULT_WORKSPACE_ID,
      entityType: "document",
      entityId: doc.id,
      scopeRootId: doc.id,
      spaceId: DEFAULT_SPACE_IDS.research,
      targetVersion: 5,
      trashedAt: null,
      updatedAt: iso(7_000),
      nextRetryAt: iso(7_000),
    });
    const refreshed = kernel.sqlite
      .query<{ target_version: number; attempts: number; lease_token: string | null; status: string }, [string]>(
        "SELECT target_version, attempts, lease_token, status FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(entityKey);
    expect(refreshed?.target_version).toBe(5);
    expect(refreshed?.attempts).toBe(0);
    expect(refreshed?.lease_token).toBeNull();
    expect(refreshed?.status).toBe("pending");
  });

  test("heartbeat renews only for the active token plus target_version", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Heartbeat Doc",
      contentMarkdown: buildLargeBody("HEARTBEAT_DOC"),
    });
    const job = (await claim(kernel))[0]!;
    const lease = leaseOf(job);

    expect(
      await kernel.searchRag.heartbeatPendingIndexJobLease({
        ...lease,
        leaseToken: "wrong-token",
        nowIso: iso(1_000),
        leaseUntilIso: iso(40_000),
      }),
    ).toBe(false);
    expect(
      await kernel.searchRag.heartbeatPendingIndexJobLease({
        ...lease,
        targetVersion: lease.targetVersion + 1,
        nowIso: iso(1_000),
        leaseUntilIso: iso(40_000),
      }),
    ).toBe(false);
    expect(
      await kernel.searchRag.heartbeatPendingIndexJobLease({
        ...lease,
        nowIso: iso(1_000),
        leaseUntilIso: iso(40_000),
      }),
    ).toBe(true);
    const renewed = kernel.sqlite
      .query<{ lease_until: string | null }, [string]>(
        "SELECT lease_until FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(job.entityKey);
    expect(renewed?.lease_until).toBe(iso(40_000));

    // Once the (renewed) lease expires the heartbeat is a zero-write failure.
    expect(
      await kernel.searchRag.heartbeatPendingIndexJobLease({
        ...lease,
        nowIso: iso(41_000),
        leaseUntilIso: iso(70_000),
      }),
    ).toBe(false);
    expect(
      await kernel.searchRag.heartbeatPendingIndexJobLease({
        ...lease,
        targetVersion: lease.targetVersion + 1,
        nowIso: iso(41_000),
        leaseUntilIso: iso(70_000),
      }),
    ).toBe(false);
  });

  test("lease_until === now is expired for the due list, heartbeat, and reclaim alike", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Boundary Doc",
      contentMarkdown: buildLargeBody("BOUNDARY_DOC"),
    });
    const first = (await claim(kernel))[0]!;
    expect(first.leaseUntil).toBe(iso(30_000));

    // `lease_until === now` is expired everywhere: heartbeat and the due list agree.
    expect(
      await kernel.searchRag.heartbeatPendingIndexJobLease({
        ...leaseOf(first),
        nowIso: iso(30_000),
        leaseUntilIso: iso(60_000),
      }),
    ).toBe(false);
    expect(await kernel.searchRag.listDuePendingIndexJobs(iso(30_000), 10)).toHaveLength(1);

    const reclaimed = await claim(kernel, { nowIso: iso(30_000), leaseUntilIso: iso(60_000) });
    expect(reclaimed.map((job) => job.entityKey)).toEqual([first.entityKey]);
    expect(reclaimed[0]?.attempts).toBe(2);
  });

  test("pending rows that exhausted attempts without a lease fail instead of blocking idle merge", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Exhausted Doc",
      contentMarkdown: buildLargeBody("EXHAUSTED_DOC"),
    });
    const entityKey = `doc:${doc.id}`;
    kernel.sqlite
      .query(
        "UPDATE pending_index_jobs SET attempts = 3, lease_owner = NULL, lease_token = NULL, lease_until = NULL WHERE entity_key = ?",
      )
      .run(entityKey);

    expect(await claim(kernel, { maxAttempts: 3 })).toEqual([]);
    const row = kernel.sqlite
      .query<{ status: string; last_error: string | null }, [string]>(
        "SELECT status, last_error FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(entityKey);
    expect(row?.status).toBe("failed");
    expect(row?.last_error).toBe("MAX_ATTEMPTS_EXCEEDED");
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
  });

  test("reclaim never revives an already failed row that still carries an orphan lease", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Orphan Lease Doc",
      contentMarkdown: buildLargeBody("ORPHAN_LEASE_DOC"),
    });
    const entityKey = `doc:${doc.id}`;
    kernel.sqlite
      .query(
        "UPDATE pending_index_jobs SET status = 'failed', attempts = 0, lease_owner = 'ghost', lease_token = 'ghost-token', lease_until = ? WHERE entity_key = ?",
      )
      .run(iso(1_000), entityKey);

    await claim(kernel, { nowIso: iso(31_000), leaseUntilIso: iso(61_000) });
    const row = kernel.sqlite
      .query<{ status: string; attempts: number }, [string]>(
        "SELECT status, attempts FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(entityKey);
    expect(row).toEqual({ status: "failed", attempts: 0 });
  });

  test("releaseUnstartedFtsJobLease returns the claim without spending attempts", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Release Doc",
      contentMarkdown: buildLargeBody("RELEASE_DOC"),
    });
    const claimed = (await claim(kernel))[0]!;
    expect(claimed.attempts).toBe(1);

    expect(
      await kernel.searchRag.releaseUnstartedFtsJobLease({
        ...leaseOf(claimed),
        leaseToken: "wrong-token",
        nowIso: iso(1_000),
      }),
    ).toBe(false);
    expect(
      await kernel.searchRag.releaseUnstartedFtsJobLease({ ...leaseOf(claimed), nowIso: iso(1_000) }),
    ).toBe(true);

    expect(
      kernel.sqlite
        .query(
          `SELECT status, attempts, lease_owner, lease_token, lease_until, last_error
           FROM pending_index_jobs WHERE entity_key = ?`,
        )
        .get(claimed.entityKey),
    ).toEqual({
      status: "pending",
      attempts: 0,
      lease_owner: null,
      lease_token: null,
      lease_until: null,
      last_error: null,
    });

    // An immediate resume re-claims the released job with a fresh single attempt slot.
    const reclaimed = await claim(kernel, { nowIso: iso(1_000), leaseUntilIso: iso(31_000) });
    expect(reclaimed.map((job) => job.entityKey)).toEqual([claimed.entityKey]);
    expect(reclaimed[0]?.attempts).toBe(1);
  });

  test("getPendingIndexJobStatusCounts counts pending and failed jobs per workspace", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Count Doc A",
      contentMarkdown: buildLargeBody("COUNT_DOC_A"),
    });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Count Doc B",
      contentMarkdown: buildLargeBody("COUNT_DOC_B"),
    });

    expect(
      await kernel.searchRag.getPendingIndexJobStatusCounts(DEFAULT_WORKSPACE_ID),
    ).toEqual({ pending: 2, failed: 0 });

    const claimed = await claim(kernel, { maxAttempts: 1, limit: 1 });
    expect(claimed).toHaveLength(1);
    const outcome = await kernel.searchRag.failPendingIndexJobLease({
      ...leaseOf(claimed[0]!),
      nowIso: iso(1_000),
      errorMessage: "count-boom",
      nextRetryAt: iso(2_000),
      maxAttempts: 1,
    });
    expect(outcome).toBe("failed");
    expect(
      await kernel.searchRag.getPendingIndexJobStatusCounts(DEFAULT_WORKSPACE_ID),
    ).toEqual({ pending: 1, failed: 1 });
    expect(
      await kernel.searchRag.getPendingIndexJobStatusCounts(asWorkspaceId("ws_missing_counts")),
    ).toEqual({ pending: 0, failed: 0 });
  });

  test("complete distinguishes stale_doc_removed, stale_version, and lease_expired with zero writes", async () => {
    const kernel = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Complete Doc",
      contentMarkdown: buildLargeBody("COMPLETE_DOC"),
    });

    // (a) Expired lease: no delete, row untouched.
    const first = (await claim(kernel))[0]!;
    expect(
      await kernel.searchRag.completePendingIndexJobIfLeaseMatches({
        ...leaseOf(first),
        nowIso: iso(120_000),
      }),
    ).toBe("lease_expired");
    expect(
      kernel.sqlite
        .query<{ cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM pending_index_jobs WHERE entity_key = ?",
        )
        .get(first.entityKey)?.cnt,
    ).toBe(1);

    // (b) Version moved on: `stale_version`, zero writes, the new job survives.
    await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, doc.id, {
      contentMarkdown: buildLargeBody("COMPLETE_DOC_V2"),
    });
    expect(
      await kernel.searchRag.completePendingIndexJobIfLeaseMatches({
        ...leaseOf(first),
        nowIso: iso(200),
      }),
    ).toBe("stale_version");
    expect(
      kernel.sqlite
        .query<{ target_version: number; status: string }, [string]>(
          "SELECT target_version, status FROM pending_index_jobs WHERE entity_key = ?",
        )
        .get(first.entityKey),
    ).toEqual({ target_version: 2, status: "pending" });

    // (c) Document hidden under an active lease: `stale_doc_removed` deletes the job atomically.
    const second = (await claim(kernel, { nowIso: iso(500), leaseUntilIso: iso(30_500) }))[0]!;
    kernel.sqlite
      .query("UPDATE documents SET visibility = 'system_hidden' WHERE id = ?")
      .run(doc.id);
    expect(
      await kernel.searchRag.completePendingIndexJobIfLeaseMatches({
        ...leaseOf(second),
        nowIso: iso(600),
      }),
    ).toBe("stale_doc_removed");
    expect(
      kernel.sqlite
        .query<{ cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM pending_index_jobs WHERE entity_key = ?",
        )
        .get(second.entityKey)?.cnt,
    ).toBe(0);

    // (d) The happy path still commits tokens and clears the row.
    kernel.sqlite
      .query("UPDATE documents SET visibility = 'user' WHERE id = ?")
      .run(doc.id);
    await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, doc.id, {
      contentMarkdown: buildLargeBody("COMPLETE_DOC_V3"),
    });
    const third = (await claim(kernel, { nowIso: iso(800), leaseUntilIso: iso(30_800) }))[0]!;
    const payload = (await kernel.searchRag.loadPendingIndexJobDocumentPayload(third))!;
    expect(
      await kernel.searchRag.completePendingIndexJobIfLeaseMatches({
        ...leaseOf(third),
        nowIso: iso(900),
        ftsInput: payload,
        precomputedTokens: tokenizeForFtsIndex(`${payload.title} ${payload.body}`),
      }),
    ).toBe("completed");
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_COMPLETE_DOC_V3"),
    ).toHaveLength(1);
  });
});
