import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";

export interface CoverageThreshold {
  readonly prefix: string;
  /** Floor for coverage among files that the LCOV report actually instrumented. */
  readonly minLinePct: number;
  /** Honest floor: hits / (instrumented executable lines + uninstrumented source lines). */
  readonly minTrueSourceLinePct: number;
  /** Floor for the share of real source files that are instrumented at all. */
  readonly minInstrumentedFilePct: number;
  /** Critical files that must appear in LCOV instrumentation with LF > 0. */
  readonly requireInstrumentedFiles?: readonly string[] | undefined;
  /** Relocated bucket whose old sources were deleted; requires explicit `replacedBy`. */
  readonly retired?: true | undefined;
  /** Active replacement bucket prefixes (supports 1→N splits); each must meet the historic floor. */
  readonly replacedBy?: readonly string[] | undefined;
}

export interface CoverageBucketResult {
  readonly prefix: string;
  readonly instrumentedFiles: number;
  readonly totalSourceFiles: number;
  readonly instrumentedFilePct: number;
  readonly linesHit: number;
  readonly linesFound: number;
  readonly linePct: number;
  readonly uninstrumentedSourceLines: number;
  readonly effectiveSourceLines: number;
  readonly trueSourceLinePct: number;
  readonly minLinePct: number;
  readonly minTrueSourceLinePct: number;
  readonly minInstrumentedFilePct: number;
  readonly passed: boolean;
  readonly failures: readonly string[];
}

export interface CoverageDeduplicatedBucketSummary {
  readonly prefix: string;
  readonly instrumentedFiles: number;
  readonly totalSourceFiles: number;
  readonly linesHit: number;
  readonly linesFound: number;
  readonly uninstrumentedSourceLines: number;
}

export interface CoverageDeduplicatedSummary {
  readonly activeBuckets: number;
  readonly totalBuckets: number;
  readonly instrumentedFiles: number;
  readonly totalSourceFiles: number;
  readonly instrumentedFilePct: number;
  readonly linesHit: number;
  readonly linesFound: number;
  readonly linePct: number;
  readonly uninstrumentedSourceLines: number;
  readonly effectiveSourceLines: number;
  readonly trueSourceLinePct: number;
  readonly byPrefix: readonly CoverageDeduplicatedBucketSummary[];
}

/**
 * Coverage ratchets calibrated against two consecutive fresh full `bun run test --coverage`
 * LCOV reports; floors use the lower observed whole-percentage value (shard-level
 * LCOV merges shift LF slightly between runs). A 1/17 instrumented file can never
 * masquerade as 100%.
 *
 * `apps/server/src/routes/` and `apps/server/src/services/` are explicit buckets (DEF-05):
 * 189 production files previously matched no prefix at all, so deleting every route/service
 * test left `check:coverage` green. Floors are the measured LCOV values minus a 2-4 point
 * jitter margin (routes 91.02% -> 87, services 86.12% -> 82).
 */
