import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tsParser from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import ts from "typescript";
import { buildHealthReport } from "./check-code-health.ts";
import { auditDomainLiterals } from "./check-domain-literals.ts";
import { auditRatchetLockSnapshots } from "./check-ratchet-lock.ts";
import { inkadeArchitecturePlugin } from "./eslint-plugins/architecture/index.ts";
import {
  DOMAIN_FIELD_NAMES,
  EXCLUDED_DOMAIN_LITERAL_DIRS,
  EXCLUDED_DOMAIN_LITERAL_FILES,
  isZeroCoreDependencyPackage,
  ZERO_CORE_DEPENDENCY_PREFIXES,
} from "./lib/domain-literal-analysis.ts";
import { OPEN_STRING_REGISTRY } from "./lib/domain-literal-open-strings.ts";
import { getDomainLiteralCatalog, type DomainLiteralCatalog } from "./lib/domain-literal-catalog.ts";
import {
  analyzeDomainLiteralWrite,
  analyzeDomainTypeUnion,
  CORE_NON_ENUM_STRING_ARRAYS,
  createDomainLiteralCheckerCaches,
  scanCoreRawEnumArrays,
  WRITE_SITE_EXEMPT_FILES,
  WRITE_SITE_EXEMPT_PREFIXES,
} from "./lib/domain-literal-extended.ts";
import {
  collectExpectedErrorAuditContext,
  isValidExpectedErrorCall,
  resolveExpectedErrorReasonLiteral,
} from "./lib/expected-error-audit.ts";
import { auditProtectedPaths } from "./check-protected-paths.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface LintFixture {
  readonly dir: string;
  readonly eslint: ESLint;
}

function createExtendedLintFixture(): LintFixture {
  const dir = mkdtempSync(join(tmpdir(), "inkade-domain-ext-test-"));
  tempDirs.push(dir);
  const tsconfigPath = join(dir, "tsconfig.json");
  writeFileSync(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          jsx: "react-jsx",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          allowImportingTsExtensions: true,
          verbatimModuleSyntax: true,
          paths: {
            "@inkade/core": [resolve(REPO_ROOT, "packages/core/src/index.ts")],
          },
        },
        include: ["**/*.ts", "**/*.tsx"],
      },
      null,
      2,
    ),
    "utf8",
  );

  const eslint = new ESLint({
    overrideConfigFile: true,
    cwd: dir,
    overrideConfig: [
      {
        files: ["**/*.{ts,tsx}"],
        languageOptions: {
          parser: tsParser,
          parserOptions: {
            project: tsconfigPath,
            tsconfigRootDir: dir,
          },
        },
        plugins: {
          "inkade-arch": inkadeArchitecturePlugin as unknown as ESLint.Plugin,
        },
        rules: {
          "inkade-arch/no-domain-type-union": "error",
          "inkade-arch/no-domain-literal-write": "error",
        },
      },
    ],
  });
  return { dir, eslint };
}

async function lintVirtual(fixture: LintFixture, relPath: string, code: string) {
  const absPath = join(fixture.dir, relPath);
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, code, "utf8");
  const results = await fixture.eslint.lintFiles([absPath]);
  return results[0]?.messages ?? [];
}

