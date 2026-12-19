#!/usr/bin/env bun
/**
 * Whole-repo code-health metrics with a real, non-retreatable ratchet.
 *
 *   bun run scripts/check-code-health.ts                   # readable summary (never fails)
 *   bun run scripts/check-code-health.ts --json            # machine readable
 *   bun run scripts/check-code-health.ts --strict-frontend # zero tolerance for the 4 converged workspaces
 *   bun run scripts/check-code-health.ts --strict          # zero tolerance + whole-repo ratchet ceilings
 *
 * Every workspace under packages/* and apps/* is scanned. Logic files are
 * soft-capped at 1000 lines (declarative dictionaries/SVG catalogs exempt) with a
 * hard ceiling of 1500 lines; mobile route shells at 220 lines; functions are
 * soft-capped at CC 35 with a hard ceiling of 60. All remaining metrics are
 * only-decreasing ceilings in HEALTH_RATCHET_CEILINGS, plus MAX_AS_NEVER_ESCAPES = 3,
 * so any new silent catch, free-text intentional-fallback comment, hardcoded CJK prompt,
 * type-assertion escape, `as never` escape, or complexity regression fails
 * `bun run check:health:strict` immediately.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { EXPECTED_ERROR_REASON_CODES } from "./lib/expected-error-audit.ts";
import { normalizePosixPath, walkFiles } from "./lib/fs-walk.ts";
import {
  cyclomaticComplexity,
  isCjkAuditTargetForRoots,
  listWorkspaces,
  measureHealthFile,
  parseBaseRefArg,
  readHealthRatchetCeilingsObject,
  reportHealthFailures,
  type Finding,
} from "./lib/code-health-report.ts";
import { scanCodeSmellRepo } from "./lib/code-smell-metrics.ts";

export { EXPECTED_ERROR_REASON_CODES, cyclomaticComplexity };
export type { Finding };

const REPO_ROOT = resolve(import.meta.dir, "..");
export const WORKSPACE_ROOTS = ["packages", "apps"] as const;
const SCAN_DIRS = [...WORKSPACE_ROOTS, "scripts"] as const;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"] as const;

/**
 * No production file is exempt any more. Previously `dispatcher.ts` and
 * `services/index.ts` were described as "declaration-only tables"; they are
 * real application code and are fully inside the scan.
 */
export const SIZE_EXEMPT_FILES: ReadonlySet<string> = new Set<string>();

/** Hundreds of lines are tolerable, but thousand-line logic files are not. */
export const hardMaxLogicFileLines = 1000;
/** Absolute hard ceiling for any non-declarative logic file (zero legacy entries above 1500L). */
export const HARD_CAP_LOGIC_FILE_LINES = 1500;
/** Pure declarative data tables (translation dictionaries, icon/SVG catalogs) are data, not business logic. */
export const DECLARATIVE_DATA_FILE_RE =
  /(?:^|\/)locales\/|(?:^|\/)(?:SiteBrandIcons|BrandIcons)\.tsx$/;
/**
 * Cyclomatic-complexity ratchet (OPT-02). Functions above this score are counted into an
 * only-decreasing ceiling so a 70-96 score god-function can never reappear unnoticed.
 */
export const MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 35;
/** Absolute hard ceiling for cyclomatic complexity across every function (zero legacy entries > 60). */
export const HARD_CAP_CC = 60;
/** Frozen zero-slack cap on `as never` escapes (third-party adapter sites). */
export const MAX_AS_NEVER_ESCAPES = 3;
export const MAX_MOBILE_ROUTE_SHELL_LINES = 220;
export const MOBILE_ROUTE_SHELL_PREFIX = "apps/mobile/app/";

/**
 * Frozen legacy functions between MAX_FUNCTION_CYCLOMATIC_COMPLEXITY (35) and HARD_CAP_CC (60),
 * measured on main@8fb7a264. May only shrink; never add entries or let any function exceed HARD_CAP_CC.
 */
