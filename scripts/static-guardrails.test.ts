import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  auditCeilingRegression,
  auditHealthRatchet,
  auditStrictFrontendHealth,
  buildHealthReport,
  DECLARATIVE_DATA_FILE_RE,
  hardMaxLogicFileLines,
  HEALTH_RATCHET_CEILINGS,
  MAX_FUNCTION_CYCLOMATIC_COMPLEXITY,
  parseHealthRatchetCeilingsFromSource,
  SIZE_EXEMPT_FILES,
  type HealthRatchetCeilings,
} from "./check-code-health.ts";
import {
  auditAdePluginsCliParity,
  auditArtifactFreshness,
  auditMobileEditorAssetParity,
  buildArtifactDirectoryManifest,
  planArtifactChecks,
  runArtifactChecks,
  scanDirectoryOutputs,
} from "./check-artifacts.ts";
import {
  auditCoverageRatchet,
  countEffectiveSourceLines,
  DEFAULT_COVERAGE_THRESHOLDS,
  type CoverageThreshold,
} from "./check-coverage-ratchet.ts";
import { auditCssTokens } from "./check-css-tokens.ts";
import { auditIcons } from "./check-icons.ts";
import { auditLicenses } from "./check-licenses.ts";
import {
  auditMcpSsot,
  LEGACY_MCP_BLOAT_BASELINE,
  MAX_MCP_TOOL_COUNT,
  MAX_OPTIONAL_PARAMS_PER_TOOL,
  MAX_TOOL_SCHEMA_JSON_BYTES,
  NON_PREFIXED_ID_PARAMS,
  type McpSsotAuditInput,
} from "./check-mcp-ssot.ts";
import { auditMotion } from "./check-motion.ts";
import { auditTestHygiene } from "./check-test-hygiene.ts";
import { auditKnipExports, auditKnipReport, KNIP_BASELINE } from "./check-knip.ts";
import {
  applyMutantToSource,
  collectAstMutants,
  evaluateMutationVerdict,
  isProtectedMutationSource,
  MAX_TARGET_TIMEOUT_RATE_PCT,
  runMutationAudit,
  type MutationTargetConfig,
} from "./run-mutation-tests.ts";

const ZERO_CEILINGS: HealthRatchetCeilings = {
  oversizedFiles: 0,
  oversizedFunctions: 0,
  oversizedHooks: 0,
  silentCatches: 0,
  hardcodedCjkStrings: 0,
  typeAssertionEscapes: 0,
  highComplexityFunctions: 0,
  maxCyclomaticComplexity: 2,
};

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-guardrails-"));
  tempDirs.push(dir);
  return dir;
}

