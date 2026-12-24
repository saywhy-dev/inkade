import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  asSpaceId,
  tokenizeForFtsIndex,
} from "@inkade/core";
import {
  ASYNC_FTS_THRESHOLD_CHARS,
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  ensureSearchFtsTokenizerVersionSync,
  seedDefaultWorkspace,
  type InkadeDbKernel,
} from "@inkade/db";

const openBundles: Array<{ close(): void }> = [];
const tempDirs: string[] = [];

function createTestKernel(options?: { readonly dbPath?: string }) {
  const dir = mkdtempSync(join(tmpdir(), "inkade-fts-ryow-"));
  tempDirs.push(dir);
  const dbPath = options?.dbPath ?? join(dir, "test.sqlite");
  const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
  openBundles.push(bundle.sqlite);
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  return { kernel, sqlite: bundle.sqlite, dbPath, dir };
}

function getFtsCounts(kernel: InkadeDbKernel): { fts: number; map: number; pending: number } {
  const fts =
    kernel.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM search_fts").get()?.c ?? 0;
  const map =
    kernel.sqlite
      .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM search_fts_rowid_map")
      .get()?.c ?? 0;
  const pending =
    kernel.sqlite
      .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM pending_index_jobs")
      .get()?.c ?? 0;
  return { fts, map, pending };
}

const CLAIM_NOW_ISO = "2999-01-01T00:00:00.000Z";
const CLAIM_UNTIL_ISO = "2999-01-01T00:01:00.000Z";

function claimFtsJobs(kernel: InkadeDbKernel, limit = 10) {
  return kernel.searchRag.claimDuePendingIndexJobs({
    leaseOwner: "test-owner",
    nowIso: CLAIM_NOW_ISO,
    leaseUntilIso: CLAIM_UNTIL_ISO,
    limit,
    maxAttempts: 5,
  });
}

function nowIso(): string {
  return new Date().toISOString();
}

function buildLargeBody(marker: string, minChars = ASYNC_FTS_THRESHOLD_CHARS + 4_096): string {
  const filler = "alpha beta gamma delta epsilon zeta eta theta ".repeat(
    Math.ceil(minChars / 46),
  );
  return `${filler.slice(0, minChars)}\n\nTAIL_MARKER_${marker}\n`;
}