export const LEGACY_HIGH_COMPLEXITY_FREEZE_LIST: ReadonlySet<string> = new Set<string>([
  "apps/server/src/realtime/scope-filter.ts::isEventVisibleToScope",
  "packages/ui/src/icons/SiteBrandIcons.tsx::renderBrandPaths",
  "apps/mobile/src/test-utils/rn-mock-project-routes.ts::handleMockSpaceAndProjectRoutes",
  "apps/server/src/services/ingest/feed-parser.ts::extractFeedEntries",
  "packages/core/src/markdown/inline-tokenizer.ts::tokenizeInlineMarkdown",
  "apps/server/src/mcp/resolvers.ts::executeUpsertDocument",
  "packages/db/src/repositories/sqlite/scope-pushdown.ts::buildEntityScopeConditions",
  "packages/core/src/projections/library-projection.ts::projectLibraryDocuments",
  "packages/sync-engine/src/core/memory-query-evaluator.ts::readScalarValue",
  "apps/mobile/src/shell/deep-link-mapper.ts::mapParsedRouteToShellAction",
  "apps/server/src/lib/trust.ts::inferProvenanceTrustTier",
  "packages/db/src/repositories/sqlite/sync-hydrate-core.ts::loadAllowedTargetRoots",
  "packages/core/src/markdown/parse-once.ts::walkNodeForDocumentSignals",
  "apps/server/src/lib/context-pack-assembler.ts::assembleContextPack",
  "apps/web/src/features/sync/WebSyncProvider.tsx::syncConnectivitySignals",
  "packages/editor-host/vite.config.ts::resolveMobileEditorChunk",
  "packages/editor/src/article/article-editor/article-commands.ts::executeArticleEditorCommand",
  "apps/clipper/src/core/clip-sync.ts::syncClipPage",
  "apps/server/src/services/import/parsers/readwise.ts::parseReadwiseCsv",
  "apps/web/src/features/inbox/inbox-engine-collectors.ts::collectTerminalAndAttentionBindings",
  "scripts/run-tests-parallel.ts::mergeLcovFiles",
]);

/** Benign technical tokens that legitimately carry CJK glyphs. */
export const CJK_BENIGN_TOKEN_ALLOWLIST: ReadonlySet<string> = new Set([
  "zh-CN",
  "zh_CN",
  "中文字体",
  "微软雅黑",
  "宋体",
  "仿宋",
  "黑体",
  "PingFang SC",
  "Microsoft YaHei",
]);

/**
 * Measured after the Wave R3-A convergence (mobile canvas host split + template i18n migration).
 * Original 6 keys remain frozen untouched; `intentionalFallbackCatches` is added monotonically
 * to block any new free-text fallback marker comment without touching old baselines.
 */
export interface HealthRatchetCeilings {
  readonly giantLogicFiles: number;
  readonly silentCatches: number;
  readonly hardcodedCjkStrings: number;
  readonly typeAssertionEscapes: number;
  readonly highComplexityFunctions: number;
  readonly maxCyclomaticComplexity: number;
  readonly intentionalFallbackCatches: number;
  readonly jsonParseAs: number;
  readonly nestedTernaries: number;
  readonly domainFallbackHits: number;
  readonly displayFallbackHits: number;
  readonly residualFallbackHits: number;
  readonly loggedOnlyCatches: number;
  readonly eslintDisableDirectives: number;
  readonly allowlistEntries: number;
  readonly allowlistHits: number;
}

