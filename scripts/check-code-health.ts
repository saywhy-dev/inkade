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
 * only-decreasing ceilings in HEALTH_RATCHET_CEILINGS, plus MAX_AS_NEVER_ESCAPES = 1,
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
import { auditMobileNativeSecurity } from "./lib/code-hygiene-guards.ts";
import { scanCodeSmellRepo } from "./lib/code-smell-metrics.ts";

export { EXPECTED_ERROR_REASON_CODES, cyclomaticComplexity };
export type { Finding };

const REPO_ROOT = resolve(import.meta.dir, "..");
export const WORKSPACE_ROOTS = ["packages", "apps"] as const;
const SCAN_DIRS = [...WORKSPACE_ROOTS, "scripts"] as const;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".js", ".mts", ".cts"] as const;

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
export const MAX_AS_NEVER_ESCAPES = 1;
/**
 * Standalone zero-slack monotonic cap on empty/silent `.catch(...)` fallbacks (including
 * `undefined`, `null`, `void 0`, `[]`, `{}`, `0`, `false`, `""`). Enforced independently from
 * `HEALTH_RATCHET_CEILINGS` / `NEW_KEY_BUDGETS` because the pinned prep commit `8202060e` freezes
 * the exact key set of both tables.
 */
export const MAX_DOT_CATCH_EMPTY = 159;
export const MAX_EXPECTED_ERROR_CALLS = 250;
export const MAX_EXPECTED_ERROR_BY_REASON: Readonly<Record<string, number>> = {
  abort_cancelled: 3,
  cleanup_best_effort: 69,
  network_offline: 9,
  not_found: 8,
  optimistic_secondary: 25,
  parse_invalid: 68,
  storage_quota: 1,
  storage_unavailable: 20,
  stream_closed: 30,
  unsupported_platform: 17,
} as const;
export const MAX_DOT_CATCH_UNRESOLVED = 98;
export const MAX_UNHANDLED_CATCHES = 513;
export const MAX_AS_ANY_ESCAPES = 0;
export const MAX_PAREN_AS_UNKNOWN_AS = 0;
export const MAX_TS_COMMENT_DIRECTIVES = 0;
export const MAX_WORKAROUND_TERNARIES = 170;
export const MAX_OR_EMPTY_COLLECTION_FALLBACKS = 35;
export const MAX_STRICT_NESTED_TERNARIES = 559;
export const MAX_CJK_TEMPLATE_LITERALS = 32;
export const MAX_HIGH_COMPLEXITY_INLINE_CALLBACKS = 14;
export const MAX_INLINE_CALLBACK_CC = 72;
export const MAX_FUNCTIONS_OVER_250_LINES = 125;
export const MAX_FORBIDDEN_MATH_RANDOM = 0;
export const MAX_INLINE_REPLICA_READERS = 0;
export const MAX_MOBILE_ROUTE_SHELL_LINES = 220;
export const MOBILE_ROUTE_SHELL_PREFIX = "apps/mobile/app/";

/**
 * Frozen legacy functions between MAX_FUNCTION_CYCLOMATIC_COMPLEXITY (35) and HARD_CAP_CC (60),
 * measured on main@8fb7a264. May only shrink; never add entries or let any function exceed HARD_CAP_CC.
 */