function writeRepoFile(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function seedValidCssTokensRepo(root: string): void {
  writeRepoFile(
    root,
    "packages/ui/src/control-ui/skin-ids.ts",
    'export const INKADE_SKIN_IDS = ["inkade", "linear"] as const;\n',
  );
  writeRepoFile(
    root,
    "packages/ui/src/control-ui/inkade-skin.css",
    '[data-skin="inkade"] {\n  --primary: #18181b;\n}\n',
  );
  writeRepoFile(
    root,
    "packages/ui/src/control-ui/skin-loader.ts",
    `export async function loadControlUiSkinCss(skinId: "inkade" | "linear"): Promise<void> {
  switch (skinId) {
    case "inkade":
      return;
    case "linear":
      await import("./skins/linear.ts");
      return;
  }
}
`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/control-ui/skins/linear.ts",
    'import "../../vendor/skins/linear/skin.css";\n',
  );
  writeRepoFile(
    root,
    "packages/ui/src/control-ui/all-skins.css",
    '@import "../vendor/skins/linear/skin.css";\n',
  );
  const requiredBridges = [
    "--destructive-foreground: #fff;",
    "--destructive-text: #dc2626;",
    "--info-text: #0284c7;",
    "--success-text: #16a34a;",
    "--warning-text: #d97706;",
    "--corner-shape: round;",
  ].join("\n  ");
  writeRepoFile(
    root,
    "packages/ui/src/control-ui/control-ui.css",
    `@import "./inkade-skin.css";\n:root {\n  ${requiredBridges}\n}\n`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/vendor/skins/linear/skin.css",
    `[data-skin="linear"] {\n  --primary: #5e6ad2;\n}\n`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/theme/tokens-base.css",
    ":root {\n  --duration-fast: 150ms;\n}\n",
  );
  writeRepoFile(
    root,
    "packages/ui/src/theme/tokens.css",
    `:root {
  --inkade-header-h: 44px;
  --inkade-subheader-h: 36px;
  --inkade-tabstrip-h: 34px;
  --inkade-mobile-nav-h: 56px;
  --inkade-pad-pane: 16px;
  --inkade-pad-row-x: 12px;
  --inkade-pad-row-y: 8px;
  --inkade-pad-block: 12px;
  --inkade-measure-narrow: 60ch;
  --inkade-measure-default: 72ch;
  --inkade-measure-wide: 90ch;
  --inkade-board-lane-min: 280px;
  --inkade-divider: #e5e5e5;
  --inkade-divider-strong: #d4d4d4;
  --z-raised: 10;
  --z-sticky: 20;
  --z-rail: 30;
  --z-nav: 40;
  --z-float-bar: 50;
  --z-graph-legend: 55;
  --z-overlay: 60;
  --z-modal: 70;
  --z-popup: 80;
  --z-toast: 90;
  --z-tooltip: 100;
  --duration-fast: 120ms;
  --radius-control: 6px;
}
@media (prefers-reduced-motion: reduce) {
  * {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
  }
  [data-motion-essential="pulse"] {
    animation-name: inkade-essential-pulse;
  }
}
html[data-motion="reduced-pulse"] * {
  animation-duration: 0.01ms !important;
}
html[data-motion="reduced-pulse"] [data-motion-essential="pulse"] {
  animation-name: inkade-essential-pulse;
}
`,
  );
  writeRepoFile(
    root,
    "apps/web/src/Card.tsx",
    `export function Card() { return <div className="border text-info-text rounded-[var(--radius-control)] duration-[var(--duration-fast)] transition-[opacity,transform]" />; }\n`,
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("CI static guardrail scripts self-tests (positive & negative controls)", () => {
  test("check-licenses passes permissive + approved build-only MPL-2.0 and blocks GPL/AGPL/BSL/unapproved MPL-2.0", () => {
    const goodRepo = createTempRepo();
    writeRepoFile(
      goodRepo,
      "node_modules/good-mit/package.json",
      JSON.stringify({ name: "good-mit", version: "1.0.0", license: "MIT" }),
    );
    writeRepoFile(
      goodRepo,
      "node_modules/good-dual/package.json",
      JSON.stringify({ name: "good-dual", version: "2.0.0", license: "(Apache-2.0 OR GPL-3.0)" }),
    );
    writeRepoFile(
      goodRepo,
      "node_modules/lightningcss/package.json",
      JSON.stringify({ name: "lightningcss", version: "1.29.0", license: "MPL-2.0" }),
    );

    const goodRes = auditLicenses(goodRepo);
    expect(goodRes.violations).toEqual([]);
    expect(goodRes.verifiedPackages.size).toBe(3);

    const badRepo = createTempRepo();
    const forbiddenCases = [
      { name: "bad-gpl", license: "GPL-3.0" },
      { name: "bad-agpl", license: "AGPL-3.0-only" },
      { name: "bad-bsl", license: "BSL-1.1" },
      { name: "unapproved-mpl", license: "MPL-2.0" },
    ];
    for (const pkg of forbiddenCases) {
      writeRepoFile(
        badRepo,
        `node_modules/${pkg.name}/package.json`,
        JSON.stringify({ name: pkg.name, version: "1.0.0", license: pkg.license }),
      );
    }

    const badRes = auditLicenses(badRepo);
    expect(badRes.violations).toHaveLength(4);
    const flaggedIds = badRes.violations.map((v) => v.id).sort();
    expect(flaggedIds).toEqual([
      "bad-agpl@1.0.0",
      "bad-bsl@1.0.0",
      "bad-gpl@1.0.0",
      "unapproved-mpl@1.0.0",
    ]);
  });

  test("check-css-tokens passes clean fixture and catches skin overriding --inkade-header-h and forbidden border-l-4 stripe", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    expect(auditCssTokens(repo).errors).toEqual([]);

    // Inject L1 token override inside a vendor skin + forbidden left-border card stripe
    writeRepoFile(
      repo,
      "packages/ui/src/vendor/skins/linear/skin.css",
      `[data-skin="linear"] {\n  --inkade-header-h: 99px;\n}\n`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/StripeCard.tsx",
      `export function StripeCard() { return <div className="border-l-4 border-l-amber-400" />; }\n`,
    );

    const failed = auditCssTokens(repo);
    expect(failed.errors.some((e) => e.includes("--inkade-header-h"))).toBe(true);
    expect(failed.errors.some((e) => e.includes("border-l-4"))).toBe(true);
  });

  test("check-css-tokens blocks zero card border-width, unguarded default badge background, and --duration-fast > 160ms", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    writeRepoFile(
      repo,
      "packages/ui/src/vendor/skins/linear/skin.css",
      `[data-skin="linear"] :where([data-control-family="card"][data-slot="root"]) {
  --cui-card-border-width: 0px;
}
[data-skin="linear"] :where([data-control-family="badge"][data-slot="root"][data-variant="default"]) {
  --cui-badge-background: var(--background);
}
`,
    );
    writeRepoFile(
      repo,
      "packages/ui/src/theme/tokens-base.css",
      ":root {\n  --duration-fast: 220ms;\n}\n",
    );

    const errors = auditCssTokens(repo).errors;
    expect(errors.some((e) => e.includes("--cui-card-border-width"))).toBe(true);
    expect(errors.some((e) => e.includes("--cui-badge-background"))).toBe(true);
    expect(errors.some((e) => e.includes("--duration-fast <= 160ms"))).toBe(true);
  });

  test("check-css-tokens enforces skin-loader.ts dynamic coverage, all-skins.css @imports (ignoring comments), and blocks static vendor skin leaks in control-ui.css", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);

    // Register a second non-default skin ("minimal") without wiring skin-loader.ts or real all-skins.css @import,
    // and attempt to spoof both via comments while leaking a static vendor skin @import into control-ui.css.
    writeRepoFile(
      repo,
      "packages/ui/src/control-ui/skin-ids.ts",
      'export const INKADE_SKIN_IDS = ["inkade", "linear", "minimal"] as const;\n',
    );
    writeRepoFile(
      repo,
      "packages/ui/src/vendor/skins/minimal/skin.css",
      '[data-skin="minimal"] {\n  --primary: #334155;\n}\n',
    );
    writeRepoFile(
      repo,
      "packages/ui/src/control-ui/skin-loader.ts",
      `export async function loadControlUiSkinCss(skinId: "inkade" | "linear" | "minimal"): Promise<void> {
  switch (skinId) {
    case "inkade":
      return;
    case "linear":
      await import("./skins/linear.ts");
      return;
    // case "minimal": await import("./skins/minimal.ts");
  }
}
`,
    );
    writeRepoFile(
      repo,
      "packages/ui/src/control-ui/all-skins.css",
      '@import "../vendor/skins/linear/skin.css";\n/* @import "../vendor/skins/minimal/skin.css"; */\n',
    );
    writeRepoFile(
      repo,
      "packages/ui/src/control-ui/control-ui.css",
      `@import "./inkade-skin.css";
@import "../vendor/skins/linear/skin.css";
:root {
  --destructive-foreground: #fff;
  --destructive-text: #dc2626;
  --info-text: #0284c7;
  --success-text: #16a34a;
  --warning-text: #d97706;
  --corner-shape: round;
}
`,
    );

    const failed = auditCssTokens(repo).errors;
    expect(failed.some((e) => e.includes('Skin "minimal"') && e.includes("skin-loader.ts"))).toBe(true);
    expect(failed.some((e) => e.includes('Skin "minimal"') && e.includes("all-skins.css"))).toBe(true);
    expect(
      failed.some((e) => e.includes("control-ui.css must not statically @import non-default skin")),
    ).toBe(true);
  });

  test("check-motion passes valid fixture and catches transition-all and missing prefers-reduced-motion", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    expect(auditMotion(repo).violations).toEqual([]);

    // Add transition-all violation and strip prefers-reduced-motion coverage
    writeRepoFile(
      repo,
      "apps/web/src/BadMotion.tsx",
      `export function BadMotion() { return <div className="transition-all duration-[300ms]" />; }\n`,
    );
    writeRepoFile(
      repo,
      "packages/ui/src/theme/tokens.css",
      `:root { --duration-fast: 120ms; }\n@keyframes spin-custom { from { opacity: 0; } to { opacity: 1; } }\n`,
    );

    const failed = auditMotion(repo);
    const rules = new Set(failed.violations.map((v) => v.rule));
    expect(rules.has("no-transition-all")).toBe(true);
    expect(rules.has("no-raw-arbitrary-duration")).toBe(true);
    expect(rules.has("reduced-motion-media")).toBe(true);
    expect(rules.has("reduced-motion-attr")).toBe(true);
    expect(rules.has("keyframe-reduced-motion")).toBe(true);
  });

  test("check-code-health AST traversal ignores comments/strings while catching real hooks and raw primitives", () => {
    const repo = createTempRepo();

    // Positive control: comments and string literals mentioning hooks & dangerous primitives must yield 0 hits
    writeRepoFile(
      repo,
      "packages/core/src/clean-with-comments.ts",
      `// Never call useState() or useEffect() or new RegExp("x") or decodeURIComponent(y)
/*
 * unzipSync(buf);
 * window.postMessage(data, "*");
 * URL.createObjectURL(blob);
 * useState(); useState(); useState(); useState(); useState();
 * useEffect(); useEffect(); useEffect(); useEffect(); useEffect();
 */
export const docStrings = [
  "useState(1)",
  "useEffect(() => {})",
  "new RegExp('abc')",
  "decodeURIComponent('%20')",
  "unzipSync(bytes)",
  "URL.createObjectURL(blob)",
  'postMessage(payload, "*")',
];
`,
    );

    const cleanReport = buildHealthReport(repo);
    expect(cleanReport.sourceFiles).toBe(1);
    expect(cleanReport.oversizedHooks).toEqual([]);
    expect(cleanReport.rawPrimitives.total).toBe(0);

    // Negative control: real AST calls must be caught accurately
    writeRepoFile(
      repo,
      "apps/web/src/real-violations.tsx",
      `export function BadComponent(buf: Uint8Array, blob: Blob, raw: string) {
  const a = useState(1);
  const b = useState(2);
  const c = useState(3);
  const d = useState(4);
  const e = useState(5);
  useEffect(() => {}, []);
  useEffect(() => {}, []);
  useEffect(() => {}, []);
  useEffect(() => {}, []);
  const rx = new RegExp(raw);
  const dec = decodeURIComponent(raw);
  const out = unzipSync(buf);
  const url = URL.createObjectURL(blob);
  window.postMessage({ a, b, c, d, e, rx, dec, out, url }, "*");
  return null;
}
`,
    );

    const badReport = buildHealthReport(repo);
    expect(badReport.oversizedHooks).toEqual([
      { file: "apps/web/src/real-violations.tsx", lines: 9 },
    ]);
    expect(badReport.rawPrimitives.total).toBe(5);
    expect(badReport.rawPrimitives.byLabel).toEqual({
      "new RegExp(": 1,
      "decodeURIComponent(": 1,
      "unzipSync(": 1,
      "URL.createObjectURL(": 1,
      'postMessage(…"*"': 1,
    });
  });

  test("mutation gate fails closed on unconfigured protected sources and never counts timeouts as kills (DEF-04/DEF-18)", async () => {
    expect(isProtectedMutationSource("apps/server/src/routes/v1/documents.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/services/scope-guard.ts")).toBe(true);
    expect(isProtectedMutationSource("packages/core/src/scope.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/services/scope-guard.test.ts")).toBe(false);
    expect(isProtectedMutationSource("docs/DEPLOYMENT.md")).toBe(false);
    expect(isProtectedMutationSource("apps/web/src/index.css")).toBe(false);

    const failClosed = await runMutationAudit({
      mutateFiles: ["apps/server/src/routes/v1/documents.ts"],
      reportJsonPath: "/tmp/inkade-test-mutation-fail-closed.json",
    });
    expect(failClosed.passed).toBe(false);
    expect(failClosed.summaries).toEqual([]);
    expect(failClosed.failure).toEqual({
      reason: "unmatched-protected-sources",
      files: ["apps/server/src/routes/v1/documents.ts"],
    });

    // Docs/styles/test-only changes may skip without a target.
    const allowedSkip = await runMutationAudit({
      mutateFiles: ["docs/DEPLOYMENT.md", "apps/web/src/index.css", "packages/core/src/scope.test.ts"],
      reportJsonPath: "/tmp/inkade-test-mutation-skip.json",
    });
    expect(allowedSkip.passed).toBe(true);
    expect(allowedSkip.summaries).toEqual([]);
    expect(allowedSkip.failure).toBeUndefined();

    // Timeouts are inconclusive: excluded from the kill rate and capped, never credited as kills.
    const honestFail = evaluateMutationVerdict({ total: 60, killed: 50, timeouts: 1, minKillRatePct: 85 });
    expect(honestFail.evaluated).toBe(59);
    expect(honestFail.killRatePct).toBe(84.75);
    expect(honestFail.passed).toBe(false);
    expect(honestFail.failures.some((f) => f.includes("killRatePct"))).toBe(true);

    const timeoutBudget = evaluateMutationVerdict({ total: 10, killed: 9, timeouts: 3, minKillRatePct: 85 });
    expect(timeoutBudget.killRatePct).toBe(128.57);
    expect(timeoutBudget.failures.some((f) => f.includes("timeouts are not kills"))).toBe(true);
    expect(timeoutBudget.passed).toBe(false);

    const allTimedOut = evaluateMutationVerdict({ total: 4, killed: 0, timeouts: 4, minKillRatePct: 85 });
    expect(allTimedOut.passed).toBe(false);
    expect(allTimedOut.failures.some((f) => f.includes("every mutant timed out"))).toBe(true);

    const honestPass = evaluateMutationVerdict({ total: 60, killed: 51, timeouts: 1, minKillRatePct: 85 });
    expect(honestPass.timeoutRatePct).toBeLessThanOrEqual(MAX_TARGET_TIMEOUT_RATE_PCT);
    expect(honestPass.passed).toBe(true);
  });

  test("check-test-hygiene passes clean domain tests (ignoring comments) and catches archaeology names, E2E waitForTimeout, and bun -e subprocesses", () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "packages/core/src/scope-rules.test.ts",
      `// Do not use waitForTimeout(100) or Bun.spawnSync(["bun", "-e", "1"])\nexport const ok = true;\n`,
    );
    writeRepoFile(
      repo,
      "e2e/auth-flow.spec.ts",
      `/* waitForTimeout(50) in comment is ignored */\nexport const ok = true;\n`,
    );
    expect(auditTestHygiene(repo)).toEqual([]);

    // Inject all 3 banned anti-patterns
    writeRepoFile(repo, "apps/server/src/pr99-legacy.test.ts", "export const a = 1;\n");
    writeRepoFile(repo, "apps/web/src/phase12-tabs.test.tsx", "export const b = 1;\n");
    writeRepoFile(repo, "packages/core/src/tasks-v9.test.ts", "export const c = 1;\n");
    writeRepoFile(
      repo,
      "e2e/flaky.spec.ts",
      `export async function run(page: { waitForTimeout: (n: number) => Promise<void> }) { await page.waitForTimeout(300); }\n`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/components/bad-subproc.test.tsx",
      `export function run() { return Bun.spawnSync(["bun", "-e", "console.log(1)"]); }\n`,
    );

    const violations = auditTestHygiene(repo);
    expect(violations.map((v) => `${v.rule}:${v.file}`)).toEqual([
      "no-archaeology-test-name:apps/server/src/pr99-legacy.test.ts",
      "no-bun-e-subprocess-test:apps/web/src/components/bad-subproc.test.tsx",
      "no-archaeology-test-name:apps/web/src/phase12-tabs.test.tsx",
      "no-e2e-wait-for-timeout:e2e/flaky.spec.ts",
      "no-archaeology-test-name:packages/core/src/tasks-v9.test.ts",
    ]);
  });

  test("check-coverage-ratchet ignores pure type/interface files in the denominator", () => {
    expect(
      countEffectiveSourceLines(
        `import type { WorkspaceId } from "@inkade/core";\n` +
          `export type ScopeKey = string;\n` +
          `export interface ScopeRow { readonly id: WorkspaceId; }\n` +
          `export { type ScopeRow as Alias };\n`,
      ),
    ).toBe(0);
    expect(
      countEffectiveSourceLines(`export type ScopeKey = string;\nexport const scope = 1;\n`),
    ).toBeGreaterThan(0);
  });

  test("check-coverage-ratchet counts real source files and proves 1/17 instrumented files is not 100%", () => {
    const repo = createTempRepo();
    for (let index = 0; index < 17; index += 1) {
      writeRepoFile(repo, `apps/mobile/app/source-${index}.ts`, "export const value = 1;\n".repeat(10));
    }
    const threshold: CoverageThreshold = {
      prefix: "apps/mobile/app/",
      minLinePct: 90,
      minTrueSourceLinePct: 80,
      minInstrumentedFilePct: 90,
    };

    // Only 1 of 17 real source files is instrumented: LCOV says 100%, the honest metric must not.
    const oneFileLcov = "SF:apps/mobile/app/source-0.ts\nLF:10\nLH:10\nend_of_record\n";
    const inflated = auditCoverageRatchet(oneFileLcov, repo, [threshold]);
    const bucket = inflated.results[0]!;
    expect(bucket.instrumentedFiles).toBe(1);
    expect(bucket.totalSourceFiles).toBe(17);
    expect(bucket.instrumentedFilePct).toBeLessThan(10);
    expect(bucket.linePct).toBe(100);
    expect(bucket.linesFound).toBe(10);
    expect(bucket.trueSourceLinePct).toBeLessThan(10);
    expect(inflated.passed).toBe(false);

    // Positive control: every real source file instrumented and fully covered.
    const fullLcov = Array.from(
      { length: 17 },
      (_, index) => `SF:apps/mobile/app/source-${index}.ts\nLF:10\nLH:10\nend_of_record\n`,
    ).join("");
    const honest = auditCoverageRatchet(fullLcov, repo, [threshold]);
    expect(honest.results[0]!.instrumentedFiles).toBe(17);
    expect(honest.results[0]!.trueSourceLinePct).toBe(100);
    expect(honest.passed).toBe(true);

    // 0/0 is a failure, never a pass.
    const zeroLcov = "SF:apps/mobile/app/source-0.ts\nLF:0\nLH:0\nend_of_record\n";
    const zeroDenominator = auditCoverageRatchet(zeroLcov, repo, [threshold]);
    expect(zeroDenominator.passed).toBe(false);
    expect(zeroDenominator.results[0]!.failures.some((f) => f.includes("0/0"))).toBe(true);

    for (const prefix of [
      "packages/editor/src/",
      "apps/web/src/features/",
      "apps/web/src/components/",
      "apps/mobile/src/",
      "apps/mobile/app/",
      "apps/web/src/features/mobile-editor/",
    ]) {
      const configured = DEFAULT_COVERAGE_THRESHOLDS.find((t) => t.prefix === prefix);
      expect(configured).toBeDefined();
      expect(configured!.minTrueSourceLinePct).toBeGreaterThan(0);
      expect(configured!.minInstrumentedFilePct).toBeGreaterThan(0);
    }
  });

  test("check-code-health flags >1000L logic files while exempting declarative dictionaries and brand SVG catalogs", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "packages/core/src/catalog.ts", "export const value = 1;\n");
    expect(buildHealthReport(repo).giantLogicFiles).toEqual([]);

    const bigLogic = "export const value = 1;\n".repeat(hardMaxLogicFileLines + 1);
    writeRepoFile(repo, "packages/core/src/engine.ts", bigLogic);
    writeRepoFile(repo, "packages/ui/src/icons/SiteBrandIcons.tsx", bigLogic);
    writeRepoFile(repo, "packages/i18n/locales/zh-CN.ts", bigLogic);
    const report = buildHealthReport(repo);

    expect(report.giantLogicFiles.map((f) => f.file)).toEqual(["packages/core/src/engine.ts"]);
    expect(report.giantLogicFiles[0]!.lines).toBeGreaterThan(hardMaxLogicFileLines);
    expect(DECLARATIVE_DATA_FILE_RE.test("packages/ui/src/icons/SiteBrandIcons.tsx")).toBe(true);
    expect(DECLARATIVE_DATA_FILE_RE.test("packages/i18n/locales/zh-CN.ts")).toBe(true);
  });

  test("check-code-health ratchet ceilings are locked to the live measured baseline with zero slack", () => {
    const live = buildHealthReport();
    expect(live.workspaces).toHaveLength(15);
    for (const metric of [
      "oversizedFiles",
      "oversizedFunctions",
      "oversizedHooks",
      "silentCatches",
      "hardcodedCjkStrings",
      "typeAssertionEscapes",
      "highComplexityFunctions",
    ] as const) {
      // One-way ratchet: paying down debt must never turn green builds red, while any new
      // violation above the locked ceiling still fails immediately.
      expect(live[metric].length).toBeLessThanOrEqual(HEALTH_RATCHET_CEILINGS[metric]);
    }
    expect(live.maxCyclomaticComplexity).toBeLessThanOrEqual(
      HEALTH_RATCHET_CEILINGS.maxCyclomaticComplexity,
    );
    expect(auditHealthRatchet(live).passed).toBe(true);
  });

  test("check-code-health audits .tsx CJK copy and ratchets cyclomatic complexity (DEF-11/OPT-02)", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "apps/web/src/features/shell/copy.ts", 'export const a = "保存";\n');
    writeRepoFile(repo, "apps/web/src/features/shell/copy.tsx", 'export const b = "删除";\n');
    const report = buildHealthReport(repo);
    expect(report.hardcodedCjkStrings.map((f) => f.file).sort()).toEqual([
      "apps/web/src/features/shell/copy.ts",
      "apps/web/src/features/shell/copy.tsx",
    ]);
    // Type positions, CJK punctuation and curated catalogs are not user-facing copy.
    writeRepoFile(
      repo,
      "apps/web/src/features/shell/typed.ts",
      'export type Marker = "保存";\nexport const punctuation = "·—→…";\n',
    );
    writeRepoFile(repo, "packages/i18n/locales/zh-CN.ts", 'export const copy = "保存";\n');
    expect(buildHealthReport(repo).hardcodedCjkStrings).toHaveLength(2);

    // Complexity: a branch-heavy god-function must trip the ratchet, a flat one must not.
    const decisions = Array.from({ length: 40 }, (_, i) => `  if (n > ${i}) { n -= ${i}; }`).join("\n");
    writeRepoFile(
      repo,
      "packages/core/src/branchy.ts",
      `export function branchy(n: number) {\n${decisions}\n  return n;\n}\n`,
    );
    const complex = buildHealthReport(repo);
    expect(complex.highComplexityFunctions.map((f) => f.name)).toContain("branchy");
    expect(complex.maxCyclomaticComplexity).toBeGreaterThan(
      MAX_FUNCTION_CYCLOMATIC_COMPLEXITY,
    );
    const tightened = { ...HEALTH_RATCHET_CEILINGS, highComplexityFunctions: 0, maxCyclomaticComplexity: 35 };
    const complexAudit = auditHealthRatchet(complex, tightened);
    expect(complexAudit.passed).toBe(false);
    expect(
      complexAudit.ratchetDiagnostics.some((d) => d.includes("highComplexityFunctions")),
    ).toBe(true);
    expect(
      complexAudit.ratchetDiagnostics.some((d) => d.includes("maxCyclomaticComplexity")),
    ).toBe(true);
  });

  test("check-code-health --strict blocks injected regressions across all ratchet metrics and converged workspaces", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "packages/core/src/clean.ts", "export const clean = 1;\n");
    const cleanReport = buildHealthReport(repo);
    expect(cleanReport.workspaces).toContain("packages/core");
    expect(auditHealthRatchet(cleanReport, ZERO_CEILINGS).passed).toBe(true);

    writeRepoFile(repo, "packages/core/src/huge.ts", "export const v = 1;\n".repeat(410));
    writeRepoFile(
      repo,
      "packages/core/src/huge-function.ts",
      `export function giant() {\n${"  const n = 1;\n".repeat(125)}  return 0;\n}\n`,
    );
    writeRepoFile(
      repo,
      "packages/core/src/silent.ts",
      "export function read() {\n  try { risky(); } catch { return undefined; }\n}\n",
    );
    writeRepoFile(repo, "packages/core/src/prompt.ts", 'export const prompt = "保存成功";\n');
    writeRepoFile(
      repo,
      "packages/core/src/escape.ts",
      "export const a = { value: 1 } as unknown as { value: number };\nexport const b = a.value!;\n",
    );

    const regressed = buildHealthReport(repo);
    expect(regressed.oversizedFiles).toHaveLength(1);
    expect(regressed.oversizedFunctions).toHaveLength(1);
    expect(regressed.silentCatches).toHaveLength(1);
    expect(regressed.hardcodedCjkStrings).toHaveLength(1);
    expect(regressed.typeAssertionEscapes).toHaveLength(2);
    const ratchetAudit = auditHealthRatchet(regressed, ZERO_CEILINGS);
    expect(ratchetAudit.passed).toBe(false);
    expect(ratchetAudit.ratchetDiagnostics.map((d) => d.split("=")[0])).toEqual([
      "oversizedFiles",
      "oversizedFunctions",
      "silentCatches",
      "hardcodedCjkStrings",
      "typeAssertionEscapes",
    ]);
    expect(auditHealthRatchet(regressed, HEALTH_RATCHET_CEILINGS).passed).toBe(true);

    // Even with generous ceilings, a converged workspace must stay at structural zero.
    writeRepoFile(repo, "apps/web/src/huge.ts", "export const v = 1;\n".repeat(410));
    const strictAudit = auditHealthRatchet(buildHealthReport(repo), HEALTH_RATCHET_CEILINGS);
    expect(strictAudit.passed).toBe(false);
    expect(strictAudit.ratchetDiagnostics).toEqual([]);
    expect(strictAudit.zeroToleranceDiagnostics.some((d) => d.includes("apps/web/src/huge.ts"))).toBe(
      true,
    );
  });

  test("check-test-hygiene rejects injected skipped, focused and todo tests", () => {
    const repo = createTempRepo();
    const skip = ["it", "skip"].join(".");
    const only = ["test", "only"].join(".");
    const todo = ["describe", "todo"].join(".");
    // Comments and string literals must not trigger any skip/only/todo variant.
    writeRepoFile(
      repo,
      "packages/core/src/clean.test.ts",
      [
        '// test.skipIf(true)("comment only", () => {});',
        '/* test.concurrent.onlyIf(false)("comment only", () => {}); */',
        'export const note = "it.failIf(true)";',
        "export const ok = true;",
        "",
      ].join("\n"),
    );
    expect(auditTestHygiene(repo)).toEqual([]);

    writeRepoFile(repo, "apps/web/src/a.test.ts", `${skip}("deferred", () => {});\n`);
    writeRepoFile(repo, "apps/web/src/b.test.ts", `${only}("focused", () => {});\n`);
    writeRepoFile(repo, "apps/web/src/c.test.ts", `${todo}("missing", () => {});\n`);
    writeRepoFile(
      repo,
      "apps/web/src/d.test.ts",
      'test.skipIf(true)("deferred", () => {});\n',
    );
    writeRepoFile(
      repo,
      "apps/web/src/e.test.ts",
      'it.concurrent.onlyIf(false)("focused", () => {});\n',
    );
    writeRepoFile(
      repo,
      "apps/web/src/f.test.ts",
      'describe.sequential.failIf(true)("expected failure", () => {});\n',
    );
    const violations = auditTestHygiene(repo).filter((v) => v.rule === "no-skipped-or-focused-tests");
    expect(violations.map((v) => v.file)).toEqual([
      "apps/web/src/a.test.ts",
      "apps/web/src/b.test.ts",
      "apps/web/src/c.test.ts",
      "apps/web/src/d.test.ts",
      "apps/web/src/e.test.ts",
      "apps/web/src/f.test.ts",
    ]);
    expect(violations.every((v) => v.detail.includes("skipIf"))).toBe(true);
  });

  test("check:artifacts verifies built output, honestly skips unbuilt output and fails bad artifacts", async () => {
    const repo = createTempRepo();
    expect(planArtifactChecks(repo).map((plan) => plan.kind)).toEqual(["skip", "skip", "skip"]);

    writeRepoFile(repo, "apps/web/dist/index.html", "html");
    writeRepoFile(repo, "apps/web/dist-mobile-editor/index.html", "html");
    writeRepoFile(repo, "apps/mobile/assets/web-dist/index.html", "html");
    writeRepoFile(repo, "apps/clipper/dist/manifest.json", "{}");
    const plans = planArtifactChecks(repo);
    expect(plans.map((plan) => plan.kind)).toEqual(["verify", "verify", "verify"]);
    expect(plans.find((plan) => plan.label === "verify:mobile-editor (assets)")!.cmd).toEqual([
      "bun",
      "run",
      "apps/mobile/scripts/verify-mobile-editor-bundle.ts",
      "--target",
      "assets",
    ]);
    expect(plans.find((plan) => plan.label === "verify:clipper-bundles")!.cmd).toEqual([
      "bun",
      "run",
      "apps/clipper/scripts/verify-bundles.ts",
    ]);

    const invoked: string[] = [];
    const failed = await runArtifactChecks(repo, (spec) => {
      invoked.push(spec.label);
      return Promise.resolve({
        label: spec.label,
        exitCode: 1,
        durationMs: 0,
        stdout: "bad artifact",
        stderr: "",
      });
    });
    expect(failed).toBe(false);
    expect(invoked).toEqual([
      "verify:web-bundle-budget",
      "verify:clipper-bundles",
      "verify:mobile-editor (assets)",
    ]);

    const passed = await runArtifactChecks(repo, (spec) =>
      Promise.resolve({ label: spec.label, exitCode: 0, durationMs: 0, stdout: "", stderr: "" }),
    );
    expect(passed).toBe(true);
  });

  test("check:artifacts rejects ade-plugins bridge SHA-256 drift and enforces strict freshness", async () => {
    const clean = createTempRepo();
    expect(auditAdePluginsCliParity(clean).passed).toBe(true);
    expect(auditArtifactFreshness(clean).every((f) => f.status === "unbuilt")).toBe(true);
    expect(await runArtifactChecks(clean, (spec) =>
      Promise.resolve({
        label: spec.label,
        exitCode: 0,
        durationMs: 0,
        stdout: "",
        stderr: "",
      }),
      true,
    )).toBe(false);

    const repo = createTempRepo();
    const canonical = "export const bridge = 1;\n";
    writeRepoFile(repo, "packages/cli/dist/inkade-bridge.mjs", canonical);
    const plugins = [
      "claude-code",
      "codex",
      "cursor",
      "opencode",
      "antigravity",
      "zed",
      "cline",
    ];
    for (const plugin of plugins) {
      writeRepoFile(
        repo,
        `dist/ade-plugins/${plugin}/skills/inkade/bin/inkade-bridge.mjs`,
        canonical,
      );
    }
    expect(auditAdePluginsCliParity(repo)).toMatchObject({ passed: true, checked: 7 });

    const partialRepo = createTempRepo();
    writeRepoFile(partialRepo, "packages/cli/dist/inkade-bridge.mjs", canonical);
    writeRepoFile(partialRepo, "dist/ade-plugins/README.md", "partial build\n");
    const partial = auditAdePluginsCliParity(partialRepo);
    expect(partial.passed).toBe(false);
    expect(partial.errors.some((e) => e.includes("expected exactly 7"))).toBe(true);

    writeRepoFile(
      repo,
      "dist/ade-plugins/codex/skills/inkade/bin/inkade-bridge.mjs",
      "export const bridge = 2;\n",
    );
    const drifted = auditAdePluginsCliParity(repo);
    expect(drifted.passed).toBe(false);
    expect(drifted.errors.some((e) => e.includes("W6-01") && e.includes("codex"))).toBe(true);
    expect(await runArtifactChecks(repo, (spec) =>
      Promise.resolve({
        label: spec.label,
        exitCode: 0,
        durationMs: 0,
        stdout: "",
        stderr: "",
      }),
    )).toBe(false);

    // Freshness: old artifact mtime relative to a newer source commit is stale only in strict mode.
    const freshRepo = createTempRepo();
    writeRepoFile(freshRepo, "apps/clipper/dist/manifest.json", "{}");
    writeRepoFile(freshRepo, "apps/desktop/src-tauri/target/release/inkade-desktop", "bin");
    const nestedFreshness = auditArtifactFreshness(freshRepo, Date.now());
    expect(nestedFreshness.find((f) => f.id === "desktop-tauri-target")!.status).toBe("fresh");
    const staleFreshness = auditArtifactFreshness(freshRepo, 0);
    expect(staleFreshness.find((f) => f.id === "clipper-dist")!.status).not.toBe("fresh");
    expect(
      await runArtifactChecks(
        freshRepo,
        (spec) =>
          Promise.resolve({ label: spec.label, exitCode: 0, durationMs: 0, stdout: "", stderr: "" }),
        true,
      ),
    ).toBe(false);
  });

  test("check:artifacts judges directory freshness by the oldest output file and enforces whole-tree SHA-256 parity (DEF-19)", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "apps/web/dist-mobile-editor/index.html", "same");
    writeRepoFile(repo, "apps/web/dist-mobile-editor/assets/app.js", "same");
    writeRepoFile(repo, "apps/mobile/assets/web-dist/index.html", "same");
    writeRepoFile(repo, "apps/mobile/assets/web-dist/assets/app.js", "DRIFTED");

    const stats = scanDirectoryOutputs(join(repo, "apps/web/dist-mobile-editor"), 6);
    expect(stats.fileCount).toBe(2);
    expect(stats.oldestMs).toBeGreaterThan(0);
    expect(stats.staleFiles).toBe(0);
    expect(scanDirectoryOutputs(join(repo, "apps/web/dist-mobile-editor"), 6, Date.now() + 5_000).staleFiles).toBe(2);

    const source = buildArtifactDirectoryManifest(repo, "apps/web/dist-mobile-editor");
    expect(source?.entries.map((e) => e.path)).toEqual(["assets/app.js", "index.html"]);
    expect(source?.digest).toHaveLength(64);

    const drifted = auditMobileEditorAssetParity(repo);
    expect(drifted.passed).toBe(false);
    expect(drifted.checkedFiles).toBe(2);
    expect(drifted.errors.some((e) => e.includes("W1-G OBS-5") && e.includes("assets/app.js"))).toBe(true);

    writeRepoFile(repo, "apps/mobile/assets/web-dist/assets/app.js", "same");
    const repaired = auditMobileEditorAssetParity(repo);
    expect(repaired.passed).toBe(true);
    expect(repaired.pairs[0]!.sourceDigest).toBe(repaired.pairs[0]!.copyDigest);

    // A missing file in the shipped copy is drift too, even with identical index.html.
    rmSync(join(repo, "apps/mobile/assets/web-dist/assets/app.js"));
    const missing = auditMobileEditorAssetParity(repo);
    expect(missing.passed).toBe(false);
    expect(
      missing.errors.some((e) => e.includes("file(s) but") || e.includes("is missing")),
    ).toBe(true);

    // Both trees absent → honest skip, never a false PASS with content.
    const empty = createTempRepo();
    const skipped = auditMobileEditorAssetParity(empty);
    expect(skipped.passed).toBe(true);
    expect(skipped.checkedFiles).toBe(0);
  });

  test("check-knip hard-fails new dead files/unlisted/unresolved imports and records the dead-export ceiling", () => {
    const clean = JSON.stringify({
      issues: [{ files: [], dependencies: [], unlisted: [], unresolved: [], binaries: [], exports: [] }],
    });
    expect(auditKnipReport(clean).passed).toBe(true);
    expect(auditKnipExports(clean).count).toBe(0);
    expect(KNIP_BASELINE.deadExports).toBeGreaterThan(0);

    const regressed = JSON.stringify({
      issues: [
        {
          files: [{ name: "packages/dead.ts" }],
          dependencies: [],
          unlisted: [{ name: "ghost" }],
          unresolved: [{ name: "./missing" }],
          binaries: [],
          exports: Array.from({ length: KNIP_BASELINE.deadExports + 1 }, (_, i) => ({ name: `x${i}` })),
        },
      ],
    });
    const audit = auditKnipReport(regressed);
    expect(audit.passed).toBe(false);
    expect(audit.counts).toMatchObject({
      files: 1,
      unlisted: 1,
      unresolved: 1,
      deadExports: KNIP_BASELINE.deadExports + 1,
    });
    expect(auditKnipExports(regressed).passed).toBe(false);
  });

  test("run-mutation-tests AST collector extracts executable mutants, applies patches cleanly, and ignores non-executable/for-loop noise", () => {
    const sampleSource = `
import type { Foo } from "./foo";
export type Flag = true | false;
export function check(a: number, b: number, items: number[]): boolean {
  console.log(a === b);
  for (let i = 0; i < items.length; i += 1) {
    if (items[i]! >= 10 && !Number.isNaN(a)) {
      return true;
    }
  }
  return false;
}
`;
    const mutants = collectAstMutants("packages/core/src/sample.ts", sampleSource);
    const summaries = mutants.map((m) => `${m.mutator}:${m.original}->${m.replacement}`);
    // Must skip `console.log(a === b)` and `for (...; i < items.length; ...)`
    expect(summaries).toEqual([
      "LogicalOperator:&&->||",
      "BoundaryRelational:>=->>",
      "UnaryNegationRemoval:!->",
      "BooleanReturnFlip:true->false",
      "BooleanReturnFlip:false->true",
    ]);

    const firstPatched = applyMutantToSource(sampleSource, mutants[0]!);
    expect(firstPatched).toContain("items[i]! >= 10 || !Number.isNaN(a)");
    expect(firstPatched).not.toContain("items[i]! >= 10 && !Number.isNaN(a)");
  });

  test("auditMcpSsot detects missing tool descriptions, handler drift, prefix mismatch, and duplicate ID_PREFIXES", () => {
    const baseInput = {
      tools: [
        {
          mcpName: "inkade_ping",
          description: "Ping",
          toolset: "core",
          requiredPermission: "read",
          actionCategory: "read",
          inputShape: { bindingId: { description: "Binding ID (bnd_*)" } },
          outputSchema: { ok: true },
        },
      ],
      handlerNames: ["inkade_ping"],
      idPrefixes: { document: "doc", space: "spc", threadBinding: "bnd" },
      skillTemplateText: "Total {{TOOL_COUNT}} tools:\n{{TOOL_CATALOG_LIST}}",
      manifestHarnessProfiles: ["claude-code"],
    };
    expect(auditMcpSsot(baseInput).errors).toEqual([]);

    const broken = auditMcpSsot({
      ...baseInput,
      tools: [
        {
          mcpName: "inkade_ping",
          description: "Ping",
          toolset: "core",
          requiredPermission: "read",
          actionCategory: "read",
          inputShape: {
            query: {},
            bindingId: { description: "Stale thread prefix (thr_*)" },
          },
          outputSchema: { ok: true },
        },
      ],
      handlerNames: ["inkade_ping", "inkade_orphan"],
      idPrefixes: { document: "doc", dup: "doc", threadBinding: "bnd" },
      skillTemplateText: "No placeholders",
      manifestHarnessProfiles: ["nonexistent-harness-xyz"],
    });
    expect(broken.errors.some((e) => e.includes('Duplicate ID_PREFIXES prefix "doc"'))).toBe(true);
    expect(broken.errors.some((e) => e.includes('parameter "query" is missing .describe'))).toBe(true);
    expect(broken.errors.some((e) => e.includes('unknown ID prefix "thr_*"'))).toBe(true);
    expect(broken.errors.some((e) => e.includes('parameter "bindingId"'))).toBe(true);
    expect(broken.errors.some((e) => e.includes('Orphan MCP handler "inkade_orphan"'))).toBe(true);
    expect(broken.errors.some((e) => e.includes("{{TOOL_COUNT}}"))).toBe(true);
    expect(broken.errors.some((e) => e.includes("nonexistent-harness-xyz"))).toBe(true);
  });

  test("check-test-hygiene blocks w4-* and hygiene-* campaign filenames", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "apps/server/src/w4-smoke.test.ts", "export const a = 1;\n");
    writeRepoFile(repo, "scripts/hygiene-regression.test.ts", "export const b = 1;\n");
    writeRepoFile(repo, "scripts/static-guardrails.test.ts", "export const c = 1;\n");
    const violations = auditTestHygiene(repo);
    expect(violations.map((v) => v.file)).toEqual([
      "apps/server/src/w4-smoke.test.ts",
      "scripts/hygiene-regression.test.ts",
    ]);
  });

  test("check-css-tokens supports fallback var() tokens and root-local setProperty declarations", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    writeRepoFile(
      repo,
      "apps/web/src/components/GoodTokens.tsx",
      `el.style.setProperty("--inkade-dynamic-row", "12px");\nexport const cls = "gap-[var(--inkade-pad-pane,12px)] m-[var(--inkade-dynamic-row,8px)]";\n`,
    );
    expect(auditCssTokens(repo).errors).toEqual([]);

    writeRepoFile(
      repo,
      "apps/web/src/components/BadFallbackToken.tsx",
      `export const badCls = "gap-[var(--inkade-missing-fallback,12px)]";\n`,
    );
    const failed = auditCssTokens(repo).errors;
    expect(failed.some((e) => e.includes("--inkade-missing-fallback"))).toBe(true);
  });

  test("check-motion ignores trailing inline // comments in TS/TSX while catching real violations", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    writeRepoFile(
      repo,
      "apps/web/src/components/MotionComment.tsx",
      `export const ok = "duration-[var(--duration-fast)]"; // ignore transition-all duration-[999ms]\n`,
    );
    expect(auditMotion(repo).violations).toEqual([]);

    writeRepoFile(
      repo,
      "apps/web/src/components/BadMotion.tsx",
      `export const bad = "transition-all duration-[250ms]";\n`,
    );
    expect(auditMotion(repo).violations.map((v) => v.rule)).toEqual([
      "no-transition-all",
      "no-raw-arbitrary-duration",
    ]);
  });

  test("check-licenses supports SPDX WITH exceptions while rejecting copyleft exceptions and copyleft bases", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "node_modules/llvm-pkg/package.json", JSON.stringify({ name: "llvm-pkg", version: "1.0.0", license: "Apache-2.0 WITH LLVM-exception" }));
    expect(auditLicenses(repo).violations).toEqual([]);

    writeRepoFile(repo, "node_modules/copyleft-with/package.json", JSON.stringify({ name: "copyleft-with", version: "1.0.0", license: "GPL-2.0 WITH Classpath-exception-2.0" }));
    writeRepoFile(repo, "node_modules/copyleft-exc/package.json", JSON.stringify({ name: "copyleft-exc", version: "1.0.0", license: "MIT WITH GPL-3.0" }));
    const violations = auditLicenses(repo).violations;
    expect(violations.map((v) => v.id).sort()).toEqual(["copyleft-exc@1.0.0", "copyleft-with@1.0.0"]);
  });

  test("check-code-health verifies SIZE_EXEMPT_FILES exist on disk and reports stale entries", () => {
    const liveReport = buildHealthReport(undefined, SIZE_EXEMPT_FILES);
    expect(liveReport.staleExemptFiles).toEqual([]);

    const staleReport = buildHealthReport(undefined, new Set(["packages/core/src/does-not-exist.ts"]));
    expect(staleReport.staleExemptFiles).toEqual(["packages/core/src/does-not-exist.ts"]);
  });

  test("check-icons passes symmetric packs and catches missing keys, lazy leaks, and direct icon imports", () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "packages/ui/src/control-ui/skin-ids.ts",
      'export const INKADE_SKIN_IDS = ["inkade", "linear"] as const;\n',
    );
    writeRepoFile(
      repo,
      "packages/ui/src/icons/catalog.ts",
      'export const INKADE_ICON_NAMES = ["check", "search"] as const;\n',
    );
    writeRepoFile(
      repo,
      "packages/ui/src/icons/icon-packs-meta.ts",
      `export const INKADE_ICON_PACK_IDS = ["solar-linear", "lucide"] as const;
export const SKIN_DEFAULT_ICON_PACKS = { inkade: "solar-linear", linear: "lucide" } as const;
`,
    );
    writeRepoFile(repo, "packages/ui/src/icons/index.ts", 'export * from "./semantic-icons.ts";\n');
    writeRepoFile(repo, "packages/ui/src/icons/context.tsx", 'import { solarLinearPack } from "./packs/solar-linear.ts";\nexport const p = solarLinearPack;\n');
    writeRepoFile(repo, "packages/ui/src/icons/semantic-icons.ts", "export const CheckIcon = () => null;\n");
    writeRepoFile(repo, "packages/ui/src/icons/packs/solar-linear.ts", 'const ICONS = { check: () => null, search: () => null } as const;\nexport const solarLinearPack = { id: "solar-linear", icons: ICONS };\n');
    writeRepoFile(repo, "packages/ui/src/icons/packs/lucide.ts", 'const ICONS = { check: () => null, search: () => null } as const;\nexport const lucidePack = { id: "lucide", icons: ICONS };\n');

    expect(auditIcons(repo).errors).toEqual([]);

    // Inject all 3 failure classes
    writeRepoFile(repo, "packages/ui/src/icons/packs/lucide.ts", 'const ICONS = { check: () => null } as const;\nexport const lucidePack = { id: "lucide", icons: ICONS };\n');
    writeRepoFile(repo, "packages/ui/src/icons/index.ts", 'export { lucidePack } from "./packs/lucide.ts";\n');
    writeRepoFile(repo, "apps/web/src/BadIconUsage.tsx", 'import { Search } from "lucide-react";\nexport const x = Search;\n');

    const failed = auditIcons(repo).errors;
    expect(failed.some((e) => e.includes('missing semantic key "search"'))).toBe(true);
    expect(failed.some((e) => e.includes("must not statically import lazy icon packs"))).toBe(true);
    expect(failed.some((e) => e.includes("BadIconUsage.tsx"))).toBe(true);
  });

  test("check-motion audits React Native Animated useNativeDriver and LayoutAnimation reduced-motion wrappers", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);

    // Positive controls: explicit useNativeDriver: true, documented useNativeDriver: false,
    // and reduced-motion-guarded LayoutAnimation.configureNext (both early-return and negated if).
    writeRepoFile(
      repo,
      "apps/mobile/src/components/GoodRnMotion.tsx",
      `import { Animated, LayoutAnimation } from "react-native";
export function runGoodMotion(v: Animated.Value, reducedMotion: boolean) {
  Animated.timing(v, { toValue: 1, duration: 120, useNativeDriver: true }).start();
  Animated.spring(v, {
    toValue: 2,
    useNativeDriver: false, // width layout interpolation cannot run on native driver
  }).start();
  if (!reducedMotion) {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  }
}
export function runEarlyReturnLayout(reducedMotion: boolean) {
  if (reducedMotion) return;
  LayoutAnimation.configureNext(LayoutAnimation.Presets.spring);
}
`,
    );
    expect(auditMotion(repo).violations).toEqual([]);

    // Negative controls: missing useNativeDriver, undocumented useNativeDriver: false,
    // and unguarded LayoutAnimation.configureNext in both apps/mobile/app and apps/mobile/src.
    writeRepoFile(
      repo,
      "apps/mobile/app/BadScreenMotion.tsx",
      `import { Animated, LayoutAnimation } from "react-native";
export function runBadScreenMotion(v: Animated.Value) {
  Animated.timing(v, { toValue: 1, duration: 150 }).start();
  Animated.spring(v, { toValue: 0, useNativeDriver: false }).start();
  LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
}
`,
    );

    const failed = auditMotion(repo);
    expect(failed.violations.map((v) => `${v.file}:${v.rule}`)).toEqual([
      "apps/mobile/app/BadScreenMotion.tsx:rn-animated-use-native-driver",
      "apps/mobile/app/BadScreenMotion.tsx:rn-animated-native-driver-false-comment",
      "apps/mobile/app/BadScreenMotion.tsx:rn-layout-animation-reduced-motion",
    ]);
  });

  test("check-code-health --strict-frontend enforces converged workspace ceilings and <=220L mobile route shells", () => {
    const repo = createTempRepo();

    // Positive control: small frontend modules + backend file >400L (outside strict-frontend scope)
    writeRepoFile(repo, "apps/web/src/CleanCard.tsx", "export const CleanCard = () => null;\n");
    writeRepoFile(repo, "apps/mobile/app/clean.tsx", `${"const x = 1;\n".repeat(120)}export default x;\n`);
    writeRepoFile(repo, "apps/server/src/services/big-backend.ts", `${"export const a = 1;\n".repeat(450)}`);

    const cleanAudit = auditStrictFrontendHealth(buildHealthReport(repo));
    expect(cleanAudit.passed).toBe(true);
    expect(cleanAudit.diagnostics).toEqual([]);

    // Seed all 4 strict-frontend violation classes:
    // 1. Oversized file (>400L) in packages/sdk/
    writeRepoFile(repo, "packages/sdk/src/bloated.ts", `${"export const v = 1;\n".repeat(410)}`);
    // 2. Oversized function (>120L) in packages/sync-engine/
    writeRepoFile(
      repo,
      "packages/sync-engine/src/big-fn.ts",
      `export function giantSync() {\n${"  const n = 1;\n".repeat(125)}  return 0;\n}\n`,
    );
    // 3. Oversized hooks (>8) in apps/web/
    writeRepoFile(
      repo,
      "apps/web/src/many-hooks.tsx",
      `export function ManyHooks() {
  useState(1); useState(2); useState(3); useState(4); useState(5);
  useEffect(() => {}, []); useEffect(() => {}, []); useEffect(() => {}, []); useEffect(() => {}, []);
  return null;
}
`,
    );
    // 4. Oversized Expo Router route shell (>220L, even though <=400L) in apps/mobile/app/
    writeRepoFile(
      repo,
      "apps/mobile/app/bloated-route.tsx",
      `${"const row = 1;\n".repeat(225)}export default row;\n`,
    );

    const badAudit = auditStrictFrontendHealth(buildHealthReport(repo));
    expect(badAudit.passed).toBe(false);
    expect(badAudit.oversizedFiles.map((f) => f.file)).toEqual(["packages/sdk/src/bloated.ts"]);
    expect(badAudit.oversizedFunctions.map((f) => `${f.file}::${f.name}`)).toEqual([
      "packages/sync-engine/src/big-fn.ts::giantSync",
    ]);
    expect(badAudit.oversizedHooks.map((f) => f.file)).toEqual(["apps/web/src/many-hooks.tsx"]);
    expect(badAudit.oversizedMobileRouteShells.map((f) => f.file)).toEqual([
      "apps/mobile/app/bloated-route.tsx",
    ]);
    expect(badAudit.diagnostics).toHaveLength(4);
  });
});