export const HEALTH_RATCHET_CEILINGS: HealthRatchetCeilings = {
  giantLogicFiles: 0,
  // Tightened with zero slack from the live measurement (200 -> 165).
  silentCatches: 165,
  // 97 = 68 pre-existing `.ts` literals + 29 `.tsx` UI literals that the old `.ts`-only CJK
  // audit could not even see (DEF-11). Coverage expansion, not a regression: the ceiling is frozen
  // at the newly measured value and may only ever decrease.
  hardcodedCjkStrings: 97,
  // Tightened with zero slack from the live measurement (297 -> 246).
  typeAssertionEscapes: 246,
  // OPT-02: functions scoring > 35 and the repo-wide worst score, tightened after decomposing
  // outline-diff-ops (66), deep-link (63), inline-tokenizer (59), isSafeRegexPattern (29),
  // and removing library-keyboard.ts::processLibraryKeyDown in the TanStack Hotkeys migration.
  highComplexityFunctions: 21,
  maxCyclomaticComplexity: 49,
  // main@8fb7a264 had 326 raw matches (325 AST comments + 1 regex literal in this file);
  // Stage 1.1 removed 1 comment in check-artifacts.ts, leaving 324 live AST comment matches.
  // Pinned with zero slack: any single new free-text fallback marker comment fails closed.
  intentionalFallbackCatches: 324,
  // Wave 0b locked baselines (anchored at tag `code-smell-w0-budgets` in check-ratchet-lock.ts).
  jsonParseAs: 43,
  nestedTernaries: 458,
  domainFallbackHits: 987,
  displayFallbackHits: 661,
  residualFallbackHits: 777,
  loggedOnlyCatches: 96,
  eslintDisableDirectives: 19,
  allowlistEntries: 0,
  allowlistHits: 0,
} as const;

export interface HealthReport {
  readonly sourceFiles: number;
  readonly sourceLines: number;
  readonly workspaces: readonly string[];
  readonly staleExemptFiles: readonly string[];
  readonly giantLogicFiles: readonly Finding[];
  readonly hardCapLogicFiles: readonly Finding[];
  readonly oversizedMobileRouteShells: readonly Finding[];
  readonly silentCatches: readonly Finding[];
  readonly intentionalFallbackCatches: readonly Finding[];
  readonly hardcodedCjkStrings: readonly Finding[];
  readonly typeAssertionEscapes: readonly Finding[];
  readonly asNeverEscapes: readonly Finding[];
  /** Highest function cyclomatic score in the repo. */
  readonly maxCyclomaticComplexity: number;
  /** Functions above `MAX_FUNCTION_CYCLOMATIC_COMPLEXITY`; `lines` carries the score. */
  readonly highComplexityFunctions: readonly Finding[];
  /** Functions above `HARD_CAP_CC`; `lines` carries the score. */
  readonly hardCapComplexityFunctions: readonly Finding[];
  readonly jsonParseAs: readonly Finding[];
  readonly nestedTernaries: readonly Finding[];
  readonly domainFallbackHits: readonly Finding[];
  readonly displayFallbackHits: readonly Finding[];
  readonly residualFallbackHits: readonly Finding[];
  readonly loggedOnlyCatches: readonly Finding[];
  readonly eslintDisableDirectives: number;
  readonly allowlistEntries: number;
  readonly allowlistHits: number;
  readonly allowlistViolations: readonly string[];
}

export interface StrictFrontendAuditResult {
  readonly passed: boolean;
  readonly giantLogicFiles: readonly Finding[];
  readonly oversizedMobileRouteShells: readonly Finding[];
  readonly diagnostics: readonly string[];
}

export interface HealthRatchetAuditResult {
  readonly passed: boolean;
  readonly zeroToleranceDiagnostics: readonly string[];
  readonly ratchetDiagnostics: readonly string[];
  readonly diagnostics: readonly string[];
  readonly ceilings: HealthRatchetCeilings;
}

export function isCjkAuditTarget(relPath: string): boolean {
  return isCjkAuditTargetForRoots(relPath, WORKSPACE_ROOTS);
}

const MEASURE_THRESHOLDS = {
  workspaceRoots: WORKSPACE_ROOTS,
  maxFunctionCyclomaticComplexity: MAX_FUNCTION_CYCLOMATIC_COMPLEXITY,
  hardCapCc: HARD_CAP_CC,
  cjkBenignTokenAllowlist: CJK_BENIGN_TOKEN_ALLOWLIST,
} as const;

