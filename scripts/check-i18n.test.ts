import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enUS, zhCN } from "../packages/i18n/src/index.ts";
import {
  buildReferenceIndex,
  checkCatalogs,
  extractPlaceholders,
  findStyleViolations,
  findUnusedKeys,
  flattenCatalog,
} from "./check-i18n.ts";

const EMPTY_INDEX = { literals: new Set<string>(), dynamicPrefixes: new Set<string>() };

function indexOf(opts: { literals?: string[]; prefixes?: string[] }) {
  return {
    literals: new Set(opts.literals ?? []),
    dynamicPrefixes: new Set(opts.prefixes ?? []),
  };
}

describe("check-i18n catalogs", () => {
  it("flattens nested catalogs to dotted leaf keys", () => {
    const flat = flattenCatalog({ ns: { a: "x", deep: { b: "y" } } });
    expect([...flat.keys()].sort()).toEqual(["ns.a", "ns.deep.b"]);
  });

  it("extracts sorted unique placeholders", () => {
    expect(extractPlaceholders("{{b}} of {{ a }} and {{b}}")).toEqual(["a", "b"]);
  });

  it("reports asymmetric keys and placeholder drift", () => {
    const { errors } = checkCatalogs(
      { a: "你好 {{count}}", onlyZh: "仅中文" },
      { a: "hello {{total}}" },
      EMPTY_INDEX,
    );
    expect(errors.some((e) => e.includes("Missing key \"onlyZh\""))).toBe(true);
    expect(errors.some((e) => e.includes("Placeholder mismatch for \"a\""))).toBe(true);
  });

  it("reports unused leaf keys", () => {
    const { unused } = checkCatalogs(
      { used: "u", dead: "d" },
      { used: "u", dead: "d" },
      indexOf({ literals: ["used"] }),
    );
    expect(unused).toEqual(["dead"]);
  });
});

describe("check-i18n unused key scanner", () => {
  it("keeps keys referenced by exact string literals", () => {
    expect(findUnusedKeys(["ns.a", "ns.b"], indexOf({ literals: ["ns.a"] }))).toEqual(["ns.b"]);
  });

  it("keeps keys hit by a dynamic template prefix", () => {
    const index = indexOf({ prefixes: ["dummy.kind"] });
    expect(
      findUnusedKeys(["dummy.kindOutline", "dummy.kindClip", "dummy.other"], index),
    ).toEqual(["dummy.other"]);
  });

  it("does not treat an unrelated literal as a prefix", () => {
    expect(findUnusedKeys(["dummy.statOpen"], indexOf({ literals: ["dummy"] }))).toEqual([
      "dummy.statOpen",
    ]);
  });
});

