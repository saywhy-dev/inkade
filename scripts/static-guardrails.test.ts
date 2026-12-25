import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import tsParser from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import * as ts from "typescript";
import {
  auditCeilingRegression,
  auditHealthRatchet,
  auditStrictFrontendHealth,
  buildHealthReport,
  CEILING_METRICS,
  cyclomaticComplexity,
  DECLARATIVE_DATA_FILE_RE,
  EXPECTED_ERROR_REASON_CODES,
  HARD_CAP_CC,
  HARD_CAP_LOGIC_FILE_LINES,
  hardMaxLogicFileLines,
  HEALTH_RATCHET_CEILINGS,
  LEGACY_HIGH_COMPLEXITY_FREEZE_LIST,
  MAX_AS_NEVER_ESCAPES,
  MAX_DOT_CATCH_EMPTY,
  MAX_EXPECTED_ERROR_BY_REASON,
  MAX_FUNCTION_CYCLOMATIC_COMPLEXITY,
  parseBaseHealthRatchetCeilingsFromSource,
  parseHealthRatchetCeilingsFromSource,
  SIZE_EXEMPT_FILES,
  type HealthRatchetCeilings,
} from "./check-code-health.ts";
import { auditMobileNativeSecurity, auditNativeFileText } from "./lib/code-hygiene-guards.ts";
import { measureCodeSmellFile, scanCodeSmellRepo } from "./lib/code-smell-metrics.ts";
import {
  buildReferenceIndex,
  findUnusedKeys,
  isValidDynamicI18nPrefix,
} from "./check-i18n.ts";
import { inkadeArchitecturePlugin } from "./eslint-plugins/architecture/index.ts";
import {
  EXPECTED_ERROR_REASON_CODES as CORE_EXPECTED_ERROR_REASON_CODES,
  ignoreExpectedError as ignoreCoreExpectedError,
} from "../packages/core/src/index.ts";
import {
  auditAdePluginsCliParity,
  auditArtifactFreshness,
  auditMobileEditorAssetParity,
  buildArtifactDirectoryManifest,
  parseArtifactCliArgs,
  planArtifactChecks,
  runArtifactChecks,
  scanDirectoryOutputs,
} from "./check-artifacts.ts";
import {
  auditCoverageRatchet,
  countEffectiveSourceLines,
  DEFAULT_COVERAGE_THRESHOLDS,
  summarizeCoverageByLongestPrefix,
  type CoverageThreshold,
} from "./check-coverage-ratchet.ts";
import { buildStaticCheckSteps, parseStaticCheckCli } from "./run-static-checks.ts";
import {
  auditRatchetLock,
  auditRatchetLockSnapshots,
  parseRatchetLockCli,
} from "./check-ratchet-lock.ts";
import {
  createGitRatchetRuntime,
  resolveCiRatchetBaseRef,
  resolveCiRatchetBaseRefFromEnv,
  type CiRatchetGitRuntime,
} from "./lib/ci-baseline.ts";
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
import { auditTestHygiene, resolveTestHygieneBaseRefFromEnv } from "./check-test-hygiene.ts";
import { auditKnipExports, auditKnipReport, KNIP_BASELINE } from "./check-knip.ts";
import {
  applyMutantToSource,
  collectAstMutants,
  DEFAULT_MUTATION_TARGETS,
  evaluateMutationVerdict,
  isProtectedMutationSource,
  MAX_TARGET_TIMEOUT_RATE_PCT,
  runMutationAudit,
  type MutationTargetConfig,
} from "./run-mutation-tests.ts";

const ZERO_CEILINGS: HealthRatchetCeilings = {
  giantLogicFiles: 0,
  silentCatches: 0,
  hardcodedCjkStrings: 0,
  typeAssertionEscapes: 0,
  highComplexityFunctions: 0,
  maxCyclomaticComplexity: 2,
  intentionalFallbackCatches: 0,
  jsonParseAs: 0,
  loggedOnlyCatches: 0,
  eslintDisableDirectives: 0,
  allowlistEntries: 0,
  allowlistHits: 0,
};

