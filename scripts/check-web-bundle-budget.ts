import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import {
  ADVISORY_INITIAL_CHUNKS,
  ADVISORY_PRECACHE_PATTERNS,
  type BundleBudgetConfig,
  DEFAULT_BUNDLE_BUDGET,
  FORBIDDEN_INITIAL_CHUNKS,
  FORBIDDEN_INITIAL_CSS_CHUNKS,
  FORBIDDEN_INITIAL_JS_CONTENT_PATTERNS,
  FORBIDDEN_PRECACHE_PATTERNS,
  FORBIDDEN_WORKER_JS_CONTENT_PATTERNS,
  MAX_SYNC_WORKER_RAW_BYTES,
  SYNC_WORKER_CHUNK_RE,
  type InitialAssetRefs,
  type MeasuredAssetEntry,
  type WebBundleAuditReport,
} from "./lib/web-bundle-chunks.ts";

export {
  ADVISORY_INITIAL_CHUNKS,
  ADVISORY_PRECACHE_PATTERNS,
  type BundleBudgetConfig,
  DEFAULT_BUNDLE_BUDGET,
  FORBIDDEN_INITIAL_CHUNKS,
  FORBIDDEN_INITIAL_JS_CONTENT_PATTERNS,
  FORBIDDEN_PRECACHE_PATTERNS,
  type InitialAssetRefs,
  type MeasuredAssetEntry,
  type WebBundleAuditReport,
};

/**
 * Web Bundle & PWA Dynamic Budget Audit (see AGENTS.md "Web Bundle & Caching Policy").
 */

function normalizeDistRelativePath(rawRef: string): string {
  return rawRef.trim().replace(/^\.\//, "").replace(/^\/+/, "");
}

const HTML_ATTR_RE = /\b([a-zA-Z0-9-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function extractAttr(tag: string, attrName: string): string | null {
  const target = attrName.toLowerCase();
  for (const match of tag.matchAll(HTML_ATTR_RE)) {
    if (match[1]?.toLowerCase() === target) {
      return match[2] ?? match[3] ?? null;
    }
  }
  return null;
}

function checkThresholdMetric(
  label: string,
  unit: string,
  actual: number,
  hardMax: number,
  advisoryBaseline: number | undefined,
  warnings: string[],
  violations: string[],
): void {
  const unitSuffix = unit ? ` ${unit}` : "";
  if (actual > hardMax) {
    violations.push(`${label} ${actual}${unitSuffix} exceeds hard guardrail ${hardMax}${unitSuffix}.`);
  } else if (advisoryBaseline !== undefined && actual > advisoryBaseline) {
    warnings.push(
      `${label} ${actual}${unitSuffix} exceeds advisory baseline ${advisoryBaseline}${unitSuffix} (non-blocking).`,
    );
  }
}

function formatMeasuredAssetLine(entry: MeasuredAssetEntry): string {
  const rawKiB = (entry.rawBytes / 1024).toFixed(2).padStart(7);
  const gzipKiB = (entry.gzipBytes / 1024).toFixed(2).padStart(6);
  return `  - ${entry.file.padEnd(42)} raw=${String(entry.rawBytes).padStart(8)} B (${rawKiB} KiB) | gzip=${String(entry.gzipBytes).padStart(7)} B (${gzipKiB} KiB)`;
}

/**
 * Extracts initial `<script type="module" src="...">`, `<link rel="modulepreload" href="...">`,
 * and `<link rel="stylesheet" href="...">` references from `index.html`.
 */
export function extractInitialAssetRefs(indexHtml: string): InitialAssetRefs {
  const entryScripts: string[] = [];
  const modulePreloads: string[] = [];
  const stylesheets: string[] = [];

  for (const match of indexHtml.matchAll(/<script\b[^>]*>/gi)) {
    const tag = match[0];
    const type = extractAttr(tag, "type")?.toLowerCase();
    const src = extractAttr(tag, "src");
    if (type === "module" && src) {
      entryScripts.push(normalizeDistRelativePath(src));
    }
  }

  for (const match of indexHtml.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const rel = extractAttr(tag, "rel")?.toLowerCase();
    const href = extractAttr(tag, "href");
    if (!href) continue;
    if (rel === "modulepreload") {
      modulePreloads.push(normalizeDistRelativePath(href));
    } else if (rel === "stylesheet") {
      stylesheets.push(normalizeDistRelativePath(href));
    }
  }

  return {
    entryScripts: [...new Set(entryScripts)],
    modulePreloads: [...new Set(modulePreloads)],
    stylesheets: [...new Set(stylesheets)],
  };
}

function extractBalancedBracketBlock(src: string, openBracketIndex: number): string | null {
  if (src[openBracketIndex] !== "[") {
    return null;
  }
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = openBracketIndex; i < src.length; i += 1) {
    const ch = src[i];
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        return src.slice(openBracketIndex + 1, i);
      }
    }
  }
  return null;
}

