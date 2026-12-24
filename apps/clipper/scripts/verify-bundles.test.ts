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
import { buildManifestForTarget } from "./manifests.ts";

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

  it("warns without throwing when an injected page UI exceeds the soft 650 KB budget", () => {
    const dir = fixture({ "content-page-ui.js": `(()=>{const p="${"x".repeat(700 * 1024)}"})();` });
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      expect(() => verifyTargetBundle("chrome", dir)).not.toThrow();
      expect(warnings.some((line) => /content-page-ui\.js .* exceeds 650 KB budget/.test(line))).toBe(
        true,
      );
    } finally {
      console.warn = origWarn;
    }
  });

  it("rejects an injected page UI that exceeds the 1024 KB hard ceiling", () => {
    const dir = fixture({ "content-page-ui.js": `(()=>{const p="${"x".repeat(1100 * 1024)}"})();` });
    expect(() => verifyTargetBundle("chrome", dir)).toThrow(/exceeds 1024 KB hard ceiling/);
  });

  it("applies two-tier soft warn and hard ceiling budgets to content-loader.js and background.js", () => {
    const softDir = fixture({
      "content-loader.js": `(()=>{const p="${"x".repeat(20 * 1024)}"})();`,
      "background.js": `const p="${"x".repeat(1300 * 1024)}";export {};`,
    });
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      expect(() => verifyTargetBundle("chrome", softDir)).not.toThrow();
      expect(warnings.some((line) => /content-loader\.js .* exceeds 15360 B budget/.test(line))).toBe(true);
      expect(warnings.some((line) => /background\.js .* exceeds 1250 KB budget/.test(line))).toBe(true);
    } finally {
      console.warn = origWarn;
    }

    const hardLoaderDir = fixture({
      "content-loader.js": `(()=>{const p="${"x".repeat(70 * 1024)}"})();`,
    });
    expect(() => verifyTargetBundle("chrome", hardLoaderDir)).toThrow(/content-loader\.js .* exceeds 64 KB hard ceiling/);

    const hardBgDir = fixture({
      "background.js": `const p="${"x".repeat(2600 * 1024)}";export {};`,
    });
    expect(() => verifyTargetBundle("chrome", hardBgDir)).toThrow(/background\.js .* exceeds 2500 KB hard ceiling/);
  });

  it("rejects a zod runtime that returns to the injected page UI", () => {
    const dir = fixture({ "content-page-ui.js": `(()=>{const p="ZodError"})();` });
    expect(() => verifyTargetBundle("chrome", dir)).toThrow(
      /content-page-ui\.js contains forbidden heavy dependency marker "ZodError"/,
    );
  });

  it("allows TipTap/LiquidJS behind dynamic import() but rejects them on the popup static path", () => {
    const lazyDir = fixture({
      "popup.js": 'const open=()=>import("./chunk-lazy-editor.js");\n' + NOOP,
      "chunk-lazy-editor.js": 'const x="prosemirror parseAndRenderSync";(()=>{})();',
    });
    expect(() => verifyTargetBundle("chrome", lazyDir)).not.toThrow();

    const eagerDir = fixture({
      "popup.js": 'import "./chunk-eager-editor.js";\n' + NOOP,
      "chunk-eager-editor.js": 'const x="parseAndRenderSync";(()=>{})();',
    });
    expect(() => verifyTargetBundle("chrome", eagerDir)).toThrow(
      /chrome\[static:popup\.js\]\/chunk-eager-editor\.js contains forbidden heavy dependency marker "parseAndRenderSync"/,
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

describe("clipper Firefox AMO manifest and version parity (P0-10 / P1-09)", () => {
  const FIREFOX_MANIFEST = {
    manifest_version: 3,
    name: "Fixture Clipper",
    version: "0.1.0",
    icons: { "16": "icons/icon-16.png" },
    action: { default_popup: "popup.html", default_icon: { "16": "icons/icon-16.png" } },
    options_ui: { page: "options.html" },
    sidebar_action: {
      default_panel: "sidepanel.html",
      default_title: "Fixture Clipper",
      default_icon: { "16": "icons/icon-16.png" },
    },
    background: { scripts: ["background.js"] },
    content_scripts: [{ js: ["content-loader.js"] }],
    browser_specific_settings: {
      gecko: {
        id: "clipper@inkade.app",
        strict_min_version: "128.0",
        data_collection_permissions: { required: ["none"] },
      },
    },
  };

  it("accepts a Firefox manifest with AMO data_collection_permissions and matching version", () => {
    const dir = fixture({ "manifest.json": `${JSON.stringify(FIREFOX_MANIFEST, null, 2)}\n` });
    expect(() => verifyTargetBundle("firefox", dir, "0.1.0")).not.toThrow();
  });

  it("rejects missing data_collection_permissions and wrong gecko id", () => {
    const missingPermissions = {
      ...FIREFOX_MANIFEST,
      browser_specific_settings: {
        gecko: { id: "clipper@inkade.app", strict_min_version: "128.0" },
      },
    };
    const dirA = fixture({ "manifest.json": JSON.stringify(missingPermissions) });
    expect(() => verifyTargetBundle("firefox", dirA, "0.1.0")).toThrow(
      /data_collection_permissions\.required must be \["none"\]/,
    );

    const wrongId = {
      ...FIREFOX_MANIFEST,
      browser_specific_settings: {
        gecko: {
          id: "clipper@inkade.local",
          strict_min_version: "128.0",
          data_collection_permissions: { required: ["none"] },
        },
      },
    };
    const dirB = fixture({ "manifest.json": JSON.stringify(wrongId) });
    expect(() => verifyTargetBundle("firefox", dirB, "0.1.0")).toThrow(/clipper@inkade\.app/);
  });

  it("rejects a manifest version that drifts from package.json", () => {
    const dir = fixture({ "manifest.json": JSON.stringify(FIREFOX_MANIFEST) });
    expect(() => verifyTargetBundle("firefox", dir, "0.1.0")).not.toThrow();
    expect(() => verifyTargetBundle("firefox", dir, "0.2.0")).toThrow(/does not match package\.json version/);
  });

  it("EXT-26: generated Chrome and Firefox MV3 manifests declare the alarms permission", () => {
    const chromeManifest = buildManifestForTarget("chrome", "0.1.0");
    const firefoxManifest = buildManifestForTarget("firefox", "0.1.0");
    expect(chromeManifest.permissions).toContain("alarms");
    expect(firefoxManifest.permissions).toContain("alarms");
  });
});
