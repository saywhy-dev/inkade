/**
 * Proves the mobile-editor boot closure is free of heavy optional chunks.
 *
 * The audit walks only *static* ESM edges (`import ... from`, `export ... from`, bare `import`)
 * starting from the `<script type="module">` in index.html plus the HTML's modulepreload links.
 * Dynamic `import()` targets are intentionally ignored: mermaid, KaTeX and both locale catalogs
 * must exist as separate on-demand chunks, never as boot-time dependencies.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";

const FORBIDDEN = [
  /vendor-mermaid/,
  /vendor-katex/,
  /locale-zh-cn/,
  /locale-en-us/,
  /katex-[^"']*\.css/,
] as const;
const REQUIRED_DYNAMIC = [
  [/^vendor-mermaid-.*\.js$/, "vendor-mermaid"],
  [/^vendor-katex-.*\.js$/, "vendor-katex"],
  [/^locale-zh-cn-.*\.js$/, "locale-zh-cn"],
  [/^locale-en-us-.*\.js$/, "locale-en-us"],
] as const;

const FORBIDDEN_ZOD_MARKERS = [
  "ZodError",
  "_zod.def",
  "safeParseAsync",
  "Invalid discriminator value",
  "Too big: expected",
  "zod/v4",
] as const;

export interface MobileEditorClosureDynamicChunk {
  readonly label: string;
  readonly files: readonly string[];
}

export interface MobileEditorClosureAudit {
  readonly bundleDir: string;
  readonly entryRefs: readonly string[];
  readonly closure: readonly string[];
  readonly closureBytes: number;
  readonly entryBytes: number;
  readonly traversedStaticEdges: number;
  readonly forbiddenHtml: readonly string[];
  readonly forbiddenClosure: readonly string[];
  readonly forbiddenZodMatches: readonly string[];
  readonly dynamicChunks: readonly MobileEditorClosureDynamicChunk[];
  readonly errors: readonly string[];
}

function htmlAssets(html: string): string[] {
  const refs: string[] = [];
  for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
    if (match[1]?.endsWith(".js")) refs.push(match[1]);
  }
  for (const match of html.matchAll(/<link[^>]+href="([^"]+)"/g)) {
    if (match[1]?.endsWith(".js")) refs.push(match[1]);
  }
  return refs.map((ref) => ref.replace(/^\.\//, ""));
}

function staticImports(code: string): string[] {
  const deps: string[] = [];
  // `from "./x.js"` covers static import and re-export statements.
  for (const match of code.matchAll(/\bfrom\s*["']([^"']+)["']/g)) {
    if (match[1]) deps.push(match[1]);
  }
  // Side-effect-only `import "./x.js"`. Dynamic `import("...")` never matches this form.
  for (const match of code.matchAll(/(?:^|[;}\n])\s*import\s*["']([^"']+)["']/g)) {
    if (match[1]) deps.push(match[1]);
  }
  return deps;
}

/**
 * Audits one built mobile-editor directory. Never throws: missing/malformed input is reported in
 * `errors` so both the CLI gate and `verify:mobile-editor` can fail closed.
 */
