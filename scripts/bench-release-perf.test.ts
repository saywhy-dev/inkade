import { describe, expect, test } from "bun:test";
import {
  buildLargeDocFixtures,
  evaluateBlockingPassed,
  evaluatePerfBudgets,
  p95NearestRank,
  parseBenchArgs,
  summarizeLatencies,
} from "./bench-release-perf.ts";

describe("bench-release-perf helpers", () => {
  test("p95NearestRank uses exact nearest-rank without interpolation", () => {
    expect(p95NearestRank([])).toBe(Number.POSITIVE_INFINITY);
    expect(p95NearestRank([42])).toBe(42);
    expect(p95NearestRank([100, 1, 50, 20, 10, 90, 80, 70, 60, 40, 30, 5, 15, 25, 35, 45, 55, 65, 75, 85])).toBe(90);
    const hundred = Array.from({ length: 100 }, (_, idx) => 100 - idx);
    expect(p95NearestRank(hundred)).toBe(95);
  });

  test("summarizeLatencies retains timeout and error samples and computes histogram buckets", () => {
    const summary = summarizeLatencies([5, 15, 40, 80, 200, 400, 1_000, 5_000], 2, 1);
    expect(summary.count).toBe(8);
    expect(summary.errors).toBe(2);
    expect(summary.timeouts).toBe(1);
    expect(summary.minMs).toBe(5);
    expect(summary.maxMs).toBe(5_000);
    expect(summary.p95Ms).toBe(5_000);
    expect(summary.histogram["0-10ms"]).toBe(1);
    expect(summary.histogram["10-25ms"]).toBe(1);
    expect(summary.histogram["25-50ms"]).toBe(1);
    expect(summary.histogram["50-100ms"]).toBe(1);
    expect(summary.histogram["100-250ms"]).toBe(1);
    expect(summary.histogram["250-500ms"]).toBe(1);
    expect(summary.histogram["500-1500ms"]).toBe(1);
    expect(summary.histogram["1500ms+"]).toBe(1);
  });

  test("buildLargeDocFixtures creates exact 2,097,152-byte bodies matching release-perf-1", () => {
    const fixtures = buildLargeDocFixtures();
    expect(fixtures.map((f) => f.kind)).toEqual(["every-line", "tail-only", "no-space"]);
    for (const fixture of fixtures) {
      expect(Buffer.byteLength(fixture.body, "utf8")).toBe(2_097_152);
    }
    const every = fixtures[0]!;
    const tail = fixtures[1]!;
    expect(every.body.split("\n").slice(0, -1)).toHaveLength(16_384);
    expect(every.body.split("\n").slice(0, -1).every((line) => Buffer.byteLength(line, "utf8") === 127)).toBe(true);
    expect(tail.body.split("\n").slice(0, -1)).toHaveLength(16_384);
    expect(tail.body.indexOf(tail.searchToken)).toBeGreaterThan(2_000_000);
    expect(fixtures[2]!.body.includes(" ")).toBe(false);
  });

  test("parseBenchArgs enforces strict options and canonical defaults", () => {
    const full = parseBenchArgs([]);
    expect(full).toMatchObject({ mode: "full", warmupOps: 10, opsPerRound: 100, rounds: 3, idleSeconds: 60, seedCount: 3_000 });
    const smoke = parseBenchArgs(["--mode", "smoke", "--ops", "5", "--rounds", "2"]);
    expect(smoke).toMatchObject({ mode: "smoke", warmupOps: 1, opsPerRound: 5, rounds: 2, idleSeconds: 2 });
    expect(() => parseBenchArgs(["--bogus"])).toThrow();
    expect(() => parseBenchArgs(["--mode", "invalid"])).toThrow();
    expect(() => parseBenchArgs(["--ops", "0"])).toThrow();
  });

  test("evaluatePerfBudgets enforces fixed <800 MiB idle recovery delta and <600 MiB idle3000 hard limits", () => {
    expect(
      evaluatePerfBudgets({
        healthDuringWriteP95Ms: 40,
        healthDuringSearchP95Ms: 30,
        largeWriteP95Ms: 900,
        largeSearchP95Ms: 120,
        concurrentNormalSearchP95Ms: 45,
        idle3000RssMb: 550,
        afterWriteDrainRssMb: 620,
        afterIdleRecoveryRssMb: 590,
        peakDuringRunRssMb: 900,
      }),
    ).toEqual({
      healthDuringWriteOk: true,
      healthDuringSearchOk: true,
      largeWriteOk: true,
      largeSearchOk: true,
      concurrentNormalSearchOk: true,
      idle3000RssUnder600MbObservation: true,
      idleRecoveryDeltaMb: 40,
      idleRecoveryDeltaOk: true,
      rssNoUnboundedGrowthOk: true,
    });
    // Real baseline (idle3000=440.58, drain=966.06, afterIdleRecovery=995.19, +554.61 MiB) passes cleanly.
    expect(
      evaluatePerfBudgets({
        healthDuringWriteP95Ms: 42.6,
        healthDuringSearchP95Ms: 64.39,
        largeWriteP95Ms: 268.59,
        largeSearchP95Ms: 176.2,
        concurrentNormalSearchP95Ms: 58.66,
        idle3000RssMb: 440.58,
        afterWriteDrainRssMb: 966.06,
        afterIdleRecoveryRssMb: 995.19,
        peakDuringRunRssMb: 1_010,
        dbBytes: 8_128_188_416,
      }),
    ).toMatchObject({
      idle3000RssUnder600MbObservation: true,
      idleRecoveryDeltaMb: 554.61,
      idleRecoveryDeltaOk: true,
      rssNoUnboundedGrowthOk: true,
    });
    expect(
      evaluatePerfBudgets({
        healthDuringWriteP95Ms: 100,
        healthDuringSearchP95Ms: 101,
        largeWriteP95Ms: 1_500,
        largeSearchP95Ms: 500,
        concurrentNormalSearchP95Ms: 150,
        idle3000RssMb: 650,
        afterWriteDrainRssMb: 2_500,
        afterIdleRecoveryRssMb: 2_400,
        peakDuringRunRssMb: 4_000,
      }),
    ).toEqual({
      healthDuringWriteOk: false,
      healthDuringSearchOk: false,
      largeWriteOk: false,
      largeSearchOk: false,
      concurrentNormalSearchOk: false,
      idle3000RssUnder600MbObservation: false,
      idleRecoveryDeltaMb: 1_750,
      idleRecoveryDeltaOk: false,
      rssNoUnboundedGrowthOk: false,
    });
    // Even with a ~9 GiB DB, an unrecovered idle delta >= 800 MiB (+871.67 MiB) must fail closed.
    expect(
      evaluatePerfBudgets({
        healthDuringWriteP95Ms: 59,
        healthDuringSearchP95Ms: 58,
        largeWriteP95Ms: 218,
        largeSearchP95Ms: 144,
        concurrentNormalSearchP95Ms: 41,
        idle3000RssMb: 515.66,
        afterWriteDrainRssMb: 1_303.63,
        afterIdleRecoveryRssMb: 1_387.33,
        peakDuringRunRssMb: 1_387.41,
        dbBytes: 9_812_291_584,
      }),
    ).toMatchObject({
      idleRecoveryDeltaOk: false,
      rssNoUnboundedGrowthOk: false,
    });
    // Recovery > drain + 150 MiB remains a hard failure.
    expect(
      evaluatePerfBudgets({
        healthDuringWriteP95Ms: 59,
        healthDuringSearchP95Ms: 58,
        largeWriteP95Ms: 218,
        largeSearchP95Ms: 144,
        concurrentNormalSearchP95Ms: 41,
        idle3000RssMb: 515,
        afterWriteDrainRssMb: 1_200,
        afterIdleRecoveryRssMb: 1_351,
        peakDuringRunRssMb: 1_400,
        dbBytes: 9_812_291_584,
      }),
    ).toMatchObject({
      idleRecoveryDeltaOk: false,
      rssNoUnboundedGrowthOk: false,
    });
  });

  test("evaluateBlockingPassed rejects any health/write/search errors, timeouts, missed schedules, or RSS budget failures", () => {
    const okBudgets = {
      healthDuringWriteOk: true,
      healthDuringSearchOk: true,
      largeWriteOk: true,
      largeSearchOk: true,
      concurrentNormalSearchOk: true,
      idle3000RssUnder600MbObservation: true,
      idleRecoveryDeltaMb: 554.61,
      idleRecoveryDeltaOk: true,
      rssNoUnboundedGrowthOk: true,
    };
    const okHealth = { count: 10, errors: 0, timeouts: 0, missedScheduleCount: 0 };
    const okOps = { errors: 0, timeouts: 0 };
    expect(
      evaluateBlockingPassed({
        budgets: okBudgets,
        idleBeforeHealth: okHealth,
        idleAfterHealth: okHealth,
        healthDuringWrite: okHealth,
        healthDuringSearch: okHealth,
        writesOverall: okOps,
        largeSearch: okOps,
        concurrentNormalSearch: okOps,
      }),
    ).toBe(true);
    expect(
      evaluateBlockingPassed({
        budgets: okBudgets,
        idleBeforeHealth: { ...okHealth, missedScheduleCount: 1 },
        idleAfterHealth: okHealth,
        healthDuringWrite: okHealth,
        healthDuringSearch: okHealth,
        writesOverall: okOps,
        largeSearch: okOps,
        concurrentNormalSearch: okOps,
      }),
    ).toBe(false);
    expect(
      evaluateBlockingPassed({
        budgets: okBudgets,
        idleBeforeHealth: okHealth,
        idleAfterHealth: okHealth,
        healthDuringWrite: { ...okHealth, errors: 1 },
        healthDuringSearch: okHealth,
        writesOverall: okOps,
        largeSearch: okOps,
        concurrentNormalSearch: okOps,
      }),
    ).toBe(false);
    expect(
      evaluateBlockingPassed({
        budgets: okBudgets,
        idleBeforeHealth: okHealth,
        idleAfterHealth: okHealth,
        healthDuringWrite: okHealth,
        healthDuringSearch: okHealth,
        writesOverall: { errors: 1, timeouts: 0 },
        largeSearch: okOps,
        concurrentNormalSearch: okOps,
      }),
    ).toBe(false);
    expect(
      evaluateBlockingPassed({
        budgets: okBudgets,
        idleBeforeHealth: okHealth,
        idleAfterHealth: okHealth,
        healthDuringWrite: okHealth,
        healthDuringSearch: okHealth,
        writesOverall: okOps,
        largeSearch: { errors: 0, timeouts: 1 },
        concurrentNormalSearch: okOps,
      }),
    ).toBe(false);
    expect(
      evaluateBlockingPassed({
        budgets: { ...okBudgets, idle3000RssUnder600MbObservation: false },
        idleBeforeHealth: okHealth,
        idleAfterHealth: okHealth,
        healthDuringWrite: okHealth,
        healthDuringSearch: okHealth,
        writesOverall: okOps,
        largeSearch: okOps,
        concurrentNormalSearch: okOps,
      }),
    ).toBe(false);
    expect(
      evaluateBlockingPassed({
        budgets: { ...okBudgets, rssNoUnboundedGrowthOk: false },
        idleBeforeHealth: okHealth,
        idleAfterHealth: okHealth,
        healthDuringWrite: okHealth,
        healthDuringSearch: okHealth,
        writesOverall: okOps,
        largeSearch: okOps,
        concurrentNormalSearch: okOps,
      }),
    ).toBe(false);
  });
});