function extractUrlsFromManifestArrayBlock(block: string): string[] {
  const urls: string[] = [];
  for (const objMatch of block.matchAll(/(?:^|[,{\s])["']?url["']?\s*:\s*["']([^"']+)["']/g)) {
    if (objMatch[1]) {
      urls.push(normalizeDistRelativePath(objMatch[1]));
    }
  }
  return urls;
}

/**
 * Extracts precache manifest URLs from Workbox-generated or Rollup/Terser-bundled `injectManifest` `sw.js`.
 */
export function extractSwPrecacheEntries(swJs: string): readonly string[] {
  const legacyCallMatch = /precacheAndRoute\s*\(\s*\[/m.exec(swJs);
  if (legacyCallMatch) {
    const bracketIndex = swJs.indexOf("[", legacyCallMatch.index);
    const block = bracketIndex !== -1 ? extractBalancedBracketBlock(swJs, bracketIndex) : null;
    if (block !== null) {
      const urls = extractUrlsFromManifestArrayBlock(block);
      if (urls.length === 0) {
        for (const strMatch of block.matchAll(/["']([^"']+\.[a-z0-9]+)["']/gi)) {
          if (strMatch[1]) {
            urls.push(normalizeDistRelativePath(strMatch[1]));
          }
        }
      }
      return urls;
    }
  }

  for (const arrayMatch of swJs.matchAll(/\[\s*\{\s*(?:["']?(?:url|revision|integrity)["']?\s*:)/g)) {
    const bracketIndex = arrayMatch.index;
    const block = extractBalancedBracketBlock(swJs, bracketIndex);
    if (!block) continue;
    const hasRevisionField = /(?:^|[,{\s])["']?revision["']?\s*:/.test(block);
    const urls = extractUrlsFromManifestArrayBlock(block);
    if (hasRevisionField && urls.length > 0) {
      return urls;
    }
  }

  return [];
}

function measureFile(distDir: string, relPath: string): MeasuredAssetEntry | null {
  const fullPath = join(distDir, relPath);
  if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
    return null;
  }
  const buf = readFileSync(fullPath);
  return {
    file: relPath,
    rawBytes: buf.length,
    gzipBytes: gzipSync(buf).length,
  };
}

function sumMeasured(entries: readonly MeasuredAssetEntry[]): { readonly raw: number; readonly gzip: number } {
  let raw = 0;
  let gzip = 0;
  for (const item of entries) {
    raw += item.rawBytes;
    gzip += item.gzipBytes;
  }
  return { raw, gzip };
}

export function auditWebBundleBudget(
  distDir: string,
  budget: BundleBudgetConfig = DEFAULT_BUNDLE_BUDGET,
): WebBundleAuditReport {
  const resolvedDist = resolve(distDir);
  const warnings: string[] = [];
  const violations: string[] = [];
  const emptyReport = {
    ok: false,
    distDir: resolvedDist,
    initialJsChunks: [],
    initialCssAssets: [],
    totalInitialJsRawBytes: 0,
    totalInitialJsGzipBytes: 0,
    swPrecacheEntries: [],
    totalSwPrecacheRawBytes: 0,
    totalSwPrecacheGzipBytes: 0,
    warnings,
  };

  const indexHtmlPath = join(resolvedDist, "index.html");
  if (!existsSync(indexHtmlPath)) {
    return { ...emptyReport, violations: [`Missing built index.html at ${indexHtmlPath}. Run 'bun run build:web' first.`] };
  }

  const indexHtml = readFileSync(indexHtmlPath, "utf8");
  const refs = extractInitialAssetRefs(indexHtml);

  if (refs.entryScripts.length === 0) {
    violations.push("index.html does not contain any <script type=\"module\" src=\"...\"> entry.");
  }

  const initialJsPaths = [...new Set([...refs.entryScripts, ...refs.modulePreloads])];
  const initialJsChunks: MeasuredAssetEntry[] = [];
  for (const rel of initialJsPaths) {
    const measured = measureFile(resolvedDist, rel);
    if (!measured) {
      violations.push(`Initial JS chunk referenced by index.html is missing on disk: ${rel}`);
      continue;
    }
    initialJsChunks.push(measured);

    for (const forbidden of FORBIDDEN_INITIAL_CHUNKS) {
      if (rel.includes(forbidden)) {
        violations.push(`Forbidden route-only heavy chunk leaked into initial closure (${rel} matches ${forbidden}).`);
      }
    }
    for (const advisory of ADVISORY_INITIAL_CHUNKS) {
      if (rel.includes(advisory)) {
        warnings.push(`Interactive feature chunk eagerly loaded in initial closure (${rel} matches ${advisory}); verify this is intentional.`);
      }
    }
    const chunkSource = readFileSync(join(resolvedDist, rel), "utf8");
    for (const pattern of FORBIDDEN_INITIAL_JS_CONTENT_PATTERNS) {
      const match = pattern.exec(chunkSource);
      if (match) {
        violations.push(
          `Forbidden WASM/VFS runtime marker leaked into initial JS chunk (${rel} matched ${pattern.source}: "${match[0]}").`,
        );
      }
    }
  }

  const initialCssAssets: MeasuredAssetEntry[] = [];
  for (const rel of refs.stylesheets) {
    const measured = measureFile(resolvedDist, rel);
    if (!measured) {
      violations.push(`Initial CSS asset referenced by index.html is missing on disk: ${rel}`);
      continue;
    }
    initialCssAssets.push(measured);
    if (FORBIDDEN_INITIAL_CSS_CHUNKS.some((chunk) => rel.includes(chunk))) {
      violations.push(`Forbidden heavy CSS leaked into initial index.html: ${rel}`);
    }
  }

  const { raw: totalInitialJsRawBytes, gzip: totalInitialJsGzipBytes } = sumMeasured(initialJsChunks);

  checkThresholdMetric("Initial JS raw size", "B", totalInitialJsRawBytes, budget.maxInitialJsRawBytes, budget.advisoryInitialJsRawBytes, warnings, violations);
  checkThresholdMetric("Initial JS gzip size", "B", totalInitialJsGzipBytes, budget.maxInitialJsGzipBytes, budget.advisoryInitialJsGzipBytes, warnings, violations);

  const swJsPath = join(resolvedDist, "sw.js");
  const swPrecacheEntries: MeasuredAssetEntry[] = [];
  if (!existsSync(swJsPath)) {
    violations.push(`Missing built service worker at ${swJsPath}.`);
  } else {
    const swJs = readFileSync(swJsPath, "utf8");
    const rawUrls = extractSwPrecacheEntries(swJs);
    if (rawUrls.length === 0) {
      violations.push("sw.js precacheAndRoute manifest is empty or could not be parsed.");
    }

    const seenUrls = new Set<string>();
    for (const url of rawUrls) {
      if (seenUrls.has(url)) {
        violations.push(`Duplicate precache entry in sw.js: ${url}`);
        continue;
      }
      seenUrls.add(url);

      for (const pattern of FORBIDDEN_PRECACHE_PATTERNS) {
        if (pattern.test(url)) {
          violations.push(`Forbidden route-only heavy chunk in sw.js precache manifest: ${url}`);
          break;
        }
      }

      for (const pattern of ADVISORY_PRECACHE_PATTERNS) {
        if (pattern.test(url)) {
          warnings.push(`Interactive feature chunk in sw.js precache manifest (non-blocking): ${url}`);
          break;
        }
      }

      const measured = measureFile(resolvedDist, url);
      if (!measured) {
        violations.push(`Precache entry in sw.js is missing on disk: ${url}`);
        continue;
      }
      swPrecacheEntries.push(measured);
    }
  }

  const totalSwPrecacheRawBytes = swPrecacheEntries.reduce((sum, item) => sum + item.rawBytes, 0);
  const totalSwPrecacheGzipBytes = swPrecacheEntries.reduce((sum, item) => sum + item.gzipBytes, 0);

  checkThresholdMetric("sw.js precache entry count", "", swPrecacheEntries.length, budget.maxSwPrecacheEntries, budget.advisorySwPrecacheEntries, warnings, violations);
  checkThresholdMetric("sw.js precache raw size", "B", totalSwPrecacheRawBytes, budget.maxSwPrecacheRawBytes, budget.advisorySwPrecacheRawBytes, warnings, violations);
  checkThresholdMetric("sw.js precache gzip size", "B", totalSwPrecacheGzipBytes, budget.maxSwPrecacheGzipBytes, budget.advisorySwPrecacheGzipBytes, warnings, violations);

  // Guard against uncompiled TypeScript workers inlined as `data:video/mp2t` (blocked by CSP worker-src)
  // and against Zod leaking into lightweight sync/SQLite worker chunks (Wave 0d).
  const assetsDir = join(resolvedDist, "assets");
  if (existsSync(assetsDir)) {
    for (const file of readdirSync(assetsDir)) {
      if (!file.endsWith(".js") && !file.endsWith(".mjs")) continue;
      const absAsset = join(assetsDir, file);
      const content = readFileSync(absAsset, "utf8");
      if (content.includes("data:video/mp2t;base64,")) {
        violations.push(
          `Raw TypeScript asset inlined as data:video/mp2t in assets/${file} (use static \`new Worker(new URL(...))\` so Vite emits a CSP-safe chunk).`,
        );
      }
      if (SYNC_WORKER_CHUNK_RE.test(file)) {
        const rawBytes = statSync(absAsset).size;
        if (rawBytes > MAX_SYNC_WORKER_RAW_BYTES) {
          violations.push(
            `Sync worker chunk assets/${file} (${rawBytes} B) exceeds hard guardrail ${MAX_SYNC_WORKER_RAW_BYTES} B.`,
          );
        }
        for (const pattern of FORBIDDEN_WORKER_JS_CONTENT_PATTERNS) {
          const match = pattern.exec(content);
          if (match) {
            violations.push(
              `Forbidden Zod marker leaked into worker chunk assets/${file} (${pattern.source}: "${match[0]}").`,
            );
          }
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    distDir: resolvedDist,
    initialJsChunks,
    initialCssAssets,
    totalInitialJsRawBytes,
    totalInitialJsGzipBytes,
    swPrecacheEntries,
    totalSwPrecacheRawBytes,
    totalSwPrecacheGzipBytes,
    warnings,
    violations,
  };
}

function formatKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(2)} KiB (${(bytes / 1000).toFixed(2)} kB)`;
}

function formatAdvisory(value: number | undefined, prefix = "advisory ", suffix = " B / "): string {
  return value !== undefined ? `${prefix}${value}${suffix}` : "";
}

export function formatWebBundleReport(
  report: WebBundleAuditReport,
  budget: BundleBudgetConfig = DEFAULT_BUNDLE_BUDGET,
): string {
  const lines: string[] = [];
  lines.push(`Web Bundle & PWA Budget Audit (${report.distDir})`);
  lines.push("=".repeat(72));
  lines.push("Initial JS Closure (index.html entry + modulepreload):");
  for (const chunk of report.initialJsChunks) lines.push(formatMeasuredAssetLine(chunk));
  lines.push(
    `  TOTAL Initial JS: ${report.totalInitialJsRawBytes} B (${formatKiB(report.totalInitialJsRawBytes)}) [${formatAdvisory(budget.advisoryInitialJsRawBytes)}guardrail ${budget.maxInitialJsRawBytes} B] | gzip: ${report.totalInitialJsGzipBytes} B (${formatKiB(report.totalInitialJsGzipBytes)}) [${formatAdvisory(budget.advisoryInitialJsGzipBytes)}guardrail ${budget.maxInitialJsGzipBytes} B]`,
  );

  if (report.initialCssAssets.length > 0) {
    lines.push("Initial CSS:");
    for (const css of report.initialCssAssets) lines.push(formatMeasuredAssetLine(css));
  }

  lines.push(
    `PWA sw.js Precache: ${report.swPrecacheEntries.length} entries (${formatAdvisory(budget.advisorySwPrecacheEntries, "advisory <= ", ", ")}guardrail <= ${budget.maxSwPrecacheEntries}), raw=${report.totalSwPrecacheRawBytes} B (${formatKiB(report.totalSwPrecacheRawBytes)}) [${formatAdvisory(budget.advisorySwPrecacheRawBytes)}guardrail ${budget.maxSwPrecacheRawBytes} B] | gzip=${report.totalSwPrecacheGzipBytes} B (${formatKiB(report.totalSwPrecacheGzipBytes)}) [${formatAdvisory(budget.advisorySwPrecacheGzipBytes)}guardrail ${budget.maxSwPrecacheGzipBytes} B]`,
  );

  if (report.warnings.length > 0) {
    lines.push("", "ADVISORY WARNINGS (non-blocking — update advisory baseline if intentional):");
    for (const w of report.warnings) lines.push(`  [WARN] ${w}`);
  }
  if (report.violations.length > 0) {
    lines.push("", "VIOLATIONS (hard accident guardrails):");
    for (const v of report.violations) lines.push(`  [FAIL] ${v}`);
  } else {
    lines.push(
      "",
      report.warnings.length > 0
        ? `RESULT: PASS (${report.warnings.length} non-blocking advisory warning(s), 0 hard guardrail violations)`
        : "RESULT: PASS (0 forbidden leaks, within dynamic bundle & PWA baselines)",
    );
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let distDir = resolve(import.meta.dir, "..", "apps", "web", "dist");
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--dist" && args[i + 1]) {
      distDir = resolve(args[i + 1]!);
      i += 1;
    }
  }

  const report = auditWebBundleBudget(distDir);
  console.log(formatWebBundleReport(report));
  if (!report.ok) {
    process.exit(1);
  }
}