export function buildHealthReport(
  repoRoot: string = REPO_ROOT,
  exemptFiles: ReadonlySet<string> = SIZE_EXEMPT_FILES,
): HealthReport {
  const files = walkFiles(SCAN_DIRS, {
    rootDir: repoRoot,
    extensions: SOURCE_EXTENSIONS,
    extraIgnoreDirs: ["locales"],
    excludeTestFiles: true,
    excludeDeclarations: true,
  });

  const staleExemptFiles =
    resolve(repoRoot) === REPO_ROOT
      ? [...exemptFiles].filter((rel) => !existsSync(resolve(repoRoot, rel))).sort()
      : [];

  const giantLogicFiles: Finding[] = [];
  const hardCapLogicFiles: Finding[] = [];
  const oversizedMobileRouteShells: Finding[] = [];
  const silentCatches: Finding[] = [];
  const intentionalFallbackCatches: Finding[] = [];
  const hardcodedCjkStrings: Finding[] = [];
  const typeAssertionEscapes: Finding[] = [];
  const asNeverEscapes: Finding[] = [];
  const highComplexityFunctions: Finding[] = [];
  const hardCapComplexityFunctions: Finding[] = [];
  let maxCyclomaticComplexity = 1;
  let sourceLines = 0;

  for (const file of files) {
    const relPath = normalizePosixPath(relative(repoRoot, file));
    const text = readFileSync(file, "utf8");
    sourceLines += text.split("\n").length;

    if (text.length > 0) {
      const lineCount = text.split("\n").length;
      if (!exemptFiles.has(relPath) && !DECLARATIVE_DATA_FILE_RE.test(relPath)) {
        if (lineCount > hardMaxLogicFileLines) {
          giantLogicFiles.push({ file: relPath, lines: lineCount });
        }
        if (lineCount > HARD_CAP_LOGIC_FILE_LINES) {
          hardCapLogicFiles.push({ file: relPath, lines: lineCount });
        }
      }
      if (
        relPath.startsWith(MOBILE_ROUTE_SHELL_PREFIX) &&
        lineCount > MAX_MOBILE_ROUTE_SHELL_LINES
      ) {
        oversizedMobileRouteShells.push({ file: relPath, lines: lineCount });
      }
      const measured = measureHealthFile(relPath, text, repoRoot, MEASURE_THRESHOLDS);
      silentCatches.push(...measured.silentCatches);
      intentionalFallbackCatches.push(...measured.intentionalFallbackCatches);
      hardcodedCjkStrings.push(...measured.cjkStrings);
      typeAssertionEscapes.push(...measured.assertionEscapes);
      asNeverEscapes.push(...measured.asNeverEscapes);
      highComplexityFunctions.push(...measured.highComplexity);
      hardCapComplexityFunctions.push(...measured.hardCapComplexity);
      if (measured.maxComplexity > maxCyclomaticComplexity) {
        maxCyclomaticComplexity = measured.maxComplexity;
      }
    }
  }

  const smellReport = scanCodeSmellRepo(repoRoot);
  const toFindings = (hits: readonly { readonly file: string; readonly line: number; readonly detail: string }[]): Finding[] =>
    hits
      .map((h) => ({ file: h.file, name: h.detail, lines: h.line }))
      .sort((a, b) => a.file.localeCompare(b.file) || a.lines - b.lines);

  return {
    sourceFiles: files.length,
    sourceLines,
    workspaces: listWorkspaces(repoRoot, WORKSPACE_ROOTS),
    staleExemptFiles,
    giantLogicFiles: giantLogicFiles.sort((a, b) => b.lines - a.lines),
    hardCapLogicFiles: hardCapLogicFiles.sort((a, b) => b.lines - a.lines),
    oversizedMobileRouteShells: oversizedMobileRouteShells.sort((a, b) => b.lines - a.lines),
    silentCatches: silentCatches.sort((a, b) => a.file.localeCompare(b.file) || a.lines - b.lines),
    intentionalFallbackCatches: intentionalFallbackCatches.sort(
      (a, b) => a.file.localeCompare(b.file) || a.lines - b.lines,
    ),
    hardcodedCjkStrings: hardcodedCjkStrings.sort(
      (a, b) => a.file.localeCompare(b.file) || a.lines - b.lines,
    ),
    typeAssertionEscapes: typeAssertionEscapes.sort(
      (a, b) => a.file.localeCompare(b.file) || a.lines - b.lines,
    ),
    asNeverEscapes: asNeverEscapes.sort((a, b) => a.file.localeCompare(b.file) || a.lines - b.lines),
    maxCyclomaticComplexity,
    highComplexityFunctions: highComplexityFunctions.sort((a, b) => b.lines - a.lines),
    hardCapComplexityFunctions: hardCapComplexityFunctions.sort((a, b) => b.lines - a.lines),
    jsonParseAs: toFindings(smellReport.jsonParseAs),
    nestedTernaries: toFindings(smellReport.nestedTernaries),
    domainFallbackHits: toFindings(smellReport.domainFallbackHits),
    displayFallbackHits: toFindings(smellReport.displayFallbackHits),
    residualFallbackHits: toFindings(smellReport.residualFallbackHits),
    loggedOnlyCatches: toFindings(smellReport.loggedOnlyCatches),
    eslintDisableDirectives: smellReport.eslintDisableDirectives,
    allowlistEntries: smellReport.allowlistEntries,
    allowlistHits: smellReport.allowlistHits,
    allowlistViolations: smellReport.allowlistViolations,
  };
}