describe("check-i18n copy-style rules", () => {
  function violationsOf(zh: Record<string, unknown>, en: Record<string, unknown>): string[] {
    return findStyleViolations(zh, en);
  }

  it("rejects the machine plural placeholder in either locale", () => {
    const violations = violationsOf(
      { ns: { nodes: "{{count}} 个节点" } },
      { ns: { nodes: "{{count}} node(s)" } },
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("machine-plural");
    expect(violations[0]).toContain("ns.nodes");
  });

  it("rejects the stray design-doc wildcard in either locale", () => {
    expect(
      violationsOf({ a: "全部空间" }, { a: "All Spaces (*)" }).map((v) => v.split(" on ")[0]),
    ).toEqual(["[en-US] machine-wildcard"]);
    expect(
      violationsOf({ a: "全部空间 (*)" }, { a: "All Spaces" }).map((v) => v.split(" on ")[0]),
    ).toEqual(["[zh-CN] machine-wildcard"]);
  });

  it("rejects the 划线 synonym in zh-CN but keeps the 下划线 text format", () => {
    const violations = violationsOf(
      { ns: { tab: "划线", underline: "下划线", note: "下划线段落" } },
      { ns: { tab: "Highlights", underline: "Underline", note: "Underline paragraph" } },
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("cjk-highlight-synonym");
    expect(violations[0]).toContain("ns.tab");
  });

  it("rejects a bare English Inspector in zh-CN but keeps it in en-US", () => {
    const violations = violationsOf(
      { inspector: { title: "Inspector", closeAria: "关闭检查器" } },
      { inspector: { title: "Inspector", closeAria: "Close Inspector" } },
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("cjk-bare-inspector");
    expect(violations[0]).toContain("inspector.title");
  });

  it("surfaces style violations through checkCatalogs", () => {
    const { styleViolations, errors } = checkCatalogs(
      { a: "{{count}} 条", b: "高亮" },
      { a: "{{count}} item(s)", b: "Highlights" },
      EMPTY_INDEX,
    );
    expect(errors).toEqual([]);
    expect(styleViolations).toHaveLength(1);
    expect(styleViolations[0]).toContain("machine-plural");
  });
});

describe("check-i18n reference index over source files", () => {
  const root = mkdtempSync(join(tmpdir(), "inkade-i18n-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, "packages", "app", "src"), { recursive: true });
  mkdirSync(join(root, "apps", "web", "src"), { recursive: true });
  mkdirSync(join(root, "packages", "i18n", "src", "locales"), { recursive: true });
  writeFileSync(
    join(root, "packages", "app", "src", "a.ts"),
    [
      'export const exact = "ns.exact";',
      "export const dyn = (kind: string) => " + "`ns.dyn" + "${kind}`" + ";",
      'export const unrelated = "other";',
    ].join("\n"),
  );
  // Files inside a locales folder are data, never references.
  writeFileSync(
    join(root, "packages", "i18n", "src", "locales", "en-US.ts"),
    'export const x = { "ns.localeOnly": "should not count" };',
  );
  // Skipped build output must not count either.
  mkdirSync(join(root, "apps", "web", "dist"), { recursive: true });
  writeFileSync(join(root, "apps", "web", "dist", "bundle.js"), 'var k = "ns.distOnly";');

  it("collects literals and template prefixes, ignoring locale data and dist output", () => {
    const index = buildReferenceIndex(root);
    expect(index.literals.has("ns.exact")).toBe(true);
    expect(index.dynamicPrefixes.has("ns.dyn")).toBe(true);
    expect(index.literals.has("ns.localeOnly")).toBe(false);
    expect(index.literals.has("ns.distOnly")).toBe(false);
  });

  it("flags only the unreferenced keys", () => {
    const index = buildReferenceIndex(root);
    const unused = findUnusedKeys(
      ["ns.exact", "ns.dynOne", "ns.dynTwo", "ns.localeOnly", "ns.distOnly"],
      index,
    );
    expect(unused).toEqual(["ns.distOnly", "ns.localeOnly"]);
  });

  it("does NOT collect literals or dynamicPrefixes from *.test.*, *.spec.*, *.stories.*, or __tests__ files", () => {
    const isolated = mkdtempSync(join(tmpdir(), "inkade-i18n-test-loophole-"));
    try {
      mkdirSync(join(isolated, "apps", "web", "src", "__tests__"), { recursive: true });
      writeFileSync(
        join(isolated, "apps", "web", "src", "foo.test.ts"),
        "const t = (k: string) => k;\nexport const a = (x: string) => t(`foo.${x}`);\nexport const exact = \"foo.deadLiteral\";\n",
      );
      writeFileSync(
        join(isolated, "apps", "web", "src", "bar.spec.tsx"),
        "const t = (k: string) => k;\nexport const b = (x: string) => t(`bar.${x}`);\n",
      );
      writeFileSync(
        join(isolated, "apps", "web", "src", "baz.stories.tsx"),
        "const t = (k: string) => k;\nexport const c = (x: string) => t(`baz.${x}`);\n",
      );
      writeFileSync(
        join(isolated, "apps", "web", "src", "__tests__", "helper.ts"),
        "const t = (k: string) => k;\nexport const d = (x: string) => t(`qux.${x}`);\n",
      );

      const index = buildReferenceIndex(isolated);
      expect(index.dynamicPrefixes.has("foo.")).toBe(false);
      expect(index.dynamicPrefixes.has("bar.")).toBe(false);
      expect(index.dynamicPrefixes.has("baz.")).toBe(false);
      expect(index.dynamicPrefixes.has("qux.")).toBe(false);
      expect(index.literals.has("foo.deadLiteral")).toBe(false);

      const unused = findUnusedKeys(
        ["foo.deadAlpha", "foo.deadBeta", "foo.deadLiteral", "bar.dead", "baz.dead", "qux.dead"],
        index,
      );
      expect(unused).toEqual([
        "bar.dead",
        "baz.dead",
        "foo.deadAlpha",
        "foo.deadBeta",
        "foo.deadLiteral",
        "qux.dead",
      ]);
    } finally {
      rmSync(isolated, { recursive: true, force: true });
    }
  });
});

describe("check-i18n repository gate", () => {
  it("has zero unused keys across the whole repository", () => {
    const root = join(import.meta.dir, "..");
    const index = buildReferenceIndex(root);
    const { errors, unused, styleViolations } = checkCatalogs(zhCN, enUS, index);
    expect(errors).toEqual([]);
    expect(styleViolations).toEqual([]);
    expect(unused).toEqual([]);
  }, 30_000);
});
