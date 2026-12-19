/**
 * Shared chunk classification policy aligned with `apps/web/vite.config.ts` manualChunks.
 *
 * Purely route-only engines (`vendor-mermaid`, `vendor-katex`, `vendor-tokenizer`,
 * `vendor-graph`, `vendor-pdf`, `vendor-shiki-*`) stay in FORBIDDEN lists so static
 * leaks into `index.html` or `sw.js` precache fail CI; interactive editors/calendars
 * emit non-blocking `[WARN]` advisories instead.
 */

export const FORBIDDEN_INITIAL_CHUNKS = [
  "vendor-mermaid",
  "vendor-katex",
  "vendor-tokenizer",
  "vendor-graph",
  "vendor-pdf",
  "icon-pack-solar-duotone",
  "icon-pack-lucide",
  "icon-pack-phosphor",
  "icon-pack-pixel",
] as const;

export const FORBIDDEN_INITIAL_CSS_CHUNKS = [
  "vendor-katex",
  "vendor-pdf",
  "vendor-graph",
] as const;

export const FORBIDDEN_INITIAL_JS_CONTENT_PATTERNS: readonly RegExp[] = [
  /SQLiteESMFactory/,
  /OPFSCoopSyncVFS/,
  /IDBBatchAtomicVFS/,
  /@journeyapps\/wa-sqlite/,
];

/** Patterns that must never leak into lightweight sync/SQLite Web Worker bundles (Wave 0d). */
export const FORBIDDEN_WORKER_JS_CONTENT_PATTERNS: readonly RegExp[] = [
  /ZodError/,
  /\bzod\/v[34]\b/,
  /_zod\b/,
];
export const REQUIRED_SYNC_WORKERS = ["sync-sqlite.worker", "wa-sqlite-worker"] as const;
// Per entry, deduplicated JS including both lazy VFS paths. WASM is not JavaScript.
export const MAX_SYNC_WORKER_CLOSURE_BYTES = 256 * 1024;
export const MAX_SYNC_WORKER_RAW_BYTES = 128 * 1024;

export const ADVISORY_INITIAL_CHUNKS = [
  "vendor-tiptap",
  "vendor-calendar",
  "vendor-temporal",
] as const;

export const FORBIDDEN_PRECACHE_PATTERNS: readonly RegExp[] = [
  /vendor-mermaid/i,
  /vendor-katex/i,
  /vendor-tokenizer/i,
  /vendor-graph/i,
  /vendor-pdf/i,
  /vendor-shiki-/i,
  /icon-pack-/i,
  /pdf\.worker/i,
  /KaTeX_.*\.woff2$/i,
];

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

