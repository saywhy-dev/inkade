import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditWebBundleBudget,
  type BundleBudgetConfig,
  extractInitialAssetRefs,
  extractSwPrecacheEntries,
  formatWebBundleReport,
} from "./check-web-bundle-budget.ts";

const tempDirs: string[] = [];

function createTempDist(files: Record<string, string | Buffer>): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-bundle-budget-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(dir, relPath);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const SMALL_BUDGET: BundleBudgetConfig = {
  maxInitialJsRawBytes: 5_000,
  maxInitialJsGzipBytes: 2_500,
  maxSwPrecacheRawBytes: 10_000,
  maxSwPrecacheGzipBytes: 5_000,
  maxSwPrecacheEntries: 10,
};

describe("check-web-bundle-budget", () => {
  test("extractInitialAssetRefs parses entry scripts, modulepreloads, and stylesheets", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <script type="module" crossorigin src="./assets/index-abc.js"></script>
          <link rel="modulepreload" crossorigin href="./assets/vendor-react-123.js">
          <link href="/assets/vendor-ui-456.js" rel="modulepreload">
          <link rel="stylesheet" crossorigin href="./assets/index-css.css">
          <link rel="icon" href="./icon.svg">
        </head>
      </html>
    `;
    const refs = extractInitialAssetRefs(html);
    expect(refs.entryScripts).toEqual(["assets/index-abc.js"]);
    expect(refs.modulePreloads).toEqual([
      "assets/vendor-react-123.js",
      "assets/vendor-ui-456.js",
    ]);
    expect(refs.stylesheets).toEqual(["assets/index-css.css"]);
  });

  test("extractSwPrecacheEntries parses Workbox precacheAndRoute manifest", () => {
    const sw = `
      self.skipWaiting();
      precacheAndRoute([{url:"index.html",revision:"111"},{url:"assets/index-abc.js",revision:null}], {});
    `;
    expect(extractSwPrecacheEntries(sw)).toEqual(["index.html", "assets/index-abc.js"]);
  });

  test("auditWebBundleBudget passes on clean App Shell fixture within budget", () => {
    const dist = createTempDist({
      "index.html": `<!doctype html><html><head>
        <script type="module" src="./assets/index-abc.js"></script>
        <link rel="modulepreload" href="./assets/vendor-react-123.js">
        <link rel="stylesheet" href="./assets/index-abc.css">
      </head></html>`,
      "assets/index-abc.js": "console.log('app shell');",
      "assets/vendor-react-123.js": "export const r = 1;",
      "assets/index-abc.css": "body{margin:0}",
      "sw.js": `precacheAndRoute([{url:"index.html",revision:"1"},{url:"assets/index-abc.js",revision:null},{url:"assets/vendor-react-123.js",revision:null},{url:"assets/index-abc.css",revision:null}],{});`,
    });

    const report = auditWebBundleBudget(dist, SMALL_BUDGET);
    expect(report.ok).toBe(true);
    expect(report.violations).toEqual([]);
    expect(report.initialJsChunks).toHaveLength(2);
    expect(report.swPrecacheEntries).toHaveLength(4);
    expect(formatWebBundleReport(report, SMALL_BUDGET)).toContain("RESULT: PASS");
  });

  test("auditWebBundleBudget fails when forbidden vendor chunks leak into index.html", () => {
    const dist = createTempDist({
      "index.html": `<!doctype html><html><head>
        <script type="module" src="./assets/index-abc.js"></script>
        <link rel="modulepreload" href="./assets/vendor-mermaid-dead.js">
        <link rel="modulepreload" href="./assets/vendor-tokenizer-dead.js">
      </head></html>`,
      "assets/index-abc.js": "console.log('entry');",
      "assets/vendor-mermaid-dead.js": "export const m = 1;",
      "assets/vendor-tokenizer-dead.js": "export const t = 1;",
      "sw.js": `precacheAndRoute([{url:"index.html",revision:"1"},{url:"assets/index-abc.js",revision:null}],{});`,
    });

    const report = auditWebBundleBudget(dist, SMALL_BUDGET);
    expect(report.ok).toBe(false);
    expect(report.violations.some((v) => v.includes("vendor-mermaid"))).toBe(true);
    expect(report.violations.some((v) => v.includes("vendor-tokenizer"))).toBe(true);
  });

  test("auditWebBundleBudget fails when initial JS or SW precache exceeds budget or caches shiki chunks", () => {
    const dist = createTempDist({
      "index.html": `<!doctype html><html><head>
        <script type="module" src="./assets/index-abc.js"></script>
      </head></html>`,
      "assets/index-abc.js": "x".repeat(6_000),
      "assets/vendor-shiki-cpp-111.js": "export const cpp = 1;",
      "sw.js": `precacheAndRoute([{url:"index.html",revision:"1"},{url:"assets/index-abc.js",revision:null},{url:"assets/vendor-shiki-cpp-111.js",revision:null}],{});`,
    });

    const report = auditWebBundleBudget(dist, SMALL_BUDGET);
    expect(report.ok).toBe(false);
    expect(report.violations.some((v) => v.includes("Initial JS raw size"))).toBe(true);
    expect(report.violations.some((v) => v.includes("vendor-shiki-cpp"))).toBe(true);
  });
});
