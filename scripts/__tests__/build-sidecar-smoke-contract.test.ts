import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  assertSpaShellHtml,
  bundledBinaryName,
  defaultOutPath,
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

describe("sidecar single-binary build contract (zero static import sidecar-cli)", () => {
  test("points at sidecar-cli.ts, routes --compute-job, and removes the second compute binary", () => {
    expect(SIDECAR_SERVER_ENTRY.replaceAll("\\", "/")).toEndWith("apps/server/src/sidecar-cli.ts");

    const source = readFileSync(resolve(import.meta.dir, "../build-sidecar.ts"), "utf8");
    expect(source).not.toContain("LARGE_DOC_WORKER_ENTRY");
    expect(source).not.toContain("large-doc-worker-entry.ts");
    expect(source).not.toContain("falling back to main thread");
    expect(source).not.toContain("Large document worker error");
    expect(source).not.toContain("SIDECAR_COMPUTE_ENTRY");
    expect(source).not.toContain("bundledComputeBinaryName");
    expect(source).not.toContain("defaultComputeOutPath");
    expect(source).not.toContain("buildDualSidecarBinaries");
    expect(source).toContain("--compute-job");
    expect(source).toContain("No compute entrypoint found");

    const cli = readFileSync(resolve(import.meta.dir, "../../apps/server/src/sidecar-cli.ts"), "utf8");
    expect(cli).toContain('process.argv[2] === "--compute-job"');
    expect(cli).toContain('import("./services/compute/job-entry.ts")');
    expect(cli).toContain('import("./index.ts")');
    expect(cli).toMatch(/^if \(/m);
  });

  test("resolves target-specific single binary names and default Tauri output path", () => {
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
      expect(bundledBinaryName(tc.target)).toBe(sidecarName);
      const sidecarOut = defaultOutPath(tc.target);
      expect(basename(sidecarOut)).toBe(sidecarName);
      expect(dirname(sidecarOut).replaceAll("\\", "/")).toEndWith(
        join("apps", "desktop", "src-tauri", "binaries").replaceAll("\\", "/"),
      );
    }
  });
});
