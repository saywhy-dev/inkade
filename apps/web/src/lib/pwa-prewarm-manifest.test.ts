import { describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { collectPrewarmManifestUrls } from "./pwa-prewarm-manifest.ts";

const FORBIDDEN_PREWARM_SUBSTRINGS = [
  "vendor-mermaid",
  "vendor-katex",
  "vendor-calendar",
  "vendor-temporal",
  "vendor-pdf",
  "vendor-graph",
  "vendor-tokenizer",
  "vendor-shiki-",
  "Settings",
  "OfflineSyncSettings",
  "SyncAndMirrorSettings",
  "icon-pack-",
  "pdf.worker",
  "locale-en-us-",
] as const;

const WORKBOX_PRECACHED_SHELL_SUBSTRINGS = [
  "assets/index-",
  "assets/vendor-react-",
  "assets/vendor-tanstack-",
  "assets/vendor-base-ui-",
  "assets/vendor-icons-",
  "assets/vendor-i18n-",
  "assets/vendor-forms-",
  "assets/sync-sqlite.worker-",
  "assets/wa-sqlite-",
  "assets/OPFSCoopSyncVFS-",
  "assets/FacadeVFS-",
] as const;

const REQUIRED_OFFLINE_CORE_SUBSTRINGS = [
  "assets/vendor-markdown-",
  "assets/vendor-structured-",
  "assets/vendor-tiptap-",
  "assets/QuickCaptureDrawer-",
] as const;

// Measured baseline on clean `bun run build:web`:
// entryCount = 196, manifestBytes = 7652 B, totalAssetBytes = 4,323,660 B (~4.12 MiB).
// Ceilings leave modest route-churn headroom while catching multi-MB heavy chunk leaks immediately.
const MAX_PREWARM_ENTRY_COUNT = 260;
const MAX_PREWARM_MANIFEST_BYTES = 16 * 1024;
const MAX_PREWARM_TOTAL_ASSET_BYTES = 6 * 1024 * 1024;

describe("Task 5.3 Budget 4: Web prewarm-manifest.json chunk rules & bundle ceiling", () => {
  test("collectPrewarmManifestUrls retains offline markdown/structured/tiptap and excludes heavy on-demand, Settings*, and Workbox shell chunks", () => {
    const manifestUrls = collectPrewarmManifestUrls({
      "assets/AuthenticatedWorkspaceRoot-aa11bb22.js": {
        type: "chunk",
        imports: [
          "assets/vendor-react-1111aaaa.js",
          "assets/vendor-tanstack-2222bbbb.js",
          "assets/vendor-markdown-3333cccc.js",
          "assets/vendor-structured-4444dddd.js",
          "assets/vendor-tiptap-5555eeee.js",
          "assets/vendor-mermaid-6666ffff.js",
          "assets/vendor-katex-7777gggg.js",
          "assets/vendor-calendar-8888hhhh.js",
          "assets/vendor-temporal-9999iiii.js",
          "assets/vendor-shiki-ts-0000jjjj.js",
          "assets/SettingsPage-1234abcd.js",
          "assets/OfflineSyncSettings-2345bcde.js",
          "assets/SyncAndMirrorSettings-3456cdef.js",
          "assets/icon-pack-phosphor-4567def0.js",
          "assets/locale-en-us-5678ef01.js",
        ],
        viteMetadata: {
          importedCss: new Set([
            "assets/AuthenticatedWorkspaceRoot-aa11bb22.css",
            "assets/vendor-katex-7777gggg.css",
            "assets/index-aaaa1111.css",
          ]),
        },
      },
      "assets/QuickCaptureDrawer-cc22dd33.js": {
        type: "chunk",
        imports: ["assets/vendor-react-1111aaaa.js"],
      },
      "assets/vendor-markdown-3333cccc.js": { type: "chunk", imports: [] },
      "assets/vendor-structured-4444dddd.js": { type: "chunk", imports: [] },
      "assets/vendor-tiptap-5555eeee.js": { type: "chunk", imports: [] },
      "assets/vendor-react-1111aaaa.js": { type: "chunk", imports: [] },
      "assets/vendor-tanstack-2222bbbb.js": { type: "chunk", imports: [] },
      "assets/vendor-mermaid-6666ffff.js": { type: "chunk", imports: [] },
      "assets/vendor-katex-7777gggg.js": { type: "chunk", imports: [] },
      "assets/vendor-calendar-8888hhhh.js": { type: "chunk", imports: [] },
      "assets/vendor-temporal-9999iiii.js": { type: "chunk", imports: [] },
      "assets/vendor-shiki-ts-0000jjjj.js": { type: "chunk", imports: [] },
      "assets/SettingsPage-1234abcd.js": { type: "chunk", imports: [] },
      "assets/OfflineSyncSettings-2345bcde.js": { type: "chunk", imports: [] },
      "assets/SyncAndMirrorSettings-3456cdef.js": { type: "chunk", imports: [] },
      "assets/icon-pack-phosphor-4567def0.js": { type: "chunk", imports: [] },
      "assets/locale-en-us-5678ef01.js": { type: "chunk", imports: [] },
    });

    for (const required of REQUIRED_OFFLINE_CORE_SUBSTRINGS) {
      expect(manifestUrls.some((url) => url.includes(required))).toBe(true);
    }
    expect(manifestUrls).toContain("./assets/AuthenticatedWorkspaceRoot-aa11bb22.css");

    for (const forbidden of [
      ...FORBIDDEN_PREWARM_SUBSTRINGS,
      ...WORKBOX_PRECACHED_SHELL_SUBSTRINGS,
    ]) {
      expect(manifestUrls.some((url) => url.includes(forbidden))).toBe(false);
    }
  });

  test("built apps/web/dist/prewarm-manifest.json contains 0 forbidden chunks, preserves core offline chunks, and stays within size ceilings", async () => {
    const distDir = resolve(import.meta.dir, "../../dist");
    const manifestPath = resolve(distDir, "prewarm-manifest.json");
    if (!existsSync(manifestPath)) {
      console.info("[PERF-BUDGET-4] skipped dist check (apps/web/dist/prewarm-manifest.json not built)");
      return;
    }

    const rawText = await Bun.file(manifestPath).text();
    const manifestBytes = Buffer.byteLength(rawText, "utf8");
    const parsed = JSON.parse(rawText) as { readonly urls?: unknown };
    expect(Array.isArray(parsed.urls)).toBe(true);
    const urls = (parsed.urls as unknown[]).filter((u): u is string => typeof u === "string");
    expect(urls.length).toBe((parsed.urls as unknown[]).length);

    const forbiddenHits = urls.filter((url) =>
      FORBIDDEN_PREWARM_SUBSTRINGS.some((forbidden) => url.includes(forbidden)),
    );
    expect(forbiddenHits).toEqual([]);

    const shellDuplicateHits = urls.filter((url) =>
      WORKBOX_PRECACHED_SHELL_SUBSTRINGS.some((shell) => url.includes(shell)),
    );
    expect(shellDuplicateHits).toEqual([]);

    for (const required of REQUIRED_OFFLINE_CORE_SUBSTRINGS) {
      expect(urls.some((url) => url.includes(required))).toBe(true);
    }

    let totalAssetBytes = 0;
    for (const relUrl of urls) {
      const normalizedRel = relUrl.replace(/^\.\//, "").replace(/^\/+/, "");
      const filePath = resolve(distDir, normalizedRel);
      expect(dirname(filePath).startsWith(distDir)).toBe(true);
      expect(existsSync(filePath)).toBe(true);
      totalAssetBytes += statSync(filePath).size;
    }

    expect(urls.length).toBeLessThanOrEqual(MAX_PREWARM_ENTRY_COUNT);
    expect(manifestBytes).toBeLessThanOrEqual(MAX_PREWARM_MANIFEST_BYTES);
    expect(totalAssetBytes).toBeLessThanOrEqual(MAX_PREWARM_TOTAL_ASSET_BYTES);

    console.info(
      `[PERF-BUDGET-4] prewarm_manifest entries=${urls.length}/${MAX_PREWARM_ENTRY_COUNT} manifestBytes=${manifestBytes}/${MAX_PREWARM_MANIFEST_BYTES} totalAssetBytes=${totalAssetBytes} (${(totalAssetBytes / 1024).toFixed(2)} KiB / ${(MAX_PREWARM_TOTAL_ASSET_BYTES / 1024).toFixed(0)} KiB) forbiddenChunks=0`,
    );
  });
});