function collectUnionResults(code: string, relPath = "apps/web/src/sample.ts") {
  const catalog = getDomainLiteralCatalog(REPO_ROOT);
  const sf = ts.createSourceFile(relPath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const results: NonNullable<ReturnType<typeof analyzeDomainTypeUnion>>[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isUnionTypeNode(node)) {
      const res = analyzeDomainTypeUnion(node, catalog, relPath);
      if (res) results.push(res);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return results;
}

describe("Wave L1 blind spot 1: type-position literal unions", () => {
  const fixture = createExtendedLintFixture();

  test("flags T1 exact, T2 unique subset, and T3 strict superset (<=3 sentinels) while ignoring non-domain parallel state", async () => {
    const msgs = await lintVirtual(
      fixture,
      "apps/web/src/pos-unions.ts",
      `export type DupKind = "outline" | "article" | "clip";
export type SubKind = "outline" | "clip";
export type CommentFilter = "custom_sentinel" | "open" | "resolved";
export type WideStatus = "open" | "resolved" | "extra1" | "extra2" | "extra3" | "extra4";
export function resolveWorkerPhase(
  workerPhase: "warming" | "ready" | "draining" | "stopped",
): boolean {
  return workerPhase.length > 0;
}
`,
    );
    expect(msgs.map((m) => m.messageId)).toEqual([
      "exactTypeUnion",
      "subsetTypeUnion",
      "supersetTypeUnion",
    ]);
    expect(msgs[0]?.message).toContain("DOCUMENT_KINDS");
    expect(msgs[1]?.message).toContain("DOCUMENT_KINDS");
    expect(msgs[2]?.message).toContain("COMMENT_STATUSES");
  });

  test("handles generic 2-member context gating and multi-root ambiguous vs alias disambiguation", () => {
    const noCtx = collectUnionResults(`export type Edge = "in" | "out"; export type Toggle = "on" | "off";`);
    expect(noCtx).toEqual([]);

    const withCtx = collectUnionResults(
      `export interface SortOpts { readonly sortDir: "asc" | "desc"; readonly permission: "read" | "write"; }`,
    );
    expect(withCtx.length).toBeGreaterThanOrEqual(1);
    expect(withCtx.every((r) => r.status === "violation" || r.status === "ambiguous")).toBe(true);

    const resolvedAlias = collectUnionResults(`export type HumanAgentActorType = "human" | "agent";`);
    expect(resolvedAlias).toHaveLength(1);
    expect(resolvedAlias[0]?.status).toBe("violation");
    if (resolvedAlias[0]?.status === "violation") {
      expect(resolvedAlias[0].kind).toBe("subset");
      expect(resolvedAlias[0].setName).toBe("HUMAN_AGENT_ACTOR_TYPES");
      expect(resolvedAlias[0].canonicalType).toBe("HumanAgentActorType");
    }

    const commentAlias = collectUnionResults(`export type CommentAuthorType = "human" | "agent";`);
    expect(commentAlias).toHaveLength(1);
    expect(commentAlias[0]?.status).toBe("violation");
    if (commentAlias[0]?.status === "violation") {
      expect(commentAlias[0].setName).toBe("COMMENT_AUTHOR_TYPES");
      expect(commentAlias[0].canonicalType).toBe("CommentAuthorType");
    }

    const exactDerivedHits = collectUnionResults(
      `export type A = "light" | "dark";
export type B = "article" | "outline";
export type C = "human" | "agent";`,
    );
    expect(exactDerivedHits.map((r) => (r.status === "violation" ? r.canonicalType : r.status))).toEqual([
      "EffectiveTheme",
      "EditableDocumentKind",
      "HumanAgentActorType",
    ]);

    const realAmbig = collectUnionResults(`export type ScopePair = "project" | "space";`);
    expect(realAmbig).toHaveLength(1);
    expect(realAmbig[0]?.status).toBe("ambiguous");

    // Two distinct derived subsets with identical member sets must fail closed as ambiguous.
    const twinDerivedCatalog = (() => {
      const makeEntry = (
        exportName: string,
        values: readonly string[],
        tsTypeName: string,
        isDerivedSubset: boolean,
        parentName: string | null,
      ) => ({
        exportName,
        definingFile: "packages/core/src/synthetic.ts",
        values,
        valueSet: new Set(values),
        byKey: Object.fromEntries(values.map((v) => [v, v])),
        valueToKey: new Map(values.map((v) => [v, v])),
        tsTypeNames: [tsTypeName],
        isDerivedSubset,
        parentName,
        rootCanonicalName: parentName ?? exportName,
        isAliasOf: null,
        spreadSources: [] as const,
        exportedInRoot: true,
        exportedInPure: true,
        exportedInWorkerSafe: false,
        exportedInProtocolLite: false,
        exportedInClipperLite: false,
        exportedInEditorLite: false,
      });
      const entries = [
        makeEntry("ROOT_A", ["human", "agent", "system"], "RootA", false, null),
        makeEntry("ROOT_B", ["human", "agent", "collaborator"], "RootB", false, null),
        makeEntry("SUB_A", ["human", "agent"], "SubA", true, "ROOT_A"),
        makeEntry("SUB_B", ["human", "agent"], "SubB", true, "ROOT_B"),
      ];
      const byName = new Map(entries.map((e) => [e.exportName, e]));
      const valueToEntries = new Map<string, typeof entries>();
      for (const e of entries) {
        for (const v of e.values) {
          const list = valueToEntries.get(v) ?? [];
          list.push(e);
          valueToEntries.set(v, list);
        }
      }
      return { repoRoot: REPO_ROOT, entries, byName, valueToEntries } satisfies DomainLiteralCatalog;
    })();
    const twinSf = ts.createSourceFile(
      "apps/web/src/twin.ts",
      `export type AnonymousPair = "human" | "agent";`,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    let twinUnion: ts.UnionTypeNode | null = null;
    const findTwin = (n: ts.Node): void => {
      if (ts.isUnionTypeNode(n)) twinUnion = n;
      ts.forEachChild(n, findTwin);
    };
    findTwin(twinSf);
    expect(twinUnion).not.toBeNull();
    const twinResult = analyzeDomainTypeUnion(twinUnion!, twinDerivedCatalog, "apps/web/src/twin.ts");
    expect(twinResult?.status).toBe("ambiguous");
    if (twinResult?.status === "ambiguous") {
      expect(twinResult.candidates).toEqual(["SUB_A", "SUB_B"]);
    }

    // MOBILE_CANVAS_TRIGGER_KINDS spreads TRIGGER_KINDS.values, so TRIGGER_KINDS subsets resolve cleanly.
    const triggerSub = collectUnionResults(`export type Pair = "mention" | "wikilink";`);
    expect(triggerSub).toHaveLength(1);
    expect(triggerSub[0]?.status).toBe("violation");
    if (triggerSub[0]?.status === "violation") {
      expect(triggerSub[0].setName).toBe("TRIGGER_KINDS");
    }
  });

  test("excludes TypeParameter constraints, Pick/Omit keys, keyof/IndexedAccess, defineLiteralSet, and UI/i18n packages", async () => {
    const msgs = await lintVirtual(
      fixture,
      "apps/web/src/neg-union-exclusions.ts",
      `import { defineLiteralSet } from "@inkade/core";
interface Obj { readonly outline: string; readonly article: string; readonly clip: string; readonly id: string; }
export type Picked = Pick<Obj, "outline" | "article">;
export type Omitted = Omit<Obj, "outline" | "clip">;
export type Indexed = Obj["outline" | "article"];
export type Constrained<T extends "outline" | "article"> = T;
export const BUILT = defineLiteralSet(["outline", "article"]);
`,
    );
    expect(msgs).toEqual([]);

    const uiMsgs = await lintVirtual(
      fixture,
      "packages/ui/src/local-ui-union.ts",
      `export type UiKind = "outline" | "article" | "clip";\n`,
    );
    expect(uiMsgs).toEqual([]);

    const i18nMsgs = await lintVirtual(
      fixture,
      "packages/i18n/src/local-i18n-union.ts",
      `export type I18nKind = "outline" | "article" | "clip";\n`,
    );
    expect(i18nMsgs).toEqual([]);

    // Zero-@inkade/core packages are excluded wholesale; all ui_package_boundary entries were removed.
    const uiAudit = auditDomainLiterals(REPO_ROOT, ["packages/ui", "packages/i18n"]);
    expect(uiAudit.scannedFiles).toBe(0);
    expect(uiAudit.staleRegistryEntries).toEqual([]);
    expect(uiAudit.matchedRegistryCount).toBe(0);
    expect(OPEN_STRING_REGISTRY.some((entry) => entry.category === "ui_package_boundary")).toBe(
      false,
    );
    expect(ZERO_CORE_DEPENDENCY_PREFIXES).toEqual(["packages/ui/", "packages/i18n/"]);
    expect(isZeroCoreDependencyPackage("packages/ui/src/appearance/appearance-types.ts")).toBe(true);
    expect(isZeroCoreDependencyPackage("packages/i18n/src/locale.ts")).toBe(true);
    expect(isZeroCoreDependencyPackage("packages/sdk/src/index.ts")).toBe(false);
    expect(isZeroCoreDependencyPackage("apps/web/src/App.tsx")).toBe(false);
  });
});

describe("Wave L1 blind spot 2: v1 6-kind TypeChecker write sites", () => {
  const fixture = createExtendedLintFixture();

  test("flags all 6 v1 write-site AST kinds with exact set/key suggestions", async () => {
    const msgs = await lintVirtual(
      fixture,
      "apps/web/src/pos-writes.tsx",
      `import type { DocumentKind } from "@inkade/core";
interface Box { readonly kind: DocumentKind; }
function Badge(_props: { readonly kind: DocumentKind }) { return null; }
export function sample(inputKind: DocumentKind = "outline"): Box {
  const varKind: DocumentKind = "article";
  let assigned: DocumentKind = varKind;
  assigned = "clip";
  const box: Box = { kind: "outline" };
  void (<Badge kind="article" />);
  void assigned;
  void inputKind;
  void box;
  return { kind: "clip" };
}
export function returnDirect(): DocumentKind {
  return "outline";
}
`,
    );
    const ids = msgs.filter((m) => m.ruleId === "inkade-arch/no-domain-literal-write");
    expect(ids.map((m) => m.messageId)).toEqual([
      "domainLiteralWrite",
      "domainLiteralWrite",
      "domainLiteralWrite",
      "domainLiteralWrite",
      "domainLiteralWrite",
      "domainLiteralWrite",
      "domainLiteralWrite",
    ]);
    const joined = ids.map((m) => m.message).join("\n");
    expect(joined).toContain("parameter_default");
    expect(joined).toContain("variable_declaration");
    expect(joined).toContain("assignment_expression");
    expect(joined).toContain("property_assignment");
    expect(joined).toContain("jsx_attribute");
    expect(joined).toContain("return_statement");
  });

  test("excludes CallExpression args, feeds format rss|atom, MCP projection policies, ignoreExpectedError, and exempt files", async () => {
    const msgs = await lintVirtual(
      fixture,
      "apps/server/src/neg-writes.ts",
      `import { ignoreExpectedError, type DocumentKind } from "@inkade/core";
declare function takeKind(kind: DocumentKind): void;
export type McpPolicy = "concise" | "detailed" | \`omitted:\${string}\`;
export function buildFeed(format: "rss" | "atom" = "rss"): string {
  takeKind("outline");
  try {
    throw new Error("x");
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
  }
  const policy: Readonly<Record<string, McpPolicy>> = { a: "concise", b: "detailed", c: "omitted:internal" };
  return format + String(Object.keys(policy).length);
}
`,
    );
    expect(msgs).toEqual([]);

    const probeMsgs = await lintVirtual(
      fixture,
      "apps/server/src/release-probes/probe.ts",
      `import type { DocumentKind } from "@inkade/core";
export const kind: DocumentKind = "outline";
`,
    );
    expect(probeMsgs).toEqual([]);

    const errorsExempt = await lintVirtual(
      fixture,
      "packages/core/src/errors.ts",
      `import type { DocumentKind } from "@inkade/core";
export const kind: DocumentKind = "outline";
`,
    );
    expect(errorsExempt).toEqual([]);
  });
});

describe("Wave L1 expected-error-audit dual compatibility (F-02)", () => {
  test("accepts both literal reason codes and EXPECTED_ERROR_REASON_CODES.byKey.* without drifting counts", () => {
    const code = `import { EXPECTED_ERROR_REASON_CODES, ignoreExpectedError } from "@inkade/core";
import * as core from "@inkade/core";
export function sample(e: unknown) {
  ignoreExpectedError(e, "parse_invalid");
  ignoreExpectedError(e, EXPECTED_ERROR_REASON_CODES.byKey.ParseInvalid);
  ignoreExpectedError(e, EXPECTED_ERROR_REASON_CODES.byKey["NotFound"]);
  ignoreExpectedError(e, core.EXPECTED_ERROR_REASON_CODES.byKey.AbortCancelled);
  ignoreExpectedError(e, EXPECTED_ERROR_REASON_CODES.byKey.InventedKey);
}
`;
    const sf = ts.createSourceFile("sample.ts", code, ts.ScriptTarget.Latest, true);
    const ctx = collectExpectedErrorAuditContext(sf);
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(calls).toHaveLength(5);
    expect(isValidExpectedErrorCall(calls[0]!, ctx)).toBe(true);
    expect(isValidExpectedErrorCall(calls[1]!, ctx)).toBe(true);
    expect(isValidExpectedErrorCall(calls[2]!, ctx)).toBe(true);
    expect(isValidExpectedErrorCall(calls[3]!, ctx)).toBe(true);
    expect(isValidExpectedErrorCall(calls[4]!, ctx)).toBe(false);
    expect(resolveExpectedErrorReasonLiteral(calls[1]!.arguments[1]!, ctx)).toBe("parse_invalid");
    expect(resolveExpectedErrorReasonLiteral(calls[2]!.arguments[1]!, ctx)).toBe("not_found");
    expect(resolveExpectedErrorReasonLiteral(calls[3]!.arguments[1]!, ctx)).toBe("abort_cancelled");

    const shadowedCode = `import { EXPECTED_ERROR_REASON_CODES, ignoreExpectedError } from "@inkade/core";
export function shadowed(e: unknown) {
  const EXPECTED_ERROR_REASON_CODES = { byKey: { ParseInvalid: "fake" } };
  ignoreExpectedError(e, EXPECTED_ERROR_REASON_CODES.byKey.ParseInvalid);
}
`;
    const shadowedSf = ts.createSourceFile("shadowed.ts", shadowedCode, ts.ScriptTarget.Latest, true);
    const shadowedCtx = collectExpectedErrorAuditContext(shadowedSf);
    let shadowedCall: ts.CallExpression | null = null;
    const findShadowed = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) shadowedCall = node;
      ts.forEachChild(node, findShadowed);
    };
    findShadowed(shadowedSf);
    expect(shadowedCall).not.toBeNull();
    expect(isValidExpectedErrorCall(shadowedCall!, shadowedCtx)).toBe(false);

    const tempRepo = mkdtempSync(join(tmpdir(), "inkade-exp-err-repo-"));
    tempDirs.push(tempRepo);
    const fileAbs = join(tempRepo, "packages/core/src/sample.ts");
    mkdirSync(dirname(fileAbs), { recursive: true });
    writeFileSync(
      fileAbs,
      `import { EXPECTED_ERROR_REASON_CODES, ignoreExpectedError } from "@inkade/core";
export function run() {
  try { throw new Error("1"); } catch (e) { ignoreExpectedError(e, "parse_invalid"); }
  try { throw new Error("2"); } catch (e) { ignoreExpectedError(e, EXPECTED_ERROR_REASON_CODES.byKey.ParseInvalid); }
}
`,
      "utf8",
    );
    const report = buildHealthReport(tempRepo);
    expect(report.expectedErrorCalls).toHaveLength(2);
    expect(report.expectedErrorByReason).toEqual({ parse_invalid: 2 });
  });
});

describe("Wave L1 blind spot 4: coreRawEnumArrays and catalog editor-lite", () => {
  test("detects unwrapped exported core as const arrays and exempts CORE_NON_ENUM_STRING_ARRAYS", () => {
    const code = `export const RAW_ENUM = ["alpha", "beta", "gamma"] as const;
export const OUTLINE_CONCURRENT_FIELDS = ["a", "b"] as const;
const PRIVATE_ARR = ["x", "y"] as const;
export const SINGLE_ITEM = ["only"] as const;
export const WRAPPED = defineLiteralSet(["a", "b"]);
void PRIVATE_ARR;
`;
    const sf = ts.createSourceFile(
      "packages/core/src/domain-constants-pure.ts",
      code,
      ts.ScriptTarget.Latest,
      true,
    );
    const hits = scanCoreRawEnumArrays(sf, "packages/core/src/domain-constants-pure.ts");
    expect(hits.map((h) => h.symbol)).toEqual(["RAW_ENUM"]);

    const catalog = getDomainLiteralCatalog(REPO_ROOT);
    expect(catalog.entries.some((e) => e.exportedInEditorLite)).toBe(true);
    expect(CORE_NON_ENUM_STRING_ARRAYS.some((e) => e.symbol === "OUTLINE_CONCURRENT_FIELDS")).toBe(
      true,
    );
    expect(WRITE_SITE_EXEMPT_PREFIXES).toContain("packages/ui/");
    expect(WRITE_SITE_EXEMPT_FILES).toContain("packages/core/src/errors.ts");
  });

  test("Wave L2A LiteralSets and derived subsets are registered in catalog with expected entrypoint visibility", () => {
    const catalog = getDomainLiteralCatalog(REPO_ROOT);
    const rootExpected = [
      "LIBRARY_VIEW_MODES",
      "LIBRARY_SORT_FIELDS",
      "EDITABLE_DOCUMENT_KINDS",
      "SYNC_BOOTSTRAP_PULL_MODES",
      "SYNC_INCREMENTAL_PULL_MODES",
      "HOST_BADGE_TONES",
      "TASK_RECURRENCE_RULES",
      "STORAGE_BUCKET_KEYS",
      "DOCUMENT_HANDOFF_ACTIONS",
      "OBJECT_QUERY_SORT_FIELDS",
      "TASK_FILTER_RULE_DIMENSIONS",
      "MCP_TOOLSETS",
      "TASK_PROJECTION_SECTION_KEYS",
      "AGENDA_COLOR_MODES",
    ] as const;
    for (const name of rootExpected) {
      const entry = catalog.byName.get(name);
      expect(entry, `missing catalog entry for ${name}`).toBeDefined();
      expect(entry?.exportedInRoot).toBe(true);
    }
    for (const pureName of [
      "LIBRARY_VIEW_MODES",
      "LIBRARY_SORT_FIELDS",
      "EDITABLE_DOCUMENT_KINDS",
      "OBJECT_QUERY_SORT_FIELDS",
    ] as const) {
      expect(catalog.byName.get(pureName)?.exportedInPure).toBe(true);
    }
    expect(catalog.byName.get("EDITABLE_DOCUMENT_KINDS")?.isDerivedSubset).toBe(true);
    expect(catalog.byName.get("SYNC_BOOTSTRAP_PULL_MODES")?.isDerivedSubset).toBe(true);
    expect(catalog.byName.get("SYNC_INCREMENTAL_PULL_MODES")?.isDerivedSubset).toBe(true);
  });

  test("Wave L2B LiteralSets and derived subset are registered in catalog with root and pure visibility", () => {
    const catalog = getDomainLiteralCatalog(REPO_ROOT);
    const waveL2B = [
      "COMMENT_STATUS_FILTERS",
      "MOBILE_CAPTURE_MORPH_MODES",
      "QUICK_CAPTURE_INTENTS",
      "QUICK_CAPTURE_DESTINATIONS",
    ] as const;
    for (const name of waveL2B) {
      const entry = catalog.byName.get(name);
      expect(entry, `missing catalog entry for ${name}`).toBeDefined();
      expect(entry?.exportedInRoot).toBe(true);
      expect(entry?.exportedInPure).toBe(true);
    }
    const intents = catalog.byName.get("QUICK_CAPTURE_INTENTS");
    expect(intents?.isDerivedSubset).toBe(true);
    expect(intents?.parentName).toBe("MOBILE_CAPTURE_MORPH_MODES");
    expect(intents?.rootCanonicalName).toBe("MOBILE_CAPTURE_MORPH_MODES");
  });

  test("Wave L2C non-UI preferences-pure LiteralSets and alias are registered in catalog with root and pure visibility", () => {
    const catalog = getDomainLiteralCatalog(REPO_ROOT);
    const waveL2C = [
      "READER_FONT_SIZES",
      "PRIMARY_NAV_ITEM_IDS",
      "SIDEBAR_SECTION_IDS",
      "SIDEBAR_BADGE_STYLES",
      "PERSONAL_PROMPT_BUILT_IN_KEYS",
    ] as const;
    for (const name of waveL2C) {
      const entry = catalog.byName.get(name);
      expect(entry, `missing catalog entry for ${name}`).toBeDefined();
      expect(entry?.exportedInRoot).toBe(true);
      expect(entry?.exportedInPure).toBe(true);
      expect(entry?.isDerivedSubset).toBe(false);
    }
    const mobileFontSizes = catalog.byName.get("MOBILE_READER_FONT_SIZES");
    expect(mobileFontSizes).toBeDefined();
    // P1b removed mobile-bridge* from the @inkade/core root barrel; it remains exposed via @inkade/core/pure and @inkade/core/mobile-bridge.
    expect(mobileFontSizes?.exportedInRoot).toBe(false);
    expect(mobileFontSizes?.exportedInPure).toBe(true);
    expect(mobileFontSizes?.isAliasOf).toBe("READER_FONT_SIZES");
    expect(mobileFontSizes?.rootCanonicalName).toBe("READER_FONT_SIZES");
  });

  test("Wave L2D appearance LiteralSets are registered in catalog with expected entrypoint visibility", () => {
    const catalog = getDomainLiteralCatalog(REPO_ROOT);
    const waveL2DPure = [
      "UI_SKIN_IDS",
      "ICON_PACK_PREFERENCES",
      "ACCENT_PRESETS",
      "TYPESET_PRESETS",
      "MOTION_PROFILES",
      "READER_FONT_FAMILIES",
      "READER_PAPER_MODES",
      "SHELL_STYLES",
    ] as const;
    for (const name of waveL2DPure) {
      const entry = catalog.byName.get(name);
      expect(entry, `missing catalog entry for ${name}`).toBeDefined();
      expect(entry?.exportedInRoot).toBe(true);
      expect(entry?.isDerivedSubset).toBe(false);
    }
    for (const clipperName of [
      "UI_SKIN_IDS",
      "ICON_PACK_PREFERENCES",
      "ACCENT_PRESETS",
      "TYPESET_PRESETS",
      "READER_FONT_FAMILIES",
      "SHELL_STYLES",
    ] as const) {
      expect(catalog.byName.get(clipperName)?.exportedInClipperLite).toBe(true);
    }
    for (const pureName of [
      "UI_SKIN_IDS",
      "ICON_PACK_PREFERENCES",
      "ACCENT_PRESETS",
      "TYPESET_PRESETS",
      "MOTION_PROFILES",
      "READER_FONT_FAMILIES",
      "READER_PAPER_MODES",
    ] as const) {
      expect(catalog.byName.get(pureName)?.exportedInPure).toBe(true);
    }
  });

  test("Wave L2E remaining preference and theme LiteralSets clear coreRawEnumArrays to 0", () => {
    const catalog = getDomainLiteralCatalog(REPO_ROOT);
    const waveL2ERoots = [
      "WORKSPACE_CANVAS_WIDTHS",
      "READER_MEASURES",
      "UI_DENSITIES",
      "AGENDA_VIEW_MODES",
      "AGENDA_SLOT_DENSITIES",
      "INBOX_TABS",
      "DEFAULT_HOME_VIEWS",
      "SEND_MESSAGE_KEYS",
      "WEEK_START_DAYS",
      "SURFACE_THEMES",
      "THEME_PREFERENCES",
    ] as const;
    for (const name of waveL2ERoots) {
      const entry = catalog.byName.get(name);
      expect(entry, `missing catalog entry for ${name}`).toBeDefined();
      expect(entry?.exportedInRoot).toBe(true);
      expect(entry?.exportedInPure).toBe(true);
      expect(entry?.isDerivedSubset).toBe(false);
    }
    expect(catalog.byName.get("THEME_PREFERENCES")?.exportedInClipperLite).toBe(true);

    const derivedSpecs = [
      ["PREFERRED_LIGHT_SURFACES", "SURFACE_THEMES"],
      ["PREFERRED_DARK_SURFACES", "SURFACE_THEMES"],
      ["EFFECTIVE_THEMES", "THEME_PREFERENCES"],
    ] as const;
    for (const [name, parentName] of derivedSpecs) {
      const entry = catalog.byName.get(name);
      expect(entry, `missing catalog entry for ${name}`).toBeDefined();
      expect(entry?.exportedInRoot).toBe(true);
      expect(entry?.exportedInPure).toBe(true);
      expect(entry?.isDerivedSubset).toBe(true);
      expect(entry?.parentName).toBe(parentName);
      expect(entry?.rootCanonicalName).toBe(parentName);
    }
    const mobileSurfaces = catalog.byName.get("MOBILE_SURFACE_THEMES");
    expect(mobileSurfaces?.isAliasOf).toBe("SURFACE_THEMES");
    expect(mobileSurfaces?.rootCanonicalName).toBe("SURFACE_THEMES");
  });

  test("Wave L2F task, daily, and saved-view preference LiteralSets are registered with root and pure visibility", () => {
    const catalog = getDomainLiteralCatalog(REPO_ROOT);
    const waveL2FRoots = [
      "SAVED_VIEW_BOARD_GROUPS",
      "TASKS_VIEW_MODES",
      "TASKS_GROUP_FILTERS",
      "TASKS_STATUS_FILTERS",
      "SAVED_VIEW_TASK_STATUS_FILTERS",
      "TASKS_QUICK_ADD_PRESETS",
      "DAILY_VIEW_MODES",
      "THREADS_VIEW_MODES",
      "SIDEBAR_MODES",
    ] as const;
    for (const name of waveL2FRoots) {
      const entry = catalog.byName.get(name);
      expect(entry, `missing catalog entry for ${name}`).toBeDefined();
      expect(entry?.exportedInRoot).toBe(true);
      expect(entry?.exportedInPure).toBe(true);
      expect(entry?.isDerivedSubset).toBe(false);
    }
    const boardGroupBys = catalog.byName.get("TASKS_BOARD_GROUP_BYS");
    expect(boardGroupBys).toBeDefined();
    expect(boardGroupBys?.exportedInRoot).toBe(true);
    expect(boardGroupBys?.exportedInPure).toBe(true);
    expect(boardGroupBys?.isDerivedSubset).toBe(true);
    expect(boardGroupBys?.parentName).toBe("SAVED_VIEW_BOARD_GROUPS");
    expect(boardGroupBys?.rootCanonicalName).toBe("SAVED_VIEW_BOARD_GROUPS");
    expect(catalog.byName.get("SAVED_VIEW_TASK_STATUS_FILTERS")?.values).toEqual([
      "all",
      "open",
      "completed",
    ]);
    expect(catalog.byName.get("TASKS_STATUS_FILTERS")?.values).toEqual(["all", "open", "done"]);
  });
});

describe("Wave L1 blind spot 5: ratchet-config-lock and protected-paths enforcement", () => {
  test("locks the 3 new monotonic caps and 3 new exemption lists strictly tight-only", () => {
    const baseLiterals = [
      "export const MAX_DOMAIN_TYPE_UNION_HITS = 225;",
      "export const MAX_AMBIGUOUS_TYPE_UNION_HITS = 0;",
      "export const MAX_CORE_RAW_ENUM_HITS = 36;",
      "export const MAX_DOMAIN_WRITE_SITE_HITS = 2309;",
      "",
    ].join("\n");
    expect(
      auditRatchetLockSnapshots(
        { domainLiterals: baseLiterals },
        { domainLiterals: baseLiterals.replace("225", "200") },
      ).passed,
    ).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        { domainLiterals: baseLiterals },
        { domainLiterals: baseLiterals.replace("MAX_AMBIGUOUS_TYPE_UNION_HITS = 0", "MAX_AMBIGUOUS_TYPE_UNION_HITS = 1") },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { domainLiterals: baseLiterals },
        { domainLiterals: baseLiterals.replace("2309", "2310") },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots({}, { domainLiterals: baseLiterals }).passed,
    ).toBe(true);

    const baseAnalysis = [
      'export const DOMAIN_FIELD_NAMES = ["kind"] as const;',
      'export const EXCLUDED_DOMAIN_LITERAL_DIRS = ["dist"] as const;',
      'export const EXCLUDED_DOMAIN_LITERAL_FILES = ["x.ts"] as const;',
      'export const ZERO_CORE_DEPENDENCY_PREFIXES = ["packages/ui/", "packages/i18n/"] as const;',
      "",
    ].join("\n");
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralAnalysis: baseAnalysis },
        { domainLiteralAnalysis: baseAnalysis },
      ).passed,
    ).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralAnalysis: baseAnalysis },
        {
          domainLiteralAnalysis: baseAnalysis.replace(
            '"packages/i18n/"',
            '"packages/i18n/", "packages/sdk/"',
          ),
        },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralAnalysis: baseAnalysis },
        {
          domainLiteralAnalysis: baseAnalysis.replace(
            '"packages/i18n/"',
            '"packages/i18n/", "apps/web/"',
          ),
        },
      ).passed,
    ).toBe(false);
    expect(DOMAIN_FIELD_NAMES).toContain("kind");
    expect(EXCLUDED_DOMAIN_LITERAL_DIRS).toContain("node_modules");
    expect(EXCLUDED_DOMAIN_LITERAL_FILES).toContain("packages/core/src/domain-literals.ts");

    const baseExtended = [
      'export const WRITE_SITE_EXEMPT_PREFIXES = ["packages/ui/"] as const;',
      'export const WRITE_SITE_EXEMPT_FILES = ["packages/core/src/errors.ts"] as const;',
      "export const CORE_NON_ENUM_STRING_ARRAYS = [",
      '  { file: "packages/core/src/a.ts", symbol: "A", reason: "meta" },',
      "] as const;",
      "",
    ].join("\n");
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralExtended: baseExtended },
        { domainLiteralExtended: baseExtended.replace('["packages/ui/"]', "[]") },
      ).passed,
    ).toBe(true);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralExtended: baseExtended },
        { domainLiteralExtended: baseExtended.replace('"packages/ui/"', '"packages/ui/", "apps/web/"') },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralExtended: baseExtended },
        { domainLiteralExtended: baseExtended.replace('"packages/core/src/errors.ts"', '"packages/core/src/errors.ts", "apps/web/src/x.ts"') },
      ).passed,
    ).toBe(false);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralExtended: baseExtended },
        {
          domainLiteralExtended: baseExtended.replace(
            "] as const;\n",
            '  { file: "packages/core/src/b.ts", symbol: "B", reason: "new" },\n] as const;\n',
          ),
        },
      ).passed,
    ).toBe(false);
    const tempRepo = mkdtempSync(join(tmpdir(), "inkade-domain-pp-"));
    tempDirs.push(tempRepo);
    const git = (args: readonly string[]): string => {
      const proc = spawnSync("git", args, {
        cwd: tempRepo,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });
      if (proc.status !== 0) throw new Error(proc.stderr);
      return proc.stdout.trim();
    };
    const ppFile = join(tempRepo, "scripts/check-domain-literals.ts");
    mkdirSync(dirname(ppFile), { recursive: true });
    writeFileSync(ppFile, baseLiterals, "utf8");
    git(["init", "-b", "main"]);
    git(["add", "-A"]);
    git(["commit", "-m", "base"]);
    const baseSha = git(["rev-parse", "HEAD"]);

    writeFileSync(
      ppFile,
      baseLiterals
        .replace("225", "200")
        .replace("36", "30")
        .replace("2309", "2000"),
      "utf8",
    );
    expect(
      auditProtectedPaths(tempRepo, {
        baseRef: baseSha,
        env: { INKADE_TASK_KIND: "refactor" },
      }).passed,
    ).toBe(true);

    writeFileSync(ppFile, baseLiterals.replace("36", "37"), "utf8");
    expect(
      auditProtectedPaths(tempRepo, {
        baseRef: baseSha,
        env: { INKADE_TASK_KIND: "refactor" },
      }).passed,
    ).toBe(false);
  });
});

