import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  auditStrictFrontendHealth,
  buildHealthReport,
  SIZE_EXEMPT_FILES,
} from "./check-code-health.ts";
import { auditLcovRatchet, DEFAULT_COVERAGE_THRESHOLDS } from "./check-coverage-ratchet.ts";
import { auditCssTokens } from "./check-css-tokens.ts";
import { auditIcons } from "./check-icons.ts";
import { auditLicenses } from "./check-licenses.ts";
import { auditMcpSsot } from "./check-mcp-ssot.ts";
import { auditMotion } from "./check-motion.ts";
import { auditTestHygiene } from "./check-test-hygiene.ts";
import { applyMutantToSource, collectAstMutants } from "./run-mutation-tests.ts";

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

  test("check-coverage-ratchet enforces all configured core LCOV floors and fails on under-covered or missing buckets", () => {
    expect(DEFAULT_COVERAGE_THRESHOLDS.some((t) => t.prefix === "packages/sdk/src/")).toBe(true);
    expect(DEFAULT_COVERAGE_THRESHOLDS.some((t) => t.prefix === "apps/web/src/lib/")).toBe(true);
    expect(
      DEFAULT_COVERAGE_THRESHOLDS.some((t) => t.prefix === "apps/web/src/features/mobile-editor/"),
    ).toBe(true);
    expect(DEFAULT_COVERAGE_THRESHOLDS.some((t) => t.prefix === "apps/mobile/app/")).toBe(true);
    const passingLcov = DEFAULT_COVERAGE_THRESHOLDS.map(
      (t) => `SF:${t.prefix}sample.ts\nLF:100\nLH:90\nend_of_record\n`,
    ).join("");
    const passRes = auditLcovRatchet(passingLcov);
    expect(passRes.passed).toBe(true);
    expect(passRes.results).toHaveLength(DEFAULT_COVERAGE_THRESHOLDS.length);

    // Drop packages/core/src/ below 85% and omit apps/mobile/app/ completely
    const failingLcov = DEFAULT_COVERAGE_THRESHOLDS.filter((t) => t.prefix !== "apps/mobile/app/")
      .map((t) => {
        const lh = t.prefix === "packages/core/src/" ? 70 : 90;
        return `SF:${t.prefix}sample.ts\nLF:100\nLH:${lh}\nend_of_record\n`;
      })
      .join("");
    const failRes = auditLcovRatchet(failingLcov);
    expect(failRes.passed).toBe(false);
    const failedPrefixes = failRes.results.filter((r) => !r.passed).map((r) => r.prefix);
    expect(failedPrefixes).toEqual(["packages/core/src/", "apps/mobile/app/"]);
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