async function lintArchRule(
  ruleName: string,
  code: string,
  filePath: string,
): Promise<readonly string[]> {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.{ts,tsx}"],
        languageOptions: {
          parser: tsParser,
          parserOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            ecmaFeatures: { jsx: true },
          },
        },
        plugins: {
          "inkade-arch": inkadeArchitecturePlugin as never,
        },
        rules: {
          [ruleName]: "error",
        },
      },
    ],
  });
  const results = await eslint.lintText(code, { filePath });
  return results.flatMap((res) =>
    res.messages.map((msg) => `${msg.ruleId ?? "unknown"}: ${msg.message}`),
  );
}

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
    "--info-border: color-mix(in oklab, blue 30%, transparent);",
    "--info-subtle: color-mix(in oklab, blue 10%, transparent);",
    "--success-border: color-mix(in oklab, green 30%, transparent);",
    "--success-subtle: color-mix(in oklab, green 10%, transparent);",
    "--warning-border: color-mix(in oklab, amber 35%, transparent);",
    "--warning-subtle: color-mix(in oklab, amber 10%, transparent);",
    "--destructive-border: color-mix(in oklab, red 30%, transparent);",
    "--destructive-subtle: color-mix(in oklab, red 10%, transparent);",
  ].join("\n  ");
  const requiredDarkBoundaries = [
    "--info-border: color-mix(in oklab, blue 40%, transparent);",
    "--info-subtle: color-mix(in oklab, blue 15%, transparent);",
    "--success-border: color-mix(in oklab, green 40%, transparent);",
    "--success-subtle: color-mix(in oklab, green 15%, transparent);",
    "--warning-border: color-mix(in oklab, amber 40%, transparent);",
    "--warning-subtle: color-mix(in oklab, amber 15%, transparent);",
    "--destructive-border: color-mix(in oklab, red 40%, transparent);",
    "--destructive-subtle: color-mix(in oklab, red 15%, transparent);",
  ].join("\n  ");
  writeRepoFile(
    root,
    "packages/ui/src/control-ui/control-ui.css",
    `@import "./inkade-skin.css";\n[data-skin="inkade"] {\n  ${requiredBridges}\n}\n.dark [data-skin="inkade"] {\n  ${requiredDarkBoundaries}\n}\n`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/control-ui/control-ui-base.css",
    `@layer components {\n  :where(:root, [data-skin]) {\n    --pill-radius: var(--radius-control);\n  }\n}\n`,
  );
  for (const [rel, val] of [
    ["packages/ui/src/vendor/skins/linear/linear-surfaces.css", "9999px"],
  ] as const) {
    writeRepoFile(
      root,
      rel,
      `@layer components {\n  :where([data-skin]) {\n    --pill-radius: ${val};\n  }\n}\n`,
    );
  }
  writeRepoFile(
    root,
    "packages/ui/src/vendor/skins/linear/skin.css",
    `[data-skin="linear"] {\n  --primary: #5e6ad2;\n}\n`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/theme/tokens-base.css",
    `:root {\n  --duration-fast: 150ms;\n  ${requiredBridges}\n}\n.dark {\n  ${requiredDarkBoundaries}\n}\n`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/theme/tokens.css",
    `:root {
  --inkade-header-h: 44px;
  --inkade-subheader-h: 36px;
  --inkade-pane-header-h: 36px;
  --inkade-pane-divider: #e5e5e5;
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
  --inkade-pill-h-compact: 1.125rem;
  --inkade-pill-h: 1.25rem;
  --inkade-pill-h-chip: 1.5rem;
  --inkade-pill-text: 0.6875rem;
  --inkade-pill-text-chip: 0.75rem;
  --inkade-scroll-gutter: 8px;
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
    "packages/ui/src/primitives/tag-pill.tsx",
    `export function TagPill() { const classes = "inline-flex rounded-[var(--nest-radius,var(--pill-radius))] border"; return <span className={classes} data-slot="tag-pill"><button className="rounded-full" data-slot="tag-pill-remove" /></span>; }\n`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/primitives/tag-list.tsx",
    `export const TAG_OVERFLOW_PILL_BASE_CLASS = "inline-flex rounded-[var(--nest-radius,var(--pill-radius))] border";\n`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/primitives/property-option-pill.tsx",
    `export function PropertyOptionPill() { return <span className="inline-flex rounded-[var(--nest-radius,var(--pill-radius))] border" data-slot="property-option-pill" />; }\n`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/primitives/filter-chip.tsx",
    `const SHAPE_CLASSES = { pill: "rounded-[var(--nest-radius,var(--pill-radius))]", rounded: "rounded-[var(--radius-control)]" }; export function FilterChip() { return <button className={\`inline-flex border \${SHAPE_CLASSES.pill}\`} data-slot="filter-chip" />; }\n`,
  );
  writeRepoFile(
    root,
    "packages/ui/src/primitives/domain-badges.tsx",
    `export function AdePlatformBadge() { return <span className="inline-flex rounded-[var(--nest-radius,var(--pill-radius))] border" data-slot="ade-platform-badge" />; }\n`,
  );
  writeRepoFile(
    root,
    "packages/editor/src/core/AdeThreadChip.tsx",
    `export function AdeThreadChip() { return <><button className="inline-flex rounded-[var(--nest-radius,var(--pill-radius))] border" data-slot="ade-thread-chip"><span className="size-1.5 rounded-full" /></button><div className="rounded-md" /></>; }\n`,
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

  test("check-css-tokens rejects tokens.css missing the PaneHeader L1 geometry tokens", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    const tokensPath = join(repo, "packages/ui/src/theme/tokens.css");
    const stripped = readFileSync(tokensPath, "utf8")
      .split("\n")
      .filter(
        (line) => !line.includes("--inkade-pane-header-h") && !line.includes("--inkade-pane-divider"),
      )
      .join("\n");
    writeFileSync(tokensPath, stripped, "utf8");

    const errors = auditCssTokens(repo).errors;
    expect(errors.some((e) => e.includes("--inkade-pane-header-h"))).toBe(true);
    expect(errors.some((e) => e.includes("--inkade-pane-divider"))).toBe(true);
  });

  test("check-css-tokens enforces semantic light/dark tokens, L1 pill/scroll tokens, layered --pill-radius across 7 skins, and allowlisted pill primitive AST rules", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    expect(auditCssTokens(repo).errors).toEqual([]);

    // Drop L1 pill/scroll tokens, drop dark --warning-border, unlayer --pill-radius + spoof in comment, and break pill primitive radius/border
    const tokensPath = join(repo, "packages/ui/src/theme/tokens.css");
    writeFileSync(
      tokensPath,
      readFileSync(tokensPath, "utf8")
        .split("\n")
        .filter((line) => !line.includes("--inkade-pill-h:") && !line.includes("--inkade-scroll-gutter:"))
        .join("\n"),
      "utf8",
    );
    writeRepoFile(
      repo,
      "packages/ui/src/theme/tokens-base.css",
      readFileSync(join(repo, "packages/ui/src/theme/tokens-base.css"), "utf8").replace(
        /--warning-border: color-mix\(in oklab, amber 40%, transparent\);/,
        "",
      ),
    );
    writeRepoFile(
      repo,
      "packages/ui/src/vendor/skins/linear/linear-surfaces.css",
      `/* @layer components { :where([data-skin]) { --pill-radius: 9999px; } } */\n[data-skin="linear"] { --pill-radius: 9999px; }\n`,
    );
    writeRepoFile(
      repo,
      "packages/ui/src/primitives/tag-pill.tsx",
      `export function TagPill() { const classes = "inline-flex rounded-full border-0"; return <span className={classes} data-slot="tag-pill"><button className="rounded-full" data-slot="tag-pill-remove" /></span>; }\n`,
    );

    const errors = auditCssTokens(repo).errors;
    expect(errors.some((e) => e.includes("--inkade-pill-h"))).toBe(true);
    expect(errors.some((e) => e.includes("--inkade-scroll-gutter"))).toBe(true);
    expect(errors.some((e) => e.includes("dark-mode semantic boundary token: --warning-border"))).toBe(true);
    expect(errors.some((e) => e.includes("linear/linear-surfaces.css") && e.includes("outside @layer components"))).toBe(true);
    expect(errors.some((e) => e.includes('skin "linear" is missing --pill-radius'))).toBe(true);
    expect(errors.some((e) => e.includes("tag-pill.tsx") && e.includes("rounded-full"))).toBe(true);
    expect(errors.some((e) => e.includes("tag-pill.tsx") && e.includes("border-0"))).toBe(true);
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

  test("check-code-health AST traversal ignores comments/strings while catching real catches, fallback comments, and as never escapes", () => {
    const repo = createTempRepo();

    // Positive control: strings & regex literals mentioning intentional-fallback: or as never yield 0 hits
    writeRepoFile(
      repo,
      "packages/core/src/clean-with-strings.ts",
      `export const rx = /intentional-fallback:/;
export const docStrings = [
  "intentional-fallback: only a string",
  "value as never",
  "try { a(); } catch { return null; }",
];
`,
    );

    const cleanReport = buildHealthReport(repo);
    expect(cleanReport.sourceFiles).toBe(1);
    expect(cleanReport.silentCatches).toEqual([]);
    expect(cleanReport.intentionalFallbackCatches).toEqual([]);
    expect(cleanReport.asNeverEscapes).toEqual([]);

    // Negative control: real AST catch, free-text fallback comment, and `as never` are caught accurately
    writeRepoFile(
      repo,
      "apps/web/src/real-violations.ts",
      `import { ignoreExpectedError } from "@inkade/core";
export function handle(x: unknown): number {
  try {
    return (x as never);
  } catch {
    // intentional-fallback: free text comment should be counted
    return 0;
  }
}
export function ack(err: unknown): void {
  try {
    throw err;
  } catch (caught) {
    ignoreExpectedError(caught, "not_found");
  }
}
`,
    );

    const badReport = buildHealthReport(repo);
    expect(badReport.asNeverEscapes).toHaveLength(1);
    expect(badReport.intentionalFallbackCatches).toHaveLength(1);
    expect(badReport.silentCatches).toEqual([]);
    expect(auditHealthRatchet(badReport, ZERO_CEILINGS).ratchetDiagnostics.some((d) =>
      d.includes("intentionalFallbackCatches=1"),
    )).toBe(true);
  });

  test("mutation gate fails closed on unconfigured protected sources and never counts timeouts as kills (DEF-04/DEF-18)", async () => {
    expect(isProtectedMutationSource("apps/server/src/auth/principal.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/services/scope-guard.ts")).toBe(true);
    expect(isProtectedMutationSource("packages/core/src/scope.ts")).toBe(true);
    expect(isProtectedMutationSource("packages/core/src/sync/protocol.ts")).toBe(true);
    expect(isProtectedMutationSource("packages/core/src/query/compiler.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/application/command-pipeline.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/services/attachment-orphan-gc.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/lib/ssrf-fetch.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/routes/v1/documents.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/mcp/handlers/objects.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/services/public-attachment-binding.ts")).toBe(true);
    expect(isProtectedMutationSource("packages/db/src/repositories/sqlite/stores/workspace-auth/space-ops.ts")).toBe(true);
    expect(isProtectedMutationSource("packages/db/src/repositories/sqlite/sync-hydrate-scope.ts")).toBe(true);
    expect(isProtectedMutationSource("apps/server/src/services/preferences-service.ts")).toBe(false);
    expect(isProtectedMutationSource("packages/sdk/src/query-keys.ts")).toBe(false);
    expect(isProtectedMutationSource("apps/server/src/services/scope-guard.test.ts")).toBe(false);
    expect(isProtectedMutationSource("docs/DEPLOYMENT.md")).toBe(false);
    expect(isProtectedMutationSource("apps/web/src/index.css")).toBe(false);

    const failClosed = await runMutationAudit({
      mutateFiles: ["apps/server/src/services/scope-guard.ts"],
      reportJsonPath: "/tmp/inkade-test-mutation-fail-closed.json",
      // Isolated target list: this assertion must keep failing closed even while
      // `apps/server/src/services/scope-guard.ts` is registered in DEFAULT_MUTATION_TARGETS.
      targetsOverride: DEFAULT_MUTATION_TARGETS.filter(
        (t) => t.file !== "apps/server/src/services/scope-guard.ts",
      ),
    });
    expect(failClosed.passed).toBe(false);
    expect(failClosed.summaries).toEqual([]);
    expect(failClosed.failure).toEqual({
      reason: "unmatched-protected-sources",
      files: ["apps/server/src/services/scope-guard.ts"],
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

  test("check-test-hygiene restricts archaeology filenames to newly added files", () => {
    const repo = createTempRepo();
    // Pre-existing archaeology filenames not in addedFiles must not fail closed.
    writeRepoFile(repo, "apps/server/src/pr01-grandfathered.test.ts", "export const ok = true;\n");
    expect(auditTestHygiene(repo, { addedFiles: ["packages/core/src/scope-rules.test.ts"] })).toEqual([]);

    const violations = auditTestHygiene(repo, {
      addedFiles: [
        "apps/server/src/pr99-legacy.test.ts",
        "apps/web/src/phase12-tabs.test.tsx",
        "packages/core/src/tasks-v9.test.ts",
        "packages/core/src/scope-rules.test.ts",
        "docs/phase12-notes.md",
      ],
    });
    expect(violations.map((v) => `${v.rule}:${v.file}`)).toEqual([
      "no-archaeology-test-name:apps/server/src/pr99-legacy.test.ts",
      "no-archaeology-test-name:apps/web/src/phase12-tabs.test.tsx",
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
      "packages/editor-host/src/",
    ]) {
      const configured = DEFAULT_COVERAGE_THRESHOLDS.find((t) => t.prefix === prefix);
      expect(configured).toBeDefined();
      expect(configured!.retired).toBeUndefined();
      expect(configured!.minTrueSourceLinePct).toBeGreaterThan(0);
      expect(configured!.minInstrumentedFilePct).toBeGreaterThan(0);
    }
    const retiredEditorBucket = DEFAULT_COVERAGE_THRESHOLDS.find(
      (t) => t.prefix === "apps/web/src/features/mobile-editor/",
    );
    expect(retiredEditorBucket).toBeDefined();
    expect(retiredEditorBucket!.retired).toBe(true);
    expect(retiredEditorBucket!.replacedBy).toEqual(["packages/editor-host/src/"]);
    expect(retiredEditorBucket!.minLinePct).toBe(74);
    expect(retiredEditorBucket!.minTrueSourceLinePct).toBe(79);
    expect(retiredEditorBucket!.minInstrumentedFilePct).toBe(100);
    const editorHostBucket = DEFAULT_COVERAGE_THRESHOLDS.find(
      (t) => t.prefix === "packages/editor-host/src/",
    );
    expect(editorHostBucket).toBeDefined();
    expect(editorHostBucket!.minLinePct).toBeGreaterThanOrEqual(74);
    expect(editorHostBucket!.minTrueSourceLinePct).toBeGreaterThanOrEqual(79);
    expect(editorHostBucket!.minInstrumentedFilePct).toBeGreaterThanOrEqual(100);
  });

  test("check-code-health flags >1000L logic files in both strict gates while exempting declarative data", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "packages/core/src/catalog.ts", "export const value = 1;\n");
    expect(buildHealthReport(repo).giantLogicFiles).toEqual([]);

    const bigLogic = "export const value = 1;\n".repeat(hardMaxLogicFileLines + 1);
    writeRepoFile(repo, "packages/core/src/engine.ts", bigLogic);
    writeRepoFile(repo, "packages/ui/src/icons/SiteBrandIcons.tsx", bigLogic);
    writeRepoFile(repo, "packages/ui/src/icons/BrandIcons.tsx", bigLogic);
    writeRepoFile(repo, "packages/i18n/locales/zh-CN.ts", bigLogic);
    const report = buildHealthReport(repo);

    expect(report.giantLogicFiles.map((f) => f.file)).toEqual(["packages/core/src/engine.ts"]);
    expect(report.giantLogicFiles[0]!.lines).toBeGreaterThan(hardMaxLogicFileLines);
    expect(DECLARATIVE_DATA_FILE_RE.test("packages/ui/src/icons/SiteBrandIcons.tsx")).toBe(true);
    expect(DECLARATIVE_DATA_FILE_RE.test("packages/ui/src/icons/BrandIcons.tsx")).toBe(true);
    expect(DECLARATIVE_DATA_FILE_RE.test("packages/i18n/locales/zh-CN.ts")).toBe(true);

    const strict = auditStrictFrontendHealth(report);
    expect(strict.passed).toBe(false);
    expect(strict.giantLogicFiles.map((f) => f.file)).toEqual(["packages/core/src/engine.ts"]);
    expect(strict.diagnostics.some((d) => d.includes("[giant-logic-file >1000L]"))).toBe(true);
    const ratchet = auditHealthRatchet(report);
    expect(ratchet.passed).toBe(false);
    expect(ratchet.ratchetDiagnostics.some((d) => d.includes("giantLogicFiles=1"))).toBe(true);
    expect(auditStrictFrontendHealth(buildHealthReport(repo)).passed).toBe(false);
  });

  test("check-code-health ratchet ceilings, hard caps, and asNeverEscapes are locked cleanly", () => {
    const live = buildHealthReport();
    expect(live.workspaces).toHaveLength(18);
    expect(HARD_CAP_LOGIC_FILE_LINES).toBeGreaterThanOrEqual(hardMaxLogicFileLines);
    expect(HARD_CAP_CC).toBeGreaterThanOrEqual(MAX_FUNCTION_CYCLOMATIC_COMPLEXITY);
    expect(Number.isInteger(MAX_AS_NEVER_ESCAPES) && MAX_AS_NEVER_ESCAPES >= 0).toBe(true);
    expect(Number.isInteger(MAX_DOT_CATCH_EMPTY) && MAX_DOT_CATCH_EMPTY >= 0).toBe(true);
    expect(LEGACY_HIGH_COMPLEXITY_FREEZE_LIST).toBeInstanceOf(Set);
    const scalarCeilingKeys = [
      "maxCyclomaticComplexity",
      "eslintDisableDirectives",
      "allowlistEntries",
      "allowlistHits",
    ] as const;
    const expectedCeilingKeys = [...CEILING_METRICS, ...scalarCeilingKeys].sort();
    expect(Object.keys(HEALTH_RATCHET_CEILINGS).sort()).toEqual(expectedCeilingKeys);
    for (const key of expectedCeilingKeys) {
      const ceiling = HEALTH_RATCHET_CEILINGS[key];
      expect(Number.isInteger(ceiling) && ceiling >= 0).toBe(true);
    }
    for (const metric of CEILING_METRICS) {
      // One-way ratchet (enforced by check:ratchet-lock): paying down debt must never turn green
      // builds red, while any new violation above the locked ceiling still fails immediately.
      expect(live[metric].length).toBeLessThanOrEqual(HEALTH_RATCHET_CEILINGS[metric]);
    }
    for (const key of scalarCeilingKeys) {
      expect(live[key]).toBeLessThanOrEqual(HEALTH_RATCHET_CEILINGS[key]);
    }
    expect(live.hardCapLogicFiles).toEqual([]);
    expect(live.hardCapComplexityFunctions).toEqual([]);
    expect(live.asNeverEscapes.length).toBeLessThanOrEqual(MAX_AS_NEVER_ESCAPES);
    expect(live.dotCatchEmpty).toBeLessThanOrEqual(MAX_DOT_CATCH_EMPTY);
    expect(auditHealthRatchet(live).passed).toBe(true);
  }, 30_000);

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

  test("check-code-health --strict blocks 1000L logic files and real ratchet metrics, tolerating 450L files/140L functions/10 hooks", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "packages/core/src/clean.ts", "export const clean = 1;\n");
    const cleanReport = buildHealthReport(repo);
    expect(cleanReport.workspaces).toContain("packages/core");
    expect(auditHealthRatchet(cleanReport, ZERO_CEILINGS, new Set()).passed).toBe(true);

    // The retired 400L/120L/8-hook walls must no longer fail either audit.
    writeRepoFile(repo, "packages/core/src/huge.ts", "export const v = 1;\n".repeat(450));
    writeRepoFile(
      repo,
      "packages/core/src/huge-function.ts",
      `export function giant() {\n${"  const n = 1;\n".repeat(135)}  return 0;\n}\n`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/many-hooks.tsx",
      `export function ManyHooks() {\n${"  useState(1);\n".repeat(10)}\n  return null;\n}\n`,
    );
    const tolerated = buildHealthReport(repo);
    expect(tolerated.giantLogicFiles).toEqual([]);
    expect(auditStrictFrontendHealth(tolerated).passed).toBe(true);
    expect(auditHealthRatchet(tolerated, ZERO_CEILINGS).ratchetDiagnostics).toEqual([]);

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
    writeRepoFile(repo, "packages/core/src/giant.ts", "export const v = 1;\n".repeat(1001));

    const regressed = buildHealthReport(repo);
    expect(regressed.giantLogicFiles).toHaveLength(1);
    expect(regressed.silentCatches).toHaveLength(1);
    expect(regressed.hardcodedCjkStrings).toHaveLength(1);
    expect(regressed.typeAssertionEscapes).toHaveLength(2);
    const ratchetAudit = auditHealthRatchet(regressed, ZERO_CEILINGS);
    expect(ratchetAudit.passed).toBe(false);
    expect(ratchetAudit.ratchetDiagnostics.map((d) => d.split("=")[0])).toEqual([
      "giantLogicFiles",
      "silentCatches",
      "hardcodedCjkStrings",
      "typeAssertionEscapes",
    ]);
    expect(auditHealthRatchet(regressed, HEALTH_RATCHET_CEILINGS).passed).toBe(false);

    const strictAudit = auditStrictFrontendHealth(buildHealthReport(repo));
    expect(strictAudit.passed).toBe(false);
    expect(auditHealthRatchet(regressed, HEALTH_RATCHET_CEILINGS).zeroToleranceDiagnostics.some(
      (d) => d.includes("packages/core/src/giant.ts"),
    )).toBe(true);
  });

  test("ESLint inkade-arch/no-skipped-or-focused-tests rejects skipIf/onlyIf/failIf, alias destructuring, ImportNamespaceSpecifier, and const r = test.skip", async () => {
    expect(
      await lintArchRule(
        "inkade-arch/no-skipped-or-focused-tests",
        [
          '// test.skipIf(true)("comment only", () => {});',
          '/* test.concurrent.onlyIf(false)("comment only", () => {}); */',
          'export const note = "it.failIf(true)";',
          'const pagination = { skip: (n: number) => n }; pagination.skip(5);',
          "",
        ].join("\n"),
        "packages/core/src/clean.test.ts",
      ),
    ).toEqual([]);

    const cases = [
      'it.skip("deferred", () => {});\n',
      'test.only("focused", () => {});\n',
      'describe.todo("missing", () => {});\n',
      'test.skipIf(true)("deferred", () => {});\n',
      'it.concurrent.onlyIf(false)("focused", () => {});\n',
      'describe.sequential.failIf(true)("expected failure", () => {});\n',
      'test["skip"]("bracket", () => {});\n',
      'import { test as t } from "bun:test";\nt.skip("aliased", () => {});\n',
      'import * as bt from "bun:test";\nbt.test.skip("ns", () => {});\n',
      'const { skip: s } = test;\ns("destructured", () => {});\n',
      'const r = test.skip;\nr("bound", () => {});\n',
    ];
    for (const snippet of cases) {
      const msgs = await lintArchRule(
        "inkade-arch/no-skipped-or-focused-tests",
        snippet,
        "apps/web/src/sample.test.ts",
      );
      expect(msgs.length).toBeGreaterThanOrEqual(1);
    }
  });

  test("check:artifacts verifies built output, honestly skips unbuilt output and fails bad artifacts", async () => {
    const repo = createTempRepo();
    expect(planArtifactChecks(repo).map((plan) => plan.kind)).toEqual(["skip", "skip", "skip"]);

    writeRepoFile(repo, "apps/web/dist/index.html", "html");
    writeRepoFile(repo, "packages/editor-host/dist/index.html", "html");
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
    writeRepoFile(repo, "packages/editor-host/dist/index.html", "same");
    writeRepoFile(repo, "packages/editor-host/dist/assets/app.js", "same");
    writeRepoFile(repo, "apps/mobile/assets/web-dist/index.html", "same");
    writeRepoFile(repo, "apps/mobile/assets/web-dist/assets/app.js", "DRIFTED");

    const stats = scanDirectoryOutputs(join(repo, "packages/editor-host/dist"), 6);
    expect(stats.fileCount).toBe(2);
    expect(stats.oldestMs).toBeGreaterThan(0);
    expect(stats.staleFiles).toBe(0);
    expect(scanDirectoryOutputs(join(repo, "packages/editor-host/dist"), 6, Date.now() + 5_000).staleFiles).toBe(2);

    const source = buildArtifactDirectoryManifest(repo, "packages/editor-host/dist");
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

  test("check-knip hard-fails new dead files/unlisted/unresolved imports and enforces a zero dead-export ceiling", () => {
    const clean = JSON.stringify({
      issues: [{ files: [], dependencies: [], unlisted: [], unresolved: [], binaries: [], exports: [] }],
    });
    expect(auditKnipReport(clean).passed).toBe(true);
    expect(auditKnipExports(clean).count).toBe(0);
    expect(KNIP_BASELINE.deadExports).toBe(0);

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

  test("check-test-hygiene blocks w4-* and hygiene-* newly added filenames", () => {
    const repo = createTempRepo();
    const violations = auditTestHygiene(repo, {
      addedFiles: [
        "apps/server/src/w4-smoke.test.ts",
        "scripts/hygiene-regression.test.ts",
        "scripts/static-guardrails.test.ts",
      ],
    });
    expect(violations.map((v) => v.file)).toEqual([
      "apps/server/src/w4-smoke.test.ts",
      "scripts/hygiene-regression.test.ts",
    ]);
  });

  test("check-css-tokens supports quote-aware comment masking and directory-scoped setProperty declarations", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    writeRepoFile(
      repo,
      "packages/ui/src/vendor/skins/linear/skin.css",
      `/* --inkade-header-h: 99px; */
[data-skin="linear"] {
  content: "/* not a comment */";
  --primary: #5e6ad2;
}
`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/components/GoodTokens.tsx",
      `el.style.setProperty("--inkade-dynamic-row", "12px");\nexport const cls = "gap-[var(--inkade-pad-pane,12px)] m-[var(--inkade-dynamic-row,8px)]";\n`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/components/SiblingConsumer.css",
      `.row { gap: var(--inkade-dynamic-row, 8px); }\n`,
    );
    expect(auditCssTokens(repo).errors).toEqual([]);

    // Cross-directory reference must NOT inherit setProperty from components/.
    writeRepoFile(
      repo,
      "apps/web/src/other/CrossDirLeak.css",
      `.leak { gap: var(--inkade-dynamic-row, 8px); }\n`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/components/BadFallbackToken.tsx",
      `export const badCls = "gap-[var(--inkade-missing-fallback,12px)]";\n`,
    );
    // Real L1 override after a quoted "/* not a comment */" must still be caught.
    writeRepoFile(
      repo,
      "packages/ui/src/vendor/skins/linear/skin.css",
      `[data-skin="linear"] {\n  content: "/* not a comment */";\n  --inkade-header-h: 99px;\n}\n`,
    );
    const failed = auditCssTokens(repo).errors;
    expect(failed.some((e) => e.includes("--inkade-missing-fallback"))).toBe(true);
    expect(failed.some((e) => e.includes("CrossDirLeak.css") && e.includes("--inkade-dynamic-row"))).toBe(true);
    expect(failed.some((e) => e.includes("--inkade-header-h"))).toBe(true);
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
  }, 30_000);

  test("check-icons passes symmetric packs and catches missing keys, lazy leaks, and direct icon imports", async () => {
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

    // Inject missing keys & lazy leak (direct icon imports are enforced by ESLint).
    writeRepoFile(repo, "packages/ui/src/icons/packs/lucide.ts", 'const ICONS = { check: () => null } as const;\nexport const lucidePack = { id: "lucide", icons: ICONS };\n');
    writeRepoFile(repo, "packages/ui/src/icons/index.ts", 'export { lucidePack } from "./packs/lucide.ts";\n');

    const failed = auditIcons(repo).errors;
    expect(failed.some((e) => e.includes('missing semantic key "search"'))).toBe(true);
    expect(failed.some((e) => e.includes("must not statically import lazy icon packs"))).toBe(true);
    expect(
      (await lintArchRule(
        "inkade-arch/no-direct-icon-library-import",
        'import { Search } from "lucide-react";\nexport const x = Search;\n',
        "apps/web/src/BadIconUsage.tsx",
      )).length,
    ).toBe(1);
    expect(
      (await lintArchRule(
        "inkade-arch/no-direct-icon-library-import",
        'export { Search } from "lucide-react";\nexport * from "lucide-react";\nexport const load = () => import("lucide-react");\n',
        "apps/web/src/BadIconReexport.tsx",
      )).length,
    ).toBe(3);
  });

  test("check-motion audits React Native Animated useNativeDriver and rejects arbitrary >=4-char comments", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);

    // Positive controls: explicit useNativeDriver: true, structured rn-layout-driver comment on false,
    // and reduced-motion-guarded LayoutAnimation.configureNext (both early-return and negated if).
    writeRepoFile(
      repo,
      "apps/mobile/src/components/GoodRnMotion.tsx",
      `import { Animated, LayoutAnimation } from "react-native";
export function runGoodMotion(v: Animated.Value, reducedMotion: boolean) {
  Animated.timing(v, { toValue: 1, duration: 120, useNativeDriver: true }).start();
  Animated.spring(v, {
    toValue: 2,
    useNativeDriver: false, // rn-layout-driver: width interpolation cannot run on native driver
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

    // Negative controls: missing useNativeDriver, arbitrary >=4-char comment on useNativeDriver: false,
    // and unguarded LayoutAnimation.configureNext in both apps/mobile/app and apps/mobile/src.
    writeRepoFile(
      repo,
      "apps/mobile/app/BadScreenMotion.tsx",
      `import { Animated, LayoutAnimation } from "react-native";
export function runBadScreenMotion(v: Animated.Value) {
  Animated.timing(v, { toValue: 1, duration: 150 }).start();
  Animated.spring(v, { toValue: 0, useNativeDriver: false }).start();
  Animated.timing(v, { toValue: 1, duration: 120, useNativeDriver: false /* todo fix later */ }).start();
  LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
}
`,
    );

    const failed = auditMotion(repo);
    expect(failed.violations.map((v) => `${v.file}:${v.rule}`)).toEqual([
      "apps/mobile/app/BadScreenMotion.tsx:rn-animated-use-native-driver",
      "apps/mobile/app/BadScreenMotion.tsx:rn-animated-native-driver-false-comment",
      "apps/mobile/app/BadScreenMotion.tsx:rn-animated-native-driver-false-comment",
      "apps/mobile/app/BadScreenMotion.tsx:rn-layout-animation-reduced-motion",
    ]);
  });

  test("check-code-health --strict-frontend enforces the 1000L logic wall and <=220L mobile route shells", () => {
    const repo = createTempRepo();

    // Positive control: 450L logic, 140L function and 10 hooks are no longer walls.
    writeRepoFile(repo, "apps/web/src/CleanCard.tsx", "export const CleanCard = () => null;\n");
    writeRepoFile(repo, "apps/mobile/app/clean.tsx", `${"const x = 1;\n".repeat(120)}export default x;\n`);
    writeRepoFile(repo, "apps/server/src/services/big-backend.ts", `${"export const a = 1;\n".repeat(450)}`);
    writeRepoFile(
      repo,
      "packages/sync-engine/src/big-fn.ts",
      `export function giantSync() {\n${"  const n = 1;\n".repeat(135)}  return 0;\n}\n`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/many-hooks.tsx",
      `export function ManyHooks() {\n${"  useState(1);\n".repeat(10)}\n  return null;\n}\n`,
    );

    const cleanAudit = auditStrictFrontendHealth(buildHealthReport(repo));
    expect(cleanAudit.passed).toBe(true);
    expect(cleanAudit.diagnostics).toEqual([]);

    // 1. 1001L logic file anywhere (declarative data exempt) and 2. >220L Expo Router shell.
    writeRepoFile(repo, "packages/sdk/src/bloated.ts", `${"export const v = 1;\n".repeat(1001)}`);
    writeRepoFile(
      repo,
      "apps/mobile/app/bloated-route.tsx",
      `${"const row = 1;\n".repeat(225)}export default row;\n`,
    );

    const badAudit = auditStrictFrontendHealth(buildHealthReport(repo));
    expect(badAudit.passed).toBe(false);
    expect(badAudit.giantLogicFiles.map((f) => f.file)).toEqual(["packages/sdk/src/bloated.ts"]);
    expect(badAudit.oversizedMobileRouteShells.map((f) => f.file)).toEqual([
      "apps/mobile/app/bloated-route.tsx",
    ]);
    expect(badAudit.diagnostics).toHaveLength(2);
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
          file: "packages/sdk/src/offline-queue.ts",
          tests: ["packages/sdk/src/offline-queue.test.ts"],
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
        "apps/server/src/services/sync/unconfigured-partial.ts",
      ],
    });
    expect(res.passed).toBe(false);
    expect(res.summaries).toEqual([]);
    expect(res.failure).toEqual({
      reason: "unmatched-protected-sources",
      files: ["apps/server/src/services/sync/unconfigured-partial.ts"],
    });
  });

  test("Option (a): skips explicit retired targets and on-disk zero-mutant barrels only", async () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "apps/server/src/services/sync/pure-barrel.ts",
      `export { helper } from "./helper.ts";\nexport type { Options } from "./types.ts";\n`,
    );

    // 1. Explicit legacy V3.4 retired target (`retired: true`, whitelisted unmapped) is skipped.
    const retiredSkip = await runMutationAudit({
      repoRoot: repo,
      mutateFiles: ["packages/sync-engine/src/idb/outbox-db.ts"],
      targetsOverride: [
        {
          file: "packages/sync-engine/src/idb/outbox-db.ts",
          tests: ["packages/sync-engine/src/idb/outbox-db.test.ts"],
          minKillRatePct: 85,
          retired: true,
        },
      ],
    });
    expect(retiredSkip.passed).toBe(true);
    expect(retiredSkip.summaries).toEqual([]);
    expect(retiredSkip.failure).toBeUndefined();

    // 2. On-disk pure re-export/type barrel with 0 AST mutants is skipped.
    const barrelSkip = await runMutationAudit({
      repoRoot: repo,
      mutateFiles: ["apps/server/src/services/sync/pure-barrel.ts"],
      targetsOverride: [],
    });
    expect(barrelSkip.passed).toBe(true);
    expect(barrelSkip.summaries).toEqual([]);
    expect(barrelSkip.failure).toBeUndefined();
  });

  test("Option (a) never skips missing or mutant-bearing unregistered protected sources", async () => {
    const repo = createTempRepo();

    // Absent from disk => still fail closed (never a blind `!existsSync` skip).
    const missing = await runMutationAudit({
      repoRoot: repo,
      mutateFiles: ["apps/server/src/services/sync/never-created.ts"],
      targetsOverride: [],
    });
    expect(missing.passed).toBe(false);
    expect(missing.summaries).toEqual([]);
    expect(missing.failure).toEqual({
      reason: "unmatched-protected-sources",
      files: ["apps/server/src/services/sync/never-created.ts"],
    });

    // Present on disk but still mutable => fail closed too (only true 0-mutant barrels skip).
    writeRepoFile(
      repo,
      "apps/server/src/services/sync/mutable-unregistered.ts",
      `export function pick(a: number, b: number): boolean {\n  return a >= b && !Number.isNaN(a);\n}\n`,
    );
    const mutable = await runMutationAudit({
      repoRoot: repo,
      mutateFiles: ["apps/server/src/services/sync/mutable-unregistered.ts"],
      targetsOverride: [],
    });
    expect(mutable.passed).toBe(false);
    expect(mutable.summaries).toEqual([]);
    expect(mutable.failure).toEqual({
      reason: "unmatched-protected-sources",
      files: ["apps/server/src/services/sync/mutable-unregistered.ts"],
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
      silentCatches: parsedLive.silentCatches - 1,
      maxCyclomaticComplexity: parsedLive.maxCyclomaticComplexity - 2,
    };
    expect(auditCeilingRegression(parsedLive, lowered)).toEqual([]);

    const syntheticSource = `
      // HEALTH_RATCHET_CEILINGS = { oversizedFiles: 999 }
      export const HEALTH_RATCHET_CEILINGS = {
        giantLogicFiles: 0,
        silentCatches: 40,
        hardcodedCjkStrings: 5,
        typeAssertionEscapes: 60,
        highComplexityFunctions: 7,
        maxCyclomaticComplexity: 35,
        intentionalFallbackCatches: 10,
        jsonParseAs: 4,
        loggedOnlyCatches: 1,
        eslintDisableDirectives: 2,
        allowlistEntries: 0,
        allowlistHits: 0,
      } as const;
    `;
    const base = parseHealthRatchetCeilingsFromSource(syntheticSource);
    expect(base.giantLogicFiles).toBe(0);
    expect(base.maxCyclomaticComplexity).toBe(35);

    const increased: HealthRatchetCeilings = {
      ...base,
      giantLogicFiles: 1,
      highComplexityFunctions: 8,
    };
    const regressions = auditCeilingRegression(base, increased);
    expect(regressions).toHaveLength(2);
    expect(regressions.some((r) => r.includes("giantLogicFiles") && r.includes("0 to 1"))).toBe(true);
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

describe("D3 ratchet retirement fail-closed controls (V3.5 Wave 2)", () => {
  const COVERAGE_OLD = "apps/web/src/features/mobile-editor/";
  const COVERAGE_NEW = "packages/editor-host/src/";

  function coverageSnapshot(entries: readonly string[]): string {
    return `export const DEFAULT_COVERAGE_THRESHOLDS = [\n${entries.join("\n")}\n] as const;\n`;
  }

  function mutationSnapshot(entries: readonly string[]): string {
    return `export const DEFAULT_MUTATION_TARGETS = [\n${entries.join("\n")}\n] as const;\n`;
  }

  const retiredCoverageEntry =
    `  { prefix: "${COVERAGE_OLD}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100, retired: true, replacedBy: ["${COVERAGE_NEW}"] },`;
  const activeCoverageBaseEntry =
    `  { prefix: "${COVERAGE_OLD}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100 },`;
  const activeReplacementEntry =
    `  { prefix: "${COVERAGE_NEW}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100 },`;

  function retiredCoverageThresholds(overrides?: {
    readonly replacement?: CoverageThreshold | null;
    readonly oldExtra?: Partial<CoverageThreshold>;
  }): CoverageThreshold[] {
    const thresholds: CoverageThreshold[] = [
      {
        prefix: COVERAGE_OLD,
        minLinePct: 74,
        minTrueSourceLinePct: 79,
        minInstrumentedFilePct: 100,
        retired: true,
        replacedBy: [COVERAGE_NEW],
        ...overrides?.oldExtra,
      },
    ];
    if (overrides?.replacement !== null) {
      thresholds.push(
        overrides?.replacement ?? {
          prefix: COVERAGE_NEW,
          minLinePct: 74,
          minTrueSourceLinePct: 79,
          minInstrumentedFilePct: 100,
        },
      );
    }
    return thresholds;
  }

  test("retired coverage prefix still live on disk must fail closed", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, `${COVERAGE_OLD}legacy.ts`, "export const alive = true;\n");
    writeRepoFile(repo, `${COVERAGE_NEW}host.ts`, "export const host = true;\n");
    const lcov = `SF:${COVERAGE_NEW}host.ts\nLF:10\nLH:10\nend_of_record\n`;
    const res = auditCoverageRatchet(lcov, repo, retiredCoverageThresholds());
    expect(res.passed).toBe(false);
    expect(
      res.results[0]?.failures.some((failure) =>
        failure.includes("retired coverage prefix still has live source files"),
      ),
    ).toBe(true);
  });

  test("retired coverage replacement missing, retired, empty, unmeasured, or weaker fails both coverage and lock", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, `${COVERAGE_NEW}host.ts`, "export const host = true;\n");
    const fullLcov = `SF:${COVERAGE_NEW}host.ts\nLF:10\nLH:10\nend_of_record\n`;

    // Replacement bucket missing from thresholds.
    const missingCoverage = auditCoverageRatchet(
      fullLcov,
      repo,
      retiredCoverageThresholds({ replacement: null }),
    );
    expect(missingCoverage.passed).toBe(false);
    expect(
      missingCoverage.results[0]?.failures.some((f) => f.includes("is not configured in thresholds")),
    ).toBe(true);
    const missingLock = auditRatchetLockSnapshots(
      { coverage: coverageSnapshot([activeCoverageBaseEntry]) },
      { coverage: coverageSnapshot([retiredCoverageEntry]) },
    );
    expect(missingLock.passed).toBe(false);
    expect(missingLock.violations.some((v) => v.includes("is not configured"))).toBe(true);

    // Replacement bucket itself marked retired.
    const retiredReplacement: CoverageThreshold = {
      prefix: COVERAGE_NEW,
      minLinePct: 74,
      minTrueSourceLinePct: 79,
      minInstrumentedFilePct: 100,
      retired: true,
    };
    const retiredCoverage = auditCoverageRatchet(
      fullLcov,
      repo,
      retiredCoverageThresholds({ replacement: retiredReplacement }),
    );
    expect(retiredCoverage.passed).toBe(false);
    expect(
      retiredCoverage.results[0]?.failures.some((f) => f.includes("is itself retired")),
    ).toBe(true);
    const retiredLock = auditRatchetLockSnapshots(
      { coverage: coverageSnapshot([activeCoverageBaseEntry]) },
      {
        coverage: coverageSnapshot([
          retiredCoverageEntry,
          `  { prefix: "${COVERAGE_NEW}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100, retired: true },`,
        ]),
      },
    );
    expect(retiredLock.passed).toBe(false);
    expect(retiredLock.violations.some((v) => v.includes("is retired"))).toBe(true);

    // Replacement threshold weaker than the retired floor.
    const weakerReplacement: CoverageThreshold = {
      prefix: COVERAGE_NEW,
      minLinePct: 73,
      minTrueSourceLinePct: 79,
      minInstrumentedFilePct: 100,
    };
    const weakerCoverage = auditCoverageRatchet(
      fullLcov,
      repo,
      retiredCoverageThresholds({ replacement: weakerReplacement }),
    );
    expect(weakerCoverage.passed).toBe(false);
    expect(
      weakerCoverage.results[0]?.failures.some(
        (f) => f.includes("minLinePct=73% < retired floor 74%"),
      ),
    ).toBe(true);
    const weakerLock = auditRatchetLockSnapshots(
      { coverage: coverageSnapshot([activeCoverageBaseEntry]) },
      {
        coverage: coverageSnapshot([
          retiredCoverageEntry,
          `  { prefix: "${COVERAGE_NEW}", minLinePct: 73, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100 },`,
        ]),
      },
    );
    expect(weakerLock.passed).toBe(false);
    expect(weakerLock.violations.some((v) => v.includes("is weaker"))).toBe(true);

    // Replacement directory empty (no source files on disk).
    const emptyRepo = createTempRepo();
    const emptyCoverage = auditCoverageRatchet(
      fullLcov,
      emptyRepo,
      retiredCoverageThresholds(),
    );
    expect(emptyCoverage.passed).toBe(false);
    expect(
      emptyCoverage.results[0]?.failures.some((f) => f.includes("has no source files on disk")),
    ).toBe(true);

    // Replacement has source files on disk but zero LCOV instrumentation.
    const unmeasuredCoverage = auditCoverageRatchet(
      "",
      repo,
      retiredCoverageThresholds(),
    );
    expect(unmeasuredCoverage.passed).toBe(false);
    expect(
      unmeasuredCoverage.results[0]?.failures.some((f) =>
        f.includes("has no instrumented source files in LCOV"),
      ),
    ).toBe(true);
  });

  test("retired coverage requires replacedBy and validates every 1->N split destination", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "packages/editor-host/src/a/alpha.ts", "export const alpha = 1;\n");
    writeRepoFile(repo, "packages/editor-host/src/b/beta.ts", "export const beta = 2;\n");
    const lcov =
      "SF:packages/editor-host/src/a/alpha.ts\nLF:10\nLH:10\nend_of_record\n" +
      "SF:packages/editor-host/src/b/beta.ts\nLF:10\nLH:10\nend_of_record\n";
    const splitThresholds: CoverageThreshold[] = [
      {
        prefix: COVERAGE_OLD,
        minLinePct: 74,
        minTrueSourceLinePct: 79,
        minInstrumentedFilePct: 100,
        retired: true,
        replacedBy: ["packages/editor-host/src/a/", "packages/editor-host/src/b/"],
      },
      { prefix: "packages/editor-host/src/a/", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100 },
      { prefix: "packages/editor-host/src/b/", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100 },
    ];
    expect(auditCoverageRatchet(lcov, repo, splitThresholds).passed).toBe(true);

    const splitMissingCoverage = auditCoverageRatchet(
      "SF:packages/editor-host/src/a/alpha.ts\nLF:10\nLH:10\nend_of_record\n",
      repo,
      splitThresholds,
    );
    expect(splitMissingCoverage.passed).toBe(false);
    expect(
      splitMissingCoverage.results[0]?.failures.some(
        (f) => f.includes("packages/editor-host/src/b/") && f.includes("no instrumented source files"),
      ),
    ).toBe(true);

    const splitLockBase = {
      coverage: coverageSnapshot([
        activeCoverageBaseEntry,
        `  { prefix: "packages/editor-host/src/a/", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100 },`,
        `  { prefix: "packages/editor-host/src/b/", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100 },`,
      ]),
    };
    const splitLockCurrent = {
      coverage: coverageSnapshot([
        `  { prefix: "${COVERAGE_OLD}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100, retired: true, replacedBy: ["packages/editor-host/src/a/", "packages/editor-host/src/b/"] },`,
        `  { prefix: "packages/editor-host/src/a/", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100 },`,
        `  { prefix: "packages/editor-host/src/b/", minLinePct: 73, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100 },`,
      ]),
    };
    const splitLock = auditRatchetLockSnapshots(splitLockBase, splitLockCurrent);
    expect(splitLock.passed).toBe(false);
    expect(splitLock.violations.some((v) => v.includes("packages/editor-host/src/b/") && v.includes("is weaker"))).toBe(true);

    const noMappingCoverage = auditCoverageRatchet(lcov, repo, [
      {
        prefix: COVERAGE_OLD,
        minLinePct: 74,
        minTrueSourceLinePct: 79,
        minInstrumentedFilePct: 100,
        retired: true,
      },
    ]);
    expect(noMappingCoverage.passed).toBe(false);
    expect(
      noMappingCoverage.results[0]?.failures.some((f) => f.includes("must declare non-empty replacedBy")),
    ).toBe(true);
    const noMappingLock = auditRatchetLockSnapshots(
      { coverage: coverageSnapshot([activeCoverageBaseEntry]) },
      {
        coverage: coverageSnapshot([
          `  { prefix: "${COVERAGE_OLD}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100, retired: true },`,
        ]),
      },
    );
    expect(noMappingLock.passed).toBe(false);
    expect(noMappingLock.violations.some((v) => v.includes("must declare non-empty replacedBy"))).toBe(true);
  });

  test("coverage lock allows active -> retired only with an equivalent active replacement and intact historic floor", () => {
    const activeBase = { coverage: coverageSnapshot([activeCoverageBaseEntry]) };
    const retiredCurrent = {
      coverage: coverageSnapshot([retiredCoverageEntry, activeReplacementEntry]),
    };
    expect(auditRatchetLockSnapshots(activeBase, retiredCurrent).passed).toBe(true);

    const weakenedRetired = {
      coverage: coverageSnapshot([
        `  { prefix: "${COVERAGE_OLD}", minLinePct: 73, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100, retired: true, replacedBy: ["${COVERAGE_NEW}"] },`,
        activeReplacementEntry,
      ]),
    };
    const lowered = auditRatchetLockSnapshots(activeBase, weakenedRetired);
    expect(lowered.passed).toBe(false);
    expect(lowered.violations.some((v) => v.includes(".minLinePct lowered"))).toBe(true);

    const removed = auditRatchetLockSnapshots(
      activeBase,
      { coverage: coverageSnapshot([activeReplacementEntry]) },
    );
    expect(removed.passed).toBe(false);
    expect(removed.violations.some((v) => v.includes("was removed"))).toBe(true);

    const withRequiredBase = {
      coverage: coverageSnapshot([
        `  { prefix: "${COVERAGE_OLD}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100, requireInstrumentedFiles: ["${COVERAGE_OLD}critical.ts"], retired: true, replacedBy: ["${COVERAGE_NEW}"] },`,
        activeReplacementEntry,
      ]),
    };
    const withoutRequired = {
      coverage: coverageSnapshot([retiredCoverageEntry, activeReplacementEntry]),
    };
    const requiredRemoved = auditRatchetLockSnapshots(withRequiredBase, withoutRequired);
    expect(requiredRemoved.passed).toBe(false);
    expect(
      requiredRemoved.violations.some((v) =>
        v.includes("requireInstrumentedFiles removed"),
      ),
    ).toBe(true);
  });

  test("mutation retired targets fail closed on live files and missing/retired/weaker/unexecuted replacements", async () => {
    const repo = createTempRepo();
    const oldFile = "packages/core/src/old-retired.ts";
    const newFile = "packages/core/src/new-active.ts";
    const newTest = "packages/core/src/new-active.test.ts";
    writeRepoFile(repo, newFile, "export function active(a: number, b: number): boolean {\n  return a >= b && !Number.isNaN(a);\n}\n");
    writeRepoFile(repo, newTest, "export const placeholder = true;\n");
    const retiredTarget: MutationTargetConfig = {
      file: oldFile,
      tests: ["packages/core/src/old-retired.test.ts"],
      minKillRatePct: 85,
      retired: true,
      replacedBy: [newFile],
    };
    const activeTarget: MutationTargetConfig = {
      file: newFile,
      tests: [newTest],
      minKillRatePct: 85,
    };

    // Retired target still exists on disk.
    writeRepoFile(repo, oldFile, "export const alive = true;\n");
    const liveRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [retiredTarget, activeTarget],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(liveRes.passed).toBe(false);
    expect(liveRes.failure).toEqual({ reason: "retired-target-still-exists", files: [oldFile] });
    rmSync(join(repo, oldFile));

    // Replacement target not configured.
    const missingReplacement = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [retiredTarget],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(missingReplacement.passed).toBe(false);
    expect(missingReplacement.failure?.reason).toBe("invalid-retired-replacement");
    expect(missingReplacement.failure?.files).toContain(newFile);

    // Replacement target itself retired (source absent so the retired-file check stays specific).
    const retiredRepo = createTempRepo();
    const retiredReplacementRes = await runMutationAudit({
      repoRoot: retiredRepo,
      targetsOverride: [
        retiredTarget,
        { ...activeTarget, retired: true },
      ],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(retiredReplacementRes.passed).toBe(false);
    expect(retiredReplacementRes.failure?.reason).toBe("invalid-retired-replacement");

    // Replacement floor weaker than retired floor.
    const weakerRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [retiredTarget, { ...activeTarget, minKillRatePct: 80 }],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(weakerRes.passed).toBe(false);
    expect(weakerRes.failure?.reason).toBe("invalid-retired-replacement");

    // Replacement unexecuted: missing test files.
    rmSync(join(repo, newTest));
    const noTestsRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [retiredTarget, activeTarget],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(noTestsRes.passed).toBe(false);
    expect(noTestsRes.failure?.reason).toBe("invalid-retired-replacement");

    // Replacement unexecuted: zero executable mutants.
    writeRepoFile(repo, newFile, "export const value = 1;\n");
    writeRepoFile(repo, newTest, "export const placeholder = true;\n");
    const zeroMutantsRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [retiredTarget, activeTarget],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(zeroMutantsRes.passed).toBe(false);
    expect(zeroMutantsRes.failure?.reason).toBe("invalid-retired-replacement");

    // Replacement unexecuted: --mutate filter selects only the retired file.
    writeRepoFile(repo, newFile, "export function active(a: number, b: number): boolean {\n  return a >= b && !Number.isNaN(a);\n}\n");
    const filteredRes = await runMutationAudit({
      repoRoot: repo,
      mutateFiles: [oldFile],
      targetsOverride: [retiredTarget, activeTarget],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(filteredRes.passed).toBe(false);
    expect(filteredRes.failure?.reason).toBe("invalid-retired-replacement");

    // Positive control: valid active replacement passes static validation when no target runs.
    const skippedRes = await runMutationAudit({
      repoRoot: repo,
      mutateFiles: ["docs/DEPLOYMENT.md"],
      targetsOverride: [retiredTarget, activeTarget],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(skippedRes.passed).toBe(true);
    expect(skippedRes.failure).toBeUndefined();
  });

  test("mutation lock enforces replacedBy and preserves legacy retired-without-replacement compatibility", () => {
    const base = mutationSnapshot([
      `  { file: "packages/core/src/old.ts", tests: [], minKillRatePct: 85 },`,
    ]);
    const missing = auditRatchetLockSnapshots(
      { mutation: base },
      {
        mutation: mutationSnapshot([
          `  { file: "packages/core/src/old.ts", tests: [], minKillRatePct: 85, retired: true, replacedBy: ["packages/core/src/new.ts"] },`,
        ]),
      },
    );
    expect(missing.passed).toBe(false);
    expect(missing.violations.some((v) => v.includes("is not configured"))).toBe(true);

    const retiredReplacement = auditRatchetLockSnapshots(
      { mutation: base },
      {
        mutation: mutationSnapshot([
          `  { file: "packages/core/src/old.ts", tests: [], minKillRatePct: 85, retired: true, replacedBy: ["packages/core/src/new.ts"] },`,
          `  { file: "packages/core/src/new.ts", tests: [], minKillRatePct: 85, retired: true },`,
        ]),
      },
    );
    expect(retiredReplacement.passed).toBe(false);
    expect(retiredReplacement.violations.some((v) => v.includes("is retired"))).toBe(true);

    const weakerReplacement = auditRatchetLockSnapshots(
      { mutation: base },
      {
        mutation: mutationSnapshot([
          `  { file: "packages/core/src/old.ts", tests: [], minKillRatePct: 85, retired: true, replacedBy: ["packages/core/src/new.ts"] },`,
          `  { file: "packages/core/src/new.ts", tests: [], minKillRatePct: 80 },`,
        ]),
      },
    );
    expect(weakerReplacement.passed).toBe(false);
    expect(weakerReplacement.violations.some((v) => v.includes("is weaker"))).toBe(true);

    // Valid retirement with equivalent replacement floor passes.
    const validRetirement = auditRatchetLockSnapshots(
      { mutation: base },
      {
        mutation: mutationSnapshot([
          `  { file: "packages/core/src/old.ts", tests: [], minKillRatePct: 85, retired: true, replacedBy: ["packages/core/src/new.ts"] },`,
          `  { file: "packages/core/src/new.ts", tests: [], minKillRatePct: 85 },`,
        ]),
      },
    );
    expect(validRetirement.passed).toBe(true);

    // Active -> retired without replacedBy fails closed.
    const noReplacement = auditRatchetLockSnapshots(
      { mutation: base },
      {
        mutation: mutationSnapshot([
          `  { file: "packages/core/src/old.ts", tests: [], minKillRatePct: 85, retired: true },`,
        ]),
      },
    );
    expect(noReplacement.passed).toBe(false);
    expect(
      noReplacement.violations.some((v) => v.includes("must declare non-empty replacedBy")),
    ).toBe(true);

    // Legacy baseline retired targets without replacement are grandfathered only while retained.
    const legacyBase = mutationSnapshot([
      `  { file: "packages/core/src/legacy-retired.ts", tests: [], minKillRatePct: 80, retired: true },`,
    ]);
    expect(
      auditRatchetLockSnapshots({ mutation: legacyBase }, { mutation: legacyBase }).passed,
    ).toBe(true);
    const deletedRetiredRow = auditRatchetLockSnapshots(
      { mutation: legacyBase },
      { mutation: mutationSnapshot([]) },
    );
    expect(deletedRetiredRow.passed).toBe(false);
    expect(
      deletedRetiredRow.violations.some((v) => v.includes('mutation target "packages/core/src/legacy-retired.ts" was removed')),
    ).toBe(true);
  });

  test("mutation audit rejects active -> retired without replacedBy except legacy V3.4 whitelist", async () => {
    const repo = createTempRepo();
    const rejected = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [
        {
          file: "packages/core/src/newly-retired.ts",
          tests: ["packages/core/src/newly-retired.test.ts"],
          minKillRatePct: 85,
          retired: true,
        },
      ],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(rejected.passed).toBe(false);
    expect(rejected.failure?.reason).toBe("invalid-retired-replacement");
    expect(rejected.failure?.files).toContain("packages/core/src/newly-retired.ts");

    const emptyMapping = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [
        {
          file: "packages/core/src/empty-mapping.ts",
          tests: [],
          minKillRatePct: 85,
          retired: true,
          replacedBy: [],
        },
      ],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(emptyMapping.passed).toBe(false);
    expect(emptyMapping.failure?.reason).toBe("invalid-retired-replacement");

    const legacyOfflineQueue = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [
        {
          file: "packages/sdk/src/offline-queue.ts",
          tests: ["packages/sdk/src/offline-queue.test.ts"],
          minKillRatePct: 85,
          retired: true,
        },
      ],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(legacyOfflineQueue.passed).toBe(true);

    const legacyIdb = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [
        {
          file: "packages/sync-engine/src/idb/replica-helpers.ts",
          tests: [],
          minKillRatePct: 12,
          retired: true,
        },
      ],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(legacyIdb.passed).toBe(true);
  });

  test("resolveCiRatchetBaseRef covers PR, multi-commit push, new refactor branch, shallow clone, missing and self baselines", () => {
    const HEAD_SHA = "1".repeat(40);
    const BASE_SHA = "2".repeat(40);
    const MERGE_SHA = "3".repeat(40);
    const ZERO = "0".repeat(40);

    interface RuntimeState {
      readonly commits: Record<string, string>;
      readonly mergeBases: Record<string, string>;
      shallow: boolean;
    }
    function createRuntime(initial: {
      readonly commits: Record<string, string>;
      readonly mergeBases?: Record<string, string>;
      readonly shallow?: boolean;
      readonly fetchActions?: Readonly<Record<string, (state: RuntimeState) => void>>;
    }): {
      readonly runtime: CiRatchetGitRuntime;
      readonly fetches: string[];
      readonly state: RuntimeState;
    } {
      const state: RuntimeState = {
        commits: { ...initial.commits },
        mergeBases: { ...(initial.mergeBases ?? {}) },
        shallow: initial.shallow ?? false,
      };
      const fetches: string[] = [];
      const runtime: CiRatchetGitRuntime = {
        resolveCommit: (ref) => state.commits[ref] ?? null,
        mergeBase: (left, right) => state.mergeBases[`${left}|${right}`] ?? null,
        fetch: (refspec) => {
          fetches.push(refspec);
          const action = initial.fetchActions?.[refspec];
          if (!action) return false;
          action(state);
          return true;
        },
        isShallow: () => state.shallow,
      };
      return { runtime, fetches, state };
    }

    // pull_request: origin/<base> fetched/resolved, merge-base used.
    {
      const { runtime } = createRuntime({
        commits: { HEAD: HEAD_SHA, "origin/main": BASE_SHA },
        mergeBases: { "origin/main|HEAD": MERGE_SHA },
      });
      const res = resolveCiRatchetBaseRef({ eventName: "pull_request", baseRef: "main" }, runtime);
      expect(res).toMatchObject({ ok: true, strategy: "merge-base", baseSha: MERGE_SHA });
    }

    // pull_request in shallow clone fetches branch and deepens history for merge-base.
    {
      const { runtime, fetches } = createRuntime({
        commits: { HEAD: HEAD_SHA },
        shallow: true,
        fetchActions: {
          "origin/main": (state) => {
            state.commits["origin/main"] = BASE_SHA;
          },
          "--unshallow": (state) => {
            state.mergeBases["origin/main|HEAD"] = MERGE_SHA;
            state.shallow = false;
          },
        },
      });
      const res = resolveCiRatchetBaseRef({ eventName: "pull_request", baseRef: "main" }, runtime);
      expect(res).toMatchObject({ ok: true, baseSha: MERGE_SHA });
      expect(fetches).toEqual(["origin/main", "--unshallow"]);
    }

    // push main multi-commit: uses event.before (fetched on shallow clone when absent).
    {
      const beforeSha = "4".repeat(40);
      const { runtime, fetches } = createRuntime({
        commits: { HEAD: HEAD_SHA },
        shallow: true,
        fetchActions: {
          [beforeSha]: (state) => {
            state.commits[beforeSha] = beforeSha;
          },
        },
      });
      const res = resolveCiRatchetBaseRef(
        { eventName: "push", beforeSha, refName: "refs/heads/main" },
        runtime,
      );
      expect(res).toMatchObject({ ok: true, strategy: "push-before", baseSha: beforeSha });
      expect(fetches).toEqual([beforeSha]);
    }

    // New refactor/** branch push (before all zeros): fetch origin/main + merge-base.
    {
      const { runtime, fetches } = createRuntime({
        commits: { HEAD: HEAD_SHA },
        shallow: true,
        fetchActions: {
          "origin/main": (state) => {
            state.commits["origin/main"] = BASE_SHA;
            state.mergeBases["origin/main|HEAD"] = MERGE_SHA;
          },
        },
      });
      const res = resolveCiRatchetBaseRef(
        { eventName: "push", beforeSha: ZERO, refName: "refs/heads/refactor/v35" },
        runtime,
      );
      expect(res).toMatchObject({ ok: true, strategy: "merge-base", baseSha: MERGE_SHA });
      expect(fetches).toEqual(["origin/main"]);
    }

    // Missing baselines fail closed (never fall back to HEAD).
    {
      const { runtime } = createRuntime({ commits: { HEAD: HEAD_SHA } });
      expect(
        resolveCiRatchetBaseRef({ eventName: "pull_request", baseRef: "" }, runtime).ok,
      ).toBe(false);
      expect(
        resolveCiRatchetBaseRef(
          { eventName: "pull_request", baseRef: "missing-branch" },
          runtime,
        ).ok,
      ).toBe(false);
      expect(
        resolveCiRatchetBaseRef(
          { eventName: "push", beforeSha: "5".repeat(40) },
          runtime,
        ).ok,
      ).toBe(false);
      expect(
        resolveCiRatchetBaseRef(
          { eventName: "push", beforeSha: ZERO, refName: "refs/heads/refactor/new" },
          runtime,
        ).ok,
      ).toBe(false);
    }

    // Self-referential baselines (resolved SHA === HEAD) fail closed.
    {
      const prSelfRuntime = createRuntime({
        commits: { HEAD: HEAD_SHA, "origin/main": HEAD_SHA },
        mergeBases: { "origin/main|HEAD": HEAD_SHA },
      });
      const prSelf = resolveCiRatchetBaseRef(
        { eventName: "pull_request", baseRef: "main" },
        prSelfRuntime.runtime,
      );
      expect(prSelf.ok).toBe(false);
      if (!prSelf.ok) expect(prSelf.error).toContain("refusing self-comparison");

      const pushSelfRuntime = createRuntime({ commits: { HEAD: HEAD_SHA } });
      expect(
        resolveCiRatchetBaseRef({ eventName: "push", beforeSha: HEAD_SHA }, pushSelfRuntime.runtime).ok,
      ).toBe(false);

      const newBranchSelfRuntime = createRuntime({
        commits: { HEAD: HEAD_SHA, "origin/main": HEAD_SHA },
        mergeBases: { "origin/main|HEAD": HEAD_SHA },
      });
      expect(
        resolveCiRatchetBaseRef(
          { eventName: "push", beforeSha: ZERO, refName: "refs/heads/refactor/new" },
          newBranchSelfRuntime.runtime,
        ).ok,
      ).toBe(false);
    }
  });

  test("resolveCiRatchetBaseRef handles release tags and initial main pushes via parent baseline without self-comparison", () => {
    const HEAD_SHA = "a".repeat(40);
    const PARENT_SHA = "b".repeat(40);
    const ZERO = "0".repeat(40);
    const createRuntime = (commits: Record<string, string>, mergeBases: Record<string, string> = {}) => ({
      resolveCommit: (ref: string) => commits[ref] ?? null,
      mergeBase: (left: string, right: string) => mergeBases[`${left}|${right}`] ?? null,
      fetch: () => false,
      isShallow: () => false,
    });

    // Release tag push: all-zero before + no remote branch -> parent commit baseline.
    const tagRes = resolveCiRatchetBaseRef(
      { eventName: "push", beforeSha: ZERO, refName: "refs/tags/v0.1.0" },
      createRuntime({ HEAD: HEAD_SHA, "HEAD^": PARENT_SHA }),
    );
    expect(tagRes).toMatchObject({ ok: true, baseSha: PARENT_SHA, strategy: "push-before" });
    if (tagRes.ok) expect(tagRes.baseSha).not.toBe(tagRes.headSha);

    // Initial `main` push: origin/main points at freshly pushed HEAD, parent commit is the baseline.
    const mainRes = resolveCiRatchetBaseRef(
      { eventName: "push", beforeSha: ZERO, refName: "refs/heads/main" },
      createRuntime(
        { HEAD: HEAD_SHA, "origin/main": HEAD_SHA, "HEAD^": PARENT_SHA },
        { "origin/main|HEAD": HEAD_SHA },
      ),
    );
    expect(mainRes).toMatchObject({ ok: true, baseSha: PARENT_SHA, strategy: "push-before" });

    // Tag push with no parent still fails closed rather than comparing HEAD to itself.
    const orphanTag = resolveCiRatchetBaseRef(
      { eventName: "push", beforeSha: ZERO, refName: "refs/tags/v0.1.0" },
      createRuntime({ HEAD: HEAD_SHA }),
    );
    expect(orphanTag.ok).toBe(false);
  });

  test("auditRatchetLock requireDistinctBase rejects missing/self refs and passes a real historical commit in a temp repo", () => {
    const repoRoot = createTempRepo();
    const git = (args: readonly string[]): void => {
      const proc = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
      if (proc.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${proc.stderr}`);
    };
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    const health =
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 10 } as const;\n";
    const coverage =
      'export const DEFAULT_COVERAGE_THRESHOLDS = [\n  { prefix: "packages/core/src/", minLinePct: 85, minTrueSourceLinePct: 91, minInstrumentedFilePct: 100 },\n] as const;\n';
    const mutation =
      'export const DEFAULT_MUTATION_TARGETS = [\n  { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85 },\n] as const;\n';
    const mcp = "export const MAX_MCP_TOOL_COUNT = 42;\n";
    writeRepoFile(repoRoot, "scripts/check-code-health.ts", health);
    writeRepoFile(repoRoot, "scripts/check-coverage-ratchet.ts", coverage);
    writeRepoFile(repoRoot, "scripts/run-mutation-tests.ts", mutation);
    writeRepoFile(repoRoot, "scripts/check-mcp-ssot.ts", mcp);
    writeRepoFile(repoRoot, "scripts/check-ratchet-lock.ts", "export const NEW_KEY_BUDGETS = { future: 1 };");
    git(["add", "."]);
    git(["commit", "-m", "base"]);
    const baseSha = spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).stdout.trim();
    git(["branch", "base-ref"]);
    git(["update-ref", "refs/remotes/origin/main", baseSha]);
    writeRepoFile(
      repoRoot,
      "scripts/check-code-health.ts",
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 9 } as const;\n",
    );
    git(["add", "."]);
    git(["commit", "-m", "tighten"]);

    const missing = auditRatchetLock(repoRoot, "refs/heads/definitely-missing-ratchet-base", {
      requireDistinctBase: true,
    });
    expect(missing.passed).toBe(false);
    expect(missing.violations.some((v) => v.includes("could not be resolved to a commit"))).toBe(true);

    const self = auditRatchetLock(repoRoot, "HEAD", { requireDistinctBase: true });
    expect(self.passed).toBe(false);
    expect(
      self.violations.some((v) => v.includes("refusing a self-referential ratchet baseline")),
    ).toBe(true);

    const historical = auditRatchetLock(repoRoot, "base-ref", { requireDistinctBase: true, newKeyBudgetRef: baseSha });
    expect(historical.passed).toBe(true);

    const ciResolved = resolveCiRatchetBaseRefFromEnv(
      { GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "main" },
      repoRoot,
    );
    expect(ciResolved.ok).toBe(true);
    if (ciResolved.ok) {
      expect(auditRatchetLock(repoRoot, ciResolved.baseSha, { requireDistinctBase: true, newKeyBudgetRef: baseSha }).passed).toBe(true);
    }
  });

  test("resolveCiRatchetBaseRefFromEnv resolves a release tag push with zero before and passes distinct audit", () => {
    const repoRoot = createTempRepo();
    const git = (args: readonly string[]): void => {
      const proc = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
      if (proc.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${proc.stderr}`);
    };
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    writeRepoFile(
      repoRoot,
      "scripts/check-code-health.ts",
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 10 } as const;\n",
    );
    writeRepoFile(
      repoRoot,
      "scripts/check-coverage-ratchet.ts",
      'export const DEFAULT_COVERAGE_THRESHOLDS = [\n  { prefix: "packages/core/src/", minLinePct: 85, minTrueSourceLinePct: 91, minInstrumentedFilePct: 100 },\n] as const;\n',
    );
    writeRepoFile(
      repoRoot,
      "scripts/run-mutation-tests.ts",
      'export const DEFAULT_MUTATION_TARGETS = [\n  { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85 },\n] as const;\n',
    );
    writeRepoFile(repoRoot, "scripts/check-mcp-ssot.ts", "export const MAX_MCP_TOOL_COUNT = 42;\n");
    writeRepoFile(repoRoot, "scripts/check-ratchet-lock.ts", "export const NEW_KEY_BUDGETS = { future: 1 };");
    git(["add", "."]);
    git(["commit", "-m", "base"]);
    writeRepoFile(
      repoRoot,
      "scripts/check-code-health.ts",
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 9 } as const;\n",
    );
    git(["add", "."]);
    git(["commit", "-m", "release"]);
    git(["tag", "v0.1.0"]);
    const zero = "0".repeat(40);
    const resolved = resolveCiRatchetBaseRefFromEnv(
      {
        GITHUB_EVENT_NAME: "push",
        GITHUB_EVENT_BEFORE: zero,
        GITHUB_REF: "refs/tags/v0.1.0",
      },
      repoRoot,
    );
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.strategy).toBe("push-before");
      expect(
        auditRatchetLock(repoRoot, resolved.baseSha, { requireDistinctBase: true, newKeyBudgetRef: resolved.baseSha }).passed,
      ).toBe(true);
    }
  });

  test("coverage threshold metrics stay finite for active and retired buckets", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "packages/editor-host/src/host.ts", "export const host = true;\n");
    const lcov = "SF:packages/editor-host/src/host.ts\nLF:10\nLH:10\nend_of_record\n";
    const invalidActive: CoverageThreshold = {
      prefix: "packages/editor-host/src/",
      minLinePct: Number.NaN,
      minTrueSourceLinePct: 79,
      minInstrumentedFilePct: 100,
    };
    const activeRes = auditCoverageRatchet(lcov, repo, [invalidActive]);
    expect(activeRes.passed).toBe(false);
    expect(
      activeRes.results[0]?.failures.some((failure) =>
        failure.includes("missing or non-finite minLinePct"),
      ),
    ).toBe(true);

    const invalidRetired: CoverageThreshold = {
      prefix: COVERAGE_OLD,
      minLinePct: 74,
      minTrueSourceLinePct: 79,
      minInstrumentedFilePct: Number.POSITIVE_INFINITY,
      retired: true,
      replacedBy: [COVERAGE_NEW],
    };
    const retiredRes = auditCoverageRatchet(lcov, repo, [
      invalidRetired,
      {
        prefix: COVERAGE_NEW,
        minLinePct: 74,
        minTrueSourceLinePct: 79,
        minInstrumentedFilePct: 100,
      },
    ]);
    expect(retiredRes.passed).toBe(false);
    expect(
      retiredRes.results[0]?.failures.some((failure) =>
        failure.includes("missing or non-finite minInstrumentedFilePct"),
      ),
    ).toBe(true);

    const lockRes = auditRatchetLockSnapshots(
      { coverage: coverageSnapshot([activeCoverageBaseEntry]) },
      {
        coverage: coverageSnapshot([
          `  { prefix: "${COVERAGE_OLD}", minLinePct: 74, minTrueSourceLinePct: 79, retired: true, replacedBy: ["${COVERAGE_NEW}"] },`,
        ]),
      },
    );
    expect(lockRes.passed).toBe(false);
    expect(
      lockRes.violations.some((violation) =>
        violation.includes("missing or non-finite minInstrumentedFilePct"),
      ),
    ).toBe(true);
  });

  test("auditRatchetLock fails closed when any of the 4 ratchet surfaces is missing from the base ref", () => {
    const repo = createTempRepo();
    const git = (args: readonly string[]): void => {
      const proc = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
      if (proc.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${proc.stderr}`);
    };
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    writeRepoFile(
      repo,
      "scripts/check-code-health.ts",
      "export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 10 } as const;\n",
    );
    git(["add", "."]);
    git(["commit", "-m", "base-with-health-only"]);
    git(["branch", "base-ref"]);
    writeRepoFile(
      repo,
      "scripts/check-coverage-ratchet.ts",
      coverageSnapshot([activeCoverageBaseEntry]),
    );
    writeRepoFile(
      repo,
      "scripts/run-mutation-tests.ts",
      mutationSnapshot([`  { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85 },`]),
    );
    writeRepoFile(repo, "scripts/check-mcp-ssot.ts", "export const MAX_MCP_TOOL_COUNT = 42;\n");
    git(["add", "."]);
    git(["commit", "-m", "add-rest"]);

    const missingSurfaces = auditRatchetLock(repo, "base-ref", { requireDistinctBase: true });
    expect(missingSurfaces.passed).toBe(false);
    expect(
      missingSurfaces.violations.some((violation) =>
        violation.includes("scripts/check-coverage-ratchet.ts"),
      ),
    ).toBe(true);
    expect(
      missingSurfaces.violations.some((violation) =>
        violation.includes("scripts/run-mutation-tests.ts"),
      ),
    ).toBe(true);
    expect(
      missingSurfaces.violations.some((violation) =>
        violation.includes("scripts/check-mcp-ssot.ts"),
      ),
    ).toBe(true);
  });

  test("retired coverage buckets with requireInstrumentedFiles require guarded replacement buckets", () => {
    const repo = createTempRepo();
    writeRepoFile(repo, "packages/editor-host/src/host.ts", "export const host = true;\n");
    const lcov = "SF:packages/editor-host/src/host.ts\nLF:10\nLH:10\nend_of_record\n";
    const oldRequired = "packages/editor/src/legacy-critical.ts";
    const retirementWithoutGuard: CoverageThreshold[] = [
      {
        prefix: COVERAGE_OLD,
        minLinePct: 74,
        minTrueSourceLinePct: 79,
        minInstrumentedFilePct: 100,
        requireInstrumentedFiles: [oldRequired],
        retired: true,
        replacedBy: [COVERAGE_NEW],
      },
      {
        prefix: COVERAGE_NEW,
        minLinePct: 74,
        minTrueSourceLinePct: 79,
        minInstrumentedFilePct: 100,
      },
    ];
    const rejected = auditCoverageRatchet(lcov, repo, retirementWithoutGuard);
    expect(rejected.passed).toBe(false);
    expect(
      rejected.results[0]?.failures.some((failure) =>
        failure.includes("must declare non-empty requireInstrumentedFiles"),
      ),
    ).toBe(true);

    const guarded: CoverageThreshold[] = [
      {
        prefix: COVERAGE_OLD,
        minLinePct: 74,
        minTrueSourceLinePct: 79,
        minInstrumentedFilePct: 100,
        requireInstrumentedFiles: [oldRequired],
        retired: true,
        replacedBy: [COVERAGE_NEW],
      },
      {
        prefix: COVERAGE_NEW,
        minLinePct: 74,
        minTrueSourceLinePct: 79,
        minInstrumentedFilePct: 100,
        requireInstrumentedFiles: ["packages/editor-host/src/host.ts"],
      },
    ];
    expect(auditCoverageRatchet(lcov, repo, guarded).passed).toBe(true);

    const retiredSnapshot =
      `  { prefix: "${COVERAGE_OLD}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100, requireInstrumentedFiles: ["${oldRequired}"], retired: true, replacedBy: ["${COVERAGE_NEW}"] },`;
    const lockRejected = auditRatchetLockSnapshots(
      { coverage: coverageSnapshot([retiredSnapshot, activeReplacementEntry]) },
      { coverage: coverageSnapshot([retiredSnapshot, activeReplacementEntry]) },
    );
    expect(lockRejected.passed).toBe(false);
    expect(
      lockRejected.violations.some((violation) =>
        violation.includes("must declare non-empty requireInstrumentedFiles"),
      ),
    ).toBe(true);

    const guardedReplacementEntry = `  { prefix: "${COVERAGE_NEW}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100, requireInstrumentedFiles: ["packages/editor-host/src/host.ts"] },`;
    // Passes only when the retired bucket's required file is confirmed deleted on disk.
    const lockAccepted = auditRatchetLockSnapshots(
      { coverage: coverageSnapshot([retiredSnapshot, guardedReplacementEntry]) },
      { coverage: coverageSnapshot([retiredSnapshot, guardedReplacementEntry]) },
      "base",
      { repoRoot: repo },
    );
    expect(lockAccepted.passed).toBe(true);

    // Fails when the retired bucket's required file still exists on disk and is not carried over.
    writeRepoFile(repo, oldRequired, "export const stillHere = true;\n");
    const lockDroppedLiveRequired = auditRatchetLockSnapshots(
      { coverage: coverageSnapshot([retiredSnapshot, guardedReplacementEntry]) },
      { coverage: coverageSnapshot([retiredSnapshot, guardedReplacementEntry]) },
      "base",
      { repoRoot: repo },
    );
    expect(lockDroppedLiveRequired.passed).toBe(false);
    expect(
      lockDroppedLiveRequired.violations.some((violation) =>
        violation.includes(oldRequired) && violation.includes("not preserved"),
      ),
    ).toBe(true);

    // Passes when the replacement bucket explicitly preserves the still-existing required file.
    const preservedReplacementEntry = `  { prefix: "${COVERAGE_NEW}", minLinePct: 74, minTrueSourceLinePct: 79, minInstrumentedFilePct: 100, requireInstrumentedFiles: ["packages/editor-host/src/host.ts", "${oldRequired}"] },`;
    expect(
      auditRatchetLockSnapshots(
        { coverage: coverageSnapshot([retiredSnapshot, preservedReplacementEntry]) },
        { coverage: coverageSnapshot([retiredSnapshot, preservedReplacementEntry]) },
        "base",
        { repoRoot: repo },
      ).passed,
    ).toBe(true);

    // Pure snapshot mode (without repoRoot/fileExists) fails closed instead of assuming deletion.
    expect(
      auditRatchetLockSnapshots(
        { coverage: coverageSnapshot([retiredSnapshot, guardedReplacementEntry]) },
        { coverage: coverageSnapshot([retiredSnapshot, guardedReplacementEntry]) },
      ).passed,
    ).toBe(false);
  });

  test("parseRatchetLockCli rejects empty or missing --base-ref values and never falls back to HEAD", () => {
    const defaults = parseRatchetLockCli([]);
    expect(defaults.ok).toBe(true);
    if (defaults.ok) {
      expect(defaults.options.baseRef).toBe("HEAD");
      expect(defaults.options.requireDistinctBase).toBe(false);
    }
    const explicit = parseRatchetLockCli(["--base-ref=deadbeef", "--require-distinct-base"]);
    expect(explicit.ok).toBe(true);
    if (explicit.ok) {
      expect(explicit.options.baseRef).toBe("deadbeef");
      expect(explicit.options.requireDistinctBase).toBe(true);
    }
    const ciAuto = parseRatchetLockCli(["--ci-auto", "--json"]);
    expect(ciAuto.ok).toBe(true);
    if (ciAuto.ok) {
      expect(ciAuto.options.ciAuto).toBe(true);
      expect(ciAuto.options.json).toBe(true);
    }
    const malformedCases: readonly (readonly string[])[] = [
      ["--base-ref", ""],
      ["--base-ref="],
      ["--base-ref"],
      ["--base-ref", "--json"],
    ];
    for (const argv of malformedCases) {
      const parsed = parseRatchetLockCli(argv);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error).toContain("--base-ref");
    }
  });

  test("run-static-checks --skip-ratchet-lock drops only ratchet-lock while preserving the other 19 gates", () => {
    const full = buildStaticCheckSteps(false).map((s) => s.label);
    const skipped = buildStaticCheckSteps(true).map((s) => s.label);
    expect(full).toHaveLength(20);
    expect(full).toContain("check:ratchet-lock");
    expect(full).toContain("check:drizzle-immutability");
    expect(full).toContain("check:domain-literals");
    expect(full).toContain("check:protected-paths");
    expect(full).not.toContain("check:diff-budget");
    expect(full).toContain("verify:native-plugins");
    expect(skipped).toHaveLength(19);
    expect(skipped).not.toContain("check:ratchet-lock");
    expect(skipped).toEqual(full.filter((label) => label !== "check:ratchet-lock"));

    const ciWorkflow = readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8");
    expect(ciWorkflow).toContain("Run 19 static governance gates");
    expect(ciWorkflow).toContain("verify:native-plugins");
  });

  test("check-artifacts --require-fresh enforces only named artifact IDs and rejects unknown or empty IDs", async () => {
    const ok = parseArtifactCliArgs([
      "--require-fresh=ade-plugins,web-dist,cli-dist,mobile-editor-dist,clipper-dist",
    ]);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect([...ok.options.requiredFreshIds]).toEqual([
        "ade-plugins",
        "web-dist",
        "cli-dist",
        "mobile-editor-dist",
        "clipper-dist",
      ]);
      expect(ok.options.strictFreshness).toBe(false);
    }
    expect(parseArtifactCliArgs(["--require-fresh="]).ok).toBe(false);
    expect(parseArtifactCliArgs(["--require-fresh"]).ok).toBe(false);
    expect(parseArtifactCliArgs(["--require-fresh=nonexistent-artifact"]).ok).toBe(false);

    const repo = createTempRepo();
    const canonical = "export const bridge = 1;\n";
    writeRepoFile(repo, "apps/web/dist/index.html", "html");
    writeRepoFile(repo, "apps/clipper/dist/manifest.json", "{}");
    writeRepoFile(repo, "packages/cli/dist/inkade-bridge.mjs", canonical);
    writeRepoFile(repo, "packages/editor-host/dist/index.html", "html");
    writeRepoFile(repo, "apps/mobile/assets/web-dist/index.html", "html");
    for (const plugin of [
      "claude-code",
      "codex",
      "cursor",
      "opencode",
      "antigravity",
      "zed",
      "cline",
    ]) {
      writeRepoFile(repo, `dist/ade-plugins/${plugin}/inkade-bridge.mjs`, canonical);
    }
    const stubRunner = (spec: { readonly label: string }) =>
      Promise.resolve({ label: spec.label, exitCode: 0, durationMs: 0, stdout: "", stderr: "" });
    const required = new Set(["ade-plugins", "web-dist", "cli-dist", "mobile-editor-dist", "clipper-dist"]);
    // Unbuilt mobile-release-apk and desktop-tauri-target must not fail Linux CI.
    expect(await runArtifactChecks(repo, stubRunner, false, required)).toBe(true);
    // Missing one required artifact fails closed.
    rmSync(join(repo, "apps/clipper/dist/manifest.json"));
    expect(await runArtifactChecks(repo, stubRunner, false, required)).toBe(false);
  });

  test("coverage summary deduplicates overlapping parent/child buckets by longest prefix without changing 24 thresholds", () => {
    expect(DEFAULT_COVERAGE_THRESHOLDS).toHaveLength(24);
    const repo = createTempRepo();
    writeRepoFile(repo, "apps/mobile/src/storage/credentials.ts", "export const c = 1;\n");
    writeRepoFile(repo, "apps/mobile/src/shared.ts", "export const s = 2;\n");
    const lcov =
      "SF:apps/mobile/src/storage/credentials.ts\nLF:10\nLH:8\nend_of_record\n" +
      "SF:apps/mobile/src/shared.ts\nLF:10\nLH:10\nend_of_record\n";
    const thresholds: readonly CoverageThreshold[] = [
      { prefix: "apps/mobile/src/storage/", minLinePct: 80, minTrueSourceLinePct: 80, minInstrumentedFilePct: 100 },
      { prefix: "apps/mobile/src/", minLinePct: 80, minTrueSourceLinePct: 80, minInstrumentedFilePct: 100 },
    ];
    const audited = auditCoverageRatchet(lcov, repo, thresholds);
    expect(audited.passed).toBe(true);
    // Per-bucket checks stay independent (parent still sees both files).
    expect(audited.results[1]!.totalSourceFiles).toBe(2);
    // Summary counts each file once under its longest matching prefix.
    const summary = summarizeCoverageByLongestPrefix(lcov, repo, thresholds);
    expect(summary.totalSourceFiles).toBe(2);
    expect(summary.instrumentedFiles).toBe(2);
    expect(summary.linesFound).toBe(20);
    expect(summary.linesHit).toBe(18);
    expect(summary.byPrefix).toEqual([
      {
        prefix: "apps/mobile/src/storage/",
        instrumentedFiles: 1,
        totalSourceFiles: 1,
        linesHit: 8,
        linesFound: 10,
        uninstrumentedSourceLines: 0,
      },
      {
        prefix: "apps/mobile/src/",
        instrumentedFiles: 1,
        totalSourceFiles: 1,
        linesHit: 10,
        linesFound: 10,
        uninstrumentedSourceLines: 0,
      },
    ]);
  });

  test("mutation tiers and zeroMutantContract enforce >=85% new core floors, allow declared 0-mutant contracts, and reject uncontracted 0-mutant targets", async () => {
    expect(DEFAULT_MUTATION_TARGETS.length).toBeGreaterThanOrEqual(401);
    const active = DEFAULT_MUTATION_TARGETS.filter((t) => !t.retired);
    expect(active.length).toBeGreaterThanOrEqual(391);
    for (const file of [
      "apps/server/src/routes/v1/tasks.ts",
      "apps/server/src/routes/v1/sync.ts",
      "apps/server/src/services/sync/sync-blob-io.ts",
      "apps/server/src/services/sync/sync-blob-store.ts",
    ]) {
      const target = active.find((entry) => entry.file === file);
      expect(target?.tier).toBe("core");
      expect(target?.minKillRatePct).toBeGreaterThanOrEqual(85);
      expect(target?.zeroMutantContract).toBeUndefined();
    }
    for (const target of active) {
      expect(target.tier === "core" || target.tier === "advisory").toBe(true);
      if (isProtectedMutationSource(target.file)) expect(target.tier).toBe("core");
    }
    const byFile = new Map(DEFAULT_MUTATION_TARGETS.map((t) => [t.file, t]));
    for (const [file, minFloor] of [
      ["apps/server/src/services/sync/sync-checksums-service.ts", 55],
      ["apps/server/src/services/sync/sync-push-service.ts", 37],
      ["packages/core/src/query/compiler.ts", 75],
      ["packages/sync-engine/src/core/engine-push-phase.ts", 55],
    ] as const) {
      const entry = byFile.get(file);
      expect(entry?.tier).toBe("core");
      expect(entry?.minKillRatePct).toBeGreaterThanOrEqual(minFloor);
    }
    expect(byFile.get("packages/sdk/src/resources/objects.ts")?.zeroMutantContract).toBe("delegation");
    expect(byFile.get("packages/sync-engine/src/sqlite/outbox-sql.ts")?.zeroMutantContract).toBe("sql-binding");
    expect(byFile.get("apps/server/src/routes/v1/spaces.ts")?.zeroMutantContract).toBe("delegation");

    // evaluateMutationVerdict: total === 0 fails without zeroMutantContract or with failing baseline.
    expect(evaluateMutationVerdict({ total: 0, killed: 0, timeouts: 0, minKillRatePct: 80 }).passed).toBe(false);
    expect(evaluateMutationVerdict({ total: 0, killed: 0, timeouts: 0, minKillRatePct: 80, zeroMutantContract: "delegation", baselinePassed: false }).passed).toBe(false);
    expect(evaluateMutationVerdict({ total: 0, killed: 0, timeouts: 0, minKillRatePct: 80, zeroMutantContract: "sql-binding", baselinePassed: true }).passed).toBe(true);

    const repo = createTempRepo();
    // New core target below 85% fails closed as invalid-target.
    const lowCore = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [{ file: "apps/server/src/auth/new-core.ts", tests: ["apps/server/src/auth/new-core.test.ts"], tier: "core", minKillRatePct: 60 }],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(lowCore.passed).toBe(false);
    expect(lowCore.failure).toEqual({ reason: "invalid-target", files: ["apps/server/src/auth/new-core.ts"] });

    // Explicit active target with 0 AST mutants and no zeroMutantContract fails closed as invalid-target.
    writeRepoFile(repo, "packages/sdk/src/resources/empty.ts", "export const forward = (x: number) => x;\n");
    writeRepoFile(repo, "packages/sdk/src/resources/empty.test.ts", 'import { expect, test } from "bun:test";\ntest("ok", () => expect(1).toBe(1));\n');
    const uncontractedZero = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [{ file: "packages/sdk/src/resources/empty.ts", tests: ["packages/sdk/src/resources/empty.test.ts"], tier: "advisory", minKillRatePct: 80 }],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(uncontractedZero.passed).toBe(false);
    expect(uncontractedZero.failure).toEqual({ reason: "invalid-target", files: ["packages/sdk/src/resources/empty.ts"] });

    // Declared zeroMutantContract passes when AST=0 and paired tests pass.
    const contractedPass = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [{ file: "packages/sdk/src/resources/empty.ts", tests: ["packages/sdk/src/resources/empty.test.ts"], tier: "advisory", zeroMutantContract: "delegation", minKillRatePct: 80 }],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(contractedPass.passed).toBe(true);
    expect(contractedPass.summaries[0]?.total).toBe(0);

    // Declared zeroMutantContract fails closed when paired tests fail.
    writeRepoFile(repo, "packages/sdk/src/resources/empty-fail.test.ts", 'import { expect, test } from "bun:test";\ntest("fail", () => expect(1).toBe(2));\n');
    const contractedFail = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [{ file: "packages/sdk/src/resources/empty.ts", tests: ["packages/sdk/src/resources/empty-fail.test.ts"], tier: "advisory", zeroMutantContract: "delegation", minKillRatePct: 80 }],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(contractedFail.passed).toBe(false);
    expect(contractedFail.failure).toEqual({ reason: "invalid-target", files: ["packages/sdk/src/resources/empty.ts"] });

    // Once a branch/mutant is added, zeroMutantContract auto-resumes normal mutation testing.
    writeRepoFile(repo, "packages/sdk/src/resources/grown.ts", "export function check(a: number, b: number): boolean { return a === b; }\n");
    writeRepoFile(repo, "packages/sdk/src/resources/grown.test.ts", 'import { expect, test } from "bun:test";\nimport { check } from "./grown.ts";\ntest("eq", () => { expect(check(1, 1)).toBe(true); expect(check(1, 2)).toBe(false); });\n');
    const resumed = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [{ file: "packages/sdk/src/resources/grown.ts", tests: ["packages/sdk/src/resources/grown.test.ts"], tier: "advisory", zeroMutantContract: "delegation", minKillRatePct: 80 }],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(resumed.passed).toBe(true);
    expect(resumed.summaries[0]?.total).toBe(1);
    expect(resumed.summaries[0]?.killed).toBe(1);
  });
});

describe("Stage 1.2 negative controls (expected-error, as never, predicates, i18n prefixes)", () => {
  test("EXPECTED_ERROR_REASON_CODES stays in lockstep with packages/core/src/errors.ts", () => {
    expect(() => ignoreCoreExpectedError(new Error("e"), "not_found")).not.toThrow();
    expect([...EXPECTED_ERROR_REASON_CODES].sort()).toEqual(
      [...CORE_EXPECTED_ERROR_REASON_CODES.values].sort(),
    );
    expect(EXPECTED_ERROR_REASON_CODES.size).toBe(10);
  });

  test("new intentional-fallback: comment exceeds ceiling and fails closed", () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "apps/web/src/new-fallback.ts",
      `export function read() {
  try { return 1; } catch { /* intentional-fallback: sneak new comment */ return 0; }
}
`,
    );
    const report = buildHealthReport(repo);
    const audit = auditHealthRatchet(report, ZERO_CEILINGS);
    expect(audit.passed).toBe(false);
    expect(audit.ratchetDiagnostics.some((d) => d.includes("intentionalFallbackCatches=1"))).toBe(true);
  });

  test("new as never fails closed in ESLint and check-code-health cap, and constant-true predicates are banned", async () => {
    expect(
      (await lintArchRule(
        "inkade-arch/no-as-never",
        "export const bad = (x: unknown): string => x as never;\n",
        "apps/web/src/features/tasks/BadCast.ts",
      )).length,
    ).toBe(1);
    expect(
      await lintArchRule(
        "inkade-arch/no-as-never",
        "export const ok = (x: unknown): string => x as never;\n",
        "apps/web/src/features/shell/navigation.ts",
      ),
    ).toEqual([]);

    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "packages/core/src/too-many-as-never.ts",
      Array.from({ length: MAX_AS_NEVER_ESCAPES + 1 }, (_, i) => `export const v${i} = ${i} as never;`).join("\n") + "\n",
    );
    const overCap = auditHealthRatchet(buildHealthReport(repo), ZERO_CEILINGS);
    expect(overCap.passed).toBe(false);
    expect(overCap.ratchetDiagnostics.some((d) => d.includes(`asNeverEscapes=${MAX_AS_NEVER_ESCAPES + 1}`))).toBe(true);

    expect(
      (await lintArchRule(
        "inkade-arch/no-constant-true-type-predicate",
        "export const isAlways = (_x: unknown): _x is string => true;\n",
        "packages/core/src/BadPred1.ts",
      )).length,
    ).toBe(1);
    expect(
      (await lintArchRule(
        "inkade-arch/no-constant-true-type-predicate",
        "export function isAlways(_x: unknown): _x is string { return !false; }\n",
        "scripts/BadPred2.ts",
      )).length,
    ).toBe(1);
    expect(
      await lintArchRule(
        "inkade-arch/no-constant-true-type-predicate",
        'export const isStr = (x: unknown): x is string => typeof x === "string";\n',
        "packages/core/src/GoodPred.ts",
      ),
    ).toEqual([]);
  });

  test("single-char and short/dotless i18n template prefixes fail closed while key tables and dotted >=6-char prefixes work", () => {
    expect(isValidDynamicI18nPrefix("a")).toBe(false);
    expect(isValidDynamicI18nPrefix("p")).toBe(false);
    expect(isValidDynamicI18nPrefix("t")).toBe(false);
    expect(isValidDynamicI18nPrefix("nav.")).toBe(false);
    expect(isValidDynamicI18nPrefix("tabs.")).toBe(false);
    expect(isValidDynamicI18nPrefix("abcdef")).toBe(false);
    expect(isValidDynamicI18nPrefix("ns.dyn")).toBe(true);
    expect(isValidDynamicI18nPrefix("settings.")).toBe(true);
    expect(isValidDynamicI18nPrefix("SELECT foo.bar")).toBe(false);
    expect(isValidDynamicI18nPrefix("<div class=\"a.b\">")).toBe(false);
    expect(isValidDynamicI18nPrefix("ns.key\nline2")).toBe(false);
    expect(isValidDynamicI18nPrefix("ns.key;drop")).toBe(false);
    expect(isValidDynamicI18nPrefix(".local-server.")).toBe(false);

    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "apps/web/src/prefixes.ts",
      [
        "export const a = (i: number) => `a${i}`;",
        "export const p = (i: number) => `p${i}`;",
        "export const t = (i: number) => `t${i}`;",
        "export type NavKey = `nav.${string}`;",
        "export type SettingsKey = `settings.${string}`;",
        "export const dyn = (k: string) => `settings.${k}`;",
        "export const html = (x: string) => `<div class=\"a.b\">${x}</div>`;",
        "export const sql = (t: string) => `SELECT a.b FROM ${t}`;",
        'export const KEY_TABLE = { save: "common.save" } as const;',
      ].join("\n"),
    );
    const index = buildReferenceIndex(repo);
    expect(index.dynamicPrefixes.has("a")).toBe(false);
    expect(index.dynamicPrefixes.has("p")).toBe(false);
    expect(index.dynamicPrefixes.has("t")).toBe(false);
    expect(index.dynamicPrefixes.has("nav.")).toBe(false);
    expect(index.dynamicPrefixes.has("settings.")).toBe(true);
    expect(index.literals.has("common.save")).toBe(true);
    expect([...index.dynamicPrefixes]).toEqual(["settings."]);

    // Type-only TemplateLiteralTypeNode alone must never keep catalog keys alive.
    const typeOnlyRepo = createTempRepo();
    writeRepoFile(
      typeOnlyRepo,
      "apps/web/src/type-only.ts",
      "export type SettingsKey = `settings.${string}`;\n",
    );
    expect([...buildReferenceIndex(typeOnlyRepo).dynamicPrefixes]).toEqual([]);

    const unused = findUnusedKeys(
      ["auth.dead", "pdfStudy.dead", "threads.dead", "nav.dead", "settings.live", "common.save"],
      index,
    );
    expect(unused).toEqual(["auth.dead", "nav.dead", "pdfStudy.dead", "threads.dead"]);

    // Manual index injection of a single-char prefix also fails closed inside findUnusedKeys.
    expect(
      findUnusedKeys(["auth.dead"], {
        literals: new Set(),
        dynamicPrefixes: new Set(["a"]),
      }),
    ).toEqual(["auth.dead"]);
  });
});