export const DEFAULT_COVERAGE_THRESHOLDS: readonly CoverageThreshold[] = [
  { prefix: "packages/core/src/", minLinePct: 89, minTrueSourceLinePct: 93, minInstrumentedFilePct: 100 },
  { prefix: "packages/db/src/repositories/", minLinePct: 89, minTrueSourceLinePct: 91, minInstrumentedFilePct: 98 },
  { prefix: "apps/server/src/auth/", minLinePct: 87, minTrueSourceLinePct: 88, minInstrumentedFilePct: 100 },
  { prefix: "apps/server/src/routes/", minLinePct: 91, minTrueSourceLinePct: 91, minInstrumentedFilePct: 97 },
  {
    prefix: "apps/server/src/services/",
    minLinePct: 85,
    minTrueSourceLinePct: 84,
    minInstrumentedFilePct: 93,
    requireInstrumentedFiles: [
      "apps/server/src/services/scope-guard.ts",
      "apps/server/src/services/ask-service.ts",
      "apps/server/src/services/context-pack-service.ts",
      "apps/server/src/services/task-service.ts",
      "apps/server/src/services/project-service.ts",
      "apps/server/src/services/guidance-service.ts",
      "apps/server/src/services/entity-comment-service.ts",
    ],
  },
  { prefix: "apps/server/src/mcp/", minLinePct: 84, minTrueSourceLinePct: 86, minInstrumentedFilePct: 100 },
  { prefix: "apps/server/src/realtime/", minLinePct: 89, minTrueSourceLinePct: 94, minInstrumentedFilePct: 100 },
  { prefix: "packages/clipper-core/src/", minLinePct: 80, minTrueSourceLinePct: 80, minInstrumentedFilePct: 96 },
  { prefix: "apps/mobile/app/", minLinePct: 89, minTrueSourceLinePct: 74, minInstrumentedFilePct: 84 },
  { prefix: "apps/mobile/src/storage/", minLinePct: 85, minTrueSourceLinePct: 85, minInstrumentedFilePct: 100 },
  { prefix: "apps/mobile/src/theme/", minLinePct: 90, minTrueSourceLinePct: 84, minInstrumentedFilePct: 92 },
  { prefix: "apps/mobile/src/", minLinePct: 74, minTrueSourceLinePct: 69, minInstrumentedFilePct: 96 },
  { prefix: "packages/sync-engine/src/core/", minLinePct: 79, minTrueSourceLinePct: 78, minInstrumentedFilePct: 96 },
  { prefix: "packages/sdk/src/", minLinePct: 80, minTrueSourceLinePct: 83, minInstrumentedFilePct: 98 },
  { prefix: "packages/client-runtime/src/", minLinePct: 80, minTrueSourceLinePct: 83, minInstrumentedFilePct: 98 },
  { prefix: "apps/web/src/lib/", minLinePct: 70, minTrueSourceLinePct: 66, minInstrumentedFilePct: 94 },
  {
    prefix: "apps/web/src/features/mobile-editor/",
    minLinePct: 74,
    minTrueSourceLinePct: 79,
    minInstrumentedFilePct: 100,
    retired: true,
    replacedBy: ["packages/editor-host/src/"],
  },
  { prefix: "packages/editor-host/src/", minLinePct: 78, minTrueSourceLinePct: 83, minInstrumentedFilePct: 100 },
  { prefix: "apps/web/src/features/tasks/", minLinePct: 69, minTrueSourceLinePct: 70, minInstrumentedFilePct: 97 },
  { prefix: "apps/web/src/features/shell/", minLinePct: 71, minTrueSourceLinePct: 67, minInstrumentedFilePct: 94 },
  { prefix: "packages/editor/src/", minLinePct: 69, minTrueSourceLinePct: 69, minInstrumentedFilePct: 95 },
  { prefix: "apps/web/src/features/projects/", minLinePct: 84, minTrueSourceLinePct: 83, minInstrumentedFilePct: 97 },
  { prefix: "apps/web/src/features/", minLinePct: 63, minTrueSourceLinePct: 58, minInstrumentedFilePct: 94 },
  { prefix: "apps/web/src/components/", minLinePct: 82, minTrueSourceLinePct: 76, minInstrumentedFilePct: 95 },
] as const;

