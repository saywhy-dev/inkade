import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

/**
 * Web Bundle & PWA Dynamic Budget Audit.
 *
 * Policy (see AGENTS.md "Web Bundle & Caching Policy"):
 * - Experience-first: browser HTTP cache + Workbox `CacheFirst` runtime caching absorb a few MB
 *   with negligible user-perceived cost. Never block high-impact UX capabilities or unified
 *   interactive editors just to preserve a historical size floor.
 * - Advisory baselines (`advisory*` / `ADVISORY_*`): emit non-blocking `[WARN]` notices so
 *   unexpected regressions stay visible; raise baselines intentionally when new capabilities land.
 * - Hard guardrails (`max*` / `FORBIDDEN_*`): fail (`exit(1)`) ONLY on real bundling accidents
 *   (purely route-only heavy engines leaking statically into `index.html`/`sw.js` precache, or
 *   runaway build explosions). Even hard ceilings are adjustable when architecture evolves.
 */

/** Purely on-demand route-only heavy engines that should never accidentally leak into `index.html`. */
export const FORBIDDEN_INITIAL_CHUNKS = [
  "vendor-mermaid",
  "vendor-katex",
  "vendor-tokenizer",
  "vendor-graph",
  "vendor-pdf",
] as const;

/**
 * Core interactive engines that are normally lazy-loaded for fast cold boot, but intentionally
 * permitted when UX upgrades justify eager loading (emits `[WARN]`, never hard-fails).
 */
export const ADVISORY_INITIAL_CHUNKS = [
  "vendor-tiptap",
  "vendor-calendar",
  "vendor-temporal",
] as const;

/** Purely on-demand heavy engines/workers/fonts that belong in runtime `CacheFirst` rather than `sw.js` precache. */
export const FORBIDDEN_PRECACHE_PATTERNS: readonly RegExp[] = [
  /vendor-mermaid/i,
  /vendor-katex/i,
  /vendor-tokenizer/i,
  /vendor-graph/i,
  /vendor-pdf/i,
  /vendor-shiki-/i,
  /pdf\.worker/i,
  /KaTeX_.*\.woff2$/i,
];

/** Interactive feature chunks monitored as non-blocking precache advisories (`[WARN]`). */
export const ADVISORY_PRECACHE_PATTERNS: readonly RegExp[] = [
  /vendor-tiptap/i,
  /vendor-calendar/i,
  /vendor-temporal/i,
  /vendor-markdown/i,
  /vendor-structured/i,
];

export interface BundleBudgetConfig {
  /** Soft non-blocking advisory baselines (update intentionally as product capabilities grow). */
  readonly advisoryInitialJsRawBytes?: number | undefined;
  readonly advisoryInitialJsGzipBytes?: number | undefined;
  readonly advisorySwPrecacheRawBytes?: number | undefined;
  readonly advisorySwPrecacheGzipBytes?: number | undefined;
  readonly advisorySwPrecacheEntries?: number | undefined;
  /** Generous hard accident guardrails (prevent runaway build explosions, not product features). */
  readonly maxInitialJsRawBytes: number;
  readonly maxInitialJsGzipBytes: number;
  readonly maxSwPrecacheRawBytes: number;
  readonly maxSwPrecacheGzipBytes: number;
  readonly maxSwPrecacheEntries: number;
}

export const DEFAULT_BUNDLE_BUDGET: BundleBudgetConfig = {
  // Soft advisory baselines (emits [WARN], exit code stays 0)
  advisoryInitialJsRawBytes: 2_500_000, // ~2.38 MiB raw
  advisoryInitialJsGzipBytes: 800_000, // ~781 KiB gzip
  advisorySwPrecacheRawBytes: 3_800_000, // ~3.62 MiB raw
  advisorySwPrecacheGzipBytes: 1_200_000, // ~1.14 MiB gzip
  advisorySwPrecacheEntries: 30,
  // Hard accident guardrails (adjustable whenever intentional capabilities warrant more room)
  maxInitialJsRawBytes: 6 * 1024 * 1024, // 6 MiB raw
  maxInitialJsGzipBytes: 2 * 1024 * 1024, // 2 MiB gzip
  maxSwPrecacheRawBytes: 12 * 1024 * 1024, // 12 MiB raw
  maxSwPrecacheGzipBytes: 4 * 1024 * 1024, // 4 MiB gzip
  maxSwPrecacheEntries: 60,
};

