import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildBundleGraph,
  buildTargetBundleAttribution,
  formatTargetBundleAttribution,
  parseStaticImportSpecifiers,
  reachableClosure,
  verifyTargetBundle,
} from "./verify-bundles.ts";

const MANIFEST = {
  manifest_version: 3,
  name: "Fixture Clipper",
  version: "0.0.0",
  icons: { "16": "icons/icon-16.png" },
  action: { default_popup: "popup.html", default_icon: { "16": "icons/icon-16.png" } },
  options_ui: { page: "options.html" },
  side_panel: { default_path: "sidepanel.html" },
  background: { service_worker: "background.js" },
  content_scripts: [{ js: ["content-loader.js"] }],
};

const CLASSIC_SCRIPT = "(()=>{globalThis.__fixture=1})();";
const NOOP = "(()=>{})();";

interface FixtureFiles {
  readonly [rel: string]: string;
}

function writeFixture(files: FixtureFiles): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-clipper-verify-"));
  const all: FixtureFiles = {
    "manifest.json": `${JSON.stringify(MANIFEST, null, 2)}\n`,
    "icons/icon-16.png": "",
    "styles.css": "body{color:red}",
    "popup.html": '<!doctype html><script type="module" src="./popup.js"></script>',
    "sidepanel.html": '<!doctype html><script type="module" src="./sidepanel.js"></script>',
    "options.html": '<!doctype html><script type="module" src="./options.js"></script>',
    "popup.js": 'import "./chunk-shared.js";\n' + NOOP,
    "sidepanel.js": 'import "./chunk-shared.js";\n' + NOOP,
    "options.js": NOOP,
    "background.js": NOOP,
    "chunk-shared.js": NOOP,
    "content-loader.js": CLASSIC_SCRIPT,
    "content-extractor.js": CLASSIC_SCRIPT,
    "content-page-ui.js": CLASSIC_SCRIPT,
    ...files,
  };
  for (const [rel, contents] of Object.entries(all)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, contents, "utf8");
  }
  return dir;
}

const createdDirs: string[] = [];

function fixture(files: FixtureFiles = {}): string {
  const dir = writeFixture(files);
  createdDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdDirs) rmSync(dir, { recursive: true, force: true });
});

describe("clipper bundle module graph", () => {
  it("extracts every static and dynamic relative module edge", () => {
    const code = [
      'import{a as b}from"./chunk-a.js";',
      'import"./chunk-side.js";',
      'export{x}from"./chunk-re.js";',
      'const lazy=()=>import("./chunk-lazy.js");',
      'import fs from "node:fs";',
      'const notAnImport="from \\"./chunk-text.js\\"";',
    ].join("\n");
    expect(parseStaticImportSpecifiers(code)).toEqual([
      "./chunk-a.js",
      "./chunk-lazy.js",
      "./chunk-re.js",
      "./chunk-side.js",
    ]);
  });

  it("computes the transitive closure across chunk indirection", () => {
    const graph = buildBundleGraph([
      { rel: "popup.js", code: 'import "./chunk-a.js";' },
      { rel: "chunk-a.js", code: 'import "./chunk-b.js";' },
      { rel: "chunk-b.js", code: "(()=>{})();" },
      { rel: "chunk-orphan.js", code: "(()=>{})();" },
    ]);
    expect([...reachableClosure(graph, "popup.js")].sort()).toEqual([
      "chunk-a.js",
      "chunk-b.js",
      "popup.js",
    ]);
    expect([...reachableClosure(graph, "chunk-orphan.js")]).toEqual(["chunk-orphan.js"]);
  });
});