function normalizeSfPath(raw: string): string {
  return normalizePosixPath(raw)
    .replace(/^\.\//, "")
    .replace(/^(\.\.\/)+/, "");
}

export interface LcovFreshnessParams {
  readonly lcovPath: string;
  readonly repoRoot?: string;
  readonly headCommitMs?: number | null;
  readonly headSha?: string | null;
  readonly toleranceMs?: number;
}

export type LcovFreshnessResult =
  | { readonly fresh: true; readonly skippedReason: "git-unavailable" }
  | {
      readonly fresh: boolean;
      readonly lcovMtimeMs: number;
      readonly headCommitMs: number;
      readonly headSha: string | null;
    };

export interface CoverageRatchetCliOptions {
  readonly lcovPath: string;
  readonly allowStale: boolean;
}

const DEFAULT_LCOV_FRESHNESS_TOLERANCE_MS = 2000;
const GIT_HEAD_LINE_RE = /^(\d+)\s+([0-9a-f]+)$/i;

function readGitHeadCommit(
  repoRoot: string,
): { readonly headCommitMs: number; readonly headSha: string } | null {
  const proc = spawnSync("git", ["log", "-1", "--format=%ct %h", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (proc.error !== undefined || proc.status !== 0) return null;
  const line = proc.stdout.trim().split(/\r?\n/)[0] ?? "";
  const match = GIT_HEAD_LINE_RE.exec(line);
  if (!match) return null;
  const secondsRaw = match[1];
  const headSha = match[2];
  if (secondsRaw === undefined || headSha === undefined) return null;
  const seconds = Number.parseInt(secondsRaw, 10);
  if (!Number.isFinite(seconds)) return null;
  return { headCommitMs: seconds * 1000, headSha };
}

/**
 * Guards against a stale gitignored `coverage/lcov.info` left behind by another worktree.
 * A report whose mtime predates HEAD (beyond tolerance) describes an older source tree and
 * would misreport newly added files as uninstrumented.
 */
export function checkLcovFreshness(params: LcovFreshnessParams): LcovFreshnessResult {
  const lcovMtimeMs = statSync(params.lcovPath).mtimeMs;
  const toleranceMs = params.toleranceMs ?? DEFAULT_LCOV_FRESHNESS_TOLERANCE_MS;
  let headCommitMs: number;
  let headSha: string | null;
  if (typeof params.headCommitMs === "number" && Number.isFinite(params.headCommitMs)) {
    headCommitMs = params.headCommitMs;
    headSha = params.headSha ?? null;
  } else {
    const head = readGitHeadCommit(params.repoRoot ?? REPO_ROOT);
    if (head === null) return { fresh: true, skippedReason: "git-unavailable" };
    headCommitMs = head.headCommitMs;
    headSha = params.headSha ?? head.headSha;
  }
  const fresh = lcovMtimeMs + toleranceMs >= headCommitMs;
  return { fresh, lcovMtimeMs, headCommitMs, headSha };
}

export function shouldBlockStaleLcov(
  freshness: LcovFreshnessResult,
  allowStale: boolean,
): boolean {
  return !allowStale && !freshness.fresh;
}

export function formatStaleLcovError(params: {
  readonly lcovPath: string;
  readonly lcovMtimeMs: number;
  readonly headCommitMs: number;
  readonly headSha: string | null;
}): string {
  const lcovIso = new Date(params.lcovMtimeMs).toISOString();
  const headIso = new Date(params.headCommitMs).toISOString();
  const headSha = params.headSha ?? "unknown";
  return `[check:coverage] STALE_LCOV: ${params.lcovPath} (mtime ${lcovIso}) is older than HEAD (${headSha} @ ${headIso}). Run "bun run test:coverage" first (or pass --allow-stale for read-only inspection).`;
}

export function parseCoverageRatchetCliArgs(
  args: readonly string[],
  repoRoot: string = REPO_ROOT,
): CoverageRatchetCliOptions {
  let allowStale = false;
  let lcovArg: string | undefined;
  for (const arg of args) {
    if (arg === "--allow-stale") {
      allowStale = true;
      continue;
    }
    if (arg === "--" || arg.startsWith("-")) continue;
    if (lcovArg === undefined) lcovArg = arg;
  }
  return {
    lcovPath: resolve(repoRoot, lcovArg ?? "coverage/lcov.info"),
    allowStale,
  };
}

interface LcovRecord {
  readonly lf: number;
  readonly lh: number;
}

export function parseLcovRecords(lcovText: string): Map<string, LcovRecord> {
  const records = new Map<string, LcovRecord>();
  let currentSf: string | null = null;
  let lf = 0;
  let lh = 0;
  for (const rawLine of lcovText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("SF:")) {
      currentSf = normalizeSfPath(line.slice(3).trim());
      lf = 0;
      lh = 0;
    } else if (line.startsWith("LF:")) {
      lf = Number.parseInt(line.slice(3), 10) || 0;
    } else if (line.startsWith("LH:")) {
      lh = Number.parseInt(line.slice(3), 10) || 0;
    } else if (line === "end_of_record" && currentSf) {
      records.set(currentSf, { lf, lh });
      currentSf = null;
    }
  }
  return records;
}

function isTypeOnlyStatement(statement: ts.Statement): boolean {
  if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) return true;
  if (ts.isImportDeclaration(statement)) return statement.importClause?.isTypeOnly === true;
  if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly) return true;
    const clause = statement.exportClause;
    return (
      clause !== undefined &&
      ts.isNamedExports(clause) &&
      clause.elements.length > 0 &&
      clause.elements.every((element) => element.isTypeOnly)
    );
  }
  if (ts.isFunctionDeclaration(statement) && statement.body === undefined) return true;
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.some(
      (declaration) =>
        (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) !== 0,
    );
  }
  if (
    ts.canHaveModifiers(statement) &&
    ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)
  ) {
    return true;
  }
  return ts.isEmptyStatement(statement);
}

