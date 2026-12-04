import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

export const FORBIDDEN_INITIAL_CHUNKS = [
  "vendor-mermaid",
  "vendor-tiptap",
  "vendor-katex",
  "vendor-tokenizer",
  "vendor-calendar",
  "vendor-temporal",
  "vendor-graph",
  "vendor-pdf",
] as const;

export const FORBIDDEN_PRECACHE_PATTERNS: readonly RegExp[] = [
  /vendor-mermaid/i,
  /vendor-tiptap/i,
  /vendor-katex/i,
  /vendor-tokenizer/i,
  /vendor-calendar/i,
  /vendor-temporal/i,
  /vendor-graph/i,
  /vendor-pdf/i,
  /vendor-markdown/i,
  /vendor-structured/i,
  /vendor-shiki-/i,
  /pdf\.worker/i,
  /KaTeX_.*\.woff2$/i,
];

export interface BundleBudgetConfig {
  /** Measured initial JS floor (~2.15 MB raw / ~647 KB gzip) + 5% regression headroom. */
  readonly maxInitialJsRawBytes: number;
  readonly maxInitialJsGzipBytes: number;
  /** Measured App Shell SW precache floor (incl. Control UI + 10 skins CSS, ~3.21 MB raw / ~944 KB gzip) + 5% regression headroom. */
  readonly maxSwPrecacheRawBytes: number;
  readonly maxSwPrecacheGzipBytes: number;
  readonly maxSwPrecacheEntries: number;
}

export const DEFAULT_BUNDLE_BUDGET: BundleBudgetConfig = {
  maxInitialJsRawBytes: Math.ceil(2_175_000 * 1.05), // 2,283,750 B (~2.18 MiB)
  maxInitialJsGzipBytes: Math.ceil(658_000 * 1.05), // 690,900 B (~675 KiB)
  maxSwPrecacheRawBytes: Math.ceil(3_215_000 * 1.05), // 3,375,750 B (~3.22 MiB)
  maxSwPrecacheGzipBytes: Math.ceil(950_000 * 1.05), // 997,500 B (~974 KiB)
  maxSwPrecacheEntries: 25,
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
          `Forbidden heavy vendor chunk leaked into initial closure (${rel} matches ${forbidden}).`,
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
      `Initial JS raw size ${totalInitialJsRawBytes} B exceeds budget ${budget.maxInitialJsRawBytes} B.`,
    );
  }
  if (totalInitialJsGzipBytes > budget.maxInitialJsGzipBytes) {
    violations.push(
      `Initial JS gzip size ${totalInitialJsGzipBytes} B exceeds budget ${budget.maxInitialJsGzipBytes} B.`,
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
          violations.push(`Forbidden heavy chunk in sw.js precache manifest: ${url}`);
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
      `sw.js precache entry count ${swPrecacheEntries.length} exceeds budget ${budget.maxSwPrecacheEntries}.`,
    );
  }
  if (totalSwPrecacheRawBytes > budget.maxSwPrecacheRawBytes) {
    violations.push(
      `sw.js precache raw size ${totalSwPrecacheRawBytes} B exceeds budget ${budget.maxSwPrecacheRawBytes} B.`,
    );
  }
  if (totalSwPrecacheGzipBytes > budget.maxSwPrecacheGzipBytes) {
    violations.push(
      `sw.js precache gzip size ${totalSwPrecacheGzipBytes} B exceeds budget ${budget.maxSwPrecacheGzipBytes} B.`,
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
  lines.push(
    `  TOTAL Initial JS: ${report.totalInitialJsRawBytes} B (${formatKiB(report.totalInitialJsRawBytes)}) / budget ${budget.maxInitialJsRawBytes} B | gzip: ${report.totalInitialJsGzipBytes} B (${formatKiB(report.totalInitialJsGzipBytes)}) / budget ${budget.maxInitialJsGzipBytes} B`,
  );

  if (report.initialCssAssets.length > 0) {
    lines.push("Initial CSS:");
    for (const css of report.initialCssAssets) {
      lines.push(
        `  - ${css.file.padEnd(42)} raw=${String(css.rawBytes).padStart(8)} B (${(css.rawBytes / 1024).toFixed(2).padStart(7)} KiB) | gzip=${String(css.gzipBytes).padStart(7)} B (${(css.gzipBytes / 1024).toFixed(2).padStart(6)} KiB)`,
      );
    }
  }

  lines.push(
    `PWA sw.js Precache: ${report.swPrecacheEntries.length} entries (budget <= ${budget.maxSwPrecacheEntries}), raw=${report.totalSwPrecacheRawBytes} B (${formatKiB(report.totalSwPrecacheRawBytes)}) / budget ${budget.maxSwPrecacheRawBytes} B | gzip=${report.totalSwPrecacheGzipBytes} B (${formatKiB(report.totalSwPrecacheGzipBytes)})`,
  );

  if (report.violations.length > 0) {
    lines.push("");
    lines.push("VIOLATIONS:");
    for (const v of report.violations) {
      lines.push(`  [FAIL] ${v}`);
    }
  } else {
    lines.push("");
    lines.push("RESULT: PASS (0 forbidden leaks, within locked bundle & PWA budgets)");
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
