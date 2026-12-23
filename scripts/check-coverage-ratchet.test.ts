import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  auditCoverageRatchet,
  checkLcovFreshness,
  formatStaleLcovError,
  parseCoverageRatchetCliArgs,
  shouldBlockStaleLcov,
} from "./check-coverage-ratchet.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-coverage-freshness-"));
  tempDirs.push(dir);
  return dir;
}

function writeLcovFixture(dir: string): string {
  const lcovPath = join(dir, "lcov.info");
  writeFileSync(lcovPath, "SF:apps/web/src/app.ts\nLF:1\nLH:1\nend_of_record\n");
  return lcovPath;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("checkLcovFreshness", () => {
  test("accepts an LCOV report at or newer than HEAD within tolerance", () => {
    const dir = makeTempDir();
    const lcovPath = writeLcovFixture(dir);
    const lcovMtimeMs = statSync(lcovPath).mtimeMs;
    const headCommitMs = lcovMtimeMs + 1500;

    const result = checkLcovFreshness({
      lcovPath,
      headCommitMs,
      headSha: "abc1234",
    });

    expect(result).toEqual({
      fresh: true,
      lcovMtimeMs,
      headCommitMs,
      headSha: "abc1234",
    });
    expect(shouldBlockStaleLcov(result, false)).toBe(false);
  });

  test("blocks a stale report and formats an actionable error with exact ISO timestamps", () => {
    const dir = makeTempDir();
    const lcovPath = writeLcovFixture(dir);
    const lcovMtimeMs = statSync(lcovPath).mtimeMs;
    const headCommitMs = lcovMtimeMs + 2001;

    const result = checkLcovFreshness({
      lcovPath,
      headCommitMs,
      headSha: "deadbee",
    });

    expect(result).toEqual({
      fresh: false,
      lcovMtimeMs,
      headCommitMs,
      headSha: "deadbee",
    });
    expect(shouldBlockStaleLcov(result, false)).toBe(true);
    expect(shouldBlockStaleLcov(result, true)).toBe(false);

    const message = formatStaleLcovError({
      lcovPath,
      lcovMtimeMs,
      headCommitMs,
      headSha: "deadbee",
    });
    expect(message).toBe(
      `[check:coverage] STALE_LCOV: ${lcovPath} (mtime ${new Date(lcovMtimeMs).toISOString()}) is older than HEAD (deadbee @ ${new Date(headCommitMs).toISOString()}). Run "bun run test:coverage" first (or pass --allow-stale for read-only inspection).`,
    );
  });

  test("respects explicit tolerance overrides and the strict comparison boundary", () => {
    const dir = makeTempDir();
    const lcovPath = writeLcovFixture(dir);
    const lcovMtimeMs = statSync(lcovPath).mtimeMs;

    expect(
      checkLcovFreshness({
        lcovPath,
        headCommitMs: lcovMtimeMs + 2000,
        toleranceMs: 2000,
      }).fresh,
    ).toBe(true);
    expect(
      checkLcovFreshness({
        lcovPath,
        headCommitMs: lcovMtimeMs + 1,
        toleranceMs: 0,
      }).fresh,
    ).toBe(false);
  });

  test("degrades gracefully when git is unavailable", () => {
    const dir = makeTempDir();
    const lcovPath = writeLcovFixture(dir);

    const result = checkLcovFreshness({ lcovPath, repoRoot: dir });

    expect(result).toEqual({ fresh: true, skippedReason: "git-unavailable" });
  });
});

describe("parseCoverageRatchetCliArgs", () => {
  test("supports --allow-stale before or after the optional positional LCOV path", () => {
    expect(parseCoverageRatchetCliArgs(["--allow-stale"], "/repo")).toEqual({
      lcovPath: resolve("/repo", "coverage/lcov.info"),
      allowStale: true,
    });
    expect(
      parseCoverageRatchetCliArgs(["--", "--allow-stale"], "/repo"),
    ).toEqual({
      lcovPath: resolve("/repo", "coverage/lcov.info"),
      allowStale: true,
    });
    expect(
      parseCoverageRatchetCliArgs(["coverage/custom.info", "--allow-stale"], "/repo"),
    ).toEqual({
      lcovPath: resolve("/repo", "coverage/custom.info"),
      allowStale: true,
    });
    expect(parseCoverageRatchetCliArgs([], "/repo")).toEqual({
      lcovPath: resolve("/repo", "coverage/lcov.info"),
      allowStale: false,
    });
  });
});

describe("auditCoverageRatchet pure type-only modules", () => {
  test("excludes uninstrumented pure type-only files from denominator while still failing on uncovered runtime files", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, "packages/core/src"), { recursive: true });
    writeFileSync(join(dir, "packages/core/src/runtime.ts"), "export function ok(x: number) { return x + 1; }\n");
    writeFileSync(
      join(dir, "packages/core/src/types-only.ts"),
      "export interface SpaceCollabGroup { readonly id: string; }\nexport type Id = string;\n",
    );
    const lcov = "SF:packages/core/src/runtime.ts\nLF:1\nLH:1\nend_of_record\n";
    const thresholds = [
      { prefix: "packages/core/src/", minLinePct: 100, minTrueSourceLinePct: 100, minInstrumentedFilePct: 100 },
    ] as const;

    const clean = auditCoverageRatchet(lcov, dir, thresholds);
    expect(clean.passed).toBe(true);
    expect(clean.results[0]?.instrumentedFiles).toBe(1);
    expect(clean.results[0]?.totalSourceFiles).toBe(1);
    expect(clean.summary.totalSourceFiles).toBe(1);

    writeFileSync(join(dir, "packages/core/src/uncovered.ts"), "export const answer = 42;\n");
    const dirty = auditCoverageRatchet(lcov, dir, thresholds);
    expect(dirty.passed).toBe(false);
    expect(dirty.results[0]?.instrumentedFiles).toBe(1);
    expect(dirty.results[0]?.totalSourceFiles).toBe(2);
    expect(dirty.summary.totalSourceFiles).toBe(2);
  });
});