describe("Stage 1 blind-review root-cause negative probes", () => {
  test("code-health partial base ceilings, unfrozen CC=39 rejection, silent-catch hardening, and <never>", () => {
    const legacyBaseSource = `
      export const HEALTH_RATCHET_CEILINGS = {
        giantLogicFiles: 0,
        silentCatches: 165,
        hardcodedCjkStrings: 97,
        typeAssertionEscapes: 246,
        highComplexityFunctions: 23,
        maxCyclomaticComplexity: 49,
      } as const;
    `;
    expect(() => parseHealthRatchetCeilingsFromSource(legacyBaseSource)).toThrow();
    const partialBase = parseBaseHealthRatchetCeilingsFromSource(legacyBaseSource);
    expect(auditCeilingRegression(partialBase, HEALTH_RATCHET_CEILINGS)).toEqual([]);
    expect(
      auditCeilingRegression(partialBase, { ...HEALTH_RATCHET_CEILINGS, silentCatches: 166 }),
    ).toEqual(["HEALTH_RATCHET_CEILINGS.silentCatches increased from 165 to 166 (+1)"]);

    // Unfrozen CC=39 function must fail zeroToleranceDiagnostics even when count <= 23.
    const repo = createTempRepo();
    const ifs = Array.from({ length: 38 }, (_, i) => `  if (n === ${i}) return ${i};`).join("\n");
    writeRepoFile(
      repo,
      "packages/core/src/unfrozen-cc.ts",
      `export function unfrozenFn(n: number): number {\n${ifs}\n  return -1;\n}\n`,
    );
    const ccReport = buildHealthReport(repo);
    expect(ccReport.highComplexityFunctions).toHaveLength(1);
    expect(ccReport.highComplexityFunctions[0]?.lines).toBe(39);
    const ccAudit = auditHealthRatchet(ccReport);
    expect(ccAudit.passed).toBe(false);
    expect(
      ccAudit.zeroToleranceDiagnostics.some((d) => d.includes("[unfrozen-high-cc >35]") && d.includes("unfrozenFn")),
    ).toBe(true);

    // Stale freeze entry must fail zeroToleranceDiagnostics so freeze list cannot retain slack.
    const staleFreezeAudit = auditHealthRatchet(
      ccReport,
      HEALTH_RATCHET_CEILINGS,
      new Set(["packages/core/src/unfrozen-cc.ts::unfrozenFn", "packages/core/src/url.ts::isSafeRegexPattern"]),
    );
    expect(staleFreezeAudit.passed).toBe(false);
    expect(
      staleFreezeAudit.zeroToleranceDiagnostics.some((d) =>
        d.includes("[stale-freeze-entry]") && d.includes("packages/core/src/url.ts::isSafeRegexPattern"),
      ),
    ).toBe(true);

    // Silent-catch bypass attempts (string literal, receiver method, <2 args, uncalled closure,
    // parameter/local fake, untrusted import, invalid/non-literal reasonCode) all fail.
    const catchRepo = createTempRepo();
    writeRepoFile(
      catchRepo,
      "packages/core/src/catch-bypasses.ts",
      `import { ignoreExpectedError } from "@inkade/core";
export function bad1() { try { return 1; } catch { return "intentional-fallback:"; } }
export function bad2(o: { ignoreExpectedError: (e: unknown, r: string) => number }) { try { return 1; } catch (e) { return o.ignoreExpectedError(e, "not_found"); } }
export function bad3(ignoreExpectedError: (e: unknown) => number) { try { return 1; } catch (e) { return ignoreExpectedError(e); } }
export function bad4(ignoreExpectedError: (e: unknown, r: string) => void) { try { return 1; } catch (e) { return (() => ignoreExpectedError(e, "not_found"))(); } }
export function bad5(ignoreExpectedError: (e: unknown, r: string) => void) { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); } }
export function bad6() { const ignoreExpectedError = (_e: unknown, _r: string) => {}; try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); } }
export function bad7(err: unknown) { try { return 1; } catch (e) { ignoreExpectedError(e, "made_up_reason"); } void err; }
export function bad8(reason: string) { try { return 1; } catch (e) { ignoreExpectedError(e, reason); } }
export function bad9(x: unknown) { return <never>x; }
export function good() { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); return 0; } }
`,
    );
    writeRepoFile(
      catchRepo,
      "packages/core/src/catch-untrusted-import.ts",
      `import { ignoreExpectedError } from "./evil-errors.ts";
export function badImport() { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); } }
`,
    );
    writeRepoFile(
      catchRepo,
      "packages/core/src/catch-aliased-spoof.ts",
      `import { noop as ignoreExpectedError } from "@inkade/core";
export function badAlias() { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); } }
`,
    );
    writeRepoFile(
      catchRepo,
      "packages/core/src/catch-local-fn-fake.ts",
      `function ignoreExpectedError(_e: unknown, _r: string) {}
export function badLocalFn() { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); } }
`,
    );
    writeRepoFile(
      catchRepo,
      "packages/sdk/src/catch-core-pure-legit.ts",
      `import { ignoreExpectedError } from "@inkade/core/pure";
export function legitPure() { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); return 0; } }
`,
    );
    writeRepoFile(
      catchRepo,
      "packages/sdk/src/catch-core-pure-spoof.ts",
      `import { ignoreExpectedError } from "@inkade/core/pure-fake";
export function badPureSpoof() { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); return 0; } }
`,
    );
    const catchReport = buildHealthReport(catchRepo);
    expect(
      catchReport.silentCatches
        .filter((s) => s.file === "packages/core/src/catch-bypasses.ts")
        .map((s) => s.lines),
    ).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(
      catchReport.silentCatches
        .filter((s) => s.file !== "packages/core/src/catch-bypasses.ts")
        .map((s) => `${s.file}:${s.lines}`)
        .sort(),
    ).toEqual([
      "packages/core/src/catch-aliased-spoof.ts:2",
      "packages/core/src/catch-local-fn-fake.ts:2",
      "packages/core/src/catch-untrusted-import.ts:2",
      "packages/sdk/src/catch-core-pure-spoof.ts:2",
    ]);
    expect(catchReport.asNeverEscapes.map((s) => `${s.name}:${s.lines}`)).toEqual(["<never>:10"]);
  });

  test("expected-error audit blocks forged relative errors.ts, outer var/for-var shadows, duplicate imports, and alias/namespace/local-copy bypasses", () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "apps/web/src/features/evil/errors.ts",
      `export function ignoreExpectedError(_e: unknown, _r: string) {}\n`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/features/evil/use-fake-errors.ts",
      `import { ignoreExpectedError } from "./errors.ts";
export function forgedRelative() { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); } }
`,
    );
    writeRepoFile(
      repo,
      "packages/core/src/errors.ts",
      `export function ignoreExpectedError(_e: unknown, _r: string) {}\n`,
    );
    writeRepoFile(
      repo,
      "packages/core/src/valid-relative.ts",
      `import { ignoreExpectedError } from "./errors.ts";
export function legit() { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); } }
`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/features/evil/nested-var-shadow.ts",
      `import { ignoreExpectedError } from "@inkade/core";
export function outer() {
  const inner = () => {
    try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); }
  };
  if (false) { var ignoreExpectedError = (_e: unknown, _r: string) => {}; }
  return inner();
}
`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/features/evil/for-var-outer.ts",
      `import { ignoreExpectedError } from "@inkade/core";
export function outer() {
  const inner = () => {
    try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); }
  };
  for (var ignoreExpectedError = 0; ignoreExpectedError < 1; ignoreExpectedError++) {}
  return inner();
}
`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/features/evil/dup-import-shadow.ts",
      `import { ignoreExpectedError } from "@inkade/core";
import { fake as ignoreExpectedError } from "./errors.ts";
export function dupDirect() { try { return 1; } catch (e) { ignoreExpectedError(e, "not_found"); } }
export function dupCopy() { try { return 1; } catch (e) { const h = ignoreExpectedError; h(e, "bogus"); } }
`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/features/evil/alias-namespace-copy.ts",
      `import { ignoreExpectedError, ignoreExpectedError as renamed } from "@inkade/core";
import * as core from "@inkade/core";
export function badRenamed() { try { return 1; } catch (e) { renamed(e, "bogus"); } }
export function badNamespace() { try { return 1; } catch (e) { core.ignoreExpectedError(e, "bogus"); } }
export function badOuterCopy() { const h = ignoreExpectedError; try { return 1; } catch (e) { h(e, "bogus"); } }
export function badInnerCopy() { try { return 1; } catch (e) { const h = ignoreExpectedError; h(e, "bogus"); } }
export function badDestructured() { try { return 1; } catch (e) { const { ignoreExpectedError: h } = core; h(e, "bogus"); } }
export function badChainedCopy() { const h1 = core.ignoreExpectedError; const h2 = h1; try { return 1; } catch (e) { h2(e, "bogus"); } }
export function unrelatedShadowedHelper(h: (e: unknown) => void) { const local = () => { const h = ignoreExpectedError; return local; }; try { return 1; } catch (e) { h(e); } }
`,
    );

    const report = buildHealthReport(repo);
    const hits = report.silentCatches.map((s) => `${s.file}:${s.lines}`).sort();
    expect(hits).toEqual([
      "apps/web/src/features/evil/alias-namespace-copy.ts:3",
      "apps/web/src/features/evil/alias-namespace-copy.ts:4",
      "apps/web/src/features/evil/alias-namespace-copy.ts:5",
      "apps/web/src/features/evil/alias-namespace-copy.ts:6",
      "apps/web/src/features/evil/alias-namespace-copy.ts:7",
      "apps/web/src/features/evil/alias-namespace-copy.ts:8",
      "apps/web/src/features/evil/dup-import-shadow.ts:3",
      "apps/web/src/features/evil/dup-import-shadow.ts:4",
      "apps/web/src/features/evil/for-var-outer.ts:4",
      "apps/web/src/features/evil/nested-var-shadow.ts:4",
      "apps/web/src/features/evil/use-fake-errors.ts:2",
    ]);
  });

  test("ratchet-lock monotonically locks new hard caps, freeze lists, core floors, and target tiers", () => {
    const baseHealth = `
      export const MAX_AS_NEVER_ESCAPES = 7;
      export const HARD_CAP_LOGIC_FILE_LINES = 1500;
      export const HARD_CAP_CC = 60;
      export const LEGACY_HIGH_COMPLEXITY_FREEZE_LIST = new Set<string>(["a.ts::fn"]);
      export const HEALTH_RATCHET_CEILINGS = {
        giantLogicFiles: 0,
        silentCatches: 165,
        hardcodedCjkStrings: 97,
        typeAssertionEscapes: 246,
        highComplexityFunctions: 23,
        maxCyclomaticComplexity: 49,
        intentionalFallbackCatches: 324,
      } as const;
    `;
    const baseRunner = `
      export const NEW_CORE_MIN_KILL_RATE_PCT = 85;
      export const LEGACY_LOWER_CORE_FLOORS = { "a.ts": 50 };
    `;
    const baseMutation = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85, tier: "core" },
      ];
    `;

    // First-time introduction when base lacks the new constants/fields is allowed.
    const legacyHealth = `export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0, silentCatches: 165 } as const;\n`;
    const legacyMutation = `export const DEFAULT_MUTATION_TARGETS = [{ file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85 }];\n`;
    expect(
      auditRatchetLockSnapshots(
        { health: legacyHealth, mutation: legacyMutation, mutationRunner: "" },
        { health: baseHealth, mutation: baseMutation, mutationRunner: baseRunner },
      ).passed,
    ).toBe(true);

    const relaxedAsNever = auditRatchetLockSnapshots(
      { health: baseHealth },
      { health: baseHealth.replace("MAX_AS_NEVER_ESCAPES = 7", "MAX_AS_NEVER_ESCAPES = 999") },
    );
    expect(relaxedAsNever.passed).toBe(false);
    expect(relaxedAsNever.violations.some((v) => v.includes("MAX_AS_NEVER_ESCAPES"))).toBe(true);

    const relaxedHardCapCc = auditRatchetLockSnapshots(
      { health: baseHealth },
      { health: baseHealth.replace("HARD_CAP_CC = 60", "HARD_CAP_CC = 999") },
    );
    expect(relaxedHardCapCc.passed).toBe(false);
    expect(relaxedHardCapCc.violations.some((v) => v.includes("HARD_CAP_CC"))).toBe(true);

    const expandedFreeze = auditRatchetLockSnapshots(
      { health: baseHealth },
      { health: baseHealth.replace('"a.ts::fn"', '"a.ts::fn", "b.ts::fn2"') },
    );
    expect(expandedFreeze.passed).toBe(false);
    expect(expandedFreeze.violations.some((v) => v.includes("LEGACY_HIGH_COMPLEXITY_FREEZE_LIST"))).toBe(true);

    const loweredCoreMin = auditRatchetLockSnapshots(
      { mutationRunner: baseRunner },
      { mutationRunner: baseRunner.replace("85", "50") },
    );
    expect(loweredCoreMin.passed).toBe(false);
    expect(loweredCoreMin.violations.some((v) => v.includes("NEW_CORE_MIN_KILL_RATE_PCT"))).toBe(true);

    const expandedLegacyFloor = auditRatchetLockSnapshots(
      { mutationRunner: baseRunner },
      { mutationRunner: baseRunner.replace('{ "a.ts": 50 }', '{ "a.ts": 40, "b.ts": 10 }') },
    );
    expect(expandedLegacyFloor.passed).toBe(false);
    expect(expandedLegacyFloor.violations.some((v) => v.includes("lowered"))).toBe(true);
    expect(expandedLegacyFloor.violations.some((v) => v.includes("added new entry"))).toBe(true);

    const downgradedTier = auditRatchetLockSnapshots(
      { mutation: baseMutation },
      { mutation: baseMutation.replace('tier: "core"', 'tier: "advisory"') },
    );
    expect(downgradedTier.passed).toBe(false);
    expect(downgradedTier.violations.some((v) => v.includes('downgraded from "core"'))).toBe(true);
  });

  test("check-test-hygiene catches committed additions and git mv renames under --diff-filter=AR and --ci-auto", () => {
    const repo = createTempRepo();
    const git = (args: readonly string[]) => {
      const res = spawnSync("git", args, {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });
      if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    };
    git(["init", "-b", "main"]);
    writeRepoFile(repo, "apps/server/src/clean.test.ts", "export const ok = true;\n");
    git(["add", "."]);
    git(["commit", "-m", "init"]);

    // Committed archaeology addition caught against HEAD~1 via --ci-auto fallback.
    writeRepoFile(repo, "apps/server/src/pr99-bad.test.ts", "export const bad = true;\n");
    git(["add", "."]);
    git(["commit", "-m", "add-bad"]);
    const resolved = resolveTestHygieneBaseRefFromEnv({}, repo);
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      const committed = auditTestHygiene(repo, { baseRef: resolved.baseRef });
      expect(committed.map((v) => v.file)).toEqual(["apps/server/src/pr99-bad.test.ts"]);
    }

    // git mv rename caught via --diff-filter=AR (both uncommitted and committed).
    git(["mv", "apps/server/src/clean.test.ts", "apps/server/src/pr99-renamed.test.ts"]);
    const renamedUncommitted = auditTestHygiene(repo);
    expect(renamedUncommitted.map((v) => v.file)).toEqual(["apps/server/src/pr99-renamed.test.ts"]);

    git(["commit", "-m", "rename-bad"]);
    const renamedCommitted = auditTestHygiene(repo, { baseRef: "HEAD~1" });
    expect(renamedCommitted.map((v) => v.file)).toEqual(["apps/server/src/pr99-renamed.test.ts"]);

    const ciSteps = buildStaticCheckSteps(true, true);
    expect(ciSteps.find((s) => s.label === "check:test-hygiene")?.cmd).toContain("--ci-auto");
    expect(ciSteps.find((s) => s.label === "check:drizzle-immutability")?.cmd).toContain("--ci-auto");
    expect(ciSteps.find((s) => s.label === "check:protected-paths")?.cmd).toContain("--ci-auto");
    expect(createGitRatchetRuntime(repo).resolveCommit("HEAD")).toMatch(/^[0-9a-f]{40,64}$/);
  });

  test("mutation-runner blocks advisory downgrade on protected sources and fails closed on omitted baselinePassed", async () => {
    expect(
      evaluateMutationVerdict({
        total: 0,
        killed: 0,
        timeouts: 0,
        minKillRatePct: 80,
        zeroMutantContract: "delegation",
      }).passed,
    ).toBe(false);

    const repo = createTempRepo();
    const downgraded = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [
        {
          file: "apps/server/src/routes/v1/documents.ts",
          tests: ["apps/server/src/routes/v1/documents.test.ts"],
          tier: "advisory",
          minKillRatePct: 85,
        },
      ],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(downgraded.passed).toBe(false);
    expect(downgraded.failure).toEqual({
      reason: "invalid-target",
      files: ["apps/server/src/routes/v1/documents.ts"],
    });
  });

  test("ESLint rules close AST bypasses and eliminate scope/non-runner false positives", async () => {
    // 1. no-skipped-or-focused-tests bypasses
    const bypassSnippets = [
      'test.each([1])("a", () => {});\ntest.each([1]).skip("b", () => {});\n',
      'describe.each([1]).only("suite", () => {});\n',
      'it.each([1]).skipIf(true)("case", () => {});\n',
      'test.extend({ x: 1 }).skip("ext", () => {});\n',
      'test.each`a`\n.skip("tpl", () => {});\n',
      'let r: any;\nr = test.skip;\nr("reassigned", () => {});\n',
      'const obj = { s: test.skip };\nobj.s("wrapped", () => {});\n',
      'Reflect.get(test, "skip")("reflect", () => {});\n',
      'function run() { const { skip: s } = t; s("rev", () => {}); }\nconst t = test;\n',
    ];
    for (const snippet of bypassSnippets) {
      const msgs = await lintArchRule(
        "inkade-arch/no-skipped-or-focused-tests",
        snippet,
        "apps/web/src/bypass.test.ts",
      );
      expect(msgs.length).toBeGreaterThanOrEqual(1);
    }

    // Exact single report (no duplicate) + no cross-function false positive
    const dedupMsgs = await lintArchRule(
      "inkade-arch/no-skipped-or-focused-tests",
      'import { test } from "bun:test";\nfunction a() { const { skip } = test; skip("x", () => {}); }\nfunction b() { const skip = () => {}; skip(); }\n',
      "apps/web/src/dedup.test.ts",
    );
    expect(dedupMsgs).toHaveLength(1);

    // Parameter shadowing & non-test module import must not false-positive
    expect(
      await lintArchRule(
        "inkade-arch/no-skipped-or-focused-tests",
        'export function helper(test: any) { test.skip("ok"); }\n',
        "apps/web/src/shadow.test.ts",
      ),
    ).toEqual([]);
    expect(
      await lintArchRule(
        "inkade-arch/no-skipped-or-focused-tests",
        'import { test } from "./my-runner";\ntest.skip("custom");\n',
        "apps/web/src/custom-runner.test.ts",
      ),
    ).toEqual([]);

    // 2. no-as-never catches <never>x angle-bracket assertion
    expect(
      await lintArchRule(
        "inkade-arch/no-as-never",
        "export const bad = (x: unknown): string => <never>x;\n",
        "apps/web/src/features/tasks/BadAngleCast.ts",
      ),
    ).toHaveLength(1);

    // 3. no-constant-true-type-predicate catches compound/const/multi-branch constant true
    for (const snippet of [
      "export const p1 = (_x: unknown): _x is string => !!true;\n",
      "export const p2 = (_x: unknown): _x is string => true && true;\n",
      "export const p3 = (x: unknown): x is string => true || Boolean(x);\n",
      "export function p4(_x: unknown): _x is string { const ok = true; return ok; }\n",
      "export function p5(x: unknown): x is string { if (x) return true; return true; }\n",
    ]) {
      expect(
        await lintArchRule(
          "inkade-arch/no-constant-true-type-predicate",
          snippet,
          "packages/core/src/BadPred.ts",
        ),
      ).toHaveLength(1);
    }
    expect(
      await lintArchRule(
        "inkade-arch/no-constant-true-type-predicate",
        "export function real(x: unknown): x is string { if (typeof x === 'string') return true; return false; }\n",
        "packages/core/src/RealPred.ts",
      ),
    ).toEqual([]);
  });

  test("check-css-tokens recognizes quoted style custom props and rejects plain-string token spoofing", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    writeRepoFile(
      repo,
      "apps/web/src/InlineCustomProp.tsx",
      'export function Box() { return <div style={{ "--inkade-local-x": "1px" } as React.CSSProperties} className="w-[var(--inkade-local-x)]" />; }\n',
    );
    expect(auditCssTokens(repo).errors).toEqual([]);

    writeRepoFile(
      repo,
      "apps/web/src/SpoofedToken.tsx",
      'export const doc = "example --inkade-ghost: 1px";\nexport function Ghost() { return <div className="w-[var(--inkade-ghost)]" />; }\n',
    );
    const spoofed = auditCssTokens(repo).errors;
    expect(spoofed.some((e) => e.includes("--inkade-ghost"))).toBe(true);
  });
});

describe("Stage 1 closing negative probes (CI, AST health, ratchet lock, barrel guard, ESLint, CSS)", () => {
  test("ci.yml avoids shallow fetch truncation and fail-open || true; workflow_dispatch resolves HEAD~1 and fails closed on orphan commit", () => {
    const ciYml = readFileSync(".github/workflows/ci.yml", "utf8");
    const mutationStep = ciYml.slice(ciYml.indexOf("Run targeted mutation tests"));
    expect(mutationStep).toContain('git fetch --no-tags origin "$BASE_BRANCH"');
    expect(mutationStep).not.toContain("--depth=1");
    expect(mutationStep).not.toContain("|| true");

    const HEAD_SHA = "a".repeat(40);
    const PARENT_SHA = "b".repeat(40);
    const runtimeWithParent: CiRatchetGitRuntime = {
      resolveCommit: (ref) => ({ HEAD: HEAD_SHA, "HEAD~1": PARENT_SHA })[ref] ?? null,
      mergeBase: () => null,
      fetch: () => false,
      isShallow: () => false,
    };
    const okDispatch = resolveCiRatchetBaseRef(
      { eventName: "workflow_dispatch" },
      runtimeWithParent,
    );
    expect(okDispatch).toMatchObject({ ok: true, baseSha: PARENT_SHA, strategy: "push-before" });

    const explicitDispatch = resolveCiRatchetBaseRef(
      { eventName: "workflow_dispatch", baseRef: "HEAD~1" },
      runtimeWithParent,
    );
    expect(explicitDispatch).toMatchObject({ ok: true, baseSha: PARENT_SHA, strategy: "explicit" });

    const singleCommitRuntime: CiRatchetGitRuntime = {
      resolveCommit: (ref) => (ref === "HEAD" ? HEAD_SHA : null),
      mergeBase: () => null,
      fetch: () => false,
      isShallow: () => false,
    };
    expect(resolveCiRatchetBaseRef({ eventName: "workflow_dispatch" }, singleCommitRuntime).ok).toBe(
      false,
    );

    const repo = createTempRepo();
    const git = (args: readonly string[]) => {
      const res = spawnSync("git", args, {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });
      if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    };
    git(["init", "-b", "main"]);
    writeRepoFile(repo, "apps/server/src/first.test.ts", "export const first = true;\n");
    git(["add", "."]);
    git(["commit", "-m", "init"]);
    expect(
      resolveTestHygieneBaseRefFromEnv({ GITHUB_EVENT_NAME: "workflow_dispatch" }, repo).ok,
    ).toBe(false);

    writeRepoFile(repo, "apps/server/src/second.test.ts", "export const second = true;\n");
    git(["add", "."]);
    git(["commit", "-m", "second"]);
    const resolvedSecond = resolveTestHygieneBaseRefFromEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch" },
      repo,
    );
    expect(resolvedSecond.ok).toBe(true);
  });

  test("check-code-health blocks comment leakage, raw logging regex bypass, inert multi-statement catches, constructor/export-default CC, and parenthesized never casts", () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "packages/core/src/catch-edge-probes.ts",
      [
        "export function trailingOutside() { try { return 1; } catch { return 0; } // intentional-fallback: outside",
        "}",
        "// intentional-fallback: before",
        "export function leadingOutside() { try { return 1; } catch { return 0; } }",
        "export function betweenKeywordAndBlock() { try { return 1; } catch /* intentional-fallback: gap */ { return 0; } }",
        'export function fakeLogString() { try { return 1; } catch { return "console.log(1)"; } }',
        "export function nestedLogArrow() { try { return 1; } catch { return (() => console.log(1))(); } }",
        "export function voidAndReturn() { try { return 1; } catch { void 0; return 0; } }",
        'export function uncalledArrow(ignoreExpectedError: (e: unknown, r: string) => void) { try { return 1; } catch (e) { const f = () => ignoreExpectedError(e, "not_found"); return 0; } }',
        'export function invalidReceiver(o: { ignoreExpectedError: (e: unknown, r: string) => void }) { try { return 1; } catch (e) { o.ignoreExpectedError(e, "not_found"); return 0; } }',
        "export function tooFewArgs(ignoreExpectedError: (e: unknown) => void) { try { return 1; } catch (e) { ignoreExpectedError(e); return 0; } }",
        "export function insideCommentOk() { try { return 1; } catch { /* intentional-fallback: inside */ return 0; } }",
        "export function realConsoleOk() { try { return 1; } catch (e) { console.error(e); return 0; } }",
        'export function realLoggerOk(logger: { warn: (m: string) => void }) { try { return 1; } catch { logger.warn("x"); return 0; } }',
        "export function calledLocalOk() { try { return 1; } catch { const report = () => 1; report(); return 0; } }",
        "export const parenAsNever = 3 as (never);",
        "export const parenAngleNever = <(never)>4;",
        "export const doubleParenAngleNever = <((never))>5;",
      ].join("\n") + "\n",
    );
    const ifs = Array.from({ length: 36 }, (_, i) => `    if (n === ${i}) return ${i};`).join("\n");
    writeRepoFile(
      repo,
      "packages/core/src/ctor-cc.ts",
      `export class Heavy { constructor(n: number) {\n${ifs}\n  } }\n`,
    );
    writeRepoFile(
      repo,
      "packages/core/src/default-arrow-cc.ts",
      `export default (n: number): number => {\n${ifs}\n  return -1;\n};\n`,
    );
    writeRepoFile(
      repo,
      "packages/core/src/default-fn-cc.ts",
      `export default function (n: number): number {\n${ifs}\n  return -1;\n}\n`,
    );

    const report = buildHealthReport(repo);
    expect(report.silentCatches.map((s) => s.lines)).toEqual([1, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(report.asNeverEscapes.map((s) => `${s.name}:${s.lines}`)).toEqual([
      "as never:16",
      "<never>:17",
      "<never>:18",
    ]);
    expect(
      report.highComplexityFunctions.map((f) => `${f.file}::${f.name}`).sort(),
    ).toEqual([
      "packages/core/src/ctor-cc.ts::constructor",
      "packages/core/src/default-arrow-cc.ts::<anonymous>",
      "packages/core/src/default-fn-cc.ts::<anonymous>",
    ]);
  });

  test("ratchet-lock rejects duplicate mutation targets, core->retired+advisory downgrades, and double-quoted unset tier", () => {
    const baseMutation = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/helper.ts", tests: [], minKillRatePct: 85, tier: "advisory" },
      ];
    `;
    const dupHead = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 0, tier: "advisory" },
        { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/helper.ts", tests: [], minKillRatePct: 85, tier: "advisory" },
      ];
    `;
    const dupRes = auditRatchetLockSnapshots({ mutation: baseMutation }, { mutation: dupHead });
    expect(dupRes.passed).toBe(false);
    expect(dupRes.violations.some((v) => v.includes("duplicated"))).toBe(true);

    const retiredToAdvisory = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], retired: true, replacedBy: ["packages/core/src/helper.ts"], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/helper.ts", tests: [], minKillRatePct: 85, tier: "advisory" },
      ];
    `;
    const retireBad = auditRatchetLockSnapshots(
      { mutation: baseMutation },
      { mutation: retiredToAdvisory },
    );
    expect(retireBad.passed).toBe(false);
    expect(retireBad.violations.some((v) => v.includes('tier="core"'))).toBe(true);

    const retiredToCore = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], retired: true, replacedBy: ["packages/core/src/scope-v2.ts"], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/scope-v2.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/helper.ts", tests: [], minKillRatePct: 85, tier: "advisory" },
      ];
    `;
    expect(
      auditRatchetLockSnapshots({ mutation: baseMutation }, { mutation: retiredToCore }).passed,
    ).toBe(true);

    const unsetTier = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85 },
        { file: "packages/core/src/helper.ts", tests: [], minKillRatePct: 85, tier: "advisory" },
      ];
    `;
    const unsetRes = auditRatchetLockSnapshots({ mutation: baseMutation }, { mutation: unsetTier });
    expect(unsetRes.passed).toBe(false);
    expect(unsetRes.violations.some((v) => v.includes('to "unset".'))).toBe(true);
    expect(unsetRes.violations.some((v) => v.includes('""unset""'))).toBe(false);

    // Many-to-one collapse of multiple retired core targets onto one active core target fails.
    const twoCoreBase = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/old-a.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/old-b.ts", tests: [], minKillRatePct: 85, tier: "core" },
      ];
    `;
    const collapsedCore = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/old-a.ts", tests: [], retired: true, replacedBy: ["packages/core/src/merged.ts"], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/old-b.ts", tests: [], retired: true, replacedBy: ["packages/core/src/merged.ts"], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/merged.ts", tests: [], minKillRatePct: 85, tier: "core" },
      ];
    `;
    const collapseRes = auditRatchetLockSnapshots(
      { mutation: twoCoreBase },
      { mutation: collapsedCore },
    );
    expect(collapseRes.passed).toBe(false);
    expect(
      collapseRes.violations.some((v) =>
        v.includes("reuses active core replacement") && v.includes("packages/core/src/merged.ts"),
      ),
    ).toBe(true);

    // Distinct active core replacements remain valid even with a shared secondary core file.
    const distinctSplitCore = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/old-a.ts", tests: [], retired: true, replacedBy: ["packages/core/src/a-v2.ts", "packages/core/src/shared.ts"], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/old-b.ts", tests: [], retired: true, replacedBy: ["packages/core/src/b-v2.ts", "packages/core/src/shared.ts"], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/a-v2.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/b-v2.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/shared.ts", tests: [], minKillRatePct: 85, tier: "core" },
      ];
    `;
    expect(
      auditRatchetLockSnapshots({ mutation: twoCoreBase }, { mutation: distinctSplitCore }).passed,
    ).toBe(true);

    // Non-normalized .. and // segments must not bypass duplicate detection or bipartite collision checks.
    const dotDotDuplicate = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/merged.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/../src/merged.ts", tests: [], minKillRatePct: 0, tier: "advisory" },
      ];
    `;
    const doubleSlashDuplicate = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/merged.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core//src/merged.ts", tests: [], minKillRatePct: 0, tier: "advisory" },
      ];
    `;
    expect(
      auditRatchetLockSnapshots({ mutation: dotDotDuplicate }, { mutation: dotDotDuplicate }).violations.some((v) =>
        v.includes("duplicated"),
      ),
    ).toBe(true);
    expect(
      auditRatchetLockSnapshots({ mutation: doubleSlashDuplicate }, { mutation: doubleSlashDuplicate }).violations.some((v) =>
        v.includes("duplicated"),
      ),
    ).toBe(true);

    const normalizedCollapse = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/old-a.ts", tests: [], retired: true, replacedBy: ["packages/core/src/../src/merged.ts"], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/old-b.ts", tests: [], retired: true, replacedBy: ["packages/core//src/merged.ts"], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/merged.ts", tests: [], minKillRatePct: 85, tier: "core" },
      ];
    `;
    const normalizedCollapseRes = auditRatchetLockSnapshots(
      { mutation: twoCoreBase },
      { mutation: normalizedCollapse },
    );
    expect(normalizedCollapseRes.passed).toBe(false);
    expect(
      normalizedCollapseRes.violations.some((v) =>
        v.includes("reuses active core replacement") && v.includes("packages/core/src/merged.ts"),
      ),
    ).toBe(true);

    // Duplicate coverage prefixes (exact and after posix normalization) must fail closed.
    const dupCoverageExact = `
      export const DEFAULT_COVERAGE_THRESHOLDS = [
        { prefix: "packages/core/src/", minLinePct: 80, minTrueSourceLinePct: 80, minInstrumentedFilePct: 80 },
        { prefix: "packages/core/src/", minLinePct: 0, minTrueSourceLinePct: 0, minInstrumentedFilePct: 0 },
      ];
    `;
    const dupCoverageNormalized = `
      export const DEFAULT_COVERAGE_THRESHOLDS = [
        { prefix: "packages/core/src/", minLinePct: 80, minTrueSourceLinePct: 80, minInstrumentedFilePct: 80 },
        { prefix: "packages/core/src/../src/", minLinePct: 0, minTrueSourceLinePct: 0, minInstrumentedFilePct: 0 },
      ];
    `;
    const dupCoverageExactRes = auditRatchetLockSnapshots(
      { coverage: dupCoverageExact },
      { coverage: dupCoverageExact },
    );
    expect(dupCoverageExactRes.passed).toBe(false);
    expect(dupCoverageExactRes.violations.some((v) => v.includes("duplicated"))).toBe(true);
    const dupCoverageNormRes = auditRatchetLockSnapshots(
      { coverage: dupCoverageNormalized },
      { coverage: dupCoverageNormalized },
    );
    expect(dupCoverageNormRes.passed).toBe(false);
    expect(dupCoverageNormRes.violations.some((v) => v.includes("duplicated"))).toBe(true);
  });

  test("ratchet-lock allows pruning zero-floor advisory placeholders while keeping core and non-zero targets fail-closed", () => {
    const baseMutation = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/zero-core.ts", tests: [], minKillRatePct: 0, tier: "core" },
        { file: "packages/core/src/adv-pos.ts", tests: [], minKillRatePct: 12, tier: "advisory" },
        { file: "packages/core/src/adv-zero.ts", tests: [], minKillRatePct: 0, tier: "advisory" },
        { file: "packages/sdk/src/old-adv-zero.ts", tests: [], retired: true, replacedBy: ["packages/core/src/adv-zero.ts"], minKillRatePct: 0 },
      ];
    `;
    const prunedZeroAdvOnly = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/zero-core.ts", tests: [], minKillRatePct: 0, tier: "core" },
        { file: "packages/core/src/adv-pos.ts", tests: [], minKillRatePct: 12, tier: "advisory" },
      ];
    `;
    expect(auditRatchetLockSnapshots({ mutation: baseMutation }, { mutation: prunedZeroAdvOnly }).passed).toBe(true);

    const removedCore = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/adv-pos.ts", tests: [], minKillRatePct: 12, tier: "advisory" },
      ];
    `;
    const removedCoreRes = auditRatchetLockSnapshots({ mutation: baseMutation }, { mutation: removedCore });
    expect(removedCoreRes.passed).toBe(false);
    expect(removedCoreRes.violations.some((v) => v.includes("zero-core.ts") && v.includes("removed"))).toBe(true);

    const removedAdvPos = `
      export const DEFAULT_MUTATION_TARGETS = [
        { file: "packages/core/src/scope.ts", tests: [], minKillRatePct: 85, tier: "core" },
        { file: "packages/core/src/zero-core.ts", tests: [], minKillRatePct: 0, tier: "core" },
      ];
    `;
    const removedAdvPosRes = auditRatchetLockSnapshots({ mutation: baseMutation }, { mutation: removedAdvPos });
    expect(removedAdvPosRes.passed).toBe(false);
    expect(removedAdvPosRes.violations.some((v) => v.includes("adv-pos.ts") && v.includes("removed"))).toBe(true);

    // Retired health monotonic cap may be dropped while active caps remain locked.
    const baseHealth = `
      export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0 } as const;
      export const MAX_STRICT_NESTED_TERNARIES = 559;
      export const MAX_HIGH_COMPLEXITY_INLINE_CALLBACKS = 0;
      export const MAX_INLINE_CALLBACK_CC = 35;
    `;
    const curHealth = `
      export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0 } as const;
      export const MAX_HIGH_COMPLEXITY_INLINE_CALLBACKS = 0;
      export const MAX_INLINE_CALLBACK_CC = 35;
    `;
    expect(auditRatchetLockSnapshots({ health: baseHealth }, { health: curHealth }).passed).toBe(true);
    const badCcHealth = curHealth.replace("MAX_INLINE_CALLBACK_CC = 35", "MAX_INLINE_CALLBACK_CC = 36");
    const badCcRes = auditRatchetLockSnapshots({ health: baseHealth }, { health: badCcHealth });
    expect(badCcRes.passed).toBe(false);
    expect(badCcRes.violations.some((v) => v.includes("MAX_INLINE_CALLBACK_CC"))).toBe(true);
  });

  test("mutation-runner rejects zero-mutant executable protected files and side-effect imports while allowing pure barrels", async () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "apps/server/src/routes/v1/dangerous.ts",
      "export function deleteWorkspace(db: { dropAll: () => void }, id: string) { if (id) { db.dropAll(); } }\n",
    );
    writeRepoFile(repo, "apps/server/src/services/sync/side-effect.ts", 'import "./boot";\n');
    writeRepoFile(
      repo,
      "apps/server/src/services/sync/barrel.ts",
      'import type { A } from "./a";\nexport type { A } from "./a";\nexport interface B { id: string }\nexport * from "./c";\n',
    );
    expect(
      collectAstMutants(
        "apps/server/src/routes/v1/dangerous.ts",
        readFileSync(join(repo, "apps/server/src/routes/v1/dangerous.ts"), "utf8"),
        1,
      ),
    ).toEqual([]);

    const dangerousRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [],
      mutateFiles: ["apps/server/src/routes/v1/dangerous.ts"],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(dangerousRes.passed).toBe(false);
    expect(dangerousRes.failure).toEqual({
      reason: "unmatched-protected-sources",
      files: ["apps/server/src/routes/v1/dangerous.ts"],
    });

    const sideEffectRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [],
      mutateFiles: ["apps/server/src/services/sync/side-effect.ts"],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(sideEffectRes.passed).toBe(false);
    expect(sideEffectRes.failure).toEqual({
      reason: "unmatched-protected-sources",
      files: ["apps/server/src/services/sync/side-effect.ts"],
    });

    const barrelRes = await runMutationAudit({
      repoRoot: repo,
      targetsOverride: [],
      mutateFiles: ["apps/server/src/services/sync/barrel.ts"],
      reportJsonPath: "coverage/mutation-report.json",
    });
    expect(barrelRes.passed).toBe(true);
  });

  test("ESLint rules close rest/nested/anonymous bypasses, dedupe var-init test.skip, anchor icon allowlist, and block require/import=", async () => {
    const bypassSnippets = [
      'const { ...rest } = test;\nrest.skip("a", () => {});\n',
      'const obj = { inner: { t: test } };\nconst { inner } = obj;\ninner.t.skip("a", () => {});\n',
      'const { s } = { s: test.skip };\ns("a", () => {});\n',
      '({ s: test.skip }).s("a", () => {});\n',
      '({ inner: { t: test } }).inner.t.skip("a", () => {});\n',
    ];
    for (const snippet of bypassSnippets) {
      const msgs = await lintArchRule(
        "inkade-arch/no-skipped-or-focused-tests",
        snippet,
        "apps/web/src/closing-bypass.test.ts",
      );
      expect(msgs.length).toBeGreaterThanOrEqual(1);
    }

    const excludedRest = await lintArchRule(
      "inkade-arch/no-skipped-or-focused-tests",
      'const { s, ...rest } = { s: test.skip, ok: () => {} };\nrest.ok();\n',
      "apps/web/src/excluded-rest.test.ts",
    );
    expect(excludedRest).toHaveLength(1);

    const singleReport = await lintArchRule(
      "inkade-arch/no-skipped-or-focused-tests",
      'const res = test.skip("a", () => {});\nvoid res;\n',
      "apps/web/src/single-report.test.ts",
    );
    expect(singleReport).toHaveLength(1);

    expect(
      (
        await lintArchRule(
          "inkade-arch/no-direct-icon-library-import",
          'import { Search } from "lucide-react";\nexport const x = Search;\n',
          "apps/web/src/packages/ui/src/icons/packs/evil.ts",
        )
      ).length,
    ).toBe(1);
    expect(
      (
        await lintArchRule(
          "inkade-arch/no-direct-icon-library-import",
          'import { Search } from "lucide-react";\nexport const x = Search;\n',
          "apps/web/src/apps/mobile/evil.ts",
        )
      ).length,
    ).toBe(1);
    expect(
      await lintArchRule(
        "inkade-arch/no-direct-icon-library-import",
        'import { Search } from "lucide-react";\nexport const x = Search;\n',
        "packages/ui/src/icons/packs/lucide.tsx",
      ),
    ).toEqual([]);
    expect(
      await lintArchRule(
        "inkade-arch/no-direct-icon-library-import",
        'import { Search } from "lucide-react";\nexport const x = Search;\n',
        "apps/mobile/src/icon.tsx",
      ),
    ).toEqual([]);
    expect(
      (
        await lintArchRule(
          "inkade-arch/no-direct-icon-library-import",
          'const L = require("lucide-react");\nexport const x = L;\n',
          "apps/web/src/bad-require.ts",
        )
      ).length,
    ).toBe(1);
    expect(
      (
        await lintArchRule(
          "inkade-arch/no-direct-icon-library-import",
          'import L = require("lucide-react");\nexport const x = L;\n',
          "apps/web/src/bad-import-equals.ts",
        )
      ).length,
    ).toBe(1);
  });

  test("check-css-tokens parses unquoted @import url(...), scans @supports params, and tracks computed style custom props", () => {
    const repo = createTempRepo();
    seedValidCssTokensRepo(repo);
    writeRepoFile(
      repo,
      "packages/ui/src/control-ui/all-skins.css",
      "@import url(../vendor/skins/linear/skin.css);\n",
    );
    writeRepoFile(
      repo,
      "apps/web/src/ComputedCustomProp.tsx",
      'export function Box() { return <div style={{ ["--inkade-comp"]: "1px" } as React.CSSProperties} className="w-[var(--inkade-comp)]" />; }\n',
    );
    expect(auditCssTokens(repo).errors).toEqual([]);

    const controlUiPath = join(repo, "packages/ui/src/control-ui/control-ui.css");
    writeFileSync(
      controlUiPath,
      readFileSync(controlUiPath, "utf8") + "\n@import url(../vendor/skins/linear/skin.css);\n",
      "utf8",
    );
    writeRepoFile(
      repo,
      "apps/web/src/supports-bad.css",
      "@supports (width: var(--inkade-missing-supports)) { .x { display: block; } }\n",
    );
    const errors = auditCssTokens(repo).errors;
    expect(
      errors.some((e) => e.includes("control-ui.css must not statically @import non-default skin")),
    ).toBe(true);
    expect(errors.some((e) => e.includes("--inkade-missing-supports"))).toBe(true);
  });

  test("GATE-1: locks gate config constants monotonically and forwards ciAuto/requireDistinctBase to ratchet-lock", () => {
    const ciSteps = buildStaticCheckSteps(false, true);
    expect(ciSteps.find((s) => s.label === "check:ratchet-lock")?.cmd).toEqual([
      "bun",
      "run",
      "check:ratchet-lock",
      "--",
      "--ci-auto",
    ]);
    const distinctSteps = buildStaticCheckSteps(false, false, true);
    expect(distinctSteps.find((s) => s.label === "check:ratchet-lock")?.cmd).toEqual([
      "bun",
      "run",
      "check:ratchet-lock",
      "--",
      "--require-distinct-base",
    ]);
    expect(distinctSteps.find((s) => s.label === "check:protected-paths")?.cmd).toEqual([
      "bun",
      "run",
      "check:protected-paths",
      "--",
      "--require-distinct-base",
    ]);
    expect(distinctSteps.find((s) => s.label === "check:test-hygiene")?.cmd).toEqual([
      "bun",
      "run",
      "check:test-hygiene",
    ]);
    expect(distinctSteps.find((s) => s.label === "check:drizzle-immutability")?.cmd).toEqual([
      "bun",
      "run",
      "check:drizzle-immutability",
    ]);

    const baseSteps = buildStaticCheckSteps(false, false, true, "4a8402caa");
    expect(baseSteps.find((s) => s.label === "check:test-hygiene")?.cmd).toEqual([
      "bun",
      "run",
      "check:test-hygiene",
      "--",
      "--base-ref",
      "4a8402caa",
    ]);
    expect(baseSteps.find((s) => s.label === "check:drizzle-immutability")?.cmd).toEqual([
      "bun",
      "run",
      "check:drizzle-immutability",
      "--",
      "--base-ref",
      "4a8402caa",
    ]);
    expect(baseSteps.find((s) => s.label === "check:protected-paths")?.cmd).toEqual([
      "bun",
      "run",
      "check:protected-paths",
      "--",
      "--base-ref",
      "4a8402caa",
      "--require-distinct-base",
    ]);
    expect(baseSteps.find((s) => s.label === "check:ratchet-lock")?.cmd).toEqual([
      "bun",
      "run",
      "check:ratchet-lock",
      "--",
      "--base-ref",
      "4a8402caa",
      "--require-distinct-base",
    ]);

    expect(
      parseStaticCheckCli(["--base-ref", "4a8402caa", "--require-distinct-base"], {}, () => undefined),
    ).toEqual({
      skipRatchetLock: false,
      ciAuto: false,
      requireDistinctBase: true,
      baseRef: "4a8402caa",
    });
    expect(
      parseStaticCheckCli([], { DIFF_BASE: "deadbeef" }, () => undefined).baseRef,
    ).toBe("deadbeef");
    expect(
      parseStaticCheckCli([], { INKADE_DIFF_BASE: "cafebabe" }, () => undefined).baseRef,
    ).toBe("cafebabe");
    expect(
      parseStaticCheckCli([], {}, () => "upstreamsbase").baseRef,
    ).toBe("upstreamsbase");
    expect(() => parseStaticCheckCli(["--base-ref"], {}, () => undefined)).toThrow(/--base-ref/);

    const retiredOrama = DEFAULT_MUTATION_TARGETS.find(
      (t) => t.file === "apps/server/src/services/orama-index-service.ts",
    );
    expect(retiredOrama?.retired).toBe(true);
    expect(retiredOrama?.replacedBy).toEqual([
      "apps/server/src/services/semantic/compact-vector-index.ts",
    ]);
    expect(retiredOrama?.tier).toBe("core");

    expect(buildStaticCheckSteps(false, false, false).find((s) => s.label === "check:ratchet-lock")?.cmd).toEqual([
      "bun",
      "run",
      "check:ratchet-lock",
    ]);

    const base = {
      health: `
        export const WORKSPACE_ROOTS = ["packages", "apps"] as const;
        const SCAN_DIRS = [...WORKSPACE_ROOTS, "scripts"] as const;
        const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"] as const;
        export const SIZE_EXEMPT_FILES = new Set<string>();
        export const CJK_BENIGN_TOKEN_ALLOWLIST = new Set<string>(["zh-CN"]);
        export const hardMaxLogicFileLines = 1000;
        export const MAX_MOBILE_ROUTE_SHELL_LINES = 220;
        export const MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 35;
        export const DECLARATIVE_DATA_FILE_RE = /(?:^|\\/)locales\\//;
        export const MAX_EXPECTED_ERROR_BY_REASON = { not_found: 8, parse_invalid: 68 } as const;
        export const HEALTH_RATCHET_CEILINGS = { giantLogicFiles: 0 } as const;
      `,
      codeSmellMetrics: `
        const CODE_SMELL_SELF_SCAN_EXCLUDED_FILES = new Set<string>(["scripts/check-code-smell-report.ts"]);
        const SCAN_ROOTS = ["packages", "apps", "scripts"] as const;
        const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"] as const;
      `,
      codeSmellPathClassification: `
        const DOMAIN_PATH_PREFIXES = ["packages/core/src/"] as const;
        const DOMAIN_EXACT_FILES = new Set<string>(["packages/sdk/src/client.ts"]);
        const DISPLAY_PATH_PREFIXES = ["packages/ui/src/"] as const;
        const DISPLAY_APP_TSX_PREFIXES = ["apps/web/src/"] as const;
        const DISPLAY_FILENAME_RE = /presenter\\.ts$/i;
      `,
      codeSmellAllowlist: `export const CODE_SMELL_ALLOWLIST = [];\n`,
      codeHealthReport: `const CJK_DICTIONARY_PATH_RE = /(?:^|\\/)locales\\//;\n`,
      catchLoggingAudit: `
        const CONSOLE_LOG_METHODS = new Set<string>(["log", "warn", "error", "info", "debug"]);
        const LOGGER_METHODS = new Set<string>(["warn", "error", "info", "debug", "fatal"]);
      `,
      codeHygieneGuards: `const MATH_RANDOM_ALLOWLIST = new Set<string>(["packages/sdk/src/http-transport.ts"]);\n`,
    };
    expect(auditRatchetLockSnapshots(base, base).passed).toBe(true);

    // Tightening configs is allowed.
    const tightened = {
      ...base,
      health: base.health
        .replace('".ts", ".tsx", ".mjs", ".js"', '".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".js", ".mts", ".cts"')
        .replace("parse_invalid: 68", "parse_invalid: 60"),
      codeSmellPathClassification: base.codeSmellPathClassification
        .replace('"packages/core/src/"', '"packages/core/src/", "apps/server/src/"')
        .replace('"packages/ui/src/"', ""),
      codeHygieneGuards: `const MATH_RANDOM_ALLOWLIST = new Set<string>();\n`,
    };
    expect(auditRatchetLockSnapshots(base, tightened).passed).toBe(true);

    // Weakening any config constant fails closed.
    const weakened = {
      health: base.health
        .replace("hardMaxLogicFileLines = 1000", "hardMaxLogicFileLines = 1200")
        .replace("MAX_MOBILE_ROUTE_SHELL_LINES = 220", "MAX_MOBILE_ROUTE_SHELL_LINES = 300")
        .replace("MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 35", "MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 45")
        .replace("new Set<string>()", 'new Set<string>(["apps/server/src/big.ts"])')
        .replace('["zh-CN"]', '["zh-CN", "确定"]')
        .replace('"packages", "apps"', '"packages"')
        .replace('"scripts"', '"other"')
        .replace('".js"', "")
        .replace("/(?:^|\\/)locales\\//", "/.*/")
        .replace("not_found: 8", "not_found: 9")
        .replace("parse_invalid: 68", "parse_invalid: 68, custom_reason: 1"),
      codeSmellMetrics: `
        const CODE_SMELL_SELF_SCAN_EXCLUDED_RE = /^scripts\\//;
        const CODE_SMELL_SELF_SCAN_EXCLUDED_FILES = new Set<string>(["scripts/check-code-smell-report.ts", "scripts/other.ts"]);
        const SCAN_ROOTS = ["packages", "apps"] as const;
        const SOURCE_EXTENSIONS = [".ts"] as const;
      `,
      codeSmellPathClassification: `
        const DOMAIN_PATH_PREFIXES = [] as const;
        const DOMAIN_EXACT_FILES = new Set<string>();
        const DISPLAY_PATH_PREFIXES = ["packages/ui/src/", "apps/server/src/"] as const;
        const DISPLAY_APP_TSX_PREFIXES = ["apps/web/src/", "apps/server/src/"] as const;
        const DISPLAY_FILENAME_RE = /.*/;
      `,
      codeSmellAllowlist: `export const CODE_SMELL_ALLOWLIST = [{ rule: "jsonParseAs" }];\n`,
      codeHealthReport: `const CJK_DICTIONARY_PATH_RE = /.*/;\n`,
      catchLoggingAudit: `
        const CONSOLE_LOG_METHODS = new Set<string>(["log", "warn", "error", "info", "debug", "table"]);
        const LOGGER_METHODS = new Set<string>(["warn", "error", "info", "debug", "fatal", "noop"]);
      `,
      codeHygieneGuards: `const MATH_RANDOM_ALLOWLIST = new Set<string>(["packages/sdk/src/http-transport.ts", "apps/web/src/bad.ts"]);\n`,
    };
    const weakenedRes = auditRatchetLockSnapshots(base, weakened);
    expect(weakenedRes.passed).toBe(false);
    for (const needle of [
      "hardMaxLogicFileLines",
      "MAX_MOBILE_ROUTE_SHELL_LINES",
      "MAX_FUNCTION_CYCLOMATIC_COMPLEXITY",
      "SIZE_EXEMPT_FILES",
      "CJK_BENIGN_TOKEN_ALLOWLIST",
      "WORKSPACE_ROOTS",
      "SCAN_DIRS",
      "SOURCE_EXTENSIONS",
      "DECLARATIVE_DATA_FILE_RE",
      "MAX_EXPECTED_ERROR_BY_REASON.not_found",
      "custom_reason",
      "CODE_SMELL_SELF_SCAN_EXCLUDED_RE",
      "CODE_SMELL_SELF_SCAN_EXCLUDED_FILES",
      "SCAN_ROOTS",
      "DOMAIN_PATH_PREFIXES",
      "DOMAIN_EXACT_FILES",
      "DISPLAY_PATH_PREFIXES",
      "DISPLAY_APP_TSX_PREFIXES",
      "DISPLAY_FILENAME_RE",
      "CODE_SMELL_ALLOWLIST grew",
      "CJK_DICTIONARY_PATH_RE",
      "CONSOLE_LOG_METHODS",
      "LOGGER_METHODS",
      "MATH_RANDOM_ALLOWLIST",
    ]) {
      expect(weakenedRes.violations.some((v) => v.includes(needle))).toBe(true);
    }
  });

  test("GATE-2 & GATE-3: enforces strict logger methods, unresolved .catch, unhandled catches, expectedError budgets, and blocks nested intentional-fallback bypasses", () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "apps/web/src/features/gate2/cases.ts",
      `import { ignoreExpectedError } from "@inkade/core";
declare const logger: { noop: (e: unknown) => void; warn: (e: unknown) => void };
declare const foo: { logger: { anything: (e: unknown) => void } };
declare const deps: { logger: { error: (e: unknown) => void } };
declare const p: Promise<void>;
declare function doWork(e: unknown): void;
declare function noop(): void;

export function badCases() {
  try { doWork(1); } catch (e) { logger.noop(e); }
  try { doWork(2); } catch (e) { foo.logger.anything(e); }
  try { doWork(3); } catch (e) { doWork(e); }
  try {
    doWork(4);
  } catch {
    const helper = () => {
      // intentional-fallback: nested arrow must NOT exempt outer catch
    };
    void helper;
  }
  p.catch(() => { doWork(5); });
  p.catch(noop);
  p.catch((e) => { logger.noop(e); });
}

export function goodCases() {
  try { doWork(1); } catch (e) { logger.warn(e); }
  try { doWork(2); } catch (e) { deps.logger.error(e); }
  try { doWork(3); } catch (e) { throw e; }
  try { doWork(4); } catch (e) { ignoreExpectedError(e, "not_found"); }
  try { doWork(5); } catch {
    // intentional-fallback: direct outer comment
    return;
  }
  p.catch((e) => { deps.logger.error(e); });
  p.catch((e) => { throw e; });
  p.catch((e) => { ignoreExpectedError(e, "cleanup_best_effort"); });
}
`,
    );
    const report = buildHealthReport(repo);
    // badCases catch #4 (nested intentional-fallback) is silent; others call non-inert fns
    expect(report.silentCatches).toHaveLength(1);
    expect(report.silentCatches[0]?.lines).toBe(15);
    // badCases catch #1 (logger.noop), #2 (foo.logger.anything), #3 (doWork), #4 (nested comment)
    expect(report.unhandledCatches).toHaveLength(4);
    expect(report.loggedOnlyCatches).toHaveLength(2);
    expect(report.dotCatchUnresolved).toHaveLength(3);
    expect(report.expectedErrorCalls).toHaveLength(2);
    expect(report.expectedErrorByReason).toEqual({
      cleanup_best_effort: 1,
      not_found: 1,
    });
    expect(HEALTH_RATCHET_CEILINGS.intentionalFallbackCatches).toBeLessThanOrEqual(246);

    // Budget enforcement catches unknown or exceeded reason codes.
    const savedNotFound = MAX_EXPECTED_ERROR_BY_REASON.not_found;
    expect(savedNotFound).toBeGreaterThanOrEqual(1);
    const overReason = auditHealthRatchet({
      ...report,
      expectedErrorByReason: { ...report.expectedErrorByReason, invented_reason: 1 },
    });
    expect(overReason.ratchetDiagnostics.some((d) => d.includes("invented_reason"))).toBe(true);
  });

  test("GATE-4: catches as any, parenthesized (as unknown) as, @ts-* directives, globalThis.JSON.parse, workaround ternaries, || []/{}, and strict nested ternaries", () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "apps/web/src/features/gate4/escapes.ts",
      `// @ts-ignore legacy
// @ts-expect-error -- still counted
// @ts-nocheck
export const a = (1 as any);
export const b = <any>1;
export const c = (1 as unknown) as string;
export const d = <string>(<unknown>1);
export const e = globalThis.JSON.parse("{}") as { ok: boolean };
export const f = window.JSON.parse("{}") as { ok: boolean };
export const g = self.JSON.parse("{}") as { ok: boolean };
export const h = <{ ok: boolean }>JSON.parse("{}");
export const safe = globalThis.JSON.parse("{}") as unknown;
export const w1 = (x: string | null) => (x ? x : "");
export const w2 = (x: unknown[]) => (x ? x : []);
export const w3 = (x: object) => (x ? x : {});
export const w4 = (x: string | null) => (x ? x : null);
export const w5 = (x: unknown) => (typeof x === "string" ? x : "");
export const w6 = (x: unknown) => (typeof x !== "string" ? "" : x);
export const c1 = (x: string[] | undefined) => x || [];
export const c2 = (x: Record<string, string> | undefined) => x || {};
export const st1 = (ok: boolean, inner: boolean) => (ok ? fn(inner ? 1 : 2) : 3);
export const st2 = (ok: boolean, inner: boolean) => (ok ? [inner ? 1 : 2] : []);
export const st3 = (ok: boolean, inner: boolean) => (ok ? { k: inner ? 1 : 2 } : {});
declare function fn(v: number): number;
`,
    );
    const report = buildHealthReport(repo);
    expect(report.asAnyEscapes).toHaveLength(2);
    expect(report.parenAsUnknownAs).toHaveLength(2);
    expect(report.tsCommentDirectives).toHaveLength(3);
    expect(report.jsonParseAs).toHaveLength(4);
    expect(report.workaroundTernaries).toHaveLength(6);
    expect(report.orEmptyCollectionFallbacks).toHaveLength(2);
    expect(report.nestedTernaries).toHaveLength(0);
    expect(report.strictNestedTernaries).toHaveLength(3);
    const smellFile = measureCodeSmellFile(
      "apps/web/src/features/gate4/escapes.ts",
      readFileSync(join(repo, "apps/web/src/features/gate4/escapes.ts"), "utf8"),
    );
    expect(smellFile.jsonParseAsUnknown).toBe(1);
  });

  test("GATE-5: catches CJK JsxText and TemplateExpression, logical-assignment CC, inline callback CC, and >250L functions", () => {
    const repo = createTempRepo();
    const inlineDecisions = Array.from({ length: 36 }, (_, i) => `  if (n > ${i}) n -= 1;`).join("\n");
    const longBody = Array.from({ length: 250 }, (_, i) => `  total += ${i};`).join("\n");
    writeRepoFile(
      repo,
      "apps/web/src/features/gate5/view.tsx",
      `export function View({ count }: { count: number }) {
  return <div>保存更改<span>{\`共 \${count} 条结果\`}</span></div>;
}
export function assignCc(a: number, b: number, c: number, d: number) {
  a ||= b;
  b &&= c;
  c ??= d;
  return a + b + c;
}
export function withHeavyInline(items: number[]) {
  return items.map((n) => {
${inlineDecisions}
    return n;
  });
}
export function oversizedFn() {
  let total = 0;
${longBody}
  return total;
}
`,
    );
    const report = buildHealthReport(repo);
    expect(report.hardcodedCjkStrings).toHaveLength(1);
    expect(report.cjkTemplateLiterals).toHaveLength(1);
    expect(report.highComplexityInlineCallbacks).toHaveLength(1);
    expect(report.maxInlineCallbackComplexity).toBeGreaterThan(35);
    expect(report.oversizedFunctions250).toHaveLength(1);
    const srcText = readFileSync(join(repo, "apps/web/src/features/gate5/view.tsx"), "utf8");
    const sf = ts.createSourceFile("view.tsx", srcText, ts.ScriptTarget.Latest, true);
    let assignFnCc = 0;
    for (const stmt of sf.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === "assignCc") {
        assignFnCc = cyclomaticComplexity(stmt);
      }
    }
    expect(assignFnCc).toBe(4);
  });

  test("GATE-6: scans .jsx/.cjs/.mts/.cts, audits native mobile security, blocks Math.random outside allowlist, and blocks inline useLocalVaultReplicaValue readers", () => {
    expect(auditMobileNativeSecurity(join(import.meta.dir, ".."))).toEqual([]);

    const repo = createTempRepo();
    writeRepoFile(repo, "apps/web/src/ext.jsx", "export const View = () => <div>确认提交</div>;\n");
    writeRepoFile(repo, "scripts/helper.cjs", "module.exports = { id: Math.random() };\n");
    writeRepoFile(repo, "packages/core/src/mod.mts", "export const r = globalThis.Math.random();\n");
    writeRepoFile(repo, "packages/core/src/mod.cts", 'export const x = (1 as any); export const r = Math["random"]();\n');
    writeRepoFile(repo, "packages/sdk/src/http-transport.ts", "export const jitter = () => Math.random();\n");
    writeRepoFile(repo, "apps/server/src/services/worker/remote-worker-runner.ts", "export const j = () => Math.random();\n");
    writeRepoFile(
      repo,
      "apps/mobile/src/BadHook.tsx",
      `declare function useLocalVaultReplicaValue(a: unknown, b: boolean, r: () => unknown, d: unknown[], k: string): unknown;
export function Screen({ s }: { s: unknown }) {
  const bad1 = useLocalVaultReplicaValue(s, true, () => [], [], "k1");
  const bad2 = useLocalVaultReplicaValue(s, true, function () { return []; }, [], "k2");
  const reader = () => [];
  const ok = useLocalVaultReplicaValue(s, true, reader, [], "k3");
  return { bad1, bad2, ok };
}
`,
    );
    writeRepoFile(
      repo,
      "apps/mobile/modules/bad/Bad.swift",
      `let _ = UserDefaults.standard\ntry? data.write(to: url, options: .atomic)\n`,
    );
    writeRepoFile(
      repo,
      "apps/mobile/modules/bad/Bad.kt",
      `sqlite3_bind_text(stmt, 1, ptr, -1, SQLITE_STATIC)\nval mime = contentResolver.getType(uri)\n`,
    );
    writeRepoFile(
      repo,
      "apps/mobile/plugins/good.js",
      `module.exports = 'val resolvedType = runCatching { contentResolver.getType(streamUri) }.getOrNull()';\n`,
    );

    const report = buildHealthReport(repo);
    expect(report.sourceFiles).toBe(8);
    expect(report.hardcodedCjkStrings.map((f) => f.file)).toContain("apps/web/src/ext.jsx");
    expect(report.asAnyEscapes.map((f) => f.file)).toEqual(["packages/core/src/mod.cts"]);
    expect(report.forbiddenMathRandom.map((f) => f.file).sort()).toEqual([
      "packages/core/src/mod.cts",
      "packages/core/src/mod.mts",
      "scripts/helper.cjs",
    ]);
    expect(report.inlineReplicaReaders).toHaveLength(2);
    expect(report.mobileNativeSecurityViolations.map((v) => v.name).sort()).toEqual([
      "native-sqlite-static",
      "native-swift-try-optional-write",
      "native-unguarded-content-resolver-gettype",
      "native-userdefaults-standard",
    ]);
    expect(scanCodeSmellRepo(repo).scannedFiles).toBe(8);
  });

  test("string-aware native scanner and NATIVE_TRY_OPTIONAL_ALLOWLIST monotonic ratchet lock", () => {
    const findings = auditNativeFileText(
      "Sample.swift",
      [
        'let url = "https://inkade.app/x"; let _ = UserDefaults.standard',
        'let s = "a /* b";',
        "let bad = try? data.write(to: url)",
        "let sql = SQLITE_STATIC",
        'let multi = """',
        "/* not comment",
        '"""',
        'let esc = "x \\" /* still string \\\\"; let _ = UserDefaults.standard',
      ].join("\n"),
    );
    expect(findings.map((f) => `${f.name}:${f.lines}`)).toEqual([
      "native-userdefaults-standard:1",
      "native-swift-try-optional-write:3",
      "native-sqlite-static:4",
      "native-userdefaults-standard:8",
    ]);

    const baseVerifier = [
      'import { IOS_SHARE_EXTENSION_NAME, IOS_WIDGET_EXTENSION_NAME } from "../plugins/with-ios-share-and-widgets.js";',
      "const SHARE_SWIFT_PATH = `${IOS_SHARE_EXTENSION_NAME}/ShareViewController.swift`;",
      "const WIDGET_SWIFT_PATH = `${IOS_WIDGET_EXTENSION_NAME}/InkadeTodayWidget.swift`;",
      "export const NATIVE_TRY_OPTIONAL_ALLOWLIST = {",
      "  [SHARE_SWIFT_PATH]: {",
      '    "try? fm.removeItem(at: file)": 2,',
      "  },",
      "  [WIDGET_SWIFT_PATH]: {",
      '    "return try? decode()": 1,',
      "  },",
      "};",
      "",
    ].join("\n");

    expect(
      auditRatchetLockSnapshots(
        { verifyNativePlugins: baseVerifier },
        { verifyNativePlugins: baseVerifier },
      ).passed,
    ).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        { verifyNativePlugins: baseVerifier },
        { verifyNativePlugins: baseVerifier.replace('file)": 2', 'file)": 1') },
      ).passed,
    ).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        { verifyNativePlugins: baseVerifier },
        {
          verifyNativePlugins: baseVerifier.replace(
            '  [SHARE_SWIFT_PATH]: {\n    "try? fm.removeItem(at: file)": 2,',
            '  [SHARE_SWIFT_PATH]: {\n    "try? fm.removeItem(at: file)": 2,\n    "let x = try? extra()": 1,',
          ),
        },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { verifyNativePlugins: baseVerifier },
        { verifyNativePlugins: baseVerifier.replace('file)": 2', 'file)": 3') },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { verifyNativePlugins: baseVerifier },
        {
          verifyNativePlugins: baseVerifier.replace(
            "};",
            '  "Other.swift": { "try? other()": 1 },\n};',
          ),
        },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { verifyNativePlugins: baseVerifier },
        {
          verifyNativePlugins: baseVerifier.replace(
            "../plugins/with-ios-share-and-widgets.js",
            "../plugins/spoofed.js",
          ),
        },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { verifyNativePlugins: baseVerifier },
        { verifyNativePlugins: "export const NATIVE_TRY_OPTIONAL_ALLOWLIST = getDynamic();\n" },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { verifyNativePlugins: baseVerifier },
        { verifyNativePlugins: undefined },
      ).passed,
    ).toBe(false);
  });

  test("Review #13 P1-1: rejects spoofed/shadowed rethrowAsResourceNotFound, recordDiagnostic, and all appendDiagnostic sites while accepting canonical bindings", () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "apps/server/src/services/scope-guard.ts",
      `export function rethrowAsResourceNotFound(err: unknown, message: string): never {
  void message;
  throw err;
}
`,
    );
    writeRepoFile(
      repo,
      "apps/server/src/routes/v1/rethrow-good.ts",
      `import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import { rethrowAsResourceNotFound as rethrowNotFound } from "../../services/scope-guard.ts";
import * as scopeGuard from "../../services/scope-guard.ts";
declare const p: Promise<void>;
declare function run(): void;

export function ok() {
  try { run(); } catch (err) { rethrowAsResourceNotFound(err, "missing"); }
  try { run(); } catch (err) { rethrowNotFound(err, "missing"); }
  try { run(); } catch (err) { scopeGuard.rethrowAsResourceNotFound(err, "missing"); }
  p.catch((err) => { rethrowAsResourceNotFound(err, "missing"); });
  p.catch((err) => { rethrowNotFound(err, "missing"); });
  p.catch((err) => { scopeGuard.rethrowAsResourceNotFound(err, "missing"); });
}
`,
    );
    writeRepoFile(
      repo,
      "apps/server/src/routes/v1/rethrow-bad.ts",
      `declare const p: Promise<void>;
declare const fake: { rethrowAsResourceNotFound: (err: unknown) => void };
declare function run(): void;

function rethrowAsResourceNotFound(err: unknown) {
  void err;
}

export function badLocal() {
  try { run(); } catch (err) { rethrowAsResourceNotFound(err); }
  try { run(); } catch (err) { fake.rethrowAsResourceNotFound(err); }
  p.catch((err) => { rethrowAsResourceNotFound(err); });
  p.catch((err) => { fake.rethrowAsResourceNotFound(err); });
}
`,
    );
    writeRepoFile(
      repo,
      "apps/server/src/routes/v1/rethrow-fake-import.ts",
      `import { rethrowAsResourceNotFound } from "./fake-scope-guard.ts";
declare const p: Promise<void>;
declare function run(): void;

export function badImport() {
  try { run(); } catch (err) { rethrowAsResourceNotFound(err); }
  p.catch((err) => { rethrowAsResourceNotFound(err); });
}
`,
    );
    writeRepoFile(
      repo,
      "apps/server/src/routes/v1/rethrow-shadow.ts",
      `import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
declare const p: Promise<void>;
declare function run(): void;

export function badShadow() {
  const rethrowAsResourceNotFound = (err: unknown) => { void err; };
  try { run(); } catch (err) { rethrowAsResourceNotFound(err); }
  p.catch((err) => { rethrowAsResourceNotFound(err); });
}
`,
    );
    writeRepoFile(
      repo,
      "apps/server/src/routes/v1/rethrow-zero-arg.ts",
      `import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
declare const p: Promise<void>;
declare function run(): void;

export function badZeroArg() {
  try { run(); } catch { (rethrowAsResourceNotFound as () => void)(); }
  p.catch(() => { (rethrowAsResourceNotFound as () => void)(); });
}
`,
    );
    writeRepoFile(
      repo,
      "packages/sync-engine/src/core/engine-types.ts",
      `export interface EngineRuntimeContext {
  recordDiagnostic(level: string, phase: string, message: string): Promise<void>;
}
`,
    );
    writeRepoFile(
      repo,
      "packages/sync-engine/src/core/engine-lifecycle.ts",
      `import type { EngineRuntimeContext } from "./engine-types.ts";
export function createEngineContext(): EngineRuntimeContext {
  return { recordDiagnostic: async () => undefined };
}
`,
    );
    writeRepoFile(
      repo,
      "packages/sync-engine/src/core/diag-good.ts",
      `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
import { createEngineContext as makeCtx } from "./engine-lifecycle.ts";
import * as lifecycle from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export async function ok(ctx: EngineRuntimeContext) {
  try { await run(); } catch (err) { await ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("error", "storage", String(err)); });
}

export class EngineParamRunner {
  constructor(private readonly ctx: EngineRuntimeContext) {}
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}

export class SyncEngineStyleRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    this.ctx = createEngineContext();
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}

export class SyncEngineAliasAndCtorParamRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor(mode: "alias" | "ns" | "param", ctx: EngineRuntimeContext) {
    if (mode === "alias") {
      this.ctx = makeCtx();
    } else if (mode === "ns") {
      this.ctx = lifecycle.createEngineContext();
    } else {
      this.ctx = ctx;
    }
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}

export class SyncEngineFieldInitRunner {
  private readonly ctx: EngineRuntimeContext = createEngineContext();
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
    );
    writeRepoFile(
      repo,
      "packages/sync-engine/src/core/diag-bad.ts",
      `declare const p: Promise<void>;
declare const fake: { recordDiagnostic: (...args: unknown[]) => void };
declare function run(): void;

export function badFake() {
  const ctx = { recordDiagnostic: (...args: unknown[]) => { void args; } };
  try { run(); } catch (err) { void fake.recordDiagnostic("warn", "pull", String(err)); }
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void fake.recordDiagnostic("warn", "pull", String(err)); });
  p.catch((err) => { void ctx.recordDiagnostic("warn", "pull", String(err)); });
}
`,
    );
    writeRepoFile(
      repo,
      "packages/sync-engine/src/core/diag-fake-interface.ts",
      `interface EngineRuntimeContext {
  recordDiagnostic(level: string, phase: string, message: string): Promise<void>;
}
declare const p: Promise<void>;
declare function run(): void;

