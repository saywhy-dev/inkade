import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  assertSpaShellHtml,
  bundledBinaryName,
  bundledComputeBinaryName,
  defaultComputeOutPath,
  defaultOutPath,
  SIDECAR_COMPUTE_ENTRY,
  SIDECAR_SERVER_ENTRY,
} from "../build-sidecar.ts";

const REAL_VITE_SHELL = [
  "<!doctype html>",
  '<html lang="zh-CN"><head><base href="/" />',
  '<script type="module" crossorigin src="./assets/index-abc123.js"></script>',
  "</head><body><div id=\"root\"></div></body></html>",
].join("\n");

const FALLBACK_HTML = [
  "<!doctype html><html><body>",
  '<div id="root"><main><h1>Inkade Local Sidecar</h1>',
  "<p>The local Inkade API and MCP sidecar is running. Open the Inkade Desktop app to access the full workspace UI.</p>",
  "</main></div></body></html>",
].join("\n");

describe("sidecar --smoke SPA shell contract", () => {
  test("accepts a built Vite shell and returns its module entry asset", () => {
    expect(assertSpaShellHtml(REAL_VITE_SHELL, "GET /")).toEqual(["./assets/index-abc123.js"]);
  });

  test("rejects the standalone fallback HTML even though it contains #root", () => {
    expect(() => assertSpaShellHtml(FALLBACK_HTML, "GET /")).toThrow(/standalone sidecar fallback HTML/);
  });

  test("rejects an index shell without a built module entry script", () => {
    expect(() => assertSpaShellHtml('<div id="root"></div>', "GET /")).toThrow(/no built module entry script/);
  });
});

describe("sidecar dual-binary build contract (Gate S0 S4 Pivot)", () => {
  test("points sidecar and compute entries at separate source entrypoints without LARGE_DOC_WORKER_ENTRY", () => {
    expect(SIDECAR_SERVER_ENTRY.replaceAll("\\", "/")).toEndWith("apps/server/src/index.ts");
    expect(SIDECAR_COMPUTE_ENTRY.replaceAll("\\", "/")).toEndWith(
      "apps/server/src/services/compute/job-entry.ts",
    );

    const source = readFileSync(resolve(import.meta.dir, "../build-sidecar.ts"), "utf8");
    expect(source).not.toContain("LARGE_DOC_WORKER_ENTRY");
    expect(source).not.toContain("large-doc-worker-entry.ts");
    expect(source).not.toContain("falling back to main thread");
    expect(source).not.toContain("Large document worker error");
    expect(source).toContain("No compute entrypoint found");
    expect(source).toContain("inkade-compute");
  });

  test("resolves target-specific dual binary names and default Tauri output paths", () => {
    const cases = [
      { target: "bun-darwin-arm64", triple: "aarch64-apple-darwin", ext: "" },
      { target: "bun-darwin-x64", triple: "x86_64-apple-darwin", ext: "" },
      { target: "bun-linux-arm64", triple: "aarch64-unknown-linux-gnu", ext: "" },
      { target: "bun-linux-x64", triple: "x86_64-unknown-linux-gnu", ext: "" },
      { target: "bun-windows-arm64", triple: "aarch64-pc-windows-msvc", ext: ".exe" },
      { target: "bun-windows-x64", triple: "x86_64-pc-windows-msvc", ext: ".exe" },
    ] as const;

    for (const tc of cases) {
      const sidecarName = `inkade-sidecar-${tc.triple}${tc.ext}`;
      const computeName = `inkade-compute-${tc.triple}${tc.ext}`;
      expect(bundledBinaryName(tc.target)).toBe(sidecarName);
      expect(bundledComputeBinaryName(tc.target)).toBe(computeName);

      const sidecarOut = defaultOutPath(tc.target);
      const computeOut = defaultComputeOutPath(tc.target);
      expect(basename(sidecarOut)).toBe(sidecarName);
      expect(basename(computeOut)).toBe(computeName);
      expect(dirname(sidecarOut)).toBe(dirname(computeOut));
      expect(dirname(computeOut).replaceAll("\\", "/")).toEndWith(
        join("apps", "desktop", "src-tauri", "binaries").replaceAll("\\", "/"),
      );
    }
  });
});
