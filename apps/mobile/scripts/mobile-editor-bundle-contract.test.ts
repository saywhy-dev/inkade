import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditMobileEditorBundle,
  MOBILE_EDITOR_ADVISORY_BYTES,
  MOBILE_EDITOR_MAX_BYTES,
  walkBundleFiles,
} from "./mobile-editor-bundle-contract.ts";
import { syncWebDistDirectory } from "./sync-web-dist.ts";
import {
  resolveMobileEditorBundleDirs,
  verifyMobileEditorBundle,
} from "./verify-mobile-editor-bundle.ts";

const LEAN_INDEX_HTML = [
  "<!doctype html>",
  "<html>",
  "  <head><title>Inkade Mobile Editor</title></head>",
  "  <body>",
  '    <div id="root"></div>',
  '    <script src="./mobile-editor-init.js"></script>',
  '    <script type="module" src="./assets/mobile-editor-abc123.js"></script>',
  "  </body>",
  "</html>",
].join("\n");

const FULL_PWA_INDEX_HTML = [
  "<!doctype html>",
  "<html>",
  "  <head>",
  '    <link rel="manifest" href="./manifest.webmanifest" />',
  "  </head>",
  "  <body>",
  '    <script type="module" src="./assets/index-full.js"></script>',
  "    <script>registerSW({ immediate: true });</script>",
  "  </body>",
  "</html>",
].join("\n");

const createdDirs: string[] = [];

function makeFixtureDir(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `inkade-mobile-bundle-${name}-`));
  createdDirs.push(dir);
  return dir;
}

function writeFixtureFile(root: string, relativePath: string, contents: string): void {
  const full = join(root, relativePath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, contents, "utf8");
}