describe("Review #13 P2-1: JSX union props cache safety and intrinsic JSX namespace keys", () => {
  test("never caches discriminated union or intersection-with-union props and isolates intrinsic tags by JSX pragma", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-jsx-cache-test-"));
    tempDirs.push(dir);
    const files: Record<string, string> = {
      "tsconfig.json": JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "bundler",
            jsx: "react-jsx",
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            paths: {
              "@inkade/core": [resolve(REPO_ROOT, "packages/core/src/index.ts")],
            },
          },
          include: ["**/*.ts", "**/*.tsx", "**/*.d.ts"],
        },
        null,
        2,
      ),
      "node_modules/jsx-a/jsx-runtime.d.ts": `export namespace JSX {
  interface IntrinsicElements {
    chip: { readonly kind: string };
  }
}
`,
      "node_modules/jsx-b/jsx-runtime.d.ts": `import type { DocumentKind } from "@inkade/core";
export namespace JSX {
  interface IntrinsicElements {
    chip: { readonly kind: DocumentKind };
  }
}
`,
      "apps/web/src/union-order-b-then-a.tsx": `import type { TasksStatusFilter } from "@inkade/core";
type Props =
  | { readonly kind: "a"; readonly status: TasksStatusFilter }
  | { readonly kind: "b"; readonly status: string };
function Comp(_props: Props) { return null; }
export function render() {
  return (
    <>
      <Comp kind="b" status="done" />
      <Comp kind="a" status="done" />
    </>
  );
}
`,
      "apps/web/src/union-order-a-then-b.tsx": `import type { TasksStatusFilter } from "@inkade/core";
type Props =
  | { readonly kind: "a"; readonly status: TasksStatusFilter }
  | { readonly kind: "b"; readonly status: string };
function Comp(_props: Props) { return null; }
export function render() {
  return (
    <>
      <Comp kind="a" status="done" />
      <Comp kind="b" status="done" />
    </>
  );
}
`,
      "apps/web/src/intersection-union.tsx": `import type { TasksStatusFilter } from "@inkade/core";
type Base = { readonly id: string };
type Props = Base & (
  | { readonly kind: "a"; readonly status: TasksStatusFilter }
  | { readonly kind: "b"; readonly status: string }
);
function InterComp(_props: Props) { return null; }
export function render() {
  return (
    <>
      <InterComp id="1" kind="b" status="done" />
      <InterComp id="2" kind="a" status="done" />
    </>
  );
}
`,
      "apps/web/src/intrinsic-a.tsx": `/** @jsxImportSource jsx-a */
export function renderA() {
  return <chip kind="article" />;
}
`,
      "apps/web/src/intrinsic-b.tsx": `/** @jsxImportSource jsx-b */
export function renderB() {
  return <chip kind="article" />;
}
`,
    };
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(dir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
    }

    const configPath = join(dir, "tsconfig.json");
    const parsedConfig = ts.parseJsonConfigFileContent(
      ts.readConfigFile(configPath, (path) => ts.sys.readFile(path)).config,
      ts.sys,
      dir,
    );
    const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
    const checker = program.getTypeChecker();
    const catalog = getDomainLiteralCatalog(REPO_ROOT);
    const caches = createDomainLiteralCheckerCaches();

    const scanFile = (rel: string) => {
      const sf = program.getSourceFile(join(dir, rel));
      expect(sf, `missing source file ${rel}`).toBeDefined();
      if (!sf) return [];
      const hits: Array<{ line: number; setName: string; memberKey: string; literal: string }> = [];
      const visit = (node: ts.Node): void => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
          const hit = analyzeDomainLiteralWrite(node, checker, catalog, rel, caches);
          if (hit) {
            hits.push({
              line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
              setName: hit.setName,
              memberKey: hit.memberKey,
              literal: hit.literal,
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      return hits;
    };

    const bThenA = scanFile("apps/web/src/union-order-b-then-a.tsx");
    expect(bThenA).toEqual([
      { line: 10, setName: "TASKS_STATUS_FILTERS", memberKey: "Done", literal: "done" },
    ]);

    const aThenB = scanFile("apps/web/src/union-order-a-then-b.tsx");
    expect(aThenB).toEqual([
      { line: 9, setName: "TASKS_STATUS_FILTERS", memberKey: "Done", literal: "done" },
    ]);

    const interHits = scanFile("apps/web/src/intersection-union.tsx");
    expect(interHits).toEqual([
      { line: 12, setName: "TASKS_STATUS_FILTERS", memberKey: "Done", literal: "done" },
    ]);

    // Intrinsic tag from jsx-a (string) must not poison jsx-b (DocumentKind).
    const intrinsicA = scanFile("apps/web/src/intrinsic-a.tsx");
    expect(intrinsicA).toEqual([]);
    const intrinsicB = scanFile("apps/web/src/intrinsic-b.tsx");
    expect(intrinsicB).toEqual([
      { line: 3, setName: "DOCUMENT_KINDS", memberKey: "Article", literal: "article" },
    ]);
    expect(caches.intrinsicJsxAttrType.has("importSource=jsx-a\0chip\0kind")).toBe(true);
    expect(caches.intrinsicJsxAttrType.has("importSource=jsx-b\0chip\0kind")).toBe(true);
  });
});
