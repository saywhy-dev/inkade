import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  assertComputeJobSelfInvocation,
  assertSpaShellHtml,
  bundledBinaryName,
  defaultOutPath,
  runSidecarNegativeBoundaryControls,
  SIDECAR_SERVER_ENTRY,
  type SidecarEntryCompiler,
  verifySidecarEntryStaticBoundary,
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

describe("sidecar module boundary positive/negative controls", () => {
  test("accepts the real sidecar-cli entry with zero static imports and rejects a server-importing fake entry", () => {
    expect(verifySidecarEntryStaticBoundary(SIDECAR_SERVER_ENTRY)).toEqual([]);

    const root = mkdtempSync(join(tmpdir(), "inkade-sidecar-static-boundary-"));
    try {
      const fakeEntry = join(root, "fake-sidecar-entry.ts");
      const serverEntry = resolve(import.meta.dir, "../../apps/server/src/index.ts");
      const computeEntry = resolve(import.meta.dir, "../../apps/server/src/services/compute/job-entry.ts");
      writeFileSync(
        fakeEntry,
        [
          `import { startServer } from ${JSON.stringify(serverEntry)};`,
          'if (process.argv[2] === "--compute-job") {',
          `  const { runComputeJobCli } = await import(${JSON.stringify(computeEntry)});`,
          "  process.exit(await runComputeJobCli(process.argv.slice(3)));",
          "}",
          "await startServer();",
          "",
        ].join("\n"),
      );
      expect(() => verifySidecarEntryStaticBoundary(fakeEntry)).toThrow(/forbidden top-level static imports/);

      const dynAppEntry = join(root, "fake-dynamic-app.ts");
      writeFileSync(
        dynAppEntry,
        [
          'await import("./app.ts");',
          'if (process.argv[2] === "--compute-job") {',
          '  const { runComputeJobCli } = await import("./services/compute/job-entry.ts");',
          "  process.exit(await runComputeJobCli(process.argv.slice(3)));",
          "}",
          'const { startServer } = await import("./index.ts");',
          "await startServer();",
          "",
        ].join("\n"),
      );
      expect(() => verifySidecarEntryStaticBoundary(dynAppEntry)).toThrow(/forbidden dynamic-import/);

      const reqAppEntry = join(root, "fake-require-app.ts");
      writeFileSync(reqAppEntry, 'const app = require("./app.ts");\nvoid app;\n');
      expect(() => verifySidecarEntryStaticBoundary(reqAppEntry)).toThrow(/forbidden require-call/);

      const earlyIndexEntry = join(root, "fake-early-index.ts");
      writeFileSync(
        earlyIndexEntry,
        [
          'const early = await import("./index.ts");',
          'if (process.argv[2] === "--compute-job") {',
          '  const { runComputeJobCli } = await import("./services/compute/job-entry.ts");',
          "  process.exit(await runComputeJobCli(process.argv.slice(3)));",
          "}",
          "await early.startServer();",
          "",
        ].join("\n"),
      );
      expect(() => verifySidecarEntryStaticBoundary(earlyIndexEntry)).toThrow(/before the --compute-job exit guard/);

      const bypassCases: ReadonlyArray<{ name: string; content: string; pattern: RegExp }> = [
        {
          name: "backtick-template-import.ts",
          content: [
            "await import(`./index.ts`);",
            'if (process.argv[2] === "--compute-job") {',
            '  const { runComputeJobCli } = await import("./services/compute/job-entry.ts");',
            "  process.exit(await runComputeJobCli(process.argv.slice(3)));",
            "}",
            "",
          ].join("\n"),
          pattern: /forbidden dynamic-import form/,
        },
        {
          name: "options-import.ts",
          content: [
            'await import("./index.ts", {});',
            'if (process.argv[2] === "--compute-job") {',
            '  const { runComputeJobCli } = await import("./services/compute/job-entry.ts");',
            "  process.exit(await runComputeJobCli(process.argv.slice(3)));",
            "}",
            "",
          ].join("\n"),
          pattern: /forbidden dynamic-import form/,
        },
        {
          name: "variable-import.ts",
          content: [
            'const target = "./app.ts";',
            "await import(target);",
            "",
          ].join("\n"),
          pattern: /forbidden dynamic-import form/,
        },
        {
          name: "create-require.ts",
          content: [
            'import { createRequire } from "node:module";',
            "const req = createRequire(import.meta.url);",
            'req("./app.ts");',
            "",
          ].join("\n"),
          pattern: /forbidden require or createRequire/,
        },
        {
          name: "global-this-require.ts",
          content: ['globalThis.require("./app.ts");', ""].join("\n"),
          pattern: /forbidden require or createRequire/,
        },
        {
          name: "indirect-require.ts",
          content: ['(0, require)("./app.ts");', ""].join("\n"),
          pattern: /forbidden require or createRequire/,
        },
        {
          name: "bracket-require.ts",
          content: ['globalThis["require"]("./app.ts");', ""].join("\n"),
          pattern: /forbidden require or createRequire/,
        },
        {
          name: "template-expr-require.ts",
          content: ["const s = `${globalThis.require(\"./app.ts\")}`;", "void s;", ""].join("\n"),
          pattern: /forbidden require or createRequire/,
        },
        {
          name: "conditional-if-exit.ts",
          content: [
            'if (process.argv[2] === "--compute-job") {',
            "  if (false) process.exit(0);",
            "}",
            'await import("./index.ts");',
            "",
          ].join("\n"),
          pattern: /unconditional top-level process\.exit/,
        },
        {
          name: "short-circuit-exit.ts",
          content: [
            'if (process.argv[2] === "--compute-job") {',
            "  false && process.exit(0);",
            "}",
            'await import("./index.ts");',
            "",
          ].join("\n"),
          pattern: /unconditional top-level process\.exit/,
        },
        {
          name: "ternary-exit.ts",
          content: [
            'if (process.argv[2] === "--compute-job") {',
            "  Math.random() > 2 ? process.exit(0) : 0;",
            "}",
            'await import("./index.ts");',
            "",
          ].join("\n"),
          pattern: /unconditional top-level process\.exit/,
        },
        {
          name: "nested-guard.ts",
          content: [
            "if (false) {",
            '  if (process.argv[2] === "--compute-job") {',
            "    process.exit(0);",
            "  }",
            "}",
            'await import("./index.ts");',
            "",
          ].join("\n"),
          pattern: /top-level --compute-job early-exit guard/,
        },
      ];
      for (const tc of bypassCases) {
        const entry = join(root, tc.name);
        writeFileSync(entry, tc.content);
        expect(() => verifySidecarEntryStaticBoundary(entry), tc.name).toThrow(tc.pattern);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("importing apps/server/src/app.ts directly sets __INKADE_SERVER_ENTRY_LOADED__ sentinel", async () => {
    const appPath = resolve(import.meta.dir, "../../apps/server/src/app.ts");
    const proc = Bun.spawn(
      [
        "bun",
        "-e",
        `await import(${JSON.stringify(appPath)}); process.stdout.write(String(Boolean(globalThis.__INKADE_SERVER_ENTRY_LOADED__)));`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      Bun.readableStreamToText(proc.stdout),
      Bun.readableStreamToText(proc.stderr),
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toBe("true");
  });

  test(
    "compiled sidecar passes the positive runtime control while the negative control is rejected at runtime",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "inkade-sidecar-runtime-boundary-"));
      const repoRoot = resolve(import.meta.dir, "../..");
      const runBun = async (args: readonly string[], label: string): Promise<void> => {
        const proc = Bun.spawn([...args], { cwd: repoRoot, stdout: "ignore", stderr: "pipe" });
        const [exitCode, stderr] = await Promise.all([proc.exited, Bun.readableStreamToText(proc.stderr)]);
        if (exitCode !== 0) throw new Error(`${label} failed (${exitCode}):\n${stderr}`);
      };
      const compileViaCli: SidecarEntryCompiler = async (entryPath, outPath) => {
        await runBun(["bun", "build", entryPath, "--compile", "--outfile", outPath], "bun build --compile");
      };
      try {
        const positiveBinary = join(root, "inkade-sidecar-positive");
        await runBun(["bun", "run", "scripts/build-sidecar.ts", "--out", positiveBinary], "build-sidecar");
        const selfInv = await assertComputeJobSelfInvocation(positiveBinary, root);
        expect(selfInv.peakRssBytes).toBeLessThanOrEqual(240 * 1024 * 1024);
        expect(selfInv.docxPeakRssBytes).toBeLessThanOrEqual(320 * 1024 * 1024);
        await runSidecarNegativeBoundaryControls(root, undefined, compileViaCli);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    180_000,
  );
});