describe("mutation hardening (M0-03)", () => {
  test("fails closed on missing non-retired source or test files", async () => {
    const repo = createTempRepo();
    const targets: readonly MutationTargetConfig[] = [
      {
        file: "packages/core/src/missing-target.ts",
        tests: ["packages/core/src/missing-target.test.ts"],
        minKillRatePct: 85,
      },
    ];
    const missingSrcRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: targets,
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(missingSrcRes.passed).toBe(false);
    expect(missingSrcRes.failure).toEqual({
      reason: "missing-target",
      files: ["packages/core/src/missing-target.ts"],
    });
    expect(missingSrcRes.summaries).toHaveLength(1);
    expect(missingSrcRes.summaries[0]).toMatchObject({
      file: "packages/core/src/missing-target.ts",
      passed: false,
      failures: ["missing source or test files (not marked retired)"],
    });

    // Source exists, but test files are missing -> still fail closed.
    writeRepoFile(repo, "packages/core/src/missing-target.ts", "export const x = 1;\n");
    const missingTestsRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: targets,
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(missingTestsRes.passed).toBe(false);
    expect(missingTestsRes.failure).toEqual({
      reason: "missing-target",
      files: ["packages/core/src/missing-target.ts"],
    });
  });

  test("fails closed when retired target still exists on disk, and skips cleanly when deleted", async () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "packages/core/src/still-here.ts", "export const alive = true;\n");

    const stillExistsRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [
        {
          file: "packages/core/src/still-here.ts",
          tests: ["packages/core/src/still-here.test.ts"],
          minKillRatePct: 85,
          retired: true,
        },
      ],
    });
    expect(stillExistsRes.passed).toBe(false);
    expect(stillExistsRes.failure).toEqual({
      reason: "retired-target-still-exists",
      files: ["packages/core/src/still-here.ts"],
    });

    const deletedRetiredRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [
        {
          file: "packages/core/src/physically-deleted.ts",
          tests: ["packages/core/src/physically-deleted.test.ts"],
          minKillRatePct: 85,
          retired: true,
        },
      ],
    });
    expect(deletedRetiredRes.passed).toBe(true);
    expect(deletedRetiredRes.summaries).toEqual([]);
    expect(deletedRetiredRes.failure).toBeUndefined();
  });

  test("fails closed on partial --mutate containing 1 matched target and 1 unmatched protected source", async () => {
    const repo = createTempRepo();
    const res = await runMutationAudit({
      repoRoot: repo,
      mutateFiles: [
        "packages/core/src/scope.ts",
        "apps/server/src/routes/v1/unconfigured-partial.ts",
      ],
    });
    expect(res.passed).toBe(false);
    expect(res.summaries).toEqual([]);
    expect(res.failure).toEqual({
      reason: "unmatched-protected-sources",
      files: ["apps/server/src/routes/v1/unconfigured-partial.ts"],
    });
  });
});

