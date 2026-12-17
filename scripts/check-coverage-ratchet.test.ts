import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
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