/**
 * Executable-line estimate for a source file LCOV did not instrument: count
 * distinct lines carrying real TypeScript tokens, skipping blank lines,
 * comments and declaration-only trivia. These lines enter the denominator at 0 hits.
 * Pure type/interface modules have no runtime statements and contribute zero lines.
 */
export function countEffectiveSourceLines(text: string): number {
  const parsed = ts.createSourceFile(
    "coverage-source.ts",
    text,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  if (!parsed.statements.some((statement) => !isTypeOnlyStatement(statement))) return 0;

  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") lineStarts.push(i + 1);
  }
  const lineAt = (pos: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid]! <= pos) low = mid;
      else high = mid - 1;
    }
    return low;
  };

  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    text,
  );
  const skipped = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.WhitespaceTrivia,
    ts.SyntaxKind.SingleLineCommentTrivia,
    ts.SyntaxKind.MultiLineCommentTrivia,
    ts.SyntaxKind.NewLineTrivia,
    ts.SyntaxKind.ConflictMarkerTrivia,
    ts.SyntaxKind.EndOfFileToken,
  ]);
  const lines = new Set<number>();
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (!skipped.has(token)) {
      const first = lineAt(scanner.getTokenPos());
      const last = lineAt(Math.max(scanner.getTokenPos(), scanner.getTextPos() - 1));
      for (let line = first; line <= last; line += 1) lines.add(line);
    }
    token = scanner.scan();
  }
  return lines.size;
}

function sourceFilesForPrefix(rootDir: string, prefix: string): string[] {
  return walkFiles([prefix], {
    rootDir,
    extensions: [".ts", ".tsx"],
    excludeTestFiles: true,
    excludeDeclarations: true,
    relativePaths: true,
  }).filter(
    (rel) =>
      !rel.includes("/__tests__/") &&
      !rel.includes("/test-utils/") &&
      !rel.includes("/test-helpers/"),
  );
}

function pct(numerator: number, denominator: number): number {
  return denominator > 0 ? Number(((numerator / denominator) * 100).toFixed(2)) : 0;
}

/**
 * Aggregates coverage across active buckets with each source file counted at most once, assigned
 * to the active bucket whose prefix is longest. Per-bucket threshold checks remain untouched.
 */