afterEach(() => {
  while (openBundles.length > 0) {
    openBundles.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Async FTS5 pending_index_jobs and bounded RYOW search (I5)", () => {
  test("routes >=64 KiB creates to pending_index_jobs and serves RYOW tail hits immediately", async () => {
    const { kernel } = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const body = buildLargeBody("CREATETAIL99", 200_000);
    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Large Spec Document",
      contentMarkdown: body,
    });

    const beforeCounts = getFtsCounts(kernel);
    expect(beforeCounts.pending).toBe(1);
    expect(beforeCounts.fts).toBe(beforeCounts.map);
    const rawFtsHit = kernel.sqlite
      .query<{ entity_key: string }, [string]>("SELECT entity_key FROM search_fts WHERE entity_key = ?")
      .get(`doc:${doc.id}`);
    expect(rawFtsHit).toBeNull();

    // RYOW finds tail token immediately while still pending
    const ryowHits = await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_CREATETAIL99");
    expect(ryowHits).toHaveLength(1);
    expect(ryowHits[0]?.entityId).toBe(doc.id);
    expect(ryowHits[0]?.snippet).toContain("TAIL_MARKER_CREATETAIL99");

    // Draining atomically populates search_fts + rowid map and removes pending job
    const jobs = await claimFtsJobs(kernel);
    expect(jobs).toHaveLength(1);
    const payload = await kernel.searchRag.loadPendingIndexJobDocumentPayload(jobs[0]!);
    expect(payload).not.toBeNull();
    const outcome = await kernel.searchRag.completePendingIndexJobIfLeaseMatches({
      entityKey: payload!.entityKey,
      targetVersion: payload!.version,
      leaseToken: jobs[0]!.leaseToken ?? "",
      nowIso: nowIso(),
      ftsInput: {
        workspaceId: payload!.workspaceId,
        entityType: payload!.entityType,
        entitySubtype: payload!.entitySubtype,
        entityId: payload!.entityId,
        scopeRootId: payload!.scopeRootId,
        spaceId: payload!.spaceId,
        trustTier: payload!.trustTier,
        updatedAt: payload!.updatedAt,
        title: payload!.title,
        body: payload!.body,
      },
      precomputedTokens: tokenizeForFtsIndex(`${payload!.title} ${payload!.body}`),
    });
    expect(outcome).toBe("completed");

    const afterCounts = getFtsCounts(kernel);
    expect(afterCounts.pending).toBe(0);
    expect(afterCounts.fts).toBe(afterCounts.map);

    const postDrainHits = await kernel.searchRag.searchFts(
      DEFAULT_WORKSPACE_ID,
      "TAIL_MARKER_CREATETAIL99",
    );
    expect(postDrainHits).toHaveLength(1);
    expect(postDrainHits[0]?.entityId).toBe(doc.id);
  });

  test("update removing old word from >=64 KiB doc produces zero ghost hits while pending and finds new word", async () => {
    const { kernel } = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Mutating Large Doc",
      contentMarkdown: buildLargeBody("OLDTOKENXYZ"),
    });

    // Drain version 1 into search_fts
    const v1Job = (await claimFtsJobs(kernel))[0]!;
    const v1Payload = (await kernel.searchRag.loadPendingIndexJobDocumentPayload(v1Job))!;
    await kernel.searchRag.completePendingIndexJobIfLeaseMatches({
      entityKey: v1Payload.entityKey,
      targetVersion: v1Payload.version,
      leaseToken: v1Job.leaseToken ?? "",
      nowIso: nowIso(),
      ftsInput: v1Payload,
      precomputedTokens: tokenizeForFtsIndex(`${v1Payload.title} ${v1Payload.body}`),
    });
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_OLDTOKENXYZ"),
    ).toHaveLength(1);

    // Update to version 2 removing old word and adding new word (pending!)
    await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, doc.id, {
      contentMarkdown: buildLargeBody("NEWTOKENABC"),
    });
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(1);

    // Ghost old word MUST NOT appear!
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_OLDTOKENXYZ"),
    ).toHaveLength(0);
    // New word MUST appear immediately via RYOW!
    const newHits = await kernel.searchRag.searchFts(
      DEFAULT_WORKSPACE_ID,
      "TAIL_MARKER_NEWTOKENABC",
    );
    expect(newHits).toHaveLength(1);
    expect(newHits[0]?.entityId).toBe(doc.id);

    // Even if job is marked 'failed' through a lease, stale FTS row must stay suppressed
    const failureJob = (await claimFtsJobs(kernel))[0]!;
    const failureOutcome = await kernel.searchRag.failPendingIndexJobLease({
      entityKey: failureJob.entityKey,
      targetVersion: failureJob.targetVersion,
      leaseToken: failureJob.leaseToken ?? "",
      nowIso: nowIso(),
      errorMessage: "synthetic error",
      nextRetryAt: "2026-01-01T00:00:00.000Z",
      maxAttempts: 1,
    });
    expect(failureOutcome).toBe("failed");
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_OLDTOKENXYZ"),
    ).toHaveLength(0);
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_NEWTOKENABC"),
    ).toHaveLength(1);
  });

  test("stale version job never overwrites newer version, and shrinking <64 KiB clears pending job", async () => {
    const { kernel } = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Monotonic Doc",
      contentMarkdown: buildLargeBody("VERSIONONE"),
    });
    const v1Job = (await claimFtsJobs(kernel))[0]!;
    const v1Payload = (await kernel.searchRag.loadPendingIndexJobDocumentPayload(v1Job))!;

    // Update to version 2 (still large)
    await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, doc.id, {
      contentMarkdown: buildLargeBody("VERSIONTWO"),
    });

    // Delayed v1 job MUST NOT overwrite v2 or delete v2's pending job
    const staleResult = await kernel.searchRag.completePendingIndexJobIfLeaseMatches({
      entityKey: v1Payload.entityKey,
      targetVersion: v1Payload.version,
      leaseToken: v1Job.leaseToken ?? "",
      nowIso: nowIso(),
      ftsInput: v1Payload,
    });
    expect(staleResult).toBe("stale_version");
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(1);
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_VERSIONONE"),
    ).toHaveLength(0);
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_VERSIONTWO"),
    ).toHaveLength(1);

    // Shrink below 64 KiB -> synchronous FTS update clears pending_index_jobs
    await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, doc.id, {
      contentMarkdown: "Short body with TINYFINALWORD",
    });
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TINYFINALWORD"),
    ).toHaveLength(1);
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_VERSIONTWO"),
    ).toHaveLength(0);
  });

  test("zero-latency invisibility on trash, hard delete (cascade), space move, and trustTier downgrade", async () => {
    const { kernel } = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });
    const otherSpace = await kernel.workspaceAuth.createSpace(DEFAULT_WORKSPACE_ID, {
      name: "Secret Space",
      slug: "secret-space",
    });

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Scoped Pending Doc",
      contentMarkdown: buildLargeBody("SCOPEDSECRET"),
    });
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(1);

    // Move space -> old space immediately loses visibility
    await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, doc.id, {
      spaceId: otherSpace.id,
    });
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_SCOPEDSECRET", {
        spaceIds: [DEFAULT_SPACE_IDS.research],
      }),
    ).toHaveLength(0);
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_SCOPEDSECRET", {
        spaceIds: [otherSpace.id],
      }),
    ).toHaveLength(1);

    // Downgrade trustTier -> restricted scope immediately loses visibility
    await kernel.proseTree.updateDocument(
      DEFAULT_WORKSPACE_ID,
      doc.id,
      { title: "Scoped Pending Doc Updated" },
      { trustTier: "external_ingest" },
    );
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_SCOPEDSECRET", {
        allowedTrustTiers: ["owner_authored"],
      }),
    ).toHaveLength(0);
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_SCOPEDSECRET", {
        allowedTrustTiers: ["external_ingest"],
      }),
    ).toHaveLength(1);

    // Trash -> immediately invisible & pending job removed
    await kernel.proseTree.trashDocument(DEFAULT_WORKSPACE_ID, doc.id);
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
    expect(
      await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "TAIL_MARKER_SCOPEDSECRET"),
    ).toHaveLength(0);

    // Hard delete cascade check directly via objects table FK
    const doc2 = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Cascade Doc",
      contentMarkdown: buildLargeBody("CASCADETOKEN"),
    });
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(1);
    kernel.sqlite
      .query("DELETE FROM objects WHERE type_id = 'document' AND id = ?")
      .run(doc2.id);
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
    const fkRows = kernel.sqlite.query("PRAGMA foreign_key_check;").all();
    expect(fkRows).toEqual([]);
  });

  test("pending_index_jobs keyset pagination stays deterministic across mixed FTS + RYOW rows", async () => {
    const { kernel } = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Small Shared One",
      contentMarkdown: "Small body SHAREDPAGETOKEN one",
    });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Small Shared Two",
      contentMarkdown: "Small body SHAREDPAGETOKEN two",
    });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Large Shared Pending",
      contentMarkdown: buildLargeBody("SHAREDPAGETOKEN"),
    });

    const p1 = await kernel.searchRag.searchFtsPaginated(
      DEFAULT_WORKSPACE_ID,
      "SHAREDPAGETOKEN",
      { limit: 2 },
    );
    expect(p1.hits).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextCursor).not.toBeNull();

    const p2 = await kernel.searchRag.searchFtsPaginated(
      DEFAULT_WORKSPACE_ID,
      "SHAREDPAGETOKEN",
      { limit: 2, cursor: p1.nextCursor! },
    );
    expect(p2.hits).toHaveLength(1);
    expect(p2.hasMore).toBe(false);

    const seen = new Set([...p1.hits, ...p2.hits].map((h) => h.entityId));
    expect(seen.size).toBe(3);

    // Ensure listPendingIndexDocumentKeysForScope respects space filter
    const scopedKeys = await kernel.searchRag.listPendingIndexDocumentKeysForScope(
      DEFAULT_WORKSPACE_ID,
      { spaceId: asSpaceId("spc_nonexistent") },
    );
    expect(scopedKeys).toEqual([]);

    // Non-existent job lookup reports an expired lease with zero writes
    const missing = await kernel.searchRag.completePendingIndexJobIfLeaseMatches({
      entityKey: `doc:${asDocumentId("doc_missing")}`,
      targetVersion: 1,
      leaseToken: "missing-lease-token",
      nowIso: nowIso(),
    });
    expect(missing).toBe("lease_expired");
  });

  test("[RC-4] extracts 2 MiB tail-only and cross-64KiB-boundary snippets in O(N) time for both RYOW and FTS paths", async () => {
    const { kernel } = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const twoMiB = 2 * 1024 * 1024;
    const filler = "alpha beta gamma delta epsilon zeta eta theta ".repeat(
      Math.ceil(twoMiB / 46),
    );
    const tailBody = `${filler.slice(0, twoMiB - 64)}\nTAIL_PERF_NEEDLE_ZZ9\n`;
    const boundaryHead = "x".repeat(65_530);
    const boundaryBody = `${boundaryHead} CROSS_BOUNDARY_NEEDLE_Q7 ${"y".repeat(200_000)}`;

    const tailDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Two MiB Tail Doc",
      contentMarkdown: tailBody,
    });
    const boundaryDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Boundary Pending Doc",
      contentMarkdown: boundaryBody,
    });

    // Warm once, then verify RYOW tail extraction stays well below 25ms.
    const ryowTailWarm = await kernel.searchRag.searchFts(
      DEFAULT_WORKSPACE_ID,
      "tail_perf_needle_zz9",
    );
    expect(ryowTailWarm.map((h) => h.entityId)).toEqual([tailDoc.id]);
    expect(ryowTailWarm[0]?.snippet.toLowerCase()).toContain("tail_perf_needle_zz9");

    const tRyowStart = performance.now();
    const ryowTailHits = await kernel.searchRag.searchFts(
      DEFAULT_WORKSPACE_ID,
      "tail_perf_needle_zz9",
    );
    const ryowElapsedMs = performance.now() - tRyowStart;
    expect(ryowTailHits.map((h) => h.entityId)).toEqual([tailDoc.id]);
    expect(ryowElapsedMs).toBeLessThan(25);

    const ryowBoundaryHits = await kernel.searchRag.searchFts(
      DEFAULT_WORKSPACE_ID,
      "cross_boundary_needle_q7",
    );
    expect(ryowBoundaryHits.map((h) => h.entityId)).toEqual([boundaryDoc.id]);
    expect(ryowBoundaryHits[0]?.snippet.toLowerCase()).toContain("cross_boundary_needle_q7");

    // Drain both jobs into search_fts and verify FTS snippet path is also O(N) (< 25ms).
    const jobs = await claimFtsJobs(kernel);
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      const payload = (await kernel.searchRag.loadPendingIndexJobDocumentPayload(job))!;
      await kernel.searchRag.completePendingIndexJobIfLeaseMatches({
        entityKey: payload.entityKey,
        targetVersion: payload.version,
        leaseToken: job.leaseToken ?? "",
        nowIso: nowIso(),
        ftsInput: payload,
        precomputedTokens: tokenizeForFtsIndex(`${payload.title} ${payload.body}`),
      });
    }

    const tFtsStart = performance.now();
    const ftsTailHits = await kernel.searchRag.searchFts(
      DEFAULT_WORKSPACE_ID,
      "tail_perf_needle_zz9",
    );
    const ftsElapsedMs = performance.now() - tFtsStart;
    expect(ftsTailHits.map((h) => h.entityId)).toEqual([tailDoc.id]);
    expect(ftsTailHits[0]?.snippet.toLowerCase()).toContain("tail_perf_needle_zz9");
    expect(ftsElapsedMs).toBeLessThan(25);

    const ftsBoundaryHits = await kernel.searchRag.searchFts(
      DEFAULT_WORKSPACE_ID,
      "cross_boundary_needle_q7",
    );
    expect(ftsBoundaryHits.map((h) => h.entityId)).toEqual([boundaryDoc.id]);
    expect(ftsBoundaryHits[0]?.snippet.toLowerCase()).toContain("cross_boundary_needle_q7");
  });

  test("RYOW scan yields to event loop outside transactions and stays safe inside withTx", async () => {
    const origPerfNow = performance.now.bind(performance);
    try {
      const { kernel, sqlite } = createTestKernel();
      await seedDefaultWorkspace(kernel, { mode: "structure_only" });

      const filler = "ordinary word sequence ".repeat(Math.ceil((ASYNC_FTS_THRESHOLD_CHARS + 1_024) / 23));
      const docCount = 4;
      for (let i = 0; i < docCount; i += 1) {
        await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `RYOW Yield Doc ${i}`,
          contentMarkdown: `${filler} ryowyieldshared ryowitem${i}`,
        });
      }
      expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(docCount);

      // Deterministically advance performance.now by +10 ms per call so yield triggers without wall-clock flakiness
      let fakeNow = 100;
      performance.now = () => {
        fakeNow += 10;
        return fakeNow;
      };

      let outsideDone = false;
      let timerInterleavedOutside = false;
      const searchPromise = kernel.searchRag
        .searchFts(DEFAULT_WORKSPACE_ID, "ryowyieldshared", { limit: 30 })
        .then((res) => {
          outsideDone = true;
          return res;
        });
      const timerPromise = new Promise<void>((resolve) => {
        setTimeout(() => {
          timerInterleavedOutside = !outsideDone;
          resolve();
        }, 0);
      });
      const outsideHits = await searchPromise;
      await timerPromise;
      expect(outsideHits).toHaveLength(docCount);
      expect(timerInterleavedOutside).toBe(true);

      let txTimerInterleaved = false;
      let txTimer!: ReturnType<typeof setTimeout>;
      await kernel.withTx(async () => {
        let insideDone = false;
        const insidePromise = kernel.searchRag
          .searchFts(DEFAULT_WORKSPACE_ID, "ryowyieldshared", { limit: 30 })
          .then((res) => {
            insideDone = true;
            return res;
          });
        txTimer = setTimeout(() => {
          if (!insideDone) txTimerInterleaved = true;
        }, 0);
        const insideHits = await insidePromise;
        expect(insideHits).toHaveLength(docCount);
        expect(kernel.tx.isInTransaction()).toBe(true);
        expect(sqlite.inTransaction).toBe(true);
      });
      clearTimeout(txTimer);
      expect(txTimerInterleaved).toBe(false);
      expect(sqlite.inTransaction).toBe(false);
    } finally {
      performance.now = origPerfNow;
    }
  });

  test("F-P2-16 ensureSearchFtsTokenizerVersionSync backfills stale pre-v2 emoji FTS rows in place", async () => {
    const { kernel, sqlite } = createTestKernel();
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Launch Notes",
      contentMarkdown: "Deploy checklist 🚀 ready for launch 🔥",
    });
    // Simulate legacy v1 tokenizer row lacking encoded emoji tokens and reset version metadata.
    sqlite
      .query("UPDATE search_fts SET tokens = 'launch notes deploy checklist ready for launch' WHERE entity_id = ?")
      .run(doc.id);
    sqlite.query("DROP TABLE IF EXISTS search_fts_meta").run();

    expect(await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "🚀")).toHaveLength(0);

    const updated = ensureSearchFtsTokenizerVersionSync(sqlite);
    expect(updated).toBeGreaterThanOrEqual(1);
    const hits = await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "🚀");
    expect(hits.map((h) => h.entityId)).toEqual([doc.id]);
    expect(await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "🔥")).toHaveLength(1);

    // Second run is a no-op once tokenizer version matches.
    expect(ensureSearchFtsTokenizerVersionSync(sqlite)).toBe(0);
  });
});