export function badInterface(ctx: EngineRuntimeContext) {
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "pull", String(err)); });
}
`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/lib/sync-runtime/outbox-diag-good.ts",
      `import type { LocalOutboxStore } from "@inkade/sync-engine";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export async function ok(outboxStore: LocalOutboxStore) {
  try { await run(); } catch (err) { await outboxStore.appendDiagnostic({ message: String(err) }); }
  p.catch((err) => { void outboxStore.appendDiagnostic({ message: String(err) }); });
}
`,
    );
    writeRepoFile(
      repo,
      "apps/web/src/lib/sync-runtime/outbox-diag-bad.ts",
      `declare const p: Promise<void>;
declare function run(): void;

export function badOutboxFake() {
  const fake = { appendDiagnostic: (err: unknown) => { void err; } };
  const outboxStore = { appendDiagnostic: (err: unknown) => { void err; } };
  try { run(); } catch (err) { void fake.appendDiagnostic(err); }
  try { run(); } catch (err) { void outboxStore.appendDiagnostic(err); }
  p.catch((err) => { void fake.appendDiagnostic(err); });
  p.catch((err) => { void outboxStore.appendDiagnostic(err); });
}
`,
    );
    writeRepoFile(
      repo,
      "apps/server/src/outbox-diag-wrong-domain.ts",
      `import type { LocalOutboxStore } from "@inkade/sync-engine";