describe("coverage-ratchet hardening (M0-03)", () => {
  test("requireInstrumentedFiles fails when required file is missing or has lf=0, and passes when instrumented", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "apps/server/src/services/a.ts", "export const a = 1;\n");
    writeRepoFile(repo, "apps/server/src/services/b.ts", "export const b = 2;\n");

    const threshold: CoverageThreshold = {
      prefix: "apps/server/src/services/",
      minLinePct: 80,
      minTrueSourceLinePct: 80,
      minInstrumentedFilePct: 50,
      requireInstrumentedFiles: ["apps/server/src/services/b.ts"],
    };

    const missingReqLcov = "SF:apps/server/src/services/a.ts\nLF:10\nLH:10\nend_of_record\n";
    const missingRes = auditCoverageRatchet(missingReqLcov, repo, [threshold]);
    expect(missingRes.passed).toBe(false);
    expect(missingRes.results[0]?.failures).toContain(
      'required file "apps/server/src/services/b.ts" is missing from LCOV instrumentation',
    );

    const zeroLfLcov =
      "SF:apps/server/src/services/a.ts\nLF:10\nLH:10\nend_of_record\n" +
      "SF:apps/server/src/services/b.ts\nLF:0\nLH:0\nend_of_record\n";
    const zeroLfRes = auditCoverageRatchet(zeroLfLcov, repo, [threshold]);
    expect(zeroLfRes.passed).toBe(false);
    expect(zeroLfRes.results[0]?.failures).toContain(
      'required file "apps/server/src/services/b.ts" is missing from LCOV instrumentation',
    );

    const validLcov =
      "SF:apps/server/src/services/a.ts\nLF:10\nLH:10\nend_of_record\n" +
      "SF:apps/server/src/services/b.ts\nLF:10\nLH:10\nend_of_record\n";
    const validRes = auditCoverageRatchet(validLcov, repo, [threshold]);
    expect(validRes.passed).toBe(true);
    expect(validRes.results[0]?.failures).toEqual([]);
  });

  test("DEFAULT_COVERAGE_THRESHOLDS locks critical services in requireInstrumentedFiles without lowering floors", () => {
    const servicesBucket = DEFAULT_COVERAGE_THRESHOLDS.find(
      (t) => t.prefix === "apps/server/src/services/",
    );
    expect(servicesBucket).toBeDefined();
    expect(servicesBucket?.minLinePct).toBeGreaterThanOrEqual(82);
    expect(servicesBucket?.minTrueSourceLinePct).toBeGreaterThanOrEqual(80);
    expect(servicesBucket?.minInstrumentedFilePct).toBeGreaterThanOrEqual(90);
    expect(servicesBucket?.requireInstrumentedFiles).toEqual([
      "apps/server/src/services/scope-guard.ts",
      "apps/server/src/services/ask-service.ts",
      "apps/server/src/services/context-pack-service.ts",
      "apps/server/src/services/task-service.ts",
      "apps/server/src/services/project-service.ts",
      "apps/server/src/services/guidance-service.ts",
      "apps/server/src/services/entity-comment-service.ts",
    ]);
  });
});