export const LEGACY_HIGH_COMPLEXITY_FREEZE_LIST: ReadonlySet<string> = new Set<string>();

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
  // Tightened with zero slack from the live measurement (165 -> 147).
  silentCatches: 147,
  // Tightened from 97 -> 95 (covers both .ts and .tsx CJK UI literals).
  hardcodedCjkStrings: 95,
  // Tightened with zero slack from the live measurement (246 -> 221).
  typeAssertionEscapes: 221,
  // OPT-02: functions scoring > 35 and the repo-wide worst score, tightened to zero after
  // decomposing all legacy high-CC functions (11 -> 0, max 40 -> 35).
  highComplexityFunctions: 0,
  maxCyclomaticComplexity: 35,
  // Tightened with zero slack from 260 -> 251 (AST free-text fallback marker comments).
  intentionalFallbackCatches: 251,
  // Live ceilings can tighten below the independent prep budgets (check-ratchet-lock.ts).
  jsonParseAs: 2,
  nestedTernaries: 434,
  domainFallbackHits: 985,
  displayFallbackHits: 651,
  residualFallbackHits: 770,
  loggedOnlyCatches: 93,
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
  readonly expectedErrorCalls: readonly Finding[];
  readonly expectedErrorByReason: Readonly<Record<string, number>>;
  readonly dotCatchUnresolved: readonly Finding[];
  readonly unhandledCatches: readonly Finding[];
  readonly hardcodedCjkStrings: readonly Finding[];
  readonly cjkTemplateLiterals: readonly Finding[];
  readonly typeAssertionEscapes: readonly Finding[];
  readonly asNeverEscapes: readonly Finding[];
  readonly asAnyEscapes: readonly Finding[];
  readonly parenAsUnknownAs: readonly Finding[];
  readonly tsCommentDirectives: readonly Finding[];
  /** Highest function cyclomatic score in the repo. */
  readonly maxCyclomaticComplexity: number;
  /** Functions above `MAX_FUNCTION_CYCLOMATIC_COMPLEXITY`; `lines` carries the score. */
  readonly highComplexityFunctions: readonly Finding[];
  /** Functions above `HARD_CAP_CC`; `lines` carries the score. */
  readonly hardCapComplexityFunctions: readonly Finding[];
  readonly highComplexityInlineCallbacks: readonly Finding[];
  readonly maxInlineCallbackComplexity: number;
  readonly oversizedFunctions250: readonly Finding[];
  readonly forbiddenMathRandom: readonly Finding[];
  readonly inlineReplicaReaders: readonly Finding[];
  readonly mobileNativeSecurityViolations: readonly Finding[];
  readonly jsonParseAs: readonly Finding[];
  readonly nestedTernaries: readonly Finding[];
  readonly strictNestedTernaries: readonly Finding[];
  readonly workaroundTernaries: readonly Finding[];
  readonly orEmptyCollectionFallbacks: readonly Finding[];
  readonly domainFallbackHits: readonly Finding[];
  readonly displayFallbackHits: readonly Finding[];
  readonly residualFallbackHits: readonly Finding[];
  readonly loggedOnlyCatches: readonly Finding[];
  readonly dotCatchEmpty: number;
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
  const expectedErrorCalls: Finding[] = [];
  const expectedErrorByReason: Record<string, number> = {};
  const dotCatchUnresolved: Finding[] = [];
  const unhandledCatches: Finding[] = [];
  const hardcodedCjkStrings: Finding[] = [];
  const cjkTemplateLiterals: Finding[] = [];
  const typeAssertionEscapes: Finding[] = [];
  const asNeverEscapes: Finding[] = [];
  const asAnyEscapes: Finding[] = [];
  const parenAsUnknownAs: Finding[] = [];
  const tsCommentDirectives: Finding[] = [];
  const highComplexityFunctions: Finding[] = [];
  const hardCapComplexityFunctions: Finding[] = [];
  const highComplexityInlineCallbacks: Finding[] = [];
  const oversizedFunctions250: Finding[] = [];
  const forbiddenMathRandom: Finding[] = [];
  const inlineReplicaReaders: Finding[] = [];
  let maxCyclomaticComplexity = 1;
  let maxInlineCallbackComplexity = 1;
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
      expectedErrorCalls.push(...measured.expectedErrorCalls);
      for (const call of measured.expectedErrorCalls) {
        const reason = call.name ?? "unknown";
        expectedErrorByReason[reason] = (expectedErrorByReason[reason] ?? 0) + 1;
      }
      dotCatchUnresolved.push(...measured.dotCatchUnresolved);
      unhandledCatches.push(...measured.unhandledCatches);
      hardcodedCjkStrings.push(...measured.cjkStrings);
      cjkTemplateLiterals.push(...measured.cjkTemplateLiterals);
      typeAssertionEscapes.push(...measured.assertionEscapes);
      asNeverEscapes.push(...measured.asNeverEscapes);
      asAnyEscapes.push(...measured.asAnyEscapes);
      parenAsUnknownAs.push(...measured.parenAsUnknownAs);
      tsCommentDirectives.push(...measured.tsCommentDirectives);
      highComplexityFunctions.push(...measured.highComplexity);
      hardCapComplexityFunctions.push(...measured.hardCapComplexity);
      highComplexityInlineCallbacks.push(...measured.highComplexityInlineCallbacks);
      oversizedFunctions250.push(...measured.oversizedFunctions250);
      forbiddenMathRandom.push(...measured.forbiddenMathRandom);
      inlineReplicaReaders.push(...measured.inlineReplicaReaders);
      if (measured.maxComplexity > maxCyclomaticComplexity) {
        maxCyclomaticComplexity = measured.maxComplexity;
      }
      if (measured.maxInlineCallbackComplexity > maxInlineCallbackComplexity) {
        maxInlineCallbackComplexity = measured.maxInlineCallbackComplexity;
      }
    }
  }

  const smellReport = scanCodeSmellRepo(repoRoot);
  const mobileNativeSecurityViolations = auditMobileNativeSecurity(repoRoot);
  const toFindings = (hits: typeof smellReport.jsonParseAs): Finding[] =>
    hits
      .map((h) => ({ file: h.file, name: h.detail, lines: h.line, nodeFingerprint: h.nodeFingerprint }))
      .sort((a, b) => a.file.localeCompare(b.file) || a.lines - b.lines);

  const sortFindings = (items: Finding[]): Finding[] =>
    items.sort((a, b) => a.file.localeCompare(b.file) || a.lines - b.lines);

  return {
    sourceFiles: files.length,
    sourceLines,
    workspaces: listWorkspaces(repoRoot, WORKSPACE_ROOTS),
    staleExemptFiles,
    giantLogicFiles: giantLogicFiles.sort((a, b) => b.lines - a.lines),
    hardCapLogicFiles: hardCapLogicFiles.sort((a, b) => b.lines - a.lines),
    oversizedMobileRouteShells: oversizedMobileRouteShells.sort((a, b) => b.lines - a.lines),
    silentCatches: sortFindings(silentCatches),
    intentionalFallbackCatches: sortFindings(intentionalFallbackCatches),
    expectedErrorCalls: sortFindings(expectedErrorCalls),
    expectedErrorByReason: Object.fromEntries(
      Object.entries(expectedErrorByReason).sort(([a], [b]) => a.localeCompare(b)),
    ),
    dotCatchUnresolved: sortFindings(dotCatchUnresolved),
    unhandledCatches: sortFindings(unhandledCatches),
    hardcodedCjkStrings: sortFindings(hardcodedCjkStrings),
    cjkTemplateLiterals: sortFindings(cjkTemplateLiterals),
    typeAssertionEscapes: sortFindings(typeAssertionEscapes),
    asNeverEscapes: sortFindings(asNeverEscapes),
    asAnyEscapes: sortFindings(asAnyEscapes),
    parenAsUnknownAs: sortFindings(parenAsUnknownAs),
    tsCommentDirectives: sortFindings(tsCommentDirectives),
    maxCyclomaticComplexity,
    highComplexityFunctions: highComplexityFunctions.sort((a, b) => b.lines - a.lines),
    hardCapComplexityFunctions: hardCapComplexityFunctions.sort((a, b) => b.lines - a.lines),
    highComplexityInlineCallbacks: highComplexityInlineCallbacks.sort((a, b) => b.lines - a.lines),
    maxInlineCallbackComplexity,
    oversizedFunctions250: oversizedFunctions250.sort((a, b) => b.lines - a.lines),
    forbiddenMathRandom: sortFindings(forbiddenMathRandom),
    inlineReplicaReaders: sortFindings(inlineReplicaReaders),
    mobileNativeSecurityViolations,
    jsonParseAs: toFindings(smellReport.jsonParseAs),
    nestedTernaries: toFindings(smellReport.nestedTernaries),
    strictNestedTernaries: toFindings(smellReport.strictNestedTernaries),
    workaroundTernaries: toFindings(smellReport.workaroundTernaries),
    orEmptyCollectionFallbacks: toFindings(smellReport.orEmptyCollectionFallbacks),
    domainFallbackHits: toFindings(smellReport.domainFallbackHits),
    displayFallbackHits: toFindings(smellReport.displayFallbackHits),
    residualFallbackHits: toFindings(smellReport.residualFallbackHits),
    loggedOnlyCatches: toFindings(smellReport.loggedOnlyCatches),
    dotCatchEmpty: smellReport.reportOnly.dotCatchEmpty,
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
  console.log(ratchetLine("empty .catch(() => …/[]/{}/0/false/\"\")", report.dotCatchEmpty, MAX_DOT_CATCH_EMPTY));
  console.log(ratchetLine("ignoreExpectedError() calls", report.expectedErrorCalls.length, MAX_EXPECTED_ERROR_CALLS));
  console.log(ratchetLine("unresolved .catch(...) handlers", report.dotCatchUnresolved.length, MAX_DOT_CATCH_UNRESOLVED));
  console.log(ratchetLine("unhandled catch blocks", report.unhandledCatches.length, MAX_UNHANDLED_CATCHES));
  console.log(ratchetLine("as any / <any> escapes", report.asAnyEscapes.length, MAX_AS_ANY_ESCAPES));
  console.log(ratchetLine("(x as unknown) as T escapes", report.parenAsUnknownAs.length, MAX_PAREN_AS_UNKNOWN_AS));
  console.log(ratchetLine("@ts-ignore/@ts-expect-error/@ts-nocheck", report.tsCommentDirectives.length, MAX_TS_COMMENT_DIRECTIVES));
  console.log(ratchetLine("strict nested ternaries", report.strictNestedTernaries.length, MAX_STRICT_NESTED_TERNARIES));
  console.log(ratchetLine("workaround ternaries (x?x:empty / typeof)", report.workaroundTernaries.length, MAX_WORKAROUND_TERNARIES));
  console.log(ratchetLine("|| [] / || {} fallbacks", report.orEmptyCollectionFallbacks.length, MAX_OR_EMPTY_COLLECTION_FALLBACKS));
  console.log(ratchetLine("hardcoded CJK template literals", report.cjkTemplateLiterals.length, MAX_CJK_TEMPLATE_LITERALS));
  console.log(ratchetLine("inline callbacks with CC > 35", report.highComplexityInlineCallbacks.length, MAX_HIGH_COMPLEXITY_INLINE_CALLBACKS) + ` [max ${report.maxInlineCallbackComplexity}/${MAX_INLINE_CALLBACK_CC}]`);
  console.log(ratchetLine("functions > 250 lines", report.oversizedFunctions250.length, MAX_FUNCTIONS_OVER_250_LINES));
  console.log(ratchetLine("forbidden Math.random references", report.forbiddenMathRandom.length, MAX_FORBIDDEN_MATH_RANDOM));
  console.log(ratchetLine("inline useLocalVaultReplicaValue readers", report.inlineReplicaReaders.length, MAX_INLINE_REPLICA_READERS));
  console.log(ratchetLine("mobile native security violations", report.mobileNativeSecurityViolations.length, 0));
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
  if (report.dotCatchEmpty > MAX_DOT_CATCH_EMPTY) {
    ratchetDiagnostics.push(
      `dotCatchEmpty=${report.dotCatchEmpty} exceeds cap ${MAX_DOT_CATCH_EMPTY} (+${report.dotCatchEmpty - MAX_DOT_CATCH_EMPTY})`,
    );
  }
  const standaloneCaps: readonly (readonly [string, number, number])[] = [
    ["expectedErrorCalls", report.expectedErrorCalls.length, MAX_EXPECTED_ERROR_CALLS],
    ["dotCatchUnresolved", report.dotCatchUnresolved.length, MAX_DOT_CATCH_UNRESOLVED],
    ["unhandledCatches", report.unhandledCatches.length, MAX_UNHANDLED_CATCHES],
    ["asAnyEscapes", report.asAnyEscapes.length, MAX_AS_ANY_ESCAPES],
    ["parenAsUnknownAs", report.parenAsUnknownAs.length, MAX_PAREN_AS_UNKNOWN_AS],
    ["tsCommentDirectives", report.tsCommentDirectives.length, MAX_TS_COMMENT_DIRECTIVES],
    ["workaroundTernaries", report.workaroundTernaries.length, MAX_WORKAROUND_TERNARIES],
    ["orEmptyCollectionFallbacks", report.orEmptyCollectionFallbacks.length, MAX_OR_EMPTY_COLLECTION_FALLBACKS],
    ["strictNestedTernaries", report.strictNestedTernaries.length, MAX_STRICT_NESTED_TERNARIES],
    ["cjkTemplateLiterals", report.cjkTemplateLiterals.length, MAX_CJK_TEMPLATE_LITERALS],
    ["highComplexityInlineCallbacks", report.highComplexityInlineCallbacks.length, MAX_HIGH_COMPLEXITY_INLINE_CALLBACKS],
    ["maxInlineCallbackComplexity", report.maxInlineCallbackComplexity, MAX_INLINE_CALLBACK_CC],
    ["oversizedFunctions250", report.oversizedFunctions250.length, MAX_FUNCTIONS_OVER_250_LINES],
    ["forbiddenMathRandom", report.forbiddenMathRandom.length, MAX_FORBIDDEN_MATH_RANDOM],
    ["inlineReplicaReaders", report.inlineReplicaReaders.length, MAX_INLINE_REPLICA_READERS],
  ];
  for (const [label, value, cap] of standaloneCaps) {
    if (value > cap) {
      ratchetDiagnostics.push(`${label}=${value} exceeds cap ${cap} (+${value - cap})`);
    }
  }
  for (const [reason, count] of Object.entries(report.expectedErrorByReason)) {
    const cap = MAX_EXPECTED_ERROR_BY_REASON[reason];
    if (cap === undefined) {
      ratchetDiagnostics.push(`expectedErrorByReason.${reason}=${count} has no frozen budget.`);
    } else if (count > cap) {
      ratchetDiagnostics.push(
        `expectedErrorByReason.${reason}=${count} exceeds cap ${cap} (+${count - cap})`,
      );
    }
  }
  for (const finding of report.mobileNativeSecurityViolations) {
    zeroToleranceDiagnostics.push(
      `[mobile-native-security:${finding.name ?? "violation"}] ${finding.file}:${finding.lines}`,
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
        `[check:health:strict] PASS: ${report.workspaces.length} workspaces inside only-decreasing ceilings (${CEILING_METRICS.map((m) => `${m}=${report[m].length}/${ratchet.ceilings[m]}`).join(", ")}, asNeverEscapes=${report.asNeverEscapes.length}/${MAX_AS_NEVER_ESCAPES}, dotCatchEmpty=${report.dotCatchEmpty}/${MAX_DOT_CATCH_EMPTY}).`,
      );
    }
  }
}

if (import.meta.main) main();