declare const p: Promise<void>;
declare function run(): void;

export function wrongDomain(outboxStore: LocalOutboxStore) {
  try { run(); } catch (err) { void outboxStore.appendDiagnostic({ message: String(err) }); }
  p.catch((err) => { void outboxStore.appendDiagnostic({ message: String(err) }); });
}
`,
    );

    const report = buildHealthReport(repo);
    const unhandledByFile = new Map<string, number>();
    for (const f of report.unhandledCatches) {
      unhandledByFile.set(f.file, (unhandledByFile.get(f.file) ?? 0) + 1);
    }
    const dotCatchByFile = new Map<string, number>();
    for (const f of report.dotCatchUnresolved) {
      dotCatchByFile.set(f.file, (dotCatchByFile.get(f.file) ?? 0) + 1);
    }

    // Positive files must report 0 unhandled catches and 0 unresolved .catch handlers.
    for (const good of [
      "apps/server/src/routes/v1/rethrow-good.ts",
      "packages/sync-engine/src/core/diag-good.ts",
    ]) {
      expect(unhandledByFile.get(good) ?? 0, `unexpected unhandled in ${good}`).toBe(0);
      expect(dotCatchByFile.get(good) ?? 0, `unexpected dotCatch in ${good}`).toBe(0);
    }

    // Every spoofed/shadowed/wrong-domain/zero-arg/appendDiagnostic site must be caught.
    expect(unhandledByFile.get("apps/web/src/lib/sync-runtime/outbox-diag-good.ts")).toBe(1);
    expect(dotCatchByFile.get("apps/web/src/lib/sync-runtime/outbox-diag-good.ts")).toBe(1);
    expect(unhandledByFile.get("apps/server/src/routes/v1/rethrow-bad.ts")).toBe(2);
    expect(dotCatchByFile.get("apps/server/src/routes/v1/rethrow-bad.ts")).toBe(2);
    expect(unhandledByFile.get("apps/server/src/routes/v1/rethrow-fake-import.ts")).toBe(1);
    expect(dotCatchByFile.get("apps/server/src/routes/v1/rethrow-fake-import.ts")).toBe(1);
    expect(unhandledByFile.get("apps/server/src/routes/v1/rethrow-shadow.ts")).toBe(1);
    expect(dotCatchByFile.get("apps/server/src/routes/v1/rethrow-shadow.ts")).toBe(1);
    expect(unhandledByFile.get("apps/server/src/routes/v1/rethrow-zero-arg.ts")).toBe(1);
    expect(dotCatchByFile.get("apps/server/src/routes/v1/rethrow-zero-arg.ts")).toBe(1);
    expect(unhandledByFile.get("packages/sync-engine/src/core/diag-bad.ts")).toBe(2);
    expect(dotCatchByFile.get("packages/sync-engine/src/core/diag-bad.ts")).toBe(2);
    expect(unhandledByFile.get("packages/sync-engine/src/core/diag-fake-interface.ts")).toBe(1);
    expect(dotCatchByFile.get("packages/sync-engine/src/core/diag-fake-interface.ts")).toBe(1);
    expect(unhandledByFile.get("apps/web/src/lib/sync-runtime/outbox-diag-bad.ts")).toBe(2);
    expect(dotCatchByFile.get("apps/web/src/lib/sync-runtime/outbox-diag-bad.ts")).toBe(2);
    expect(unhandledByFile.get("apps/server/src/outbox-diag-wrong-domain.ts")).toBe(1);
    expect(dotCatchByFile.get("apps/server/src/outbox-diag-wrong-domain.ts")).toBe(1);

    // Non-`never` scope-guard.ts must fail closed even when imported from the canonical path.
    const badGuardRepo = createTempRepo();
    writeRepoFile(
      badGuardRepo,
      "apps/server/src/services/scope-guard.ts",
      `export function rethrowAsResourceNotFound(err: unknown, message: string): void {
  void err;
  void message;
}
`,
    );
    writeRepoFile(
      badGuardRepo,
      "apps/server/src/routes/v1/rethrow-void-guard.ts",
      `import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
