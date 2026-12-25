import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { SQLQueryBindings } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { tokenizeForFtsIndex } from "@inkade/core";
import {
  ASYNC_FTS_THRESHOLD_CHARS,
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
} from "@inkade/db";
import { createInkadeApp } from "../app.ts";
import { createServerLogger } from "../logger.ts";
import { FtsIndexJobRunner } from "./fts-index-job-runner.ts";
import { ComputeJobRunner } from "./compute/compute-job-runner.ts";

const tempDirs: string[] = [];
const cleanups: Array<() => void | Promise<void>> = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-fts-runner-"));
  tempDirs.push(dir);
  return join(dir, "runner.sqlite");
}

function makeLargeBody(marker: string): string {
  const filler = "workspace note entry content text ".repeat(
    Math.ceil((ASYNC_FTS_THRESHOLD_CHARS + 2_048) / 34),
  );
  return `${filler}\n\nMARKER_${marker}\n`;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("FtsIndexJobRunner", () => {
  test("drains queued large docs, maintains rowid map parity, and runs idle FTS5 merge(16)", async () => {
    const dbPath = createTempDbPath();
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const worker = new ComputeJobRunner({ dataDir: dirname(dbPath) });
    let yielded = 0;
    const runner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: worker,
      batchSize: 2,
      pollIntervalMs: 0,
      mergeIdleDelayMs: 15,
      mergePages: 16,
      enableIdleMerge: true,
      yieldFn: () => {
        yielded += 1;
        return Promise.resolve();
      },
    });
    cleanups.push(async () => {
      await runner.stop();
      await worker.beginShutdown();
      bundle.sqlite.close();
    });

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Runner Large Doc",
      contentMarkdown: makeLargeBody("RUNNEROK"),
    });
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(1);

    await runner.drain();
    expect(yielded).toBeGreaterThanOrEqual(1);
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
    expect(runner.getStats().completed).toBe(1);

    const ftsCount =
      bundle.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM search_fts").get()?.c ?? -1;
    const mapCount =
      bundle.sqlite
        .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM search_fts_rowid_map")
        .get()?.c ?? -2;
    expect(ftsCount).toBe(mapCount);

    const hits = await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "MARKER_RUNNEROK");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.entityId).toBe(doc.id);

    // Wait for idle merge timer to fire once
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(runner.getStats().mergesExecuted).toBe(1);
    // Second run with pendingMergeAfterDrain cleared still works cleanly when invoked explicitly
    expect(await runner.runIdleMerge()).toBe(true);
    expect(runner.getStats().mergesExecuted).toBe(2);
  });

  test("pause/resume blocks draining until resumed and removes stale/trashed jobs", async () => {
    const dbPath = createTempDbPath();
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    let tokenizeCalls = 0;
    const runner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: {
        tokenizeForFts: (text) => {
          tokenizeCalls += 1;
          return Promise.resolve(tokenizeForFtsIndex(text));
        },
      },
      pollIntervalMs: 0,
      enableIdleMerge: false,
    });
    cleanups.push(async () => {
      await runner.stop();
      bundle.sqlite.close();
    });

    runner.pause();
    expect(runner.isPaused()).toBe(true);

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Paused Large Doc",
      contentMarkdown: makeLargeBody("PAUSEDTAIL"),
    });
    runner.notifyJobsEnqueued();
    await runner.drain();
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(1);
    expect(tokenizeCalls).toBe(0);

    // RYOW still finds tail while runner is paused
    expect(await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "MARKER_PAUSEDTAIL")).toHaveLength(1);

    // Mutate job target_version downward to simulate stale row in pending_index_jobs
    await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, doc.id, {
      contentMarkdown: makeLargeBody("UPDATEDTAIL"),
    });
    bundle.sqlite
      .query("UPDATE pending_index_jobs SET target_version = 1 WHERE entity_key = ?")
      .run(`doc:${doc.id}`);

    runner.resume();
    expect(runner.isPaused()).toBe(false);
    await runner.drain();
    expect(runner.getStats().staleRemoved).toBe(1);
    expect(tokenizeCalls).toBe(0);
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
  });

  test("retries with exponential backoff and marks job failed at maxAttempts", async () => {
    const dbPath = createTempDbPath();
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    let nowMs = Date.parse("2026-12-21T00:00:00.000Z");
    const warnings: string[] = [];
    const baseLogger = createServerLogger();
    const logger = {
      ...baseLogger,
      warn: (_obj: unknown, msg?: string) => {
        if (msg) warnings.push(msg);
      },
    };

    const runner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: {
        tokenizeForFts: () => Promise.reject(new Error("worker boom")),
      },
      logger,
      maxAttempts: 2,
      baseBackoffMs: 100,
      maxBackoffMs: 500,
      pollIntervalMs: 0,
      enableIdleMerge: false,
      now: () => nowMs,
    });
    cleanups.push(async () => {
      await runner.stop();
      bundle.sqlite.close();
    });

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Failing Doc",
      contentMarkdown: makeLargeBody("BOOM"),
    });
    bundle.sqlite
      .query("UPDATE pending_index_jobs SET next_retry_at = ? WHERE entity_key = ?")
      .run(new Date(nowMs).toISOString(), `doc:${doc.id}`);

    // Attempt 1 -> retried with backoff
    await runner.drain();
    expect(runner.getStats().retried).toBe(1);
    expect(runner.getStats().failed).toBe(0);
    expect(warnings.some((m) => m.includes("scheduled retry"))).toBe(true);

    const afterAttempt1 = bundle.sqlite
      .query<{ status: string; attempts: number; last_error: string }, [string]>(
        "SELECT status, attempts, last_error FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(`doc:${doc.id}`);
    expect(afterAttempt1?.status).toBe("pending");
    expect(afterAttempt1?.attempts).toBe(1);
    expect(afterAttempt1?.last_error).toContain("worker boom");

    // Attempt 2 after backoff -> failed permanently
    nowMs += 200;
    await runner.drain();
    expect(runner.getStats().failed).toBe(1);
    expect(warnings.some((m) => m.includes("transitioned to failed"))).toBe(true);

    const afterAttempt2 = bundle.sqlite
      .query<{ status: string; attempts: number }, [string]>(
        "SELECT status, attempts FROM pending_index_jobs WHERE entity_key = ?",
      )
      .get(`doc:${doc.id}`);
    expect(afterAttempt2?.status).toBe("failed");
    expect(afterAttempt2?.attempts).toBe(2);
  });

  test("heartbeats the lease while tokenizing so a job slower than leaseMs still commits", async () => {
    const dbPath = createTempDbPath();
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    let tokenizeCalls = 0;
    const runner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: {
        tokenizeForFts: async (text) => {
          tokenizeCalls += 1;
          // 2.5x the lease: without a periodic renewal this claim would always expire.
          await new Promise((resolve) => setTimeout(resolve, 200));
          return tokenizeForFtsIndex(text);
        },
      },
      batchSize: 4,
      maxAttempts: 3,
      leaseMs: 80,
      pollIntervalMs: 0,
      enableIdleMerge: false,
    });
    cleanups.push(async () => {
      await runner.stop();
      bundle.sqlite.close();
    });

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Slow Tokenize Doc",
      contentMarkdown: makeLargeBody("SLOWLEASE"),
    });

    await runner.drain();

    expect(tokenizeCalls).toBe(1);
    expect(runner.getStats()).toMatchObject({ completed: 1, retried: 0, failed: 0, leaseExpired: 0 });
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
    const hits = await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "MARKER_SLOWLEASE");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.entityId).toBe(doc.id);
  });

  test("skips idle merge when paused, stopped, inside a transaction, or queue is non-empty", async () => {
    const dbPath = createTempDbPath();
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const runner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: { tokenizeForFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)) },
      pollIntervalMs: 0,
      enableIdleMerge: true,
      mergeIdleDelayMs: 5,
    });
    cleanups.push(async () => {
      await runner.stop();
      bundle.sqlite.close();
    });

    runner.pause();
    expect(await runner.runIdleMerge()).toBe(false);
    runner.resume();

    // Non-empty queue skips merge
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Blocking Merge Doc",
      contentMarkdown: makeLargeBody("BLOCKMERGE"),
    });
    expect(await runner.runIdleMerge()).toBe(false);

    await runner.drain();

    // Idle merge executes serialized inside kernel.tx.runAtomic
    const runAtomicSpy = spyOn(kernel.tx, "runAtomic");
    expect(await runner.runIdleMerge()).toBe(true);
    expect(runAtomicSpy).toHaveBeenCalledTimes(1);
    runAtomicSpy.mockRestore();

    // Stop during countPendingIndexJobs() aborts before touching SQLite inside runAtomic
    const stopDuringCountSpy = spyOn(kernel.searchRag, "countPendingIndexJobs").mockImplementation(
      () => {
        runner.dispose();
        return Promise.resolve(0);
      },
    );
    const stopAtomicSpy = spyOn(kernel.tx, "runAtomic");
    expect(await runner.runIdleMerge()).toBe(false);
    expect(stopAtomicSpy).not.toHaveBeenCalled();
    stopAtomicSpy.mockRestore();
    stopDuringCountSpy.mockRestore();

    // Fresh runner: SQLITE_BUSY skips merge cleanly; stop() during runAtomic skips SQLite write; timer catches unexpected errors
    const warnings: string[] = [];
    const mergeLogger = {
      ...createServerLogger(),
      warn: (_obj: unknown, msg?: string) => {
        if (msg) warnings.push(msg);
      },
    };
    const busyRunner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: { tokenizeForFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)) },
      logger: mergeLogger,
      pollIntervalMs: 0,
      enableIdleMerge: true,
      mergeIdleDelayMs: 5,
    });
    const origQuery = bundle.sqlite.query.bind(bundle.sqlite);
    const querySpy = spyOn(bundle.sqlite, "query").mockImplementation((sql: string) => {
      if (/values\('merge'/i.test(sql)) {
        expect(kernel.tx.isInTransaction()).toBe(true);
        throw new Error("SQLITE_BUSY: database is locked");
      }
      return origQuery(sql);
    });
    const countSpy = spyOn(kernel.searchRag, "countPendingIndexJobs").mockResolvedValue(0);
    try {
      expect(await busyRunner.runIdleMerge()).toBe(false);
    } finally {
      countSpy.mockRestore();
      querySpy.mockRestore();
    }
    expect(warnings.some((m) => m.includes("SQLite is busy"))).toBe(true);

    // Non-busy rejection inside scheduled idle merge timer is caught and logged
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Timer Error Doc",
      contentMarkdown: makeLargeBody("TIMERERR"),
    });
    const timerRunner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: { tokenizeForFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)) },
      logger: mergeLogger,
      pollIntervalMs: 0,
      enableIdleMerge: true,
      mergeIdleDelayMs: 10,
    });
    await timerRunner.drain();
    const timerFailSpy = spyOn(kernel.tx, "runAtomic").mockRejectedValueOnce(new Error("merge boom"));
    await new Promise((resolve) => setTimeout(resolve, 45));
    timerFailSpy.mockRestore();
    expect(warnings.some((m) => m.includes("Idle FTS5 merge failed"))).toBe(true);
    await timerRunner.stop();

    // Stopping after countPendingIndexJobs() resolves but before runAtomic body runs skips merge
    const raceRunner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: { tokenizeForFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)) },
      pollIntervalMs: 0,
    });
    const origRunAtomic = kernel.tx.runAtomic.bind(kernel.tx);
    const raceSpy = spyOn(kernel.tx, "runAtomic").mockImplementation((fn) =>
      origRunAtomic(() => {
        raceRunner.dispose();
        return fn();
      }),
    );
    expect(await raceRunner.runIdleMerge()).toBe(false);
    raceSpy.mockRestore();

    // Error thrown by runAtomic after stop() returns false cleanly instead of throwing
    const throwAfterStopRunner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: { tokenizeForFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)) },
      pollIntervalMs: 0,
    });
    const throwAfterStopSpy = spyOn(kernel.tx, "runAtomic").mockImplementation(() => {
      throwAfterStopRunner.dispose();
      return Promise.reject(new Error("Database has closed"));
    });
    expect(await throwAfterStopRunner.runIdleMerge()).toBe(false);
    throwAfterStopSpy.mockRestore();

    // After stop/dispose, runner ignores new notifications and idle merge
    await busyRunner.stop();
    expect(busyRunner.isStopped()).toBe(true);
    expect(await busyRunner.runIdleMerge()).toBe(false);
    busyRunner.notifyJobsEnqueued();
    busyRunner.resume();
    expect(busyRunner.isStopped()).toBe(true);
    busyRunner.dispose();
  });

  test("crash recovery automatically drains leftover pending_index_jobs on app restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-fts-crash-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "crash.sqlite");

    // Simulate process dying before draining pending_index_jobs
    const firstBundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const firstKernel = createInkadeDbKernel(firstBundle.sqlite, firstBundle.db);
    await seedDefaultWorkspace(firstKernel, { mode: "structure_only" });
    const doc = await firstKernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Crash Survivor Doc",
      contentMarkdown: makeLargeBody("CRASHRECOVER"),
    });
    expect(await firstKernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(1);
    firstBundle.sqlite.close();

    // Restart real Inkade app against the same DB -> startup recovery drains the job automatically
    const app = createInkadeApp({
      dbPath,
      dataDir: dir,
      localAutoAuth: true,
      seedMode: "structure_only",
    });
    cleanups.push(async () => {
      await app.shutdown();
    });
    await app.ready;
    await app.services.ftsIndexJobRunner.drain();

    expect(await app.kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
    const hits = await app.kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "MARKER_CRASHRECOVER");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.entityId).toBe(doc.id);
    const ftsCount =
      app.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM search_fts").get()?.c ?? -1;
    const mapCount =
      app.sqlite
        .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM search_fts_rowid_map")
        .get()?.c ?? -2;
    expect(ftsCount).toBe(mapCount);
  });

  test("start() is idempotent, respects stopped/paused state, and polls newly enqueued jobs", async () => {
    const dbPath = createTempDbPath();
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    let tokenCalls = 0;
    const runner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: {
        tokenizeForFts: (text) => {
          tokenCalls += 1;
          return Promise.resolve(tokenizeForFtsIndex(text));
        },
      },
      pollIntervalMs: 20,
      enableIdleMerge: false,
      mergeIdleDelayMs: 5,
    });
    cleanups.push(async () => {
      await runner.stop();
      bundle.sqlite.close();
    });

    // Empty drain must NOT schedule idle merge
    await runner.drain();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(runner.getStats().mergesExecuted).toBe(0);

    // Pausing before start prevents poll callback from draining
    runner.pause();
    runner.start();
    runner.start(); // idempotent second call
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Polled Doc",
      contentMarkdown: makeLargeBody("POLLOK"),
    });
    await new Promise((resolve) => setTimeout(resolve, 45));
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(1);
    expect(tokenCalls).toBe(0);

    // Resuming allows poll/pump to drain cleanly
    runner.resume();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
    expect(tokenCalls).toBe(1);
    expect(runner.getStats().mergesExecuted).toBe(0);

    // Calling start() on a stopped runner is a no-op and never polls or installs a timer
    await runner.stop();
    const claimSpy = spyOn(kernel.searchRag, "claimDuePendingIndexJobs");
    const intervalSpy = spyOn(globalThis, "setInterval");
    const stoppedRunner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: { tokenizeForFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)) },
      pollIntervalMs: 10,
    });
    await stoppedRunner.stop();
    stoppedRunner.start();
    expect(intervalSpy).not.toHaveBeenCalled();

    // pollIntervalMs: 0 never installs a polling interval
    const noPollRunner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: { tokenizeForFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)) },
      pollIntervalMs: 0,
    });
    noPollRunner.start();
    expect(intervalSpy).not.toHaveBeenCalled();
    await noPollRunner.stop();
    intervalSpy.mockRestore();

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(stoppedRunner.isStopped()).toBe(true);
    claimSpy.mockRestore();
  });

  test("pause/stop mid-job aborts commit, skips follow-up jobs, and serializes concurrent pumps", async () => {
    const dbPath = createTempDbPath();
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    let activeTokenizers = 0;
    let maxConcurrentTokenizers = 0;
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callCount = 0;

    const runner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: {
        tokenizeForFts: async (text) => {
          callCount += 1;
          activeTokenizers += 1;
          if (activeTokenizers > maxConcurrentTokenizers) maxConcurrentTokenizers = activeTokenizers;
          try {
            if (callCount === 1) {
              firstStarted();
              await firstGate;
            }
            return tokenizeForFtsIndex(text);
          } finally {
            activeTokenizers -= 1;
          }
        },
      },
      batchSize: 10,
      pollIntervalMs: 0,
      enableIdleMerge: true,
      mergeIdleDelayMs: 15,
    });
    cleanups.push(async () => {
      releaseFirst();
      await runner.stop();
      bundle.sqlite.close();
    });

    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "MidJob One",
      contentMarkdown: makeLargeBody("MIDONE"),
    });
    await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "MidJob Two",
      contentMarkdown: makeLargeBody("MIDTWO"),
    });

    runner.notifyJobsEnqueued();
    await firstStartedPromise;
    // Duplicate notification while pump is active must NOT spawn concurrent worker call
    runner.notifyJobsEnqueued();
    runner.pause();
    releaseFirst();
    await runner.drain();

    expect(maxConcurrentTokenizers).toBe(1);
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(2);
    expect(runner.getStats().completed).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(runner.getStats().mergesExecuted).toBe(0);

    // Pause during loadPendingIndexJobDocumentPayload returns the claim untouched: the row stays
    // pending with zero spent attempts and no lease, so an immediate resume re-claims it.
    const origLoad = kernel.searchRag.loadPendingIndexJobDocumentPayload.bind(kernel.searchRag);
    let loadCalls = 0;
    const loadSpy = spyOn(kernel.searchRag, "loadPendingIndexJobDocumentPayload").mockImplementation(
      async (job) => {
        loadCalls += 1;
        if (loadCalls === 1) {
          runner.pause();
        }
        return origLoad(job);
      },
    );
    runner.resume();
    await new Promise((resolve) => setTimeout(resolve, 30));
    loadSpy.mockRestore();
    expect(loadCalls).toBe(1);
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(2);
    expect(runner.getStats().staleRemoved).toBe(0);
    expect(runner.getStats().completed).toBe(0);
    expect(
      bundle.sqlite
        .query<{ status: string; attempts: number; lease_token: string | null }, []>(
          "SELECT status, attempts, lease_token FROM pending_index_jobs",
        )
        .all(),
    ).toEqual([
      { status: "pending", attempts: 0, lease_token: null },
      { status: "pending", attempts: 0, lease_token: null },
    ]);

    // An immediate resume must re-claim and finish both jobs without any backoff or attempt burn.
    runner.resume();
    await runner.drain();
    expect(runner.getStats().completed).toBe(2);
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
  });

  test("concurrent version bump reports stale_version with zero writes and the newer version still completes", async () => {
    const dbPath = createTempDbPath();
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const doc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Race Version Doc",
      contentMarkdown: makeLargeBody("RACEV1"),
    });

    let bumped = false;
    const runner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: {
        tokenizeForFts: async (text) => {
          if (!bumped) {
            bumped = true;
            await kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, doc.id, {
              contentMarkdown: makeLargeBody("RACEV2"),
            });
          }
          return tokenizeForFtsIndex(text);
        },
      },
      pollIntervalMs: 0,
      enableIdleMerge: false,
      mergeIdleDelayMs: 5,
    });
    cleanups.push(async () => {
      await runner.stop();
      bundle.sqlite.close();
    });

    await runner.drain();
    // The v1 completion is fenced as `stale_version` (zero writes, v2 job preserved), never
    // conflated with `stale_doc_removed`; the reclaimed v2 job then completes normally.
    expect(runner.getStats().staleRemoved).toBe(0);
    expect(runner.getStats().completed).toBe(1);
    expect(await kernel.searchRag.countPendingIndexJobs(DEFAULT_WORKSPACE_ID)).toBe(0);
    expect(await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "MARKER_RACEV1")).toHaveLength(0);
    expect(await kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "MARKER_RACEV2")).toHaveLength(1);
  });

  test("defaults idle FTS5 mergePages to 4 to bound write-lock stalls", async () => {
    const dbPath = createTempDbPath();
    const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
    const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
    await seedDefaultWorkspace(kernel, { mode: "structure_only" });

    const runner = new FtsIndexJobRunner({
      kernel,
      computeJobRunner: { tokenizeForFts: (text) => Promise.resolve(tokenizeForFtsIndex(text)) },
      pollIntervalMs: 0,
      enableIdleMerge: true,
    });
    cleanups.push(async () => {
      await runner.stop();
      bundle.sqlite.close();
    });

    const mergeArgs: unknown[] = [];
    const origQuery = bundle.sqlite.query.bind(bundle.sqlite);
    const querySpy = spyOn(bundle.sqlite, "query").mockImplementation(
      <ReturnType, ParamsType extends SQLQueryBindings | SQLQueryBindings[]>(sql: string) => {
        const stmt = origQuery<ReturnType, ParamsType>(sql);
        if (/values\('merge'/i.test(sql)) {
          const origRun = stmt.run.bind(stmt);
          stmt.run = (...args) => {
            mergeArgs.push(...args);
            return origRun(...args);
          };
        }
        return stmt;
      },
    );
    try {
      expect(await runner.runIdleMerge()).toBe(true);
    } finally {
      querySpy.mockRestore();
    }
    expect(mergeArgs).toEqual([4]);
  });
});
