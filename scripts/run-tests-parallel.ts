import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { relative, resolve } from "node:path";
import { REPO_ROOT, reportAndExitIfFailed, runCommandStep, runParallelSteps } from "./lib/exec-parallel.ts";

const TEST_ROOTS = ["packages", "apps", "scripts"] as const;
const TEST_FILE_RE = /\.test\.(?:ts|tsx)$/;
const IGNORED_DIRS = new Set(["node_modules", "dist", ".git", "test-results", ".next", "build"]);

/**
 * Latency-asserting benchmark test that should run alone after parallel shards
 * so concurrent CPU/GC load never introduces false p95 latency spikes.
 */
const ISOLATED_CPU_SENSITIVE_TESTS = new Set(["apps/server/src/perf-1000-docs.test.ts"]);

/** Estimated durations (ms) so longest-processing-time-first sharding balances workers cleanly. */
const KNOWN_WEIGHT_MS: Readonly<Record<string, number>> = {
  "packages/db/src/repositories/sqlite/tx-concurrency-fuzz.test.ts": 6840,
  "packages/editor/src/outline/outline-editor/pr10-outline-sync.test.tsx": 2830,
  "apps/server/src/pagination-filter-pushdown.test.ts": 2610,
  "apps/web/src/features/docs/PresentationModal.test.tsx": 2260,
  "apps/web/src/features/docs/outlineBatchChunkRecovery.test.tsx": 1750,
  "apps/server/src/service-layer-decomposition.test.ts": 1710,
  "packages/editor/src/core/blocks/artifact-block.test.tsx": 1610,
  "apps/web/src/features/tasks/tasks-v5.test.tsx": 1550,
  "apps/web/src/features/docs/useDocumentDraftAndAutosave.test.tsx": 1470,
  "apps/web/src/features/library/LibraryPowerTable.perf.test.tsx": 1440,
  "packages/editor/src/outline/outline-editor/outline-regressions.test.tsx": 1380,
  "apps/server/src/semantic-rag-yjs-sync.test.ts": 1350,
  "apps/server/src/pr06-security-hardening.test.ts": 1280,
  "apps/server/src/wake-routing.test.ts": 1210,
};

/** Fallback weights by directory so SQLite/JSDOM suites distribute evenly across shards. */
function estimateWeightMs(file: string): number {
  const exact = KNOWN_WEIGHT_MS[file];
  if (exact !== undefined) return exact;
  if (file.startsWith("apps/server/")) return 1000;
  if (file.startsWith("apps/web/") || file.startsWith("packages/db/")) return 900;
  if (file.startsWith("packages/editor/")) return 800;
  return 250;
}

function collectTestFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(full, out);
    } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
      out.push(relative(REPO_ROOT, full).replace(/\\/g, "/"));
    }
  }
}

function parseSummaryCounts(output: string): { passed: number; failed: number; files: number } {
  let passed = 0;
  let failed = 0;
  let files = 0;
  for (const m of output.matchAll(/^\s*(\d+)\s+pass$/gm)) {
    passed += Number(m[1] ?? 0);
  }
  for (const m of output.matchAll(/^\s*(\d+)\s+fail$/gm)) {
    failed += Number(m[1] ?? 0);
  }
  for (const m of output.matchAll(/Ran \d+ tests across (\d+) files?\./g)) {
    files += Number(m[1] ?? 0);
  }
  return { passed, failed, files };
}

const rawArgs = process.argv.slice(2);
const sequentialFlag = rawArgs.includes("--sequential");
const forwardedArgs = rawArgs.filter((arg) => arg !== "--sequential");

if (sequentialFlag || forwardedArgs.length > 0) {
  const res = await runCommandStep({
    label: "bun test",
    cmd: ["bun", "test", ...forwardedArgs],
    inheritOutput: true,
  });
  process.exit(res.exitCode);
}

const allFiles: string[] = [];
for (const rootDir of TEST_ROOTS) {
  collectTestFiles(resolve(REPO_ROOT, rootDir), allFiles);
}
allFiles.sort();

const isolatedFiles = allFiles.filter((file) => ISOLATED_CPU_SENSITIVE_TESTS.has(file));
const parallelFiles = allFiles.filter((file) => !ISOLATED_CPU_SENSITIVE_TESTS.has(file));

const overrideWorkers = process.env.INKADE_TEST_WORKERS
  ? Number.parseInt(process.env.INKADE_TEST_WORKERS, 10)
  : Number.NaN;
const workerCount =
  Number.isFinite(overrideWorkers) && overrideWorkers >= 1
    ? Math.min(overrideWorkers, parallelFiles.length || 1)
    : Math.min(6, Math.max(2, Math.floor(availableParallelism() / 2)));

const buckets: Array<{ files: string[]; loadMs: number }> = Array.from(
  { length: workerCount },
  () => ({ files: [], loadMs: 0 }),
);

const sortedByWeight = [...parallelFiles].sort(
  (a, b) => estimateWeightMs(b) - estimateWeightMs(a) || a.localeCompare(b),
);

for (const file of sortedByWeight) {
  let lightest = buckets[0]!;
  for (const bucket of buckets) {
    if (bucket.loadMs < lightest.loadMs) {
      lightest = bucket;
    }
  }
  lightest.files.push(file);
  lightest.loadMs += estimateWeightMs(file);
}

const startedAt = performance.now();
const phaseAResults = await runParallelSteps(
  buckets
    .filter((b) => b.files.length > 0)
    .map((bucket, idx) => ({
      label: `shard-${idx + 1} (${bucket.files.length} files)`,
      cmd: ["bun", "test", ...bucket.files],
    })),
);

const phaseBResults =
  isolatedFiles.length > 0
    ? await runParallelSteps(
        isolatedFiles.map((file) => ({
          label: `isolated: ${file}`,
          cmd: ["bun", "test", file],
        })),
        { maxConcurrency: 1 },
      )
    : [];

const allResults = [...phaseAResults, ...phaseBResults];
let totalPassed = 0;
let totalFailed = 0;
let totalFiles = 0;
for (const r of allResults) {
  const counts = parseSummaryCounts(`${r.stdout}\n${r.stderr}`);
  totalPassed += counts.passed;
  totalFailed += counts.failed;
  totalFiles += counts.files;
}

const wallSec = ((performance.now() - startedAt) / 1000).toFixed(2);
const banner = `[test] ${totalPassed} pass, ${totalFailed} fail across ${totalFiles}/${allFiles.length} files in ${wallSec}s (${workerCount} parallel shards + ${isolatedFiles.length} isolated)`;
reportAndExitIfFailed(allResults, banner);
if (totalFiles !== allFiles.length) {
  console.error(`[test] Expected ${allFiles.length} test files, but executed ${totalFiles}.`);
  process.exit(1);
}