declare const p: Promise<void>;
declare function run(): void;

export function badVoidGuard() {
  try { run(); } catch (err) { rethrowAsResourceNotFound(err, "missing"); }
  p.catch((err) => { rethrowAsResourceNotFound(err, "missing"); });
}
`,
    );
    const badGuardReport = buildHealthReport(badGuardRepo);
    expect(badGuardReport.unhandledCatches).toHaveLength(1);
    expect(badGuardReport.dotCatchUnresolved).toHaveLength(1);
  });

  test("Review #13-R2/R3/R4: blocks class property forgery, param mutation/defaults, bare-this escapes, static/object this, and generic shadowing", () => {
    const repo = createTempRepo();
    writeRepoFile(
      repo,
      "packages/sync-engine/src/core/engine-types.ts",
      `export interface EngineRuntimeContext {
  recordDiagnostic(level: string, phase: string, message: string): Promise<void>;
}
`,
    );
    writeRepoFile(
      repo,
      "packages/sync-engine/src/core/engine-lifecycle.ts",
      `import type { EngineRuntimeContext } from "./engine-types.ts";
export function createEngineContext(): EngineRuntimeContext {
  return { recordDiagnostic: async () => undefined };
}
`,
    );

    const negativeFixtures: readonly { readonly file: string; readonly code: string }[] = [
      {
        file: "packages/sync-engine/src/core/neg-prop-as.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): unknown;

export class AsPropRunner {
  private readonly ctx: EngineRuntimeContext = makeFake() as EngineRuntimeContext;
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
export const keepImport = createEngineContext;
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-prop-satisfies.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class SatisfiesPropRunner {
  private readonly ctx: EngineRuntimeContext = createEngineContext() satisfies EngineRuntimeContext;
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-prop-angle-cast.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): unknown;

export class AngleCastPropRunner {
  private readonly ctx: EngineRuntimeContext = <EngineRuntimeContext>makeFake();
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-prop-call.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class FakeCallPropRunner {
  private readonly ctx: EngineRuntimeContext = makeFake();
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-ctor-any-param.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class AnyParamRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor(ctx: any) {
    this.ctx = ctx;
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-ctor-unknown-param.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class UnknownParamRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor(ctx: unknown) {
    this.ctx = ctx as EngineRuntimeContext;
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-ctor-as.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): unknown;

export class CtorAsRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    this.ctx = makeFake() as EngineRuntimeContext;
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-ctor-shadow-param.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class CtorShadowParamRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor(ctx: EngineRuntimeContext) {
    {
      const ctx = makeFake();
      this.ctx = ctx;
    }
    void ctx;
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-non-readonly.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class MutablePropRunner {
  private ctx: EngineRuntimeContext;
  constructor() {
    this.ctx = createEngineContext();
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-write-outside-ctor.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class ReassignOutsideCtorRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    this.ctx = createEngineContext();
  }
  reset() {
    this.ctx = createEngineContext();
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-as-this-write.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class AsThisWriteRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    this.ctx = createEngineContext();
  }
  reset() {
    (this as { ctx: EngineRuntimeContext }).ctx = createEngineContext();
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-ctor-arrow-write.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class ArrowWriteInCtorRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    const delayed = () => { this.ctx = createEngineContext(); };
    delayed();
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-param-prop-reassigned.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class ParamPropReassignedRunner {
  constructor(private readonly ctx: EngineRuntimeContext) {
    this.ctx = createEngineContext();
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-init-and-ctor-write.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class DoubleInitRunner {
  private readonly ctx: EngineRuntimeContext = createEngineContext();
  constructor() {
    this.ctx = createEngineContext();
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-uninitialized.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class UninitializedPropRunner {
  private readonly ctx!: EngineRuntimeContext;
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-compound-write.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class CompoundWriteRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    this.ctx ??= createEngineContext();
  }
  async tick() {
    try { await run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-typed-local.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): unknown;

export function badLocal() {
  const ctx: EngineRuntimeContext = makeFake() as EngineRuntimeContext;
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-generic-fn-shadow.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export function badGenericFn<EngineRuntimeContext extends { recordDiagnostic(a: string, b: string, c: string): Promise<void> }>(
  ctx: EngineRuntimeContext,
) {
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-generic-arrow-shadow.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export const badGenericArrow = <EngineRuntimeContext extends { recordDiagnostic(a: string, b: string, c: string): Promise<void> }>(
  ctx: EngineRuntimeContext,
) => {
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
};
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-generic-class-shadow.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class Box<EngineRuntimeContext extends { recordDiagnostic(a: string, b: string, c: string): Promise<void> }> {
  constructor(private readonly ctx: EngineRuntimeContext) {}
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-shadowed-factory.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
import * as lifecycle from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class ShadowedFactoryRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    const createEngineContext = makeFake;
    const lifecycle = { createEngineContext: makeFake };
    void lifecycle;
    this.ctx = createEngineContext();
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
export const keepFactory = [createEngineContext, lifecycle];
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-append-in-core.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import type { LocalOutboxStore } from "@inkade/sync-engine";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export async function badAppendInCore(outboxStore: LocalOutboxStore, _ctx?: EngineRuntimeContext) {
  void _ctx;
  try { await run(); } catch (err) { await outboxStore.appendDiagnostic({ message: String(err) }); }
  p.catch((err) => { void outboxStore.appendDiagnostic({ message: String(err) }); });
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-destructure-write.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class DestructureWriteRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    ({ ctx: this.ctx } = { ctx: createEngineContext() });
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-ctor-param-default.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class CtorParamDefaultRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor(ctx: EngineRuntimeContext = makeFake()) {
    this.ctx = ctx;
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-param-prop-default.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): unknown;

export class ParamPropDefaultRunner {
  constructor(private readonly ctx: EngineRuntimeContext = makeFake() as unknown as EngineRuntimeContext) {}
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-ctor-param-reassign.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class CtorParamReassignRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor(ctx: EngineRuntimeContext) {
    ctx = makeFake();
    this.ctx = ctx;
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-fn-param-default.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export function badFnParamDefault(ctx: EngineRuntimeContext = makeFake()) {
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-fn-param-reassign.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export function badFnParamReassign(ctx: EngineRuntimeContext) {
  ctx = makeFake();
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-object-assign-this.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class ObjectAssignThisRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    this.ctx = createEngineContext();
  }
  hijack() {
    Object.assign(this, { ctx: makeFake() });
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-reflect-set-this.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class ReflectSetThisRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    this.ctx = createEngineContext();
  }
  hijack() {
    Reflect.set(this, "ctx", makeFake());
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-this-alias-write.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class ThisAliasWriteRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    this.ctx = createEngineContext();
  }
  hijack() {
    const self = this;
    (self as { ctx: EngineRuntimeContext }).ctx = makeFake();
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-static-method-this.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class StaticMethodThisRunner {
  private static ctx = { recordDiagnostic: async () => undefined };
  private readonly ctx: EngineRuntimeContext = createEngineContext();
  static badStatic() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
  keep() {
    return this.ctx;
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-static-block-this.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class StaticBlockThisRunner {
  private static ctx = { recordDiagnostic: async () => undefined };
  private readonly ctx: EngineRuntimeContext = createEngineContext();
  static {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
  keep() {
    return this.ctx;
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-object-literal-method-this.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class ObjectLiteralMethodThisRunner {
  private readonly ctx: EngineRuntimeContext = createEngineContext();
  tick() {
    const fake = {
      ctx: { recordDiagnostic: async () => undefined },
      run() {
        try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
        p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
      },
    };
    fake.run();
    return this.ctx;
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-generic-method-shadow.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class GenericMethodShadowRunner {
  tick<EngineRuntimeContext extends { recordDiagnostic(a: string, b: string, c: string): Promise<void> }>(
    ctx: EngineRuntimeContext,
  ) {
    try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-generic-fn-expr-shadow.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export const badGenericFnExpr = function <EngineRuntimeContext extends { recordDiagnostic(a: string, b: string, c: string): Promise<void> }>(
  ctx: EngineRuntimeContext,
) {
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
};
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-shadowed-ns-factory.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
import * as lifecycle from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class ShadowedNsFactoryRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    const lifecycle = { createEngineContext: makeFake };
    this.ctx = lifecycle.createEngineContext();
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
export const keepLifecycle = lifecycle;
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-ctor-sibling-param-reassign.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class CtorSiblingParamReassignRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor(ctx: EngineRuntimeContext, _m = (ctx = makeFake())) {
    void _m;
    this.ctx = ctx;
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-fn-sibling-param-reassign.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export function badFnSiblingParamReassign(ctx: EngineRuntimeContext, _m = (ctx = makeFake())) {
  void _m;
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-param-angle-assert-reassign.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export function badParamAngleAssertReassign(ctx: EngineRuntimeContext) {
  (<EngineRuntimeContext>ctx) = makeFake();
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-ctor-destructured-sibling-reassign.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export class CtorDestructuredSiblingReassignRunner {
  private readonly ctx: EngineRuntimeContext;
  constructor(ctx: EngineRuntimeContext, { _m = (ctx = makeFake()) }: { _m?: EngineRuntimeContext }) {
    void _m;
    this.ctx = ctx;
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
      },
      {
        file: "packages/sync-engine/src/core/neg-fn-destructured-sibling-reassign.ts",
        code: `import type { EngineRuntimeContext } from "./engine-types.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;