describe("code-health ceiling regression (M0-03)", () => {
  test("parseHealthRatchetCeilingsFromSource parses AST ceilings and auditCeilingRegression blocks any increase", () => {
    const liveSource = readFileSync(join(import.meta.dir, "check-code-health.ts"), "utf8");
    const parsedLive = parseHealthRatchetCeilingsFromSource(liveSource);
    expect(parsedLive).toEqual(HEALTH_RATCHET_CEILINGS);
    expect(auditCeilingRegression(parsedLive, parsedLive)).toEqual([]);

    const lowered: HealthRatchetCeilings = {
      ...parsedLive,
      oversizedFiles: parsedLive.oversizedFiles - 1,
      maxCyclomaticComplexity: parsedLive.maxCyclomaticComplexity - 2,
    };
    expect(auditCeilingRegression(parsedLive, lowered)).toEqual([]);

    const syntheticSource = `
      // HEALTH_RATCHET_CEILINGS = { oversizedFiles: 999 }
      export const HEALTH_RATCHET_CEILINGS = {
        oversizedFiles: 10,
        oversizedFunctions: 20,
        oversizedHooks: 3,
        silentCatches: 40,
        hardcodedCjkStrings: 5,
        typeAssertionEscapes: 60,
        highComplexityFunctions: 7,
        maxCyclomaticComplexity: 35,
      } as const;
    `;
    const base = parseHealthRatchetCeilingsFromSource(syntheticSource);
    expect(base.oversizedFiles).toBe(10);
    expect(base.maxCyclomaticComplexity).toBe(35);

    const increased: HealthRatchetCeilings = {
      ...base,
      oversizedFiles: 11,
      highComplexityFunctions: 8,
    };
    const regressions = auditCeilingRegression(base, increased);
    expect(regressions).toHaveLength(2);
    expect(regressions.some((r) => r.includes("oversizedFiles") && r.includes("10 to 11"))).toBe(true);
    expect(regressions.some((r) => r.includes("highComplexityFunctions") && r.includes("7 to 8"))).toBe(true);
  });
});