export function summarizeCoverageByLongestPrefix(
  lcovText: string,
  rootDir: string = REPO_ROOT,
  thresholds: readonly CoverageThreshold[] = DEFAULT_COVERAGE_THRESHOLDS,
  effectiveLinesCache?: ReadonlyMap<string, number>,
): CoverageDeduplicatedSummary {
  const records = parseLcovRecords(lcovText);
  const activeThresholds = thresholds.filter((threshold) => threshold.retired !== true);
  const longestFirst = [...activeThresholds].sort((a, b) => b.prefix.length - a.prefix.length);
  const ownerByFile = new Map<string, string>();
  const bucketTotals = new Map<
    string,
    {
      instrumentedFiles: number;
      totalSourceFiles: number;
      linesHit: number;
      linesFound: number;
      uninstrumentedSourceLines: number;
    }
  >();
  for (const threshold of activeThresholds) {
    bucketTotals.set(threshold.prefix, {
      instrumentedFiles: 0,
      totalSourceFiles: 0,
      linesHit: 0,
      linesFound: 0,
      uninstrumentedSourceLines: 0,
    });
  }

  for (const threshold of activeThresholds) {
    for (const rel of sourceFilesForPrefix(rootDir, threshold.prefix)) {
      if (ownerByFile.has(rel)) continue;
      const owner = longestFirst.find((candidate) => rel.startsWith(candidate.prefix));
      if (owner) ownerByFile.set(rel, owner.prefix);
    }
  }

  let instrumentedFiles = 0;
  let totalSourceFiles = 0;
  let linesHit = 0;
  let linesFound = 0;
  let uninstrumentedSourceLines = 0;
  for (const [rel, ownerPrefix] of ownerByFile) {
    const totals = bucketTotals.get(ownerPrefix);
    if (!totals) continue;
    const record = records.get(rel);
    if (record) {
      totalSourceFiles += 1;
      totals.totalSourceFiles += 1;
      instrumentedFiles += 1;
      linesHit += record.lh;
      linesFound += record.lf;
      totals.instrumentedFiles += 1;
      totals.linesHit += record.lh;
      totals.linesFound += record.lf;
    } else {
      let uninstrumented = effectiveLinesCache?.get(rel);
      if (uninstrumented === undefined) {
        const path = resolve(rootDir, rel);
        uninstrumented = existsSync(path) ? countEffectiveSourceLines(readFileSync(path, "utf8")) : 0;
      }
      if (uninstrumented === 0) continue;
      totalSourceFiles += 1;
      totals.totalSourceFiles += 1;
      uninstrumentedSourceLines += uninstrumented;
      totals.uninstrumentedSourceLines += uninstrumented;
    }
  }

  const effectiveSourceLines = linesFound + uninstrumentedSourceLines;
  return {
    activeBuckets: activeThresholds.length,
    totalBuckets: thresholds.length,
    instrumentedFiles,
    totalSourceFiles,
    instrumentedFilePct: pct(instrumentedFiles, totalSourceFiles),
    linesHit,
    linesFound,
    linePct: pct(linesHit, linesFound),
    uninstrumentedSourceLines,
    effectiveSourceLines,
    trueSourceLinePct: pct(linesHit, effectiveSourceLines),
    byPrefix: activeThresholds.map((threshold) => {
      const totals = bucketTotals.get(threshold.prefix) ?? {
        instrumentedFiles: 0,
        totalSourceFiles: 0,
        linesHit: 0,
        linesFound: 0,
        uninstrumentedSourceLines: 0,
      };
      return { prefix: threshold.prefix, ...totals };
    }),
  };
}