function printSummary(report: HealthReport): void {
  const { staleExemptFiles } = report;
  console.log("Inkade code health");
  console.log("──────────────────");
  console.log(
    `source: ${report.sourceFiles} files / ${report.sourceLines} lines (${report.workspaces.length} workspaces; tests & locales excluded)`,
  );
  if (staleExemptFiles.length > 0) {
    console.log(`stale SIZE_EXEMPT_FILES: ${staleExemptFiles.join(", ")}`);
  }
  console.log("");
  const ratchetLine = (label: string, value: number, ceiling: number) =>
    `${label}: ${value} (ratchet ceiling ${ceiling}${value > ceiling ? " — REGRESSION" : ""})`;
  console.log(
    ratchetLine(
      `logic files > ${hardMaxLogicFileLines}L (hard cap ${HARD_CAP_LOGIC_FILE_LINES}L; declarative data exempt)`,
      report.giantLogicFiles.length,
      HEALTH_RATCHET_CEILINGS.giantLogicFiles,
    ),
  );
  for (const finding of report.giantLogicFiles) console.log(`  ${finding.lines}L  ${finding.file}`);
  console.log(
    ratchetLine(
      `mobile route shells > ${MAX_MOBILE_ROUTE_SHELL_LINES}L`,
      report.oversizedMobileRouteShells.length,
      0,
    ),
  );
  console.log("");
  console.log(
    ratchetLine("silent catch { return … }", report.silentCatches.length, HEALTH_RATCHET_CEILINGS.silentCatches),
  );
  console.log(
    ratchetLine(
      "intentional-fallback: comments",
      report.intentionalFallbackCatches.length,
      HEALTH_RATCHET_CEILINGS.intentionalFallbackCatches,
    ),
  );
  console.log(
    ratchetLine(
      "hardcoded CJK prompts (.ts/.tsx)",
      report.hardcodedCjkStrings.length,
      HEALTH_RATCHET_CEILINGS.hardcodedCjkStrings,
    ),
  );
  console.log(
    ratchetLine(
      "type assertion escapes (as unknown as / !)",
      report.typeAssertionEscapes.length,
      HEALTH_RATCHET_CEILINGS.typeAssertionEscapes,
    ),
  );
  console.log(ratchetLine("as never escapes", report.asNeverEscapes.length, MAX_AS_NEVER_ESCAPES));
  console.log(
    ratchetLine(
      `functions with cyclomatic complexity > ${MAX_FUNCTION_CYCLOMATIC_COMPLEXITY}`,
      report.highComplexityFunctions.length,
      HEALTH_RATCHET_CEILINGS.highComplexityFunctions,
    ) +
      ` [max ${report.maxCyclomaticComplexity} / ceiling ${HEALTH_RATCHET_CEILINGS.maxCyclomaticComplexity}; hard cap ${HARD_CAP_CC}]`,
  );
  for (const finding of report.highComplexityFunctions.slice(0, 10)) {
    console.log(`  complexity ${finding.lines}  ${finding.file} :: ${finding.name}`);
  }
  console.log(ratchetLine("JSON.parse(...) as T", report.jsonParseAs.length, HEALTH_RATCHET_CEILINGS.jsonParseAs));
  console.log(ratchetLine("nested ternaries (prod+scripts)", report.nestedTernaries.length, HEALTH_RATCHET_CEILINGS.nestedTernaries));
  console.log(ratchetLine("fallback hits (domain)", report.domainFallbackHits.length, HEALTH_RATCHET_CEILINGS.domainFallbackHits));
  console.log(ratchetLine("fallback hits (display)", report.displayFallbackHits.length, HEALTH_RATCHET_CEILINGS.displayFallbackHits));
  console.log(ratchetLine("fallback hits (residual)", report.residualFallbackHits.length, HEALTH_RATCHET_CEILINGS.residualFallbackHits));
  console.log(ratchetLine("logged-only catches", report.loggedOnlyCatches.length, HEALTH_RATCHET_CEILINGS.loggedOnlyCatches));
  console.log(ratchetLine("eslint-disable directives (non-test)", report.eslintDisableDirectives, HEALTH_RATCHET_CEILINGS.eslintDisableDirectives));
  console.log(ratchetLine("code-smell allowlist entries/hits", report.allowlistEntries, HEALTH_RATCHET_CEILINGS.allowlistEntries) + ` [hits ${report.allowlistHits}/${HEALTH_RATCHET_CEILINGS.allowlistHits}]`);
}

