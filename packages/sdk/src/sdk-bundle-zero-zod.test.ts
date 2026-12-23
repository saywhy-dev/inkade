import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

const SDK_SRC_DIR = resolve(import.meta.dir);
const REPO_ROOT = resolve(SDK_SRC_DIR, "../../..");
const CLIPPER_CORE_SRC_DIR = resolve(REPO_ROOT, "packages/clipper-core/src");

const FORBIDDEN_ZOD_MARKERS = ["ZodError", "zod/v4", "safeParseAsync"] as const;
const FORBIDDEN_REACT_MARKERS = [
  "ZodError",
  "zod/v4",
  "safeParseAsync",
  "ZodObject",
  "ZodType",
  "remarkParse",
  "remark-parse",
  "remark-gfm",
  "remark-frontmatter",
  "RRuleTemporal",
  "rrule-temporal",
  "temporal-polyfill",
  "chrono-node",
  "gpt-tokenizer",
  "js-yaml",
] as const;
const FORBIDDEN_BUNDLE_PACKAGE_PATTERN =
  /^(?:zod|unified|remark(?:-[^/]+)?|rehype(?:-[^/]+)?|mdast(?:-[^/]+)?|micromark(?:-[^/]+)?|unist(?:-[^/]+)?|yaml|js-yaml|rrule-temporal|temporal-polyfill|chrono-node|gpt-tokenizer)$/;

async function findCoreRootValueImports(): Promise<string[]> {
  // Run the TS AST import audit in a clean subprocess (matching packages/core/src/pure-subpaths.test.ts).
  const script = `
import ts from "typescript";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = ${JSON.stringify(REPO_ROOT)};
const DIRS = ${JSON.stringify([SDK_SRC_DIR, CLIPPER_CORE_SRC_DIR])};

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\\.(ts|tsx)$/.test(name) && !/\\.(test|spec)\\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const offenders = [];
for (const dir of DIRS) {
  for (const file of walk(dir).sort()) {
    const src = readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === "@inkade/core") {
        const clause = stmt.importClause;
        if (!clause || clause.isTypeOnly) continue;
        const allTypeOnly = !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.every((el) => el.isTypeOnly);
        if (!allTypeOnly) offenders.push(relative(REPO_ROOT, file));
      } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === "@inkade/core" && !stmt.isTypeOnly) {
        const allTypeOnly = stmt.exportClause && ts.isNamedExports(stmt.exportClause) && stmt.exportClause.elements.every((el) => el.isTypeOnly);
        if (!allTypeOnly) offenders.push(relative(REPO_ROOT, file));
      }
    }
  }
}
process.stdout.write(JSON.stringify(offenders));
`;
  const proc = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    Bun.readableStreamToText(proc.stdout),
    Bun.readableStreamToText(proc.stderr),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`AST root-import audit failed: ${stderr}`);
  }
  return JSON.parse(stdout) as string[];
}

async function bundleSdkEntry(
  relEntry: string,
  external: readonly string[] = ["react", "@tanstack/react-query"],
): Promise<{
  readonly code: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly inputs: readonly string[];
}> {
  const entryPath = resolve(SDK_SRC_DIR, relEntry);
  // Run `Bun.build` in a clean subprocess so `bunfig.toml` test preload never alters bundling.
  // Never mark `zod` or heavy parsers external — the assertions below prove they are truly absent.
  const proc = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const r = await Bun.build({ entrypoints: [${JSON.stringify(entryPath)}], target: "browser", minify: true, format: "esm", external: ${JSON.stringify(external)}, metafile: true });
if (!r.success) { console.error(JSON.stringify(r.logs)); process.exit(1); }
const code = await r.outputs[0].text();
const inputs = Object.keys(r.metafile?.inputs ?? {});
process.stdout.write(JSON.stringify({ code, inputs }));`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    Bun.readableStreamToText(proc.stdout),
    Bun.readableStreamToText(proc.stderr),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`Bun.build failed for ${relEntry}: ${stderr}`);
  }
  const parsed = JSON.parse(stdout) as { readonly code: string; readonly inputs: string[] };
  return {
    code: parsed.code,
    rawBytes: Buffer.byteLength(parsed.code, "utf8"),
    gzipBytes: gzipSync(Buffer.from(parsed.code, "utf8")).byteLength,
    inputs: parsed.inputs,
  };
}

describe("@inkade/sdk zero-zod bundle guard", () => {
  test("sdk root (src/index.ts) and embed (src/embed.ts) ship zero zod modules", async () => {
    const rootBundle = await bundleSdkEntry("index.ts");
    const embedBundle = await bundleSdkEntry("embed.ts");

    const rootLeaked = FORBIDDEN_ZOD_MARKERS.filter((m) => rootBundle.code.includes(m));
    const embedLeaked = FORBIDDEN_ZOD_MARKERS.filter((m) => embedBundle.code.includes(m));

    console.log(
      `[sdk-bundle] index.ts: raw=${rootBundle.rawBytes}B (${(rootBundle.rawBytes / 1024).toFixed(1)} KiB) gzip=${rootBundle.gzipBytes}B (${(rootBundle.gzipBytes / 1024).toFixed(1)} KiB) zodLeaked=${JSON.stringify(rootLeaked)}`,
    );
    console.log(
      `[sdk-bundle] embed.ts: raw=${embedBundle.rawBytes}B (${(embedBundle.rawBytes / 1024).toFixed(1)} KiB) gzip=${embedBundle.gzipBytes}B (${(embedBundle.gzipBytes / 1024).toFixed(1)} KiB) zodLeaked=${JSON.stringify(embedLeaked)}`,
    );

    expect(rootLeaked).toEqual([]);
    expect(embedLeaked).toEqual([]);
  });

  test("sdk react (src/react/index.ts) ships zero zod and zero heavy parsers", async () => {
    const reactBundle = await bundleSdkEntry("react/index.ts", [
      "react",
      "react-dom",
      "@tanstack/react-query",
      "@inkade/sync-engine",
    ]);

    const markerLeaked = FORBIDDEN_REACT_MARKERS.filter((m) => reactBundle.code.includes(m));
    const bundledPackages = [
      ...new Set(
        reactBundle.inputs
          .filter((p) => p.includes("node_modules/"))
          .map((p) => p.split("node_modules/").pop()!.split("/")[0]!),
      ),
    ].sort();
    const pkgLeaked = bundledPackages.filter((pkg) => FORBIDDEN_BUNDLE_PACKAGE_PATTERN.test(pkg));
    const hasCoreRootBarrel = reactBundle.inputs.some((p) =>
      p.replace(/\\/g, "/").endsWith("packages/core/src/index.ts"),
    );

    console.log(
      `[sdk-bundle] react/index.ts: raw=${reactBundle.rawBytes}B (${(reactBundle.rawBytes / 1024).toFixed(1)} KiB) gzip=${reactBundle.gzipBytes}B (${(reactBundle.gzipBytes / 1024).toFixed(1)} KiB) pkgs=${JSON.stringify(bundledPackages)} markerLeaked=${JSON.stringify(markerLeaked)} pkgLeaked=${JSON.stringify(pkgLeaked)} coreRootBarrel=${hasCoreRootBarrel}`,
    );

    expect(markerLeaked).toEqual([]);
    expect(pkgLeaked).toEqual([]);
    expect(hasCoreRootBarrel).toBe(false);
  });

  test("packages/sdk/src and packages/clipper-core/src have zero @inkade/core root value imports", async () => {
    const offenders = await findCoreRootValueImports();
    expect(offenders).toEqual([]);
  });
});