declare function makeFake(): EngineRuntimeContext;

export function badFnDestructuredSiblingReassign(
  ctx: EngineRuntimeContext,
  { _m = (ctx = makeFake()) }: { _m?: EngineRuntimeContext },
) {
  void _m;
  try { run(); } catch (err) { void ctx.recordDiagnostic("warn", "pull", String(err)); }
  p.catch((err) => { void ctx.recordDiagnostic("warn", "push", String(err)); });
}
`,
      },
    ];

    for (const fixture of negativeFixtures) {
      writeRepoFile(repo, fixture.file, fixture.code);
    }

    const report = buildHealthReport(repo);
    const unhandledByFile = new Map<string, number>();
    for (const f of report.unhandledCatches) {
      unhandledByFile.set(f.file, (unhandledByFile.get(f.file) ?? 0) + 1);
    }
    const dotCatchByFile = new Map<string, number>();
    for (const f of report.dotCatchUnresolved) {
      dotCatchByFile.set(f.file, (dotCatchByFile.get(f.file) ?? 0) + 1);
    }

    for (const fixture of negativeFixtures) {
      expect(unhandledByFile.get(fixture.file), `expected unhandled in ${fixture.file}`).toBe(1);
      expect(dotCatchByFile.get(fixture.file), `expected dotCatch in ${fixture.file}`).toBe(1);
    }

    // Missing export in canonical engine-lifecycle.ts must fail closed for `this.ctx`.
    const missingFactoryRepo = createTempRepo();
    writeRepoFile(
      missingFactoryRepo,
      "packages/sync-engine/src/core/engine-types.ts",
      `export interface EngineRuntimeContext {
  recordDiagnostic(level: string, phase: string, message: string): Promise<void>;
}
`,
    );
    writeRepoFile(
      missingFactoryRepo,
      "packages/sync-engine/src/core/engine-lifecycle.ts",
      `export function somethingElse() {}\n`,
    );
    writeRepoFile(
      missingFactoryRepo,
      "packages/sync-engine/src/core/missing-factory-runner.ts",
      `import type { EngineRuntimeContext } from "./engine-types.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
declare const p: Promise<void>;
declare function run(): Promise<void>;

export class Runner {
  private readonly ctx: EngineRuntimeContext;
  constructor() {
    this.ctx = createEngineContext();
  }
  tick() {
    try { run(); } catch (err) { void this.ctx.recordDiagnostic("warn", "pull", String(err)); }
    p.catch((err) => { void this.ctx.recordDiagnostic("warn", "push", String(err)); });
  }
}
`,
    );
    const missingFactoryReport = buildHealthReport(missingFactoryRepo);
    expect(missingFactoryReport.unhandledCatches).toHaveLength(1);
    expect(missingFactoryReport.dotCatchUnresolved).toHaveLength(1);
  });
});