export function auditCoverageRatchet(
  lcovText: string,
  rootDir: string = REPO_ROOT,
  thresholds: readonly CoverageThreshold[] = DEFAULT_COVERAGE_THRESHOLDS,
): {
  readonly results: readonly CoverageBucketResult[];
  readonly passed: boolean;
  readonly summary: CoverageDeduplicatedSummary;
} {
  const records = parseLcovRecords(lcovText);
  const thresholdByPrefix = new Map(thresholds.map((threshold) => [threshold.prefix, threshold]));
  const effectiveLinesCache = new Map<string, number>();
  const results: CoverageBucketResult[] = thresholds.map((threshold) => {
    const sources = sourceFilesForPrefix(rootDir, threshold.prefix);
    const instrumentedSources = sources.filter((rel) => records.has(rel));
    let linesHit = 0;
    let linesFound = 0;
    for (const rel of instrumentedSources) {
      const record = records.get(rel)!;
      linesHit += record.lh;
      linesFound += record.lf;
    }

    let uninstrumentedSourceLines = 0;
    let totalExecutableSources = instrumentedSources.length;
    for (const rel of sources) {
      if (records.has(rel)) continue;
      let count = effectiveLinesCache.get(rel);
      if (count === undefined) {
        const path = resolve(rootDir, rel);
        count = existsSync(path) ? countEffectiveSourceLines(readFileSync(path, "utf8")) : 0;
        effectiveLinesCache.set(rel, count);
      }
      // Pure type/interface modules (0 runtime statements) absent from LCOV carry no
      // executable code to instrument and must not deflate instrumentedFilePct.
      if (count === 0) continue;
      totalExecutableSources += 1;
      uninstrumentedSourceLines += count;
    }

    const instrumentedFilePct = pct(instrumentedSources.length, totalExecutableSources);
    const linePct = pct(linesHit, linesFound);
    const effectiveSourceLines = linesFound + uninstrumentedSourceLines;
    const trueSourceLinePct = pct(linesHit, effectiveSourceLines);
    const failures: string[] = [];
    for (const metric of ["minLinePct", "minTrueSourceLinePct", "minInstrumentedFilePct"] as const) {
      if (!Number.isFinite(threshold[metric])) {
        failures.push(`threshold ${threshold.prefix} missing or non-finite ${metric}`);
      }
    }
    if (threshold.retired === true) {
      if (sources.length > 0) {
        failures.push(
          `retired coverage prefix still has live source files (${sources.length}: ${sources.slice(0, 3).join(", ")})`,
        );
      }
    } else {
      if (instrumentedFilePct < threshold.minInstrumentedFilePct) {
        failures.push(
          `instrumentedFiles=${instrumentedSources.length}/${totalExecutableSources} (${instrumentedFilePct}%) < ${threshold.minInstrumentedFilePct}%`,
        );
      }
      if (totalExecutableSources === 0 || linesFound === 0) {
        failures.push("no instrumented source lines (0/0 is a failure, not 100%)");
      }
      if (linePct < threshold.minLinePct) {
        failures.push(`lcovLinePct=${linePct}% < ${threshold.minLinePct}%`);
      }
      if (trueSourceLinePct < threshold.minTrueSourceLinePct) {
        failures.push(
          `trueSourceLinePct=${trueSourceLinePct}% < ${threshold.minTrueSourceLinePct}%`,
        );
      }
      for (const reqFile of threshold.requireInstrumentedFiles ?? []) {
        const rec = records.get(normalizeSfPath(reqFile));
        if (!rec || rec.lf === 0) {
          failures.push(`required file "${reqFile}" is missing from LCOV instrumentation`);
        }
      }
    }

    return {
      prefix: threshold.prefix,
      instrumentedFiles: instrumentedSources.length,
      totalSourceFiles: totalExecutableSources,
      instrumentedFilePct,
      linesHit,
      linesFound,
      linePct,
      uninstrumentedSourceLines,
      effectiveSourceLines,
      trueSourceLinePct,
      minLinePct: threshold.minLinePct,
      minTrueSourceLinePct: threshold.minTrueSourceLinePct,
      minInstrumentedFilePct: threshold.minInstrumentedFilePct,
      passed: failures.length === 0,
      failures,
    };
  });
  const resultByPrefix = new Map(results.map((result) => [result.prefix, result]));

  for (let index = 0; index < thresholds.length; index += 1) {
    const threshold = thresholds[index];
    if (!threshold || threshold.retired !== true) continue;
    const current = results[index];
    if (!current) continue;
    const failures = [...current.failures];
    const replacements = threshold.replacedBy;
    if (!Array.isArray(replacements) || replacements.length === 0) {
      failures.push(
        `retired coverage prefix "${threshold.prefix}" must declare non-empty replacedBy`,
      );
    } else {
      for (const replacementPrefix of replacements) {
        if (typeof replacementPrefix !== "string" || replacementPrefix.trim().length === 0) {
          failures.push(
            `retired coverage prefix "${threshold.prefix}" has invalid replacedBy entry`,
          );
          continue;
        }
        const replacementThreshold = thresholdByPrefix.get(replacementPrefix);
        if (!replacementThreshold) {
          failures.push(
            `retired coverage prefix "${threshold.prefix}" replacedBy "${replacementPrefix}" is not configured in thresholds`,
          );
          continue;
        }
        if (replacementThreshold.retired === true) {
          failures.push(
            `retired coverage prefix "${threshold.prefix}" replacedBy "${replacementPrefix}" is itself retired`,
          );
          continue;
        }
        for (const metric of [
          "minLinePct",
          "minTrueSourceLinePct",
          "minInstrumentedFilePct",
        ] as const) {
          if (replacementThreshold[metric] < threshold[metric]) {
            failures.push(
              `retired coverage prefix "${threshold.prefix}" replacedBy "${replacementPrefix}" ${metric}=${replacementThreshold[metric]}% < retired floor ${threshold[metric]}%`,
            );
          }
        }
        if (
          Array.isArray(threshold.requireInstrumentedFiles) &&
          threshold.requireInstrumentedFiles.length > 0
        ) {
          const replacementRequired = replacementThreshold.requireInstrumentedFiles;
          if (!Array.isArray(replacementRequired) || replacementRequired.length === 0) {
            failures.push(
              `retired coverage prefix "${threshold.prefix}" replacedBy "${replacementPrefix}" must declare non-empty requireInstrumentedFiles`,
            );
          }
        }
        const replacementResult = resultByPrefix.get(replacementPrefix);
        if (!replacementResult) continue;
        if (replacementResult.totalSourceFiles === 0) {
          failures.push(
            `retired coverage prefix "${threshold.prefix}" replacedBy "${replacementPrefix}" has no source files on disk`,
          );
        }
        if (replacementResult.instrumentedFiles === 0 || replacementResult.linesFound === 0) {
          failures.push(
            `retired coverage prefix "${threshold.prefix}" replacedBy "${replacementPrefix}" has no instrumented source files in LCOV`,
          );
        }
        if (!replacementResult.passed) {
          failures.push(
            `retired coverage prefix "${threshold.prefix}" replacedBy "${replacementPrefix}" failed coverage checks: ${replacementResult.failures.join("; ")}`,
          );
        }
      }
    }
    results[index] = { ...current, passed: failures.length === 0, failures };
  }

  return {
    results,
    passed: results.every((r) => r.passed),
    summary: summarizeCoverageByLongestPrefix(lcovText, rootDir, thresholds, effectiveLinesCache),
  };
}

