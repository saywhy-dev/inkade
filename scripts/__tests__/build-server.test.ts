import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertAllowedExternalPatterns,
  buildServerBundles,
  type BundleMetafile,
  deriveExternalPackages,
  EXTERNAL_MANIFEST_OUT_REL,
  SERVER_BUNDLE_ENTRIES,
  type ServerBundleEntryName,
  validateServerBundleMetafile,
} from "../build-server.ts";
import { prepareDockerRuntimeDeps } from "../prepare-docker-runtime-deps.ts";

function emptyMetafile(inputs: BundleMetafile["inputs"], outputs: BundleMetafile["outputs"] = {}): BundleMetafile {
  return { inputs, outputs };
}

describe("build-server 5-entry isolated bundle contracts", () => {
  test("declares exactly the 5 entries with shiki/langs externalized and updated forbidden boundaries", () => {
    expect(SERVER_BUNDLE_ENTRIES.map((entry) => entry.name)).toEqual([
      "index",
      "worker",
      "job-pdf",
      "job-parse",
      "job-export",
    ]);
    const byName = new Map(SERVER_BUNDLE_ENTRIES.map((entry) => [entry.name, entry]));
    expect(byName.get("index")?.entrypoint).toBe("apps/server/src/index.ts");
    expect(byName.get("index")?.outfile).toBe("apps/server/dist/index.js");
    expect(byName.get("index")?.external).toEqual([
      "shiki/langs",
      "shiki/langs/*",
      "shiki/themes/*",
      "gpt-tokenizer",
      "gpt-tokenizer/*",
    ]);
    expect(byName.get("index")?.forbiddenModules).toContain("@shikijs/langs");
    expect(byName.get("index")?.forbiddenModules).toContain("@shikijs/themes");
    expect(byName.get("worker")?.external).toEqual([]);
    expect(byName.get("job-pdf")?.entrypoint).toBe("apps/server/src/services/compute/job-pdf.ts");
    expect(byName.get("job-pdf")?.external).toEqual([]);
    expect(byName.get("job-pdf")?.forbiddenModules).toContain("packages/core/src/index.ts");
    expect(byName.get("job-pdf")?.forbiddenModules).not.toContain("zod");
    expect(byName.get("job-pdf")?.forbiddenModules).toContain("@shikijs/langs");
    expect(byName.get("job-pdf")?.forbiddenModules).toContain("@shikijs/themes");
    expect(byName.get("job-pdf")?.forbiddenModules).toContain("@shikijs/core");
    expect(byName.get("job-parse")?.entrypoint).toBe("apps/server/src/services/compute/job-parse.ts");
    expect(byName.get("job-parse")?.external).toEqual([]);
    expect(byName.get("job-parse")?.forbiddenModules).toContain("packages/core/src/index.ts");
    expect(byName.get("job-parse")?.forbiddenModules).toContain("unpdf");
    expect(byName.get("job-parse")?.forbiddenModules).not.toContain("zod");
    expect(byName.get("job-parse")?.forbiddenModules).toContain("@shikijs/langs");
    expect(byName.get("job-parse")?.forbiddenModules).toContain("@shikijs/themes");
    expect(byName.get("job-parse")?.forbiddenModules).toContain("@shikijs/core");
    expect(byName.get("job-export")?.entrypoint).toBe("apps/server/src/services/compute/job-export.ts");
    expect(byName.get("job-export")?.external).toEqual([]);
    expect(byName.get("job-export")?.forbiddenModules).toContain("@shikijs/langs");
    expect(byName.get("job-export")?.forbiddenModules).toContain("@shikijs/themes");
    expect(byName.get("job-export")?.forbiddenModules).toContain("@shikijs/core");
    for (const name of ["job-pdf", "job-parse", "job-export"] as const) {
      expect(byName.get(name)?.forbiddenModules).toContain("@shikijs/");
    }

    for (const entry of SERVER_BUNDLE_ENTRIES) {
      expect(() => assertAllowedExternalPatterns(entry.name, entry.external)).not.toThrow();
    }
    expect(() => assertAllowedExternalPatterns("job-export", ["@shikijs/core"])).toThrow(/never externalize/);
    expect(() => assertAllowedExternalPatterns("index", ["@shikijs/langs"])).toThrow(/never externalize/);
    expect(() => assertAllowedExternalPatterns("index", ["@shikijs/langs"])).toThrow(/"shiki\/langs", "shiki\/langs\/\*", and "shiki\/themes\/\*"/);
    expect(deriveExternalPackages(["shiki/langs", "shiki/langs/*", "shiki/themes/*", "gpt-tokenizer", "gpt-tokenizer/*"])).toEqual([
      "gpt-tokenizer",
      "shiki",
    ]);
  });

  test("validateServerBundleMetafile accepts clean synthetic metafiles including bundled zod in job entries", () => {
    const cleanCases: ReadonlyArray<{ name: ServerBundleEntryName; metafile: BundleMetafile }> = [
      {
        name: "index",
        metafile: emptyMetafile(
          {
            "apps/server/src/index.ts": {
              imports: [
                { path: "shiki/langs", external: true },
                { path: "shiki/langs/typescript.mjs", external: true },
                { path: "gpt-tokenizer/encoding/cl100k_base", external: true },
              ],
            },
            "node_modules/.bun/@shikijs+core@4.6.0/node_modules/@shikijs/core/dist/index.mjs": {},
          },
          {
            "./index.js": {
              bytes: 1024,
              imports: [
                { path: "shiki/langs", external: true },
                { path: "shiki/themes/github-dark.mjs", external: true },
                { path: "gpt-tokenizer", external: true },
              ],
            },
          },
        ),
      },
      { name: "worker", metafile: emptyMetafile({ "apps/server/src/worker.ts": {}, "packages/core/src/worker-safe.ts": {} }) },
      {
        name: "job-pdf",
        metafile: emptyMetafile({
          "apps/server/src/services/compute/job-pdf.ts": {},
          "node_modules/.bun/unpdf@2.2.2/node_modules/unpdf/dist/index.mjs": {},
          "node_modules/zod/index.js": {},
        }),
      },
      {
        name: "job-parse",
        metafile: emptyMetafile({
          "apps/server/src/services/compute/job-parse.ts": {},
          "packages/core/src/compute-lite.ts": {},
          "node_modules/zod/v4/index.js": {},
        }),
      },
      {
        name: "job-export",
        metafile: emptyMetafile({
          "apps/server/src/services/compute/job-export.ts": {},
          "node_modules/.bun/docx@9.16.2/node_modules/docx/build/index.mjs": {},
        }),
      },
    ];
    for (const tc of cleanCases) {
      const check = validateServerBundleMetafile(tc.name, tc.metafile);
      expect(check.passed).toBe(true);
      expect(check.violations).toEqual([]);
    }
  });

  test("validateServerBundleMetafile catches forbidden boundaries, core root leaks, and @shikijs externalization", () => {
    const violationsCases: ReadonlyArray<{ name: ServerBundleEntryName; metafile: BundleMetafile; expectedFragment: string }> = [
      { name: "index", metafile: emptyMetafile({ "node_modules/unpdf/dist/index.mjs": {} }), expectedFragment: "unpdf" },
      { name: "index", metafile: emptyMetafile({ "node_modules/.bun/@shikijs+langs@4.6.0/node_modules/@shikijs/langs/dist/ts.mjs": {} }), expectedFragment: "@shikijs/langs" },
      { name: "index", metafile: emptyMetafile({ "node_modules/@shikijs/themes/dist/nord.mjs": {} }), expectedFragment: "@shikijs/themes" },
      { name: "index", metafile: emptyMetafile({ "apps/server/src/services/compute/job-pdf.ts": {} }), expectedFragment: "job-pdf" },
      { name: "index", metafile: emptyMetafile({ "apps/server/src/services/compute/job-parse.ts": {} }), expectedFragment: "job-parse" },
      { name: "index", metafile: emptyMetafile({ "apps/server/src/services/compute/job-export.ts": {} }), expectedFragment: "job-export" },
      { name: "worker", metafile: emptyMetafile({ "packages/db/src/index.ts": {} }), expectedFragment: "@inkade/db" },
      { name: "worker", metafile: emptyMetafile({ "node_modules/hono/dist/index.js": {} }), expectedFragment: "hono" },
      { name: "worker", metafile: emptyMetafile({ "node_modules/.bun/drizzle-orm@0.45.4/node_modules/drizzle-orm/index.js": {} }), expectedFragment: "drizzle-orm" },
      { name: "worker", metafile: emptyMetafile({ "node_modules/docx/build/index.mjs": {} }), expectedFragment: "docx" },
      { name: "worker", metafile: emptyMetafile({ "node_modules/shiki/dist/index.mjs": {} }), expectedFragment: "shiki" },
      { name: "job-pdf", metafile: emptyMetafile({ "packages/core/src/index.ts": {} }), expectedFragment: "packages/core/src/index.ts" },
      { name: "job-pdf", metafile: emptyMetafile({ "node_modules/docx/index.js": {} }), expectedFragment: "docx" },
      { name: "job-pdf", metafile: emptyMetafile({ "node_modules/shiki/core.js": {} }), expectedFragment: "shiki" },
      { name: "job-pdf", metafile: emptyMetafile({ "node_modules/hono/dist/index.js": {} }), expectedFragment: "hono" },
      { name: "job-pdf", metafile: emptyMetafile({ "packages/db/src/client.ts": {} }), expectedFragment: "@inkade/db" },
      { name: "job-parse", metafile: emptyMetafile({ "packages/core/src/index.ts": {} }), expectedFragment: "packages/core/src/index.ts" },
      { name: "job-parse", metafile: emptyMetafile({ "node_modules/unpdf/dist/index.mjs": {} }), expectedFragment: "unpdf" },
      { name: "job-parse", metafile: emptyMetafile({ "node_modules/docx/index.js": {} }), expectedFragment: "docx" },
      { name: "job-parse", metafile: emptyMetafile({ "node_modules/shiki/index.js": {} }), expectedFragment: "shiki" },
      { name: "job-parse", metafile: emptyMetafile({ "packages/db/src/helpers/fts.ts": {} }), expectedFragment: "@inkade/db" },
      { name: "job-export", metafile: emptyMetafile({ "node_modules/unpdf/dist/index.mjs": {} }), expectedFragment: "unpdf" },
      { name: "job-export", metafile: emptyMetafile({ "packages/db/src/index.ts": {} }), expectedFragment: "@inkade/db" },
      { name: "job-export", metafile: emptyMetafile({ "apps/server/src/services/compute/job-export.ts": {} }, { "./job-export.js": { imports: [{ path: "@shikijs/core", external: true }] } }), expectedFragment: "external-shikijs:@shikijs/core" },
      { name: "job-pdf", metafile: emptyMetafile({ "node_modules/.bun/@shikijs+langs@4.6.0/node_modules/@shikijs/langs/dist/index.mjs": {} }), expectedFragment: "@shikijs/langs" },
      { name: "job-parse", metafile: emptyMetafile({ "node_modules/.bun/@shikijs+langs@4.6.0/node_modules/@shikijs/langs/dist/index.mjs": {} }), expectedFragment: "@shikijs/langs" },
      { name: "job-export", metafile: emptyMetafile({ "node_modules/.bun/@shikijs+langs@4.6.0/node_modules/@shikijs/langs/dist/index.mjs": {} }), expectedFragment: "@shikijs/langs" },
      { name: "job-pdf", metafile: emptyMetafile({ "C:\\repo\\node_modules\\.bun\\@shikijs+langs@4.6.0\\node_modules\\@shikijs\\langs\\dist\\index.mjs": {} }), expectedFragment: "@shikijs/langs" },
      { name: "job-parse", metafile: emptyMetafile({ "apps/server/src/services/compute/job-parse.ts": { imports: [{ path: "@shikijs/langs", external: undefined }] } }), expectedFragment: "@shikijs/langs" },
      { name: "job-pdf", metafile: emptyMetafile({ "apps/server/src/services/compute/job-pdf.ts": { imports: [{ path: "@shikijs/themes", external: false }] } }), expectedFragment: "@shikijs/themes" },
      { name: "job-parse", metafile: emptyMetafile({ "node_modules/.bun/@shikijs+core@4.6.0/node_modules/@shikijs/core/dist/index.mjs": {} }), expectedFragment: "@shikijs/core" },
      { name: "job-export", metafile: emptyMetafile({ "node_modules/@shikijs/engine-oniguruma/dist/index.mjs": {} }), expectedFragment: "@shikijs/" },
    ];
    for (const tc of violationsCases) {
      const check = validateServerBundleMetafile(tc.name, tc.metafile);
      expect(check.passed).toBe(false);
      expect(check.violations.some((v) => v.includes(tc.expectedFragment))).toBe(true);
    }
  });

  test("buildServerBundles emits external-manifest.json consumed by prepareDockerRuntimeDeps", async () => {
    const root = join(tmpdir(), `inkade-build-server-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    try {
      mkdirSync(join(root, "node_modules/shiki"), { recursive: true });
      mkdirSync(join(root, "packages/core/node_modules/gpt-tokenizer"), { recursive: true });
      writeFileSync(join(root, "node_modules/shiki/package.json"), JSON.stringify({ name: "shiki", version: "4.6.0" }));
      writeFileSync(join(root, "packages/core/node_modules/gpt-tokenizer/package.json"), JSON.stringify({ name: "gpt-tokenizer", version: "4.1.2" }));
      const manifest = await buildServerBundles({
        rootDir: root,
        buildFn: (spec, _absEntry, absOutfile) => {
          writeFileSync(absOutfile, `// mock ${spec.name}\n`);
          return Promise.resolve({
            success: true,
            logs: [],
            metafile: { inputs: { [spec.entrypoint]: { bytes: 120, imports: [] } }, outputs: { [`./${spec.name}.js`]: { bytes: 42 } } },
            outputs: [{ path: absOutfile, size: 42 }],
          });
        },
      });
      expect(manifest.version).toBe(1);
      expect(manifest.externalPackages).toEqual(["gpt-tokenizer", "shiki"]);
      expect(manifest.entries).toHaveLength(5);
      for (const entry of manifest.entries) {
        expect(entry.inputsCount).toBe(1);
        expect(entry.bytes).toBe(42);
        expect(entry.forbiddenCheck.passed).toBe(true);
        expect(entry.outputs).toEqual([entry.outfile]);
      }
      const manifestPath = join(root, EXTERNAL_MANIFEST_OUT_REL);
      expect(existsSync(manifestPath)).toBe(true);
      expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toEqual(manifest);

      const runtimeDeps = prepareDockerRuntimeDeps({ rootDir: root, outputDir: "runtime-deps" });
      expect(runtimeDeps.dependencies).toEqual({ "gpt-tokenizer": "4.1.2", shiki: "4.6.0" });
      expect(runtimeDeps.overrides).toEqual({});
      expect(JSON.parse(readFileSync(runtimeDeps.packageJsonPath, "utf8"))).toEqual({
        dependencies: { "gpt-tokenizer": "4.1.2", shiki: "4.6.0" },
        overrides: {},
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