describe("mcp-ssot hardening (M0-03)", () => {
  function makeValidMcpInput(overrides?: Partial<McpSsotAuditInput>): McpSsotAuditInput {
    return {
      tools: [
        {
          mcpName: "inkade_ping",
          description: "Ping",
          toolset: "core",
          requiredPermission: "read",
          actionCategory: "read",
          inputShape: { bindingId: { description: "Binding ID (bnd_*)" } },
          outputSchema: { ok: true },
        },
      ],
      handlerNames: ["inkade_ping"],
      idPrefixes: { document: "doc", space: "spc", threadBinding: "bnd" },
      skillTemplateText: "Total {{TOOL_COUNT}} tools:\n{{TOOL_CATALOG_LIST}}",
      manifestHarnessProfiles: ["claude-code"],
      ...overrides,
    };
  }

  test("rejects > MAX_MCP_TOOL_COUNT (42) tools", () => {
    const tools = Array.from({ length: MAX_MCP_TOOL_COUNT + 1 }, (_, i) => ({
      mcpName: `tool_${i}`,
      description: `Tool ${i}`,
      toolset: "core",
      requiredPermission: "read",
      actionCategory: "read",
      inputShape: {},
      outputSchema: { ok: true },
    }));
    const res = auditMcpSsot(
      makeValidMcpInput({
        tools,
        handlerNames: tools.map((t) => t.mcpName),
      }),
    );
    expect(res.errors.some((e) => e.includes("MAX_MCP_TOOL_COUNT"))).toBe(true);
  });

  test("rejects > 12 optional params and > 4000 schema bytes on non-baseline tools while keeping baseline locked", () => {
    const tooManyOptionalShape: Record<string, unknown> = {};
    for (let i = 0; i < MAX_OPTIONAL_PARAMS_PER_TOOL + 1; i += 1) {
      tooManyOptionalShape[`opt${i}`] = { description: `Opt ${i}`, optional: true };
    }
    const bloatedBytesShape: Record<string, unknown> = {
      payload: { description: "x".repeat(MAX_TOOL_SCHEMA_JSON_BYTES + 100) },
    };
    const res = auditMcpSsot(
      makeValidMcpInput({
        tools: [
          {
            mcpName: "new_many_opts",
            description: "Many opts",
            toolset: "core",
            requiredPermission: "read",
            actionCategory: "read",
            inputShape: tooManyOptionalShape,
            outputSchema: { ok: true },
          },
          {
            mcpName: "new_huge_schema",
            description: "Huge schema",
            toolset: "core",
            requiredPermission: "read",
            actionCategory: "read",
            inputShape: bloatedBytesShape,
            outputSchema: { ok: true },
          },
        ],
        handlerNames: ["new_many_opts", "new_huge_schema"],
      }),
    );
    expect(
      res.errors.some((e) => e.includes('"new_many_opts"') && e.includes("optional parameters")),
    ).toBe(true);
    expect(
      res.errors.some((e) => e.includes('"new_huge_schema"') && e.includes("input schema size")),
    ).toBe(true);

    // Baseline tool cannot exceed its exact pre-M1 cap by even 1 optional param.
    const baselineExceededShape: Record<string, unknown> = {};
    const limit = LEGACY_MCP_BLOAT_BASELINE.upsert_task?.maxOptionalParams ?? 15;
    for (let i = 0; i <= limit; i += 1) {
      baselineExceededShape[`opt${i}`] = { description: `Opt ${i}`, optional: true };
    }
    const baselineRes = auditMcpSsot(
      makeValidMcpInput({
        tools: [
          {
            mcpName: "upsert_task",
            description: "Task",
            toolset: "outline",
            requiredPermission: "write",
            actionCategory: "write",
            inputShape: baselineExceededShape,
            outputSchema: { ok: true },
          },
        ],
        handlerNames: ["upsert_task"],
      }),
    );
    expect(
      baselineRes.errors.some((e) => e.includes('"upsert_task"') && e.includes("optional parameters")),
    ).toBe(true);
  });

  test("fails closed when EXPECTED_PARAM_ID_PREFIXES references a missing ID_PREFIXES key", () => {
    const res = auditMcpSsot(
      makeValidMcpInput({
        idPrefixes: { document: "doc", space: "spc" },
      }),
    );
    expect(
      res.errors.some((e) =>
        e.includes('EXPECTED_PARAM_ID_PREFIXES.bindingId references missing ID_PREFIXES key "threadBinding"'),
      ),
    ).toBe(true);
  });

  test("fails closed on unmapped *Id parameter and allows NON_PREFIXED_ID_PARAMS", () => {
    const nonPrefixedParam = [...NON_PREFIXED_ID_PARAMS][0] ?? "externalThreadId";
    const okRes = auditMcpSsot(
      makeValidMcpInput({
        tools: [
          {
            mcpName: "inkade_ping",
            description: "Ping",
            toolset: "core",
            requiredPermission: "read",
            actionCategory: "read",
            inputShape: {
              [nonPrefixedParam]: { description: "External thread ID." },
            },
            outputSchema: { ok: true },
          },
        ],
      }),
    );
    expect(okRes.errors).toEqual([]);

    const badRes = auditMcpSsot(
      makeValidMcpInput({
        tools: [
          {
            mcpName: "inkade_ping",
            description: "Ping",
            toolset: "core",
            requiredPermission: "read",
            actionCategory: "read",
            inputShape: {
              unmappedEntityId: { description: "Some entity ID." },
            },
            outputSchema: { ok: true },
          },
        ],
      }),
    );
    expect(
      badRes.errors.some(
        (e) =>
          e.includes('parameter "unmappedEntityId"') &&
          e.includes("EXPECTED_PARAM_ID_PREFIXES") &&
          e.includes("NON_PREFIXED_ID_PARAMS"),
      ),
    ).toBe(true);
  });
});
