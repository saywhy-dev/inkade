#!/usr/bin/env bun
/**
 * Canonical `release-perf-1` standalone benchmark runner.
 *
 * Launches the Inkade server in a dedicated child process and drives HTTP/Sync V3 workloads plus
 * an independent 50 ms scheduled `/api/v1/health` probe from the parent process so client and server
 * never contend on the same event loop.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  type DocumentId,
} from "../packages/core/src/index.ts";
import { DEFAULT_SPACE_IDS } from "../packages/db/src/index.ts";
import { createInkadeClient, type InkadeClient } from "../packages/sdk/src/index.ts";
import {
  readServerBeacon,
  round2,
  runServerChild,
  startScheduledHealthProbe as startRuntimeHealthProbe,
  type HealthSample,
  type RssSnapshot,
} from "./lib/bench-release-perf-runtime.ts";

export type { HealthSample, RssSnapshot };

export type BenchMode = "smoke" | "full";
export type LargeBodyKind = "every-line" | "tail-only" | "no-space";

export interface BenchConfig {
  readonly mode: BenchMode;
  readonly role: "driver" | "server";
  readonly outPath: string | null;
  readonly warmupOps: number;
  readonly opsPerRound: number;
  readonly rounds: number;
  readonly idleSeconds: number;
  readonly seedCount: number;
  readonly normalHitCount: number;
  readonly healthIntervalMs: number;
  readonly healthTimeoutMs: number;
  readonly serverDataDir: string | null;
}

export interface LatencySummary {
  readonly count: number;
  readonly errors: number;
  readonly timeouts: number;
  readonly minMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  readonly histogram: Readonly<Record<string, number>>;
}

export interface HealthSummary extends LatencySummary {
  readonly maxTimerLagMs: number;
  readonly missedScheduleCount: number;
  readonly samples: readonly HealthSample[];
}

interface LargeDocFixture {
  readonly kind: LargeBodyKind;
  readonly body: string;
  readonly searchToken: string;
  readonly byteLength: number;
}

const TARGET_LARGE_DOC_BYTES = 2_097_152;
const TARGET_LARGE_DOC_LINES = 16_384;
const TARGET_LINE_BYTES = 128;

export const PERF_BUDGETS_MS = {
  healthDuringWriteP95Ms: 100,
  healthDuringSearchP95Ms: 100,
  largeWriteP95Ms: 1_500,
  largeSearchP95Ms: 500,
  concurrentNormalSearchP95Ms: 150,
  idle3000RssTargetMb: 600,
  maxPeakRssDeltaMb: 2_500,
  maxIdleRecoveryDeltaMb: 800,
  idleRecoveryDeltaPerDbGiBMb: 64,
  maxRecoveryAboveDrainMb: 150,
} as const;

export function p95NearestRank(samples: readonly number[]): number {
  return percentileNearestRank(samples, 0.95);
}

function percentileNearestRank(samples: readonly number[], quantile: number): number {
  if (samples.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * quantile) - 1));
  return sorted[idx] ?? Number.POSITIVE_INFINITY;
}

function buildHistogram(samples: readonly number[]): Record<string, number> {
  const buckets: Record<string, number> = {
    "0-10ms": 0,
    "10-25ms": 0,
    "25-50ms": 0,
    "50-100ms": 0,
    "100-250ms": 0,
    "250-500ms": 0,
    "500-1500ms": 0,
    "1500ms+": 0,
  };
  for (const val of samples) {
    if (val < 10) buckets["0-10ms"] = (buckets["0-10ms"] ?? 0) + 1;
    else if (val < 25) buckets["10-25ms"] = (buckets["10-25ms"] ?? 0) + 1;
    else if (val < 50) buckets["25-50ms"] = (buckets["25-50ms"] ?? 0) + 1;
    else if (val < 100) buckets["50-100ms"] = (buckets["50-100ms"] ?? 0) + 1;
    else if (val < 250) buckets["100-250ms"] = (buckets["100-250ms"] ?? 0) + 1;
    else if (val < 500) buckets["250-500ms"] = (buckets["250-500ms"] ?? 0) + 1;
    else if (val < 1_500) buckets["500-1500ms"] = (buckets["500-1500ms"] ?? 0) + 1;
    else buckets["1500ms+"] = (buckets["1500ms+"] ?? 0) + 1;
  }
  return buckets;
}

export function summarizeLatencies(
  samples: readonly number[],
  errors = 0,
  timeouts = 0,
): LatencySummary {
  if (samples.length === 0) {
    return {
      count: 0,
      errors,
      timeouts,
      minMs: Number.POSITIVE_INFINITY,
      p50Ms: Number.POSITIVE_INFINITY,
      p95Ms: Number.POSITIVE_INFINITY,
      p99Ms: Number.POSITIVE_INFINITY,
      maxMs: Number.POSITIVE_INFINITY,
      histogram: buildHistogram([]),
    };
  }
  let minVal = samples[0] ?? 0;
  let maxVal = samples[0] ?? 0;
  for (const v of samples) {
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  return {
    count: samples.length,
    errors,
    timeouts,
    minMs: round2(minVal),
    p50Ms: round2(percentileNearestRank(samples, 0.5)),
    p95Ms: round2(percentileNearestRank(samples, 0.95)),
    p99Ms: round2(percentileNearestRank(samples, 0.99)),
    maxMs: round2(maxVal),
    histogram: buildHistogram(samples),
  };
}

function buildLine128(prefix: string, fillChar: string): string {
  const payloadBytes = TARGET_LINE_BYTES - 1;
  const remaining = payloadBytes - Buffer.byteLength(prefix, "utf8");
  if (remaining < 0) throw new Error(`Prefix exceeds ${payloadBytes} bytes`);
  return `${prefix}${fillChar.repeat(remaining)}\n`;
}

export function buildLargeDocFixtures(): readonly LargeDocFixture[] {
  const everyLine = Array.from({ length: TARGET_LARGE_DOC_LINES }, (_, i) =>
    buildLine128(`rperf1hot line ${String(i).padStart(5, "0")} `, "x"),
  ).join("");
  const tailOnly =
    Array.from({ length: TARGET_LARGE_DOC_LINES - 1 }, (_, i) =>
      buildLine128(`rperf1fill line ${String(i).padStart(5, "0")} `, "y"),
    ).join("") + buildLine128("rperf1tailonly unique ", "z");
  const noSpace = "v".repeat(TARGET_LARGE_DOC_BYTES);

  const fixtures: readonly LargeDocFixture[] = [
    { kind: "every-line", body: everyLine, searchToken: "rperf1hot", byteLength: Buffer.byteLength(everyLine, "utf8") },
    { kind: "tail-only", body: tailOnly, searchToken: "rperf1tailonly", byteLength: Buffer.byteLength(tailOnly, "utf8") },
    { kind: "no-space", body: noSpace, searchToken: "v".repeat(250), byteLength: Buffer.byteLength(noSpace, "utf8") },
  ];
  for (const fixture of fixtures) {
    if (fixture.byteLength !== TARGET_LARGE_DOC_BYTES) {
      throw new Error(`Fixture ${fixture.kind} byteLength=${fixture.byteLength}, expected ${TARGET_LARGE_DOC_BYTES}`);
    }
  }
  return fixtures;
}

function parsePositiveInt(raw: string | undefined, flag: string): number {
  if (!raw || !/^\d+$/.test(raw)) throw new Error(`Invalid integer for ${flag}: ${raw ?? ""}`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Expected positive integer for ${flag}: ${raw}`);
  }
  return parsed;
}

function parseNonNegativeInt(raw: string | undefined, flag: string): number {
  if (!raw || !/^\d+$/.test(raw)) throw new Error(`Invalid integer for ${flag}: ${raw ?? ""}`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Expected non-negative integer for ${flag}: ${raw}`);
  }
  return parsed;
}

export function parseBenchArgs(argv: readonly string[]): BenchConfig {
  let mode: BenchMode = "full";
  let role: "driver" | "server" = "driver";
  let outPath: string | null = null;
  let warmupOverride: number | null = null;
  let opsOverride: number | null = null;
  let roundsOverride: number | null = null;
  let idleOverride: number | null = null;
  let seedCount = 3_000;
  let serverDataDir: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mode") {
      const next = argv[++i];
      if (next !== "smoke" && next !== "full") throw new Error("Expected --mode smoke|full");
      mode = next;
    } else if (arg === "--role") {
      const next = argv[++i];
      if (next !== "driver" && next !== "server") throw new Error("Expected --role driver|server");
      role = next;
    } else if (arg === "--out") {
      const next = argv[++i];
      if (!next?.trim()) throw new Error("Expected --out <path>");
      outPath = resolve(next.trim());
    } else if (arg === "--warmup") {
      warmupOverride = parseNonNegativeInt(argv[++i], "--warmup");
    } else if (arg === "--ops") {
      opsOverride = parsePositiveInt(argv[++i], "--ops");
    } else if (arg === "--rounds") {
      roundsOverride = parsePositiveInt(argv[++i], "--rounds");
    } else if (arg === "--idle-seconds") {
      idleOverride = parseNonNegativeInt(argv[++i], "--idle-seconds");
    } else if (arg === "--seed-count") {
      seedCount = parsePositiveInt(argv[++i], "--seed-count");
    } else if (arg === "--server-data-dir") {
      const next = argv[++i];
      if (!next?.trim()) throw new Error("Expected --server-data-dir <path>");
      serverDataDir = resolve(next.trim());
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const isFull = mode === "full";
  return {
    mode,
    role,
    outPath,
    warmupOps: warmupOverride ?? (isFull ? 10 : 1),
    opsPerRound: opsOverride ?? (isFull ? 100 : 3),
    rounds: roundsOverride ?? (isFull ? 3 : 1),
    idleSeconds: idleOverride ?? (isFull ? 60 : 2),
    seedCount,
    normalHitCount: 30,
    healthIntervalMs: 50,
    healthTimeoutMs: 5_000,
    serverDataDir,
  };
}

export function evaluatePerfBudgets(metrics: {
  readonly healthDuringWriteP95Ms: number;
  readonly healthDuringSearchP95Ms: number;
  readonly largeWriteP95Ms: number;
  readonly largeSearchP95Ms: number;
  readonly concurrentNormalSearchP95Ms: number;
  readonly idle3000RssMb: number;
  readonly afterWriteDrainRssMb: number;
  readonly afterIdleRecoveryRssMb: number;
  readonly peakDuringRunRssMb: number;
  readonly dbBytes?: number;
}) {
  const finiteRss =
    Number.isFinite(metrics.idle3000RssMb) && Number.isFinite(metrics.afterWriteDrainRssMb) &&
    Number.isFinite(metrics.afterIdleRecoveryRssMb) && Number.isFinite(metrics.peakDuringRunRssMb) &&
    metrics.idle3000RssMb > 0;
  const idleRecoveryDeltaMb = round2(metrics.afterIdleRecoveryRssMb - metrics.idle3000RssMb);
  const idleRecoveryDeltaSoftLimitMb = round2(
    PERF_BUDGETS_MS.maxIdleRecoveryDeltaMb + Math.max(0, (metrics.dbBytes ?? 0) / 1024 ** 3) * PERF_BUDGETS_MS.idleRecoveryDeltaPerDbGiBMb,
  );
  const idleRecoveryDeltaSoftWarn = idleRecoveryDeltaMb >= idleRecoveryDeltaSoftLimitMb;
  const rssNoUnboundedGrowthOk =
    finiteRss && metrics.peakDuringRunRssMb - metrics.idle3000RssMb < PERF_BUDGETS_MS.maxPeakRssDeltaMb &&
    metrics.afterIdleRecoveryRssMb <= metrics.afterWriteDrainRssMb + PERF_BUDGETS_MS.maxRecoveryAboveDrainMb;
  return {
    healthDuringWriteOk: metrics.healthDuringWriteP95Ms < PERF_BUDGETS_MS.healthDuringWriteP95Ms,
    healthDuringSearchOk: metrics.healthDuringSearchP95Ms < PERF_BUDGETS_MS.healthDuringSearchP95Ms,
    largeWriteOk: metrics.largeWriteP95Ms < PERF_BUDGETS_MS.largeWriteP95Ms,
    largeSearchOk: metrics.largeSearchP95Ms < PERF_BUDGETS_MS.largeSearchP95Ms,
    concurrentNormalSearchOk:
      metrics.concurrentNormalSearchP95Ms < PERF_BUDGETS_MS.concurrentNormalSearchP95Ms,
    idle3000RssUnder600MbObservation: metrics.idle3000RssMb < PERF_BUDGETS_MS.idle3000RssTargetMb,
    idleRecoveryDeltaSoftLimitMb,
    idleRecoveryDeltaSoftWarn,
    rssNoUnboundedGrowthOk,
  };
}

export function evaluateBlockingPassed(input: {
  readonly budgets: ReturnType<typeof evaluatePerfBudgets>;
  readonly idleBeforeHealth: Pick<HealthSummary, "count" | "errors" | "timeouts" | "missedScheduleCount">;
  readonly idleAfterHealth: Pick<HealthSummary, "count" | "errors" | "timeouts" | "missedScheduleCount">;
  readonly healthDuringWrite: Pick<HealthSummary, "count" | "errors" | "timeouts" | "missedScheduleCount">;
  readonly healthDuringSearch: Pick<HealthSummary, "count" | "errors" | "timeouts" | "missedScheduleCount">;
  readonly writesOverall: Pick<LatencySummary, "errors" | "timeouts">;
  readonly largeSearch: Pick<LatencySummary, "errors" | "timeouts">;
  readonly concurrentNormalSearch: Pick<LatencySummary, "errors" | "timeouts">;
}): boolean {
  const healthOk = (h: Pick<HealthSummary, "count" | "errors" | "timeouts" | "missedScheduleCount">) =>
    h.count > 0 && h.errors === 0 && h.timeouts === 0 && h.missedScheduleCount === 0;
  const opsOk = (s: Pick<LatencySummary, "errors" | "timeouts">) => s.errors === 0 && s.timeouts === 0;
  return (
    input.budgets.healthDuringWriteOk &&
    input.budgets.healthDuringSearchOk &&
    input.budgets.largeWriteOk &&
    input.budgets.largeSearchOk &&
    input.budgets.concurrentNormalSearchOk &&
    input.budgets.rssNoUnboundedGrowthOk &&
    healthOk(input.idleBeforeHealth) &&
    healthOk(input.idleAfterHealth) &&
    healthOk(input.healthDuringWrite) &&
    healthOk(input.healthDuringSearch) &&
    opsOk(input.writesOverall) &&
    opsOk(input.largeSearch) &&
    opsOk(input.concurrentNormalSearch)
  );
}

function readGitMetadata() {
  const headRes = spawnSync("git", ["rev-parse", "--verify", "HEAD"], { encoding: "utf8", timeout: 10_000 });
  const statusRes = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], { encoding: "utf8", timeout: 10_000 });
  return {
    gitSha: headRes.status === 0 ? headRes.stdout.trim() : "unknown",
    clean: statusRes.status === 0 ? statusRes.stdout.trim() === "" : false,
  };
}

function startScheduledHealthProbe(
  baseUrl: string,
  intervalMs: number,
  timeoutMs: number,
) {
  return startRuntimeHealthProbe<HealthSummary>(
    baseUrl,
    intervalMs,
    timeoutMs,
    (latencies, errors, timeouts, maxTimerLagMs, missedScheduleCount, samples) => ({
      ...summarizeLatencies(latencies, errors, timeouts),
      maxTimerLagMs,
      missedScheduleCount,
      samples,
    }),
  );
}

async function fetchBenchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`Bench control call failed (${res.status}): ${url}`);
  return (await res.json()) as T;
}

async function seedWorkspace(
  owner: InkadeClient,
  seedCount: number,
  normalHitCount: number,
): Promise<void> {
  const pad = "q".repeat(960);
  const batchSize = 50;
  for (let start = 0; start < seedCount; start += batchSize) {
    const end = Math.min(seedCount, start + batchSize);
    await Promise.all(
      Array.from({ length: end - start }, (_, offset) => {
        const idx = start + offset;
        const marker = idx < normalHitCount ? "rperf1normalhit " : "";
        return owner.documents.create({
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `Bench Seed ${idx}`,
          contentMarkdown: `rperfseed${idx} ${marker}${pad}`,
        });
      }),
    );
  }
}

async function waitUntilSearchable(
  baseUrl: string,
  docId: string,
  query: string,
  timeoutMs = 10_000,
): Promise<{ readonly found: boolean; readonly timeToSearchableMs: number }> {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    const res = await fetch(`${baseUrl}/api/v1/search?q=${encodeURIComponent(query)}&limit=20`);
    if (res.status === 200) {
      const json = (await res.json()) as { hits: Array<{ entityId: string }> };
      if (json.hits.some((h) => h.entityId === docId)) {
        return { found: true, timeToSearchableMs: round2(performance.now() - start) };
      }
    }
    await Bun.sleep(15);
  }
  return { found: false, timeToSearchableMs: round2(performance.now() - start) };
}

async function uploadStagedBody(owner: InkadeClient, text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = sha256Hex(bytes);
  const total = Math.ceil(bytes.length / SYNC_BLOB_CHUNK_MAX_BYTES);
  for (let idx = 0; idx < total; idx += 1) {
    const part = bytes.subarray(idx * SYNC_BLOB_CHUNK_MAX_BYTES, (idx + 1) * SYNC_BLOB_CHUNK_MAX_BYTES);
    const res = await owner.sync.uploadBlobChunk(digest, idx, total, part);
    if (res.complete !== (idx === total - 1)) {
      throw new Error(`Unexpected staging completion flag on chunk ${idx}/${total}`);
    }
  }
  return digest;
}

function makeUniqueWriteFixture(fixture: LargeDocFixture, opTag: string): {
  readonly body: string;
  readonly searchToken: string;
} {
  const safeTag = opTag.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (fixture.kind === "no-space") {
    const token = `rperfns${safeTag}`;
    const body = `${token}${fixture.body.slice(token.length)}`;
    return { body, searchToken: token };
  }
  const token = `rperftail${safeTag}`;
  const replacementLine = buildLine128(`${token} unique `, "z");
  const body = `${fixture.body.slice(0, fixture.body.length - TARGET_LINE_BYTES)}${replacementLine}`;
  return { body, searchToken: token };
}

type WriteMode = "rest-create" | "rest-patch" | "sync-push";

interface WriteOpResult {
  readonly latencyMs: number;
  readonly stagingMs: number;
  readonly pushMs: number;
  readonly docId: string | null;
  readonly searchToken: string;
  readonly ok: boolean;
  readonly timedOut: boolean;
  readonly mode: WriteMode;
  readonly fixtureKind: LargeBodyKind;
}

interface BucketAccumulator {
  readonly latencies: number[];
  errors: number;
  timeouts: number;
}

function makeBucket(): BucketAccumulator {
  return { latencies: [], errors: 0, timeouts: 0 };
}

function recordBucket(bucket: BucketAccumulator, latencyMs: number, ok: boolean, timedOut: boolean): void {
  bucket.latencies.push(latencyMs);
  if (!ok) bucket.errors += 1;
  if (timedOut) bucket.timeouts += 1;
}

function finalizeBucket(bucket: BucketAccumulator): LatencySummary {
  return summarizeLatencies(bucket.latencies, bucket.errors, bucket.timeouts);
}

async function runSingleWriteOp(
  owner: InkadeClient,
  fixture: LargeDocFixture,
  label: string,
  mode: WriteMode,
  patchTargetId: DocumentId,
): Promise<WriteOpResult> {
  const unique = makeUniqueWriteFixture(fixture, label);
  try {
    if (mode === "rest-create") {
      const t0 = performance.now();
      const created = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Bench ${label}`,
        contentMarkdown: unique.body,
      });
      const latencyMs = round2(performance.now() - t0);
      return {
        latencyMs,
        stagingMs: 0,
        pushMs: 0,
        docId: created.id,
        searchToken: unique.searchToken,
        ok: true,
        timedOut: false,
        mode,
        fixtureKind: fixture.kind,
      };
    }
    if (mode === "rest-patch") {
      const t0 = performance.now();
      const updated = await owner.documents.update(patchTargetId, {
        title: `Bench Patched ${label}`,
        contentMarkdown: unique.body,
      });
      const latencyMs = round2(performance.now() - t0);
      return {
        latencyMs,
        stagingMs: 0,
        pushMs: 0,
        docId: updated.id,
        searchToken: unique.searchToken,
        ok: true,
        timedOut: false,
        mode,
        fixtureKind: fixture.kind,
      };
    }
    const tStage = performance.now();
    const digest = await uploadStagedBody(owner, unique.body);
    const stagingMs = round2(performance.now() - tStage);
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const tPush = performance.now();
    const res = await owner.sync.push({
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      clientId: `cli_bench_${label}`,
      mutations: [{
        mutationId: `mut_bench_${label}`,
        clientId: `cli_bench_${label}`,
        clientSeq: 1,
        partitionKey: `doc:${docId}`,
        createdAt: new Date().toISOString(),
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: `Bench Sync ${label}`,
            contentBlobSha256: digest,
            tags: [],
            pinned: false,
          },
        },
      }],
    });
    const pushMs = round2(performance.now() - tPush);
    const totalMs = round2(stagingMs + pushMs);
    const ok = res.results[0]?.status === "applied";
    return {
      latencyMs: totalMs,
      stagingMs,
      pushMs,
      docId: ok ? docId : null,
      searchToken: unique.searchToken,
      ok,
      timedOut: false,
      mode,
      fixtureKind: fixture.kind,
    };
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return {
      latencyMs: 10_000,
      stagingMs: 0,
      pushMs: 0,
      docId: null,
      searchToken: unique.searchToken,
      ok: false,
      timedOut,
      mode,
      fixtureKind: fixture.kind,
    };
  }
}

async function measureVisibilityProbes(
  owner: InkadeClient,
  baseUrl: string,
  fixtures: readonly LargeDocFixture[],
  patchTargets: ReadonlyMap<LargeBodyKind, DocumentId>,
) {
  const bucket = makeBucket();
  const modes: readonly WriteMode[] = ["rest-create", "rest-patch", "sync-push"];
  for (const mode of modes) {
    for (const fixture of fixtures) {
      const targetId = patchTargets.get(fixture.kind);
      if (!targetId) throw new Error(`Missing patch target for ${fixture.kind}`);
      const outcome = await runSingleWriteOp(owner, fixture, `vis_${mode}_${fixture.kind}`, mode, targetId);
      if (!outcome.ok || !outcome.docId) {
        recordBucket(bucket, 10_000, false, outcome.timedOut);
        continue;
      }
      const vis = await waitUntilSearchable(baseUrl, outcome.docId, outcome.searchToken);
      recordBucket(bucket, vis.timeToSearchableMs, vis.found, false);
    }
  }
  return finalizeBucket(bucket);
}

async function runWriteBenchmark(
  owner: InkadeClient,
  baseUrl: string,
  fixtures: readonly LargeDocFixture[],
  config: BenchConfig,
) {
  const patchTargets = new Map<LargeBodyKind, DocumentId>();
  for (const fixture of fixtures) {
    const created = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: `Bench Patch Target ${fixture.kind}`,
      contentMarkdown: fixture.body,
    });
    patchTargets.set(fixture.kind, created.id);
    // Keep one unmodified anchor doc per fixture kind so `runSearchBenchmark` always hits canonical tokens.
    await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: `Bench Search Anchor ${fixture.kind}`,
      contentMarkdown: fixture.body,
    });
  }
  await fetchBenchJson(`${baseUrl}/__bench/drain`);

  for (let w = 0; w < config.warmupOps; w += 1) {
    const f = fixtures[w % fixtures.length];
    const targetId = f ? patchTargets.get(f.kind) : undefined;
    if (!f || !targetId) throw new Error("Missing benchmark fixture or patch target");
    await runSingleWriteOp(owner, f, `warm_${w}`, "rest-create", targetId);
  }
  await fetchBenchJson(`${baseUrl}/__bench/drain`);
  await fetchBenchJson(`${baseUrl}/__bench/reset-peak`, { method: "POST" });

  const healthProbe = startScheduledHealthProbe(baseUrl, config.healthIntervalMs, config.healthTimeoutMs);
  const overall = makeBucket();
  const byMode: Record<WriteMode, BucketAccumulator> = {
    "rest-create": makeBucket(),
    "rest-patch": makeBucket(),
    "sync-push": makeBucket(),
  };
  const byFixture: Record<LargeBodyKind, BucketAccumulator> = {
    "every-line": makeBucket(),
    "tail-only": makeBucket(),
    "no-space": makeBucket(),
  };
  const syncStaging = makeBucket();
  const syncPushOnly = makeBucket();
  const rounds: Array<{
    readonly round: number;
    readonly summary: LatencySummary;
    readonly byMode: Record<WriteMode, LatencySummary>;
    readonly byFixture: Record<LargeBodyKind, LatencySummary>;
  }> = [];

  const modes: readonly WriteMode[] = ["rest-create", "rest-patch", "sync-push"];
  const pendingChecks: Array<{ readonly docId: string; readonly token: string }> = [];
  for (let r = 0; r < config.rounds; r += 1) {
    const roundOverall = makeBucket();
    const roundByMode: Record<WriteMode, BucketAccumulator> = {
      "rest-create": makeBucket(),
      "rest-patch": makeBucket(),
      "sync-push": makeBucket(),
    };
    const roundByFixture: Record<LargeBodyKind, BucketAccumulator> = {
      "every-line": makeBucket(),
      "tail-only": makeBucket(),
      "no-space": makeBucket(),
    };
    for (const opMode of modes) {
      for (let opIdx = 0; opIdx < config.opsPerRound; opIdx += 1) {
        const fixture = fixtures[opIdx % fixtures.length];
        const targetId = fixture ? patchTargets.get(fixture.kind) : undefined;
        if (!fixture || !targetId) throw new Error("Missing benchmark fixture or patch target");
        const outcome = await runSingleWriteOp(owner, fixture, `r${r}_${opMode}_${opIdx}`, opMode, targetId);
        recordBucket(overall, outcome.latencyMs, outcome.ok, outcome.timedOut);
        recordBucket(byMode[opMode], outcome.latencyMs, outcome.ok, outcome.timedOut);
        recordBucket(byFixture[fixture.kind], outcome.latencyMs, outcome.ok, outcome.timedOut);
        recordBucket(roundOverall, outcome.latencyMs, outcome.ok, outcome.timedOut);
        recordBucket(roundByMode[opMode], outcome.latencyMs, outcome.ok, outcome.timedOut);
        recordBucket(roundByFixture[fixture.kind], outcome.latencyMs, outcome.ok, outcome.timedOut);
        if (opMode === "sync-push") {
          recordBucket(syncStaging, outcome.stagingMs, outcome.ok, outcome.timedOut);
          recordBucket(syncPushOnly, outcome.pushMs, outcome.ok, outcome.timedOut);
        }
        if (outcome.ok && outcome.docId && opMode !== "rest-patch" && opIdx === config.opsPerRound - 1) {
          pendingChecks.push({ docId: outcome.docId, token: outcome.searchToken });
        }
      }
    }
    rounds.push({
      round: r + 1,
      summary: finalizeBucket(roundOverall),
      byMode: {
        "rest-create": finalizeBucket(roundByMode["rest-create"]),
        "rest-patch": finalizeBucket(roundByMode["rest-patch"]),
        "sync-push": finalizeBucket(roundByMode["sync-push"]),
      },
      byFixture: {
        "every-line": finalizeBucket(roundByFixture["every-line"]),
        "tail-only": finalizeBucket(roundByFixture["tail-only"]),
        "no-space": finalizeBucket(roundByFixture["no-space"]),
      },
    });
  }

  const afterWriteRss = await fetchBenchJson<{ rssMb: number; peakRssMb: number }>(`${baseUrl}/__bench/drain`);
  const healthDuringWrite = await healthProbe.stop();
  for (const check of pendingChecks) {
    const found = await waitUntilSearchable(baseUrl, check.docId, check.token);
    if (!found.found) overall.errors += 1;
  }
  const timeToSearchable = await measureVisibilityProbes(owner, baseUrl, fixtures, patchTargets);
  return {
    overall: finalizeBucket(overall),
    byMode: {
      "rest-create": finalizeBucket(byMode["rest-create"]),
      "rest-patch": finalizeBucket(byMode["rest-patch"]),
      "sync-push": finalizeBucket(byMode["sync-push"]),
    },
    byFixture: {
      "every-line": finalizeBucket(byFixture["every-line"]),
      "tail-only": finalizeBucket(byFixture["tail-only"]),
      "no-space": finalizeBucket(byFixture["no-space"]),
    },
    syncPushBreakdown: {
      staging: finalizeBucket(syncStaging),
      push: finalizeBucket(syncPushOnly),
      total: finalizeBucket(byMode["sync-push"]),
    },
    timeToSearchable,
    rounds,
    healthDuringWrite,
    peakRssMb: afterWriteRss.peakRssMb,
    afterDrainRssMb: afterWriteRss.rssMb,
  };
}

async function fetchSearchTiming(baseUrl: string, query: string, timeoutMs = 10_000) {
  const t0 = performance.now();
  try {
    const res = await fetch(`${baseUrl}/api/v1/search?q=${encodeURIComponent(query)}&limit=30`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const ok = res.status === 200;
    const json = ok ? ((await res.json()) as { hits: unknown[] }) : { hits: [] };
    return {
      latencyMs: round2(performance.now() - t0),
      ok,
      timedOut: false,
      hits: json.hits.length,
    };
  } catch (err) {
    return {
      latencyMs: round2(performance.now() - t0),
      ok: false,
      timedOut: err instanceof Error && err.name === "TimeoutError",
      hits: 0,
    };
  }
}

async function runSearchBenchmark(
  baseUrl: string,
  fixtures: readonly LargeDocFixture[],
  config: BenchConfig,
) {
  for (let w = 0; w < config.warmupOps; w += 1) {
    const fixture = fixtures[w % fixtures.length];
    if (!fixture) throw new Error("Missing search benchmark fixture");
    await fetchSearchTiming(baseUrl, fixture.searchToken);
    await fetchSearchTiming(baseUrl, "rperf1normalhit");
  }

  const healthProbe = startScheduledHealthProbe(baseUrl, config.healthIntervalMs, config.healthTimeoutMs);
  const largeAll = makeBucket();
  const largeByFixture: Record<LargeBodyKind, BucketAccumulator> = {
    "every-line": makeBucket(),
    "tail-only": makeBucket(),
    "no-space": makeBucket(),
  };
  const normalAll = makeBucket();
  const perFixtureOps = config.mode === "full" ? Math.max(100, config.opsPerRound) : Math.max(2, config.opsPerRound);

  for (let r = 0; r < config.rounds; r += 1) {
    for (const fixture of fixtures) {
      for (let i = 0; i < perFixtureOps; i += 1) {
        const res = await fetchSearchTiming(baseUrl, fixture.searchToken);
        const ok = res.ok && res.hits > 0;
        recordBucket(largeAll, res.latencyMs, ok, res.timedOut);
        recordBucket(largeByFixture[fixture.kind], res.latencyMs, ok, res.timedOut);
      }
    }
    const normalWaves = Math.ceil(perFixtureOps / 8);
    for (let w = 0; w < normalWaves; w += 1) {
      const batch = await Promise.all(
        Array.from({ length: 8 }, () => fetchSearchTiming(baseUrl, "rperf1normalhit")),
      );
      for (const item of batch) {
        recordBucket(normalAll, item.latencyMs, item.ok && item.hits >= config.normalHitCount, item.timedOut);
      }
    }
  }

  const healthDuringSearch = await healthProbe.stop();
  return {
    largeSearch: finalizeBucket(largeAll),
    byFixture: {
      "every-line": finalizeBucket(largeByFixture["every-line"]),
      "tail-only": finalizeBucket(largeByFixture["tail-only"]),
      "no-space": finalizeBucket(largeByFixture["no-space"]),
    },
    concurrentNormalSearch: finalizeBucket(normalAll),
    healthDuringSearch,
  };
}

async function runDriver(config: BenchConfig): Promise<number> {
  const root = mkdtempSync(join(tmpdir(), "inkade-release-perf-"));
  const dataDir = join(root, "server-data");
  const scriptPath = resolve(import.meta.filename);
  const child = Bun.spawn(
    [process.execPath, "run", scriptPath, "--role", "server", "--server-data-dir", dataDir],
    {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: { ...process.env, INKADE_LOG_LEVEL: "warn" },
    },
  );
  const stderrPromise = new Response(child.stderr).text();

  try {
    const beacon = await readServerBeacon(child, 30_000);
    const baseUrl = beacon.url;
    const owner = createInkadeClient({ baseUrl });
    const fixtures = buildLargeDocFixtures();

    await seedWorkspace(owner, config.seedCount, config.normalHitCount);
    await fetchBenchJson(`${baseUrl}/__bench/drain`);
    const idleBeforeRss = await fetchBenchJson<{ rssMb: number; peakRssMb: number }>(`${baseUrl}/__bench/gc`);

    const idleBeforeHealthProbe = startScheduledHealthProbe(baseUrl, config.healthIntervalMs, config.healthTimeoutMs);
    if (config.idleSeconds > 0) await Bun.sleep(config.idleSeconds * 1_000);
    const idleBeforeHealth = await idleBeforeHealthProbe.stop();

    const writeBench = await runWriteBenchmark(owner, baseUrl, fixtures, config);
    const searchBench = await runSearchBenchmark(baseUrl, fixtures, config);

    const idleAfterHealthProbe = startScheduledHealthProbe(baseUrl, config.healthIntervalMs, config.healthTimeoutMs);
    if (config.idleSeconds > 0) await Bun.sleep(config.idleSeconds * 1_000);
    const idleAfterHealth = await idleAfterHealthProbe.stop();
    const idleAfterRss = await fetchBenchJson<RssSnapshot & { peakRssMb: number }>(`${baseUrl}/__bench/gc`);
    const rssHistory = await fetchBenchJson<{ peakRssMb: number; history: RssSnapshot[] }>(`${baseUrl}/__bench/history`);

    const budgets = evaluatePerfBudgets({
      healthDuringWriteP95Ms: writeBench.healthDuringWrite.p95Ms,
      healthDuringSearchP95Ms: searchBench.healthDuringSearch.p95Ms,
      largeWriteP95Ms: writeBench.overall.p95Ms,
      largeSearchP95Ms: searchBench.largeSearch.p95Ms,
      concurrentNormalSearchP95Ms: searchBench.concurrentNormalSearch.p95Ms,
      idle3000RssMb: idleBeforeRss.rssMb,
      afterWriteDrainRssMb: writeBench.afterDrainRssMb,
      afterIdleRecoveryRssMb: idleAfterRss.rssMb,
      peakDuringRunRssMb: rssHistory.peakRssMb,
      dbBytes: idleAfterRss.dbBytes,
    });
    const deltaIdleMb = round2(idleAfterRss.rssMb - idleBeforeRss.rssMb);
    if (deltaIdleMb >= PERF_BUDGETS_MS.maxIdleRecoveryDeltaMb) {
      console.warn(
        `[bench:release-perf] WARN idle RSS delta=${deltaIdleMb}MiB (static=${PERF_BUDGETS_MS.maxIdleRecoveryDeltaMb}MiB, dbScaledSoftLimit=${budgets.idleRecoveryDeltaSoftLimitMb}MiB, dbBytes=${idleAfterRss.dbBytes}, heapUsedMb=${idleAfterRss.heapUsedMb})`,
      );
    }

    const isCanonicalFull =
      config.mode === "full" &&
      config.warmupOps >= 10 &&
      config.opsPerRound >= 100 &&
      config.rounds >= 3 &&
      config.idleSeconds >= 60 &&
      config.seedCount === 3_000 &&
      config.normalHitCount === 30;

    const report = {
      profile: "release-perf-1",
      mode: config.mode,
      canonicalFullRun: isCanonicalFull,
      timestamp: new Date().toISOString(),
      machine: {
        platform: process.platform,
        arch: process.arch,
        cpuCount: cpus().length,
        totalMemGiB: round2(totalmem() / 1024 ** 3),
        bunVersion: Bun.version,
        ...readGitMetadata(),
      },
      config: {
        warmupOps: config.warmupOps,
        opsPerRound: config.opsPerRound,
        rounds: config.rounds,
        idleSeconds: config.idleSeconds,
        seedCount: config.seedCount,
        normalHitCount: config.normalHitCount,
        healthIntervalMs: config.healthIntervalMs,
      },
      rss: {
        idle3000BeforeMb: idleBeforeRss.rssMb,
        peakDuringRunMb: rssHistory.peakRssMb,
        afterWriteDrainMb: writeBench.afterDrainRssMb,
        afterIdleRecoveryMb: idleAfterRss.rssMb,
        externalMb: idleAfterRss.externalMb,
        arrayBuffersMb: idleAfterRss.arrayBuffersMb,
        hasActiveWorker: idleAfterRss.hasActiveWorker,
        dbBytes: idleAfterRss.dbBytes,
        walBytes: idleAfterRss.walBytes,
        historySampleCount: rssHistory.history.length,
        history: rssHistory.history,
      },
      idleBeforeHealth,
      writes: writeBench,
      search: searchBench,
      idleAfterHealth,
      budgets,
    };

    const json = JSON.stringify(report, null, 2);
    if (config.outPath) {
      mkdirSync(dirname(config.outPath), { recursive: true });
      writeFileSync(config.outPath, json, "utf8");
      console.log(`Wrote release-perf-1 report (${config.mode}) to ${config.outPath}`);
    } else {
      console.log(json);
    }

    const blockingPassed = evaluateBlockingPassed({
      budgets,
      idleBeforeHealth,
      idleAfterHealth,
      healthDuringWrite: writeBench.healthDuringWrite,
      healthDuringSearch: searchBench.healthDuringSearch,
      writesOverall: writeBench.overall,
      largeSearch: searchBench.largeSearch,
      concurrentNormalSearch: searchBench.concurrentNormalSearch,
    });
    await fetch(`${baseUrl}/__bench/shutdown`, { method: "POST" }).catch(() => null);
    await Promise.race([child.exited, Bun.sleep(5_000)]);
    return blockingPassed ? 0 : 1;
  } finally {
    child.kill("SIGKILL");
    await child.exited;
    await stderrPromise;
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const config = parseBenchArgs(process.argv.slice(2));
  let hardTimeoutMs = 180_000;
  if (config.role === "server") hardTimeoutMs = 1_260_000;
  else if (config.mode === "full") hardTimeoutMs = 1_200_000;
  const killTimer = setTimeout(() => {
    console.error(`[bench:release-perf] Hard timeout exceeded (${hardTimeoutMs}ms)`);
    process.exit(124);
  }, hardTimeoutMs);
  let exitCode = 0;
  try {
    if (config.role === "server") {
      if (!config.serverDataDir) throw new Error("--server-data-dir required for --role server");
      await runServerChild(config.serverDataDir);
      // Server child exits via shutdown endpoint or signal; keep timer active until exit.
      await new Promise<void>(() => undefined);
    } else {
      exitCode = await runDriver(config);
    }
  } catch (err) {
    exitCode = 2;
    console.error("[bench:release-perf] Failed:", err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(killTimer);
    if (config.role !== "server") {
      process.exit(exitCode);
    }
  }
}