export function auditMobileEditorClosure(bundleDirInput: string): MobileEditorClosureAudit {
  const bundleDir = resolve(bundleDirInput);
  const assetsDir = join(bundleDir, "assets");
  const emptyAudit = (error: string): MobileEditorClosureAudit => ({
    bundleDir,
    entryRefs: [],
    closure: [],
    closureBytes: 0,
    entryBytes: 0,
    traversedStaticEdges: 0,
    forbiddenHtml: [],
    forbiddenClosure: [],
    forbiddenZodMatches: [],
    dynamicChunks: [],
    errors: [error],
  });

  if (!existsSync(bundleDir) || !existsSync(join(bundleDir, "index.html"))) {
    return emptyAudit(`Missing mobile-editor index.html in "${bundleDir}"`);
  }

  const html = readFileSync(join(bundleDir, "index.html"), "utf8");
  const entryRefs = htmlAssets(html);
  const visited = new Set<string>();
  const queue = [...entryRefs];
  let traversedStaticEdges = 0;
  while (queue.length > 0) {
    const ref = queue.shift();
    if (!ref || visited.has(ref) || !ref.startsWith("assets/")) continue;
    if (!existsSync(join(bundleDir, ref))) continue;
    visited.add(ref);
    const code = readFileSync(join(bundleDir, ref), "utf8");
    const refDir = posix.dirname(ref);
    for (const dep of staticImports(code)) {
      if (!dep.startsWith(".") && !dep.startsWith("assets/")) continue;
      const normalized = dep.startsWith(".")
        ? posix.normalize(posix.join(refDir, dep))
        : posix.normalize(dep);
      if (
        normalized.startsWith("assets/") &&
        !normalized.includes("..") &&
        existsSync(join(bundleDir, normalized))
      ) {
        traversedStaticEdges += 1;
        queue.push(normalized);
      }
    }
  }

  const closure = [...visited].sort();
  const closureBytes = closure.reduce((sum, name) => sum + statSync(join(bundleDir, name)).size, 0);
  const entryBytes = entryRefs
    .filter((name) => existsSync(join(bundleDir, name)))
    .reduce((sum, name) => sum + statSync(join(bundleDir, name)).size, 0);
  const assetNames = existsSync(assetsDir) ? readdirSync(assetsDir).sort() : [];
  const forbiddenHtml = FORBIDDEN.map((pattern) => html.match(pattern)?.[0] ?? null).filter(
    (match): match is string => match !== null,
  );
  const forbiddenClosure = closure.filter((name) =>
    FORBIDDEN.some((pattern) => pattern.test(name)),
  );
  const forbiddenZodMatches: string[] = [];
  for (const assetName of assetNames) {
    if (!assetName.endsWith(".js")) continue;
    const content = readFileSync(join(assetsDir, assetName), "utf8");
    const hits = FORBIDDEN_ZOD_MARKERS.filter((marker) => content.includes(marker));
    if (hits.length > 0) {
      forbiddenZodMatches.push(`assets/${assetName} (${hits.join(", ")})`);
    }
  }
  const dynamicChunks = REQUIRED_DYNAMIC.map(([pattern, label]) => ({
    label,
    files: assetNames.filter((name) => pattern.test(name)),
  }));

  const errors: string[] = [];
  if (traversedStaticEdges === 0) {
    errors.push(
      "closure walker traversed 0 static import edges; parser may be out of sync with bundle format",
    );
  }
  if (forbiddenHtml.length > 0) {
    errors.push(`forbidden markers in index.html: ${forbiddenHtml.join(", ")}`);
  }
  if (forbiddenClosure.length > 0) {
    errors.push(`forbidden chunks in static closure: ${forbiddenClosure.join(", ")}`);
  }
  if (forbiddenZodMatches.length > 0) {
    errors.push(`forbidden Zod runtime markers in bundle JS: ${forbiddenZodMatches.join("; ")}`);
  }
  for (const { label, files } of dynamicChunks) {
    if (files.length === 0) errors.push(`missing dynamic chunk: ${label}`);
  }

  return {
    bundleDir,
    entryRefs,
    closure,
    closureBytes,
    entryBytes,
    traversedStaticEdges,
    forbiddenHtml,
    forbiddenClosure,
    forbiddenZodMatches,
    dynamicChunks,
    errors,
  };
}

export function formatMobileEditorClosureAudit(audit: MobileEditorClosureAudit): readonly string[] {
  const lines: string[] = [
    `[mobile-editor-closure] bundle=${audit.bundleDir}`,
    `[mobile-editor-closure] index.html script/preload entries=${audit.entryRefs.length}`,
    `[mobile-editor-closure] static import closure=${audit.closure.length} files, ${audit.closureBytes} bytes, edges=${audit.traversedStaticEdges}`,
    `[mobile-editor-closure] boot entry JS=${audit.entryBytes} bytes`,
  ];
  for (const name of audit.closure) {
    lines.push(`  static: ${name} (${statSync(join(audit.bundleDir, name)).size} bytes)`);
  }
  for (const { label, files } of audit.dynamicChunks) {
    lines.push(`  dynamic-only ${label}: ${files.join(", ") || "MISSING"}`);
  }
  lines.push(
    `[mobile-editor-closure] forbidden in index.html: ${audit.forbiddenHtml.join(", ") || "none"}`,
  );
  lines.push(
    `[mobile-editor-closure] forbidden in static closure: ${audit.forbiddenClosure.join(", ") || "none"}`,
  );
  lines.push(
    `[mobile-editor-closure] forbidden Zod markers: ${audit.forbiddenZodMatches.join("; ") || "none"}`,
  );
  return lines;
}

if (import.meta.main) {
  const audit = auditMobileEditorClosure(process.argv[2] ?? "packages/editor-host/dist");
  for (const line of formatMobileEditorClosureAudit(audit)) {
    console.log(line);
  }
  if (audit.errors.length > 0) {
    for (const error of audit.errors) console.error(`[mobile-editor-closure] ERROR ${error}`);
    process.exit(1);
  }
  console.log(
    "[mobile-editor-closure] PASS: heavy chunks are dynamic-only and absent from boot closure",
  );
}