export function auditStrictFrontendHealth(report: HealthReport): StrictFrontendAuditResult {
  const diagnostics: string[] = [];
  for (const f of report.giantLogicFiles) {
    diagnostics.push(
      `[giant-logic-file >${hardMaxLogicFileLines}L] ${f.file} (${f.lines}L) — split into cohesive modules <= ${hardMaxLogicFileLines}L.`,
    );
  }
  for (const f of report.oversizedMobileRouteShells) {
    diagnostics.push(
      `[mobile-route-shell >${MAX_MOBILE_ROUTE_SHELL_LINES}L] ${f.file} (${f.lines}L) — keep apps/mobile/app route shells <= ${MAX_MOBILE_ROUTE_SHELL_LINES}L by delegating logic to apps/mobile/src/features/.`,
    );
  }
  return {
    passed: diagnostics.length === 0,
    giantLogicFiles: report.giantLogicFiles,
    oversizedMobileRouteShells: report.oversizedMobileRouteShells,
    diagnostics,
  };
}

export const CEILING_METRICS = [
  "giantLogicFiles",
  "silentCatches",
  "hardcodedCjkStrings",
  "typeAssertionEscapes",
  "highComplexityFunctions",
  "intentionalFallbackCatches",
  "jsonParseAs",
  "nestedTernaries",
  "domainFallbackHits",
  "displayFallbackHits",
  "residualFallbackHits",
  "loggedOnlyCatches",
] as const;

const SCALAR_CEILING_KEYS = [
  "maxCyclomaticComplexity",
  "eslintDisableDirectives",
  "allowlistEntries",
  "allowlistHits",
] as const;

const ALL_CEILING_KEYS = [...CEILING_METRICS, ...SCALAR_CEILING_KEYS] as const;

export function parseHealthRatchetCeilingsFromSource(sourceText: string): HealthRatchetCeilings {
  const parsed = readHealthRatchetCeilingsObject(sourceText);
  const getMetric = (key: keyof HealthRatchetCeilings): number => {
    const val = parsed[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new Error(`Missing or non-numeric HEALTH_RATCHET_CEILINGS.${key} in source`);
    }
    return val;
  };
  return {
    giantLogicFiles: getMetric("giantLogicFiles"),
    silentCatches: getMetric("silentCatches"),
    hardcodedCjkStrings: getMetric("hardcodedCjkStrings"),
    typeAssertionEscapes: getMetric("typeAssertionEscapes"),
    highComplexityFunctions: getMetric("highComplexityFunctions"),
    maxCyclomaticComplexity: getMetric("maxCyclomaticComplexity"),
    intentionalFallbackCatches: getMetric("intentionalFallbackCatches"),
    jsonParseAs: getMetric("jsonParseAs"),
    nestedTernaries: getMetric("nestedTernaries"),
    domainFallbackHits: getMetric("domainFallbackHits"),
    displayFallbackHits: getMetric("displayFallbackHits"),
    residualFallbackHits: getMetric("residualFallbackHits"),
    loggedOnlyCatches: getMetric("loggedOnlyCatches"),
    eslintDisableDirectives: getMetric("eslintDisableDirectives"),
    allowlistEntries: getMetric("allowlistEntries"),
    allowlistHits: getMetric("allowlistHits"),
  };
}