if (import.meta.main) {
  const { lcovPath, allowStale } = parseCoverageRatchetCliArgs(process.argv.slice(2));
  if (!existsSync(lcovPath)) {
    console.error(
      `[check:coverage] Missing LCOV report at ${lcovPath}. Run "bun run test:coverage" first.`,
    );
    process.exit(1);
  }
  const freshness = checkLcovFreshness({ lcovPath });
  if (!freshness.fresh && shouldBlockStaleLcov(freshness, allowStale)) {
    console.error(
      formatStaleLcovError({
        lcovPath,
        lcovMtimeMs: freshness.lcovMtimeMs,
        headCommitMs: freshness.headCommitMs,
        headSha: freshness.headSha,
      }),
    );
    process.exit(1);
  }
  const { results, passed, summary } = auditCoverageRatchet(readFileSync(lcovPath, "utf8"));
  const retiredByPrefix = new Map(
    DEFAULT_COVERAGE_THRESHOLDS.filter((threshold) => threshold.retired === true).map(
      (threshold) => [threshold.prefix, threshold.replacedBy ?? []],
    ),
  );
  for (const r of results) {
    const status = r.passed ? "PASS" : "FAIL";
    const replacements = retiredByPrefix.get(r.prefix);
    const retiredSuffix =
      replacements !== undefined ? `  [retired -> ${replacements.join(", ")}]` : "";
    console.log(
      `  [${status}] ${r.prefix.padEnd(38)} files ${String(r.instrumentedFiles).padStart(3)}/${String(r.totalSourceFiles).padEnd(3)} (${String(r.instrumentedFilePct).padStart(6)}%)  lcov ${String(r.linesHit).padStart(5)}/${String(r.linesFound).padStart(5)} (${String(r.linePct).padStart(6)}% >= ${r.minLinePct}%)  true ${String(r.trueSourceLinePct).padStart(6)}% >= ${r.minTrueSourceLinePct}% (+${r.uninstrumentedSourceLines} uninstrumented lines)${retiredSuffix}`,
    );
    for (const failure of r.failures) console.error(`         - ${failure}`);
  }
  console.log(
    `  [SUMMARY] longest-prefix deduplicated (${summary.activeBuckets}/${summary.totalBuckets} active buckets): files ${summary.instrumentedFiles}/${summary.totalSourceFiles} (${summary.instrumentedFilePct}%)  lcov ${summary.linesHit}/${summary.linesFound} (${summary.linePct}%)  true ${summary.trueSourceLinePct}% (+${summary.uninstrumentedSourceLines} uninstrumented lines)`,
  );
  if (!passed) {
    console.error("[check:coverage] FAIL: one or more scopes fell below an honest coverage ratchet.");
    process.exit(1);
  }
  console.log(
    `[check:coverage] PASS: all ${results.length} scopes satisfy instrumented-files, LCOV and true-source-line ratchets.`,
  );
}