describe("clipper verify-bundles closure gates", () => {
  it("accepts a clean target bundle", () => {
    expect(() => verifyTargetBundle("chrome", fixture())).not.toThrow();
  });

  it("rejects a forbidden dependency that escapes into a reachable chunk", () => {
    // Negative sample: the marker is NOT in popup.js, only in a lazily split chunk it imports.
    const dir = fixture({
      "popup.js": 'import "./chunk-heavy.js";\n' + NOOP,
      "chunk-heavy.js": 'const x="useVirtualizer";(()=>{})();',
    });
    expect(() => verifyTargetBundle("chrome", dir)).toThrow(
      /chunk-heavy\.js contains forbidden heavy dependency marker "useVirtualizer"/,
    );
  });

  it("rejects a forbidden dependency hidden in an unreachable chunk", () => {
    const dir = fixture({ "chunk-smuggled.js": 'const y="react-resizable-panels";' });
    expect(() => verifyTargetBundle("chrome", dir)).toThrow(
      /unreachable chunk\(s\).*chunk-smuggled\.js/,
    );
  });

  it("rejects an injected classic script that statically imports a chunk", () => {
    const dir = fixture({ "content-page-ui.js": 'import "./chunk-shared.js";\n' + CLASSIC_SCRIPT });
    expect(() => verifyTargetBundle("chrome", dir)).toThrow(
      /Classic content script .*content-page-ui\.js statically imports another module/,
    );
  });

  it("rejects a dangling chunk import", () => {
    const dir = fixture({ "options.js": 'import "./chunk-missing.js";\n' + NOOP });
    expect(() => verifyTargetBundle("chrome", dir)).toThrow(
      /options\.js imports "chunk-missing\.js" which is missing/,
    );
  });

  it("rejects an injected page UI that blows the tightened budget", () => {
    const dir = fixture({ "content-page-ui.js": `(()=>{const p="${"x".repeat(700 * 1024)}"})();` });
    expect(() => verifyTargetBundle("chrome", dir)).toThrow(
      /content-page-ui\.js .* exceeds 650 KB budget/,
    );
  });

  it("rejects a zod runtime that returns to the injected page UI", () => {
    const dir = fixture({ "content-page-ui.js": `(()=>{const p="ZodError"})();` });
    expect(() => verifyTargetBundle("chrome", dir)).toThrow(
      /content-page-ui\.js contains forbidden heavy dependency marker "ZodError"/,
    );
  });

  it("attributes per-chunk byte sizes, share percentages, and per-entry closure totals", () => {
    const dir = fixture({
      "chunk-shared.js": "x".repeat(4096),
      "popup.js": 'import "./chunk-shared.js";\n' + "y".repeat(2048),
      "sidepanel.js": 'import "./chunk-shared.js";\n' + "z".repeat(1024),
      "styles.css": "a".repeat(2048),
    });
    const attr = verifyTargetBundle("chrome", dir);
    expect(attr.totalModuleCount).toBe(8);
    expect(attr.extensionClosureCount).toBe(5);
    expect(attr.assets[0]?.rel).toBe("chunk-shared.js");
    expect(attr.assets[0]?.role).toBe("shared-chunk");
    const popupClosure = attr.closures.find((c) => c.root === "popup.js");
    expect(popupClosure).toBeDefined();
    expect(popupClosure?.moduleCount).toBe(2);
    expect(popupClosure?.sharedChunkBytes).toBe(4096);
    expect(popupClosure?.closureBytes).toBe((popupClosure?.ownBytes ?? 0) + 4096);

    const rendered = formatTargetBundleAttribution(attr, {
      "content-loader.js": attr.assets.find((a) => a.rel === "content-loader.js")?.bytes ?? 0,
    });
    expect(rendered).toContain("chrome closures:");
    expect(rendered).toContain("popup.js=");
    expect(rendered).toContain("chrome top-chunks");
    expect(rendered).toContain("chunk-shared.js=");
  });
});

describe("buildTargetBundleAttribution standalone calculation", () => {
  it("sums shared percentages accurately without double-counting shared chunks in top-chunks", () => {
    const attr = buildTargetBundleAttribution({
      targetName: "chrome",
      moduleBytes: new Map([
        ["popup.js", 1000],
        ["chunk-ui.js", 3000],
      ]),
      stylesBytes: 1000,
      graph: new Map([
        ["popup.js", ["chunk-ui.js"]],
        ["chunk-ui.js", []],
      ]),
      classicScripts: [],
      extensionPageRoots: new Set(["popup.js"]),
      extensionClosureSize: 2,
    });
    expect(attr.totalBytes).toBe(5000);
    expect(attr.assets.map((a) => [a.rel, a.sharePct])).toEqual([
      ["chunk-ui.js", 60],
      ["popup.js", 20],
      ["styles.css", 20],
    ]);
    expect(attr.closures).toEqual([
      {
        root: "popup.js",
        ownBytes: 1000,
        sharedChunkBytes: 3000,
        closureBytes: 4000,
        moduleCount: 2,
      },
    ]);
  });
});