export function parseBaseHealthRatchetCeilingsFromSource(
  sourceText: string,
): Partial<HealthRatchetCeilings> {
  const parsed = readHealthRatchetCeilingsObject(sourceText);
  const result: Partial<Record<keyof HealthRatchetCeilings, number>> = {};
  for (const key of ALL_CEILING_KEYS) {
    const val = parsed[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      result[key] = val;
    }
  }
  return result;
}

export function auditCeilingRegression(
  base: Partial<HealthRatchetCeilings>,
  current: HealthRatchetCeilings,
): readonly string[] {
  return ALL_CEILING_KEYS.flatMap((key) => {
    const baseVal = base[key];
    if (typeof baseVal !== "number" || !Number.isFinite(baseVal)) return [];
    return current[key] > baseVal
      ? [`HEALTH_RATCHET_CEILINGS.${key} increased from ${baseVal} to ${current[key]} (+${current[key] - baseVal})`]
      : [];
  });
}

function assertNoCeilingIncrease(baseRef: string, quietJson: boolean): void {
  const gitRes = spawnSync("git", ["show", `${baseRef}:scripts/check-code-health.ts`], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (gitRes.status !== 0 || !gitRes.stdout) {
    console.error(
      `[check:health] FAIL: unable to read scripts/check-code-health.ts from "${baseRef}": ${gitRes.stderr.trim()}`,
    );
    process.exit(1);
  }
  const regressions = auditCeilingRegression(
    parseBaseHealthRatchetCeilingsFromSource(gitRes.stdout),
    HEALTH_RATCHET_CEILINGS,
  );
  if (regressions.length > 0) {
    reportHealthFailures(`code health ceiling increase against ${baseRef}`, regressions);
    process.exit(1);
  }
  if (!quietJson) console.log(`[check:health] ceiling increase check passed against ${baseRef}.`);
}

export function auditHealthRatchet(
  report: HealthReport,
  ceilings: HealthRatchetCeilings = HEALTH_RATCHET_CEILINGS,
  frozenHighComplexity: ReadonlySet<string> = LEGACY_HIGH_COMPLEXITY_FREEZE_LIST,
): HealthRatchetAuditResult {
  const zeroToleranceDiagnostics = [...auditStrictFrontendHealth(report).diagnostics];
  if (report.staleExemptFiles.length > 0) {
    zeroToleranceDiagnostics.push(
      `staleExemptFiles=${report.staleExemptFiles.length} (${report.staleExemptFiles.join(", ")})`,
    );
  }
  for (const violation of report.allowlistViolations) {
    zeroToleranceDiagnostics.push(violation);
  }
  for (const f of report.hardCapLogicFiles) {
    zeroToleranceDiagnostics.push(
      `[hard-cap-logic-file >${HARD_CAP_LOGIC_FILE_LINES}L] ${f.file} (${f.lines}L) exceeds absolute hard cap ${HARD_CAP_LOGIC_FILE_LINES}L.`,
    );
  }
  for (const f of report.hardCapComplexityFunctions) {
    zeroToleranceDiagnostics.push(
      `[hard-cap-cc >${HARD_CAP_CC}] ${f.file} :: ${f.name} (CC=${f.lines}) exceeds absolute hard cap ${HARD_CAP_CC}.`,
    );
  }
  const liveHighComplexityKeys = new Set<string>();
  for (const f of report.highComplexityFunctions) {
    const freezeKey = `${f.file}::${f.name ?? "<anonymous>"}`;
    liveHighComplexityKeys.add(freezeKey);
    if (!frozenHighComplexity.has(freezeKey)) {
      zeroToleranceDiagnostics.push(
        `[unfrozen-high-cc >${MAX_FUNCTION_CYCLOMATIC_COMPLEXITY}] ${freezeKey} (CC=${f.lines}) is not in LEGACY_HIGH_COMPLEXITY_FREEZE_LIST — decompose it to <= ${MAX_FUNCTION_CYCLOMATIC_COMPLEXITY}.`,
      );
    }
  }
  for (const freezeKey of [...frozenHighComplexity].sort()) {
    if (!liveHighComplexityKeys.has(freezeKey)) {
      zeroToleranceDiagnostics.push(
        `[stale-freeze-entry] ${freezeKey} in LEGACY_HIGH_COMPLEXITY_FREEZE_LIST is no longer above CC ${MAX_FUNCTION_CYCLOMATIC_COMPLEXITY} — remove it to tighten the ratchet.`,
      );
    }
  }
  const ratchetDiagnostics: string[] = [];
  for (const metric of CEILING_METRICS) {
    const ceiling = ceilings[metric];
    if (!Number.isInteger(ceiling) || ceiling < 0) {
      ratchetDiagnostics.push(`invalid ratchet ceiling ${metric}=${String(ceiling)}`);
      continue;
    }
    const count = report[metric].length;
    if (count > ceiling) {
      ratchetDiagnostics.push(
        `${metric}=${count} exceeds ratchet ceiling ${ceiling} (+${count - ceiling})`,
      );
    }
  }
  for (const scalarKey of SCALAR_CEILING_KEYS) {
    const ceiling = ceilings[scalarKey];
    const value = report[scalarKey];
    if (!Number.isInteger(ceiling) || ceiling < 0) {
      ratchetDiagnostics.push(`invalid ratchet ceiling ${scalarKey}=${String(ceiling)}`);
    } else if (value > ceiling) {
      ratchetDiagnostics.push(`${scalarKey}=${value} exceeds ceiling ${ceiling} (+${value - ceiling})`);
    }
  }
  if (report.asNeverEscapes.length > MAX_AS_NEVER_ESCAPES) {
    ratchetDiagnostics.push(
      `asNeverEscapes=${report.asNeverEscapes.length} exceeds cap ${MAX_AS_NEVER_ESCAPES} (+${report.asNeverEscapes.length - MAX_AS_NEVER_ESCAPES})`,
    );
  }
  const diagnostics = [...zeroToleranceDiagnostics, ...ratchetDiagnostics];
  return {
    passed: diagnostics.length === 0,
    zeroToleranceDiagnostics,
    ratchetDiagnostics,
    diagnostics,
    ceilings,
  };
}

function main(): void {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const report = buildHealthReport();
  const strictFrontendMode = args.has("--strict-frontend");
  const strictMode = args.has("--strict");
  if (args.has("--json")) console.log(JSON.stringify(report, null, 2));
  else if (!strictFrontendMode || strictMode) printSummary(report);

  if (args.has("--assert-no-ceiling-increase")) {
    assertNoCeilingIncrease(parseBaseRefArg(argv), args.has("--json"));
  }
  if (strictFrontendMode || strictMode) {
    const strictFrontend = auditStrictFrontendHealth(report);
    if (!strictFrontend.passed) {
      reportHealthFailures("code health --strict-frontend", strictFrontend.diagnostics);
      process.exit(1);
    }
    if (!strictMode && !args.has("--json")) {
      console.log(
        `[check:health:strict] PASS: 0 logic files > ${hardMaxLogicFileLines}L and all ${MOBILE_ROUTE_SHELL_PREFIX}* route shells <= ${MAX_MOBILE_ROUTE_SHELL_LINES}L.`,
      );
    }
  }
  if (strictMode) {
    const ratchet = auditHealthRatchet(report);
    if (!ratchet.passed) {
      reportHealthFailures("code health --strict ratchet", ratchet.diagnostics);
      process.exit(1);
    }
    if (!args.has("--json")) {
      console.log(
        `[check:health:strict] PASS: ${report.workspaces.length} workspaces inside only-decreasing ceilings (${CEILING_METRICS.map((m) => `${m}=${report[m].length}/${ratchet.ceilings[m]}`).join(", ")}, asNeverEscapes=${report.asNeverEscapes.length}/${MAX_AS_NEVER_ESCAPES}).`,
      );
    }
  }
}

if (import.meta.main) main();