export interface MeasuredAssetEntry {
  readonly file: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
}

export interface InitialAssetRefs {
  readonly entryScripts: readonly string[];
  readonly modulePreloads: readonly string[];
  readonly stylesheets: readonly string[];
}

export interface WebBundleAuditReport {
  readonly ok: boolean;
  readonly distDir: string;
  readonly initialJsChunks: readonly MeasuredAssetEntry[];
  readonly initialCssAssets: readonly MeasuredAssetEntry[];
  readonly totalInitialJsRawBytes: number;
  readonly totalInitialJsGzipBytes: number;
  readonly swPrecacheEntries: readonly MeasuredAssetEntry[];
  readonly totalSwPrecacheRawBytes: number;
  readonly totalSwPrecacheGzipBytes: number;
  readonly warnings: readonly string[];
  readonly violations: readonly string[];
}

function normalizeDistRelativePath(rawRef: string): string {
  return rawRef
    .trim()
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
}

function extractAttr(tag: string, attrName: string): string | null {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const match = regex.exec(tag);
  return match ? (match[1] ?? match[2] ?? null) : null;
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

/**
 * Extracts precache manifest URLs from Workbox-generated `sw.js`.
 */
export function extractSwPrecacheEntries(swJs: string): readonly string[] {
  const blockMatch = /precacheAndRoute\s*\(\s*\[([\s\S]*?)\]/m.exec(swJs);
  if (!blockMatch?.[1]) {
    return [];
  }
  const block = blockMatch[1];
  const urls: string[] = [];
  for (const objMatch of block.matchAll(/url\s*:\s*["']([^"']+)["']/g)) {
    if (objMatch[1]) {
      urls.push(normalizeDistRelativePath(objMatch[1]));
    }
  }
  if (urls.length === 0) {
    for (const strMatch of block.matchAll(/["']([^"']+\.[a-z0-9]+)["']/gi)) {
      if (strMatch[1]) {
        urls.push(normalizeDistRelativePath(strMatch[1]));
      }
    }
  }
  return urls;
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

export function auditWebBundleBudget(
  distDir: string,
  budget: BundleBudgetConfig = DEFAULT_BUNDLE_BUDGET,
): WebBundleAuditReport {
  const resolvedDist = resolve(distDir);
  const warnings: string[] = [];
  const violations: string[] = [];

  const indexHtmlPath = join(resolvedDist, "index.html");
  if (!existsSync(indexHtmlPath)) {
    return {
      ok: false,
      distDir: resolvedDist,
      initialJsChunks: [],
      initialCssAssets: [],
      totalInitialJsRawBytes: 0,
      totalInitialJsGzipBytes: 0,
      swPrecacheEntries: [],
      totalSwPrecacheRawBytes: 0,
      totalSwPrecacheGzipBytes: 0,
      warnings: [],
      violations: [`Missing built index.html at ${indexHtmlPath}. Run 'bun run build:web' first.`],
    };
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
        violations.push(
          `Forbidden route-only heavy chunk leaked into initial closure (${rel} matches ${forbidden}).`,
        );
      }
    }

    for (const advisory of ADVISORY_INITIAL_CHUNKS) {
      if (rel.includes(advisory)) {
        warnings.push(
          `Interactive feature chunk eagerly loaded in initial closure (${rel} matches ${advisory}); verify this is intentional.`,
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
    if (rel.includes("vendor-katex") || rel.includes("vendor-pdf") || rel.includes("vendor-graph")) {
      violations.push(`Forbidden heavy CSS leaked into initial index.html: ${rel}`);
    }
  }

  const totalInitialJsRawBytes = initialJsChunks.reduce((sum, item) => sum + item.rawBytes, 0);
  const totalInitialJsGzipBytes = initialJsChunks.reduce((sum, item) => sum + item.gzipBytes, 0);

  if (totalInitialJsRawBytes > budget.maxInitialJsRawBytes) {
    violations.push(
      `Initial JS raw size ${totalInitialJsRawBytes} B exceeds hard guardrail ${budget.maxInitialJsRawBytes} B.`,
    );
  } else if (
    budget.advisoryInitialJsRawBytes !== undefined &&
    totalInitialJsRawBytes > budget.advisoryInitialJsRawBytes
  ) {
    warnings.push(
      `Initial JS raw size ${totalInitialJsRawBytes} B exceeds advisory baseline ${budget.advisoryInitialJsRawBytes} B (non-blocking).`,
    );
  }

  if (totalInitialJsGzipBytes > budget.maxInitialJsGzipBytes) {
    violations.push(
      `Initial JS gzip size ${totalInitialJsGzipBytes} B exceeds hard guardrail ${budget.maxInitialJsGzipBytes} B.`,
    );
  } else if (
    budget.advisoryInitialJsGzipBytes !== undefined &&
    totalInitialJsGzipBytes > budget.advisoryInitialJsGzipBytes
  ) {
    warnings.push(
      `Initial JS gzip size ${totalInitialJsGzipBytes} B exceeds advisory baseline ${budget.advisoryInitialJsGzipBytes} B (non-blocking).`,
    );
  }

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

  if (swPrecacheEntries.length > budget.maxSwPrecacheEntries) {
    violations.push(
      `sw.js precache entry count ${swPrecacheEntries.length} exceeds hard guardrail ${budget.maxSwPrecacheEntries}.`,
    );
  } else if (
    budget.advisorySwPrecacheEntries !== undefined &&
    swPrecacheEntries.length > budget.advisorySwPrecacheEntries
  ) {
    warnings.push(
      `sw.js precache entry count ${swPrecacheEntries.length} exceeds advisory baseline ${budget.advisorySwPrecacheEntries} (non-blocking).`,
    );
  }

  if (totalSwPrecacheRawBytes > budget.maxSwPrecacheRawBytes) {
    violations.push(
      `sw.js precache raw size ${totalSwPrecacheRawBytes} B exceeds hard guardrail ${budget.maxSwPrecacheRawBytes} B.`,
    );
  } else if (
    budget.advisorySwPrecacheRawBytes !== undefined &&
    totalSwPrecacheRawBytes > budget.advisorySwPrecacheRawBytes
  ) {
    warnings.push(
      `sw.js precache raw size ${totalSwPrecacheRawBytes} B exceeds advisory baseline ${budget.advisorySwPrecacheRawBytes} B (non-blocking).`,
    );
  }

  if (totalSwPrecacheGzipBytes > budget.maxSwPrecacheGzipBytes) {
    violations.push(
      `sw.js precache gzip size ${totalSwPrecacheGzipBytes} B exceeds hard guardrail ${budget.maxSwPrecacheGzipBytes} B.`,
    );
  } else if (
    budget.advisorySwPrecacheGzipBytes !== undefined &&
    totalSwPrecacheGzipBytes > budget.advisorySwPrecacheGzipBytes
  ) {
    warnings.push(
      `sw.js precache gzip size ${totalSwPrecacheGzipBytes} B exceeds advisory baseline ${budget.advisorySwPrecacheGzipBytes} B (non-blocking).`,
    );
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

export function formatWebBundleReport(
  report: WebBundleAuditReport,
  budget: BundleBudgetConfig = DEFAULT_BUNDLE_BUDGET,
): string {
  const lines: string[] = [];
  lines.push(`Web Bundle & PWA Budget Audit (${report.distDir})`);
  lines.push("=".repeat(72));
  lines.push("Initial JS Closure (index.html entry + modulepreload):");
  for (const chunk of report.initialJsChunks) {
    lines.push(
      `  - ${chunk.file.padEnd(42)} raw=${String(chunk.rawBytes).padStart(8)} B (${(chunk.rawBytes / 1024).toFixed(2).padStart(7)} KiB) | gzip=${String(chunk.gzipBytes).padStart(7)} B (${(chunk.gzipBytes / 1024).toFixed(2).padStart(6)} KiB)`,
    );
  }
  const initialRawAdvisory =
    budget.advisoryInitialJsRawBytes !== undefined
      ? `advisory ${budget.advisoryInitialJsRawBytes} B / `
      : "";
  const initialGzipAdvisory =
    budget.advisoryInitialJsGzipBytes !== undefined
      ? `advisory ${budget.advisoryInitialJsGzipBytes} B / `
      : "";
  lines.push(
    `  TOTAL Initial JS: ${report.totalInitialJsRawBytes} B (${formatKiB(report.totalInitialJsRawBytes)}) [${initialRawAdvisory}guardrail ${budget.maxInitialJsRawBytes} B] | gzip: ${report.totalInitialJsGzipBytes} B (${formatKiB(report.totalInitialJsGzipBytes)}) [${initialGzipAdvisory}guardrail ${budget.maxInitialJsGzipBytes} B]`,
  );

  if (report.initialCssAssets.length > 0) {
    lines.push("Initial CSS:");
    for (const css of report.initialCssAssets) {
      lines.push(
        `  - ${css.file.padEnd(42)} raw=${String(css.rawBytes).padStart(8)} B (${(css.rawBytes / 1024).toFixed(2).padStart(7)} KiB) | gzip=${String(css.gzipBytes).padStart(7)} B (${(css.gzipBytes / 1024).toFixed(2).padStart(6)} KiB)`,
      );
    }
  }

  const swEntriesAdvisory =
    budget.advisorySwPrecacheEntries !== undefined
      ? `advisory <= ${budget.advisorySwPrecacheEntries}, `
      : "";
  const swRawAdvisory =
    budget.advisorySwPrecacheRawBytes !== undefined
      ? `advisory ${budget.advisorySwPrecacheRawBytes} B / `
      : "";
  const swGzipAdvisory =
    budget.advisorySwPrecacheGzipBytes !== undefined
      ? `advisory ${budget.advisorySwPrecacheGzipBytes} B / `
      : "";
  lines.push(
    `PWA sw.js Precache: ${report.swPrecacheEntries.length} entries (${swEntriesAdvisory}guardrail <= ${budget.maxSwPrecacheEntries}), raw=${report.totalSwPrecacheRawBytes} B (${formatKiB(report.totalSwPrecacheRawBytes)}) [${swRawAdvisory}guardrail ${budget.maxSwPrecacheRawBytes} B] | gzip=${report.totalSwPrecacheGzipBytes} B (${formatKiB(report.totalSwPrecacheGzipBytes)}) [${swGzipAdvisory}guardrail ${budget.maxSwPrecacheGzipBytes} B]`,
  );

  if (report.warnings.length > 0) {
    lines.push("");
    lines.push("ADVISORY WARNINGS (non-blocking — update advisory baseline if intentional):");
    for (const w of report.warnings) {
      lines.push(`  [WARN] ${w}`);
    }
  }

  if (report.violations.length > 0) {
    lines.push("");
    lines.push("VIOLATIONS (hard accident guardrails):");
    for (const v of report.violations) {
      lines.push(`  [FAIL] ${v}`);
    }
  } else {
    lines.push("");
    lines.push(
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