/** Builds a minimal bundle that satisfies the contract (lean index shell + one hashed chunk). */
function createLeanBundle(name: string): string {
  const dir = makeFixtureDir(name);
  writeFixtureFile(dir, "index.html", LEAN_INDEX_HTML);
  writeFixtureFile(dir, "mobile-editor-init.js", 'document.documentElement.dataset.mobileEditor="true";\n');
  writeFixtureFile(
    dir,
    "assets/mobile-editor-abc123.js",
    'import "./runtime-def456.js";\nconsole.log("lean canvas");\n',
  );
  writeFixtureFile(dir, "assets/runtime-def456.js", "export const runtime = true;\n");
  writeFixtureFile(dir, "assets/vendor-mermaid-111.js", "export default {};\n");
  writeFixtureFile(dir, "assets/vendor-katex-222.js", "export default {};\n");
  writeFixtureFile(dir, "assets/locale-zh-cn-333.js", "export default {};\n");
  writeFixtureFile(dir, "assets/locale-en-us-444.js", "export default {};\n");
  return dir;
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("mobile-editor bundle contract audit", () => {
  test("accepts a lean canvas bundle and reports its size and files", () => {
    const dir = createLeanBundle("positive");
    const audit = auditMobileEditorBundle(dir);

    expect(audit.errors).toEqual([]);
    expect(audit.warnings).toEqual([]);
    expect(audit.fileCount).toBe(8);
    expect(audit.advisoryBytes).toBe(MOBILE_EDITOR_ADVISORY_BYTES);
    expect(audit.maxBytes).toBe(MOBILE_EDITOR_MAX_BYTES);
    expect(audit.totalBytes).toBeGreaterThan(0);
    expect(walkBundleFiles(dir).map((entry) => entry.path).sort()).toEqual([
      "assets/locale-en-us-444.js",
      "assets/locale-zh-cn-333.js",
      "assets/mobile-editor-abc123.js",
      "assets/runtime-def456.js",
      "assets/vendor-katex-222.js",
      "assets/vendor-mermaid-111.js",
      "index.html",
      "mobile-editor-init.js",
    ]);
  });

  test("rejects a full Web PWA service worker, manifest, and prewarm manifest", () => {
    const dir = createLeanBundle("pwa-artifacts");
    writeFixtureFile(dir, "sw.js", "self.addEventListener('fetch', () => {});\n");
    writeFixtureFile(dir, "manifest.webmanifest", '{"name":"Inkade"}\n');
    writeFixtureFile(dir, "prewarm-manifest.json", '{"routes":["/daily"]}\n');

    const audit = auditMobileEditorBundle(dir);
    const message = audit.errors.join("\n");

    expect(audit.errors.length).toBeGreaterThan(0);
    expect(message).toContain("sw.js");
    expect(message).toContain("manifest.webmanifest");
    expect(message).toContain("prewarm-manifest.json");
    expect(audit.forbiddenMatches).toContain('sw.js (full Web PWA artifact "sw.js")');
  });

  test("rejects desktop-only chunks such as vendor-pdf, pdf.worker, and vendor-datepicker", () => {
    const dir = createLeanBundle("forbidden-chunks");
    writeFixtureFile(dir, "assets/vendor-pdf-def456.js", "export default {};\n");
    writeFixtureFile(dir, "assets/pdf.worker-ghi789.js", "export default {};\n");
    writeFixtureFile(dir, "assets/vendor-graph-jkl012.js", "export default {};\n");
    writeFixtureFile(dir, "assets/vendor-datepicker-mno345.js", "export default {};\n");

    const audit = auditMobileEditorBundle(dir);
    const message = audit.errors.join("\n");

    expect(message).toContain("vendor-pdf");
    expect(message).toContain("pdf.worker");
    expect(message).toContain("vendor-graph");
    expect(message).toContain("vendor-datepicker");
  });

  test("warns without failing when bundle exceeds 7 MiB advisory baseline within 8.5 MiB ceiling", () => {
    const dir = createLeanBundle("advisory-warn");
    writeFixtureFile(dir, "assets/vendor-mid.js", "x".repeat(MOBILE_EDITOR_ADVISORY_BYTES + 1024));

    const audit = auditMobileEditorBundle(dir);

    expect(audit.totalBytes).toBeGreaterThan(MOBILE_EDITOR_ADVISORY_BYTES);
    expect(audit.totalBytes).toBeLessThanOrEqual(MOBILE_EDITOR_MAX_BYTES);
    expect(audit.errors).toEqual([]);
    expect(audit.warnings.join("\n")).toContain("advisory baseline");
  });

  test("rejects bundles above the 8.50 MiB ceiling", () => {
    const dir = createLeanBundle("oversized");
    writeFixtureFile(dir, "assets/vendor-big.js", "x".repeat(MOBILE_EDITOR_MAX_BYTES + 1024));

    const audit = auditMobileEditorBundle(dir);

    expect(audit.totalBytes).toBeGreaterThan(MOBILE_EDITOR_MAX_BYTES);
    expect(audit.errors.join("\n")).toContain("exceeds 8.50 MiB ceiling");
  });

  test("rejects a full PWA index.html or a missing mobile-editor bootstrap", () => {
    const fullPwaDir = makeFixtureDir("full-pwa-html");
    writeFixtureFile(fullPwaDir, "index.html", FULL_PWA_INDEX_HTML);
    writeFixtureFile(fullPwaDir, "assets/index-full.js", "console.log('full app');\n");

    const fullPwaErrors = auditMobileEditorBundle(fullPwaDir).errors.join("\n");
    expect(fullPwaErrors).toContain("full Web PWA shell");
    expect(fullPwaErrors).toContain("mobile-editor-init.js");

    const missingInitDir = makeFixtureDir("missing-init");
    writeFixtureFile(missingInitDir, "index.html", "<html><body>lean</body></html>");
    expect(auditMobileEditorBundle(missingInitDir).errors.join("\n")).toContain(
      "missing the \"mobile-editor-init.js\" bootstrap",
    );
  });

  test("reports a missing bundle directory instead of throwing", () => {
    const audit = auditMobileEditorBundle(join(tmpdir(), "inkade-mobile-bundle-does-not-exist"));
    expect(audit.fileCount).toBe(0);
    expect(audit.errors.join("\n")).toContain("Missing mobile-editor bundle directory");
  });
});

describe("sync-web-dist fail-closed preflight", () => {
  test("copies a lean source bundle into the mobile assets target", () => {
    const sourceDir = createLeanBundle("sync-source-ok");
    const targetDir = join(makeFixtureDir("sync-target-ok"), "web-dist");

    const result = syncWebDistDirectory({ sourceDir, targetDir });

    expect(result.copiedFiles).toBe(8);
    expect(result.totalBytes).toBeGreaterThan(0);
    expect(walkBundleFiles(targetDir).map((entry) => entry.path).sort()).toEqual([
      "assets/locale-en-us-444.js",
      "assets/locale-zh-cn-333.js",
      "assets/mobile-editor-abc123.js",
      "assets/runtime-def456.js",
      "assets/vendor-katex-222.js",
      "assets/vendor-mermaid-111.js",
      "index.html",
      "mobile-editor-init.js",
    ]);
  });

  test("throws before copying when the source is a full Web PWA build", () => {
    const sourceDir = makeFixtureDir("sync-source-pwa");
    writeFixtureFile(sourceDir, "index.html", FULL_PWA_INDEX_HTML);
    writeFixtureFile(sourceDir, "sw.js", "self.addEventListener('install', () => {});\n");
    writeFixtureFile(sourceDir, "assets/vendor-pdf-abc123.js", "export default {};\n");
    const targetDir = join(makeFixtureDir("sync-target-pwa"), "web-dist");

    expect(() => syncWebDistDirectory({ sourceDir, targetDir })).toThrow(/Refusing to use/);
    expect(() => walkBundleFiles(targetDir)).toThrow();
  });

  test("throws when the source bundle is missing index.html", () => {
    const sourceDir = makeFixtureDir("sync-source-empty");
    const targetDir = join(makeFixtureDir("sync-target-empty"), "web-dist");

    expect(() => syncWebDistDirectory({ sourceDir, targetDir })).toThrow(/Missing built web shell/);
  });
});

describe("verify-mobile-editor gate targets", () => {
  test("resolves source, assets, and both target directories", () => {
    const mobileRoot = "/repo/apps/mobile";

    expect(resolveMobileEditorBundleDirs("source", mobileRoot)).toEqual([
      { label: "source", dir: "/repo/packages/editor-host/dist" },
    ]);
    expect(resolveMobileEditorBundleDirs("assets", mobileRoot)).toEqual([
      { label: "assets", dir: "/repo/apps/mobile/assets/web-dist" },
    ]);
    expect(resolveMobileEditorBundleDirs("both", mobileRoot).map((entry) => entry.label)).toEqual([
      "source",
      "assets",
    ]);
  });

  test("passes only when both the source and the packaged assets bundle are lean", () => {
    const sourceDir = createLeanBundle("verify-source");
    const assetsDir = createLeanBundle("verify-assets");

    const verification = verifyMobileEditorBundle({
      dirs: [
        { label: "source", dir: sourceDir },
        { label: "assets", dir: assetsDir },
      ],
    });

    expect(verification.errors).toEqual([]);
    expect(verification.audits).toHaveLength(2);
  });

  test("fails when the packaged assets copy is a full Web PWA even if the source is lean", () => {
    const sourceDir = createLeanBundle("verify-source-lean");
    const assetsDir = createLeanBundle("verify-assets-pwa");
    writeFixtureFile(assetsDir, "sw.js", "self.addEventListener('fetch', () => {});\n");

    const verification = verifyMobileEditorBundle({
      dirs: [
        { label: "source", dir: sourceDir },
        { label: "assets", dir: assetsDir },
      ],
    });

    expect(verification.errors.some((error) => error.startsWith("[assets]") && error.includes("sw.js"))).toBe(true);
    expect(verification.parity?.passed).toBe(false);
  });

  test("fails when the assets copy carries a forbidden desktop chunk", () => {
    const assetsDir = createLeanBundle("verify-assets-forbidden");
    writeFixtureFile(assetsDir, "assets/vendor-calendar-xyz789.js", "export default {};\n");

    const verification = verifyMobileEditorBundle({
      target: "assets",
      dirs: [{ label: "assets", dir: assetsDir }],
    });

    expect(verification.errors.join("\n")).toContain("vendor-calendar");
  });
});
