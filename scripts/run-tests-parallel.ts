import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { REPO_ROOT, reportAndExitIfFailed, runCommandStep, runParallelSteps } from "./lib/exec-parallel.ts";

const TEST_ROOTS = ["packages", "apps", "scripts"] as const;
const TEST_FILE_RE = /\.test\.(?:ts|tsx)$/;
const IGNORED_DIRS = new Set(["node_modules", "dist", ".git", "test-results", ".next", "build", "coverage"]);
const TIMINGS_CACHE_PATH = resolve(REPO_ROOT, "node_modules/.cache/inkade-test-timings.json");
const COVERAGE_OUTPUT_DIR = resolve(REPO_ROOT, "coverage");
const EMA_ALPHA = 0.35;

/**
 * Latency-asserting / CPU-sensitive performance tests run serially in Phase B after parallel shards
 * so concurrent CPU/GC load never introduces false latency spikes.
 */
const ISOLATED_PERF_PATTERNS = [
  /\.perf\.test\.(?:ts|tsx)$/,
  /(?:^|\/)(?:perf-1000-docs|outline-perf|reader-perf)\.test\.(?:ts|tsx)$/,
];

function isIsolatedCpuSensitiveTest(file: string): boolean {
  return ISOLATED_PERF_PATTERNS.some((re) => re.test(file));
}

function loadTimingCache(): Record<string, number> {
  if (!existsSync(TIMINGS_CACHE_PATH)) return {};
  try {
    const parsed = JSON.parse(readFileSync(TIMINGS_CACHE_PATH, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v) && v > 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveTimingCache(cache: Readonly<Record<string, number>>): void {
  try {
    mkdirSync(dirname(TIMINGS_CACHE_PATH), { recursive: true });
    writeFileSync(TIMINGS_CACHE_PATH, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
  } catch {
    // Non-fatal if cache directory is read-only.
  }
}

/** Fallback weights by directory on cold cache before per-file JUnit EMA timings are recorded. */
function estimateWeightMs(file: string, timingCache: Readonly<Record<string, number>>): number {
  const cached = timingCache[file];
  if (cached !== undefined && cached > 0) return cached;
  if (file.startsWith("apps/server/")) return 1000;
  if (file.startsWith("apps/web/") || file.startsWith("packages/db/")) return 900;
  if (file.startsWith("packages/editor/")) return 800;
  return 250;
}

function collectTestFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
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

const ANSI_ESCAPE_RE = /\x1B\[[0-?]*[ -/]*[@-~]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

function parseStdoutSummaryCounts(output: string): {
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly files: number;
} {
  const clean = stripAnsi(output);
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let files = 0;
  for (const m of clean.matchAll(/^\s*(\d+)\s+pass$/gm)) {
    passed += Number(m[1] ?? 0);
  }
  for (const m of clean.matchAll(/^\s*(\d+)\s+fail$/gm)) {
    failed += Number(m[1] ?? 0);
  }
  for (const m of clean.matchAll(/^\s*(\d+)\s+(?:skip|todo)$/gm)) {
    skipped += Number(m[1] ?? 0);
  }
  for (const m of clean.matchAll(/Ran \d+ tests across (\d+) files?\./g)) {
    files += Number(m[1] ?? 0);
  }
  return { passed, failed, skipped, files };
}

interface ParsedJunit {
  readonly tests: number;
  readonly failures: number;
  readonly skipped: number;
  readonly files: ReadonlySet<string>;
  readonly fileDurationsMs: ReadonlyMap<string, number>;
}

function parseAttr(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return match?.[1];
}

function parseJunitXml(xml: string): ParsedJunit {
  const rootMatch = /<testsuites\b[^>]*>/.exec(xml);
  const tests = Number(parseAttr(rootMatch?.[0] ?? "", "tests") ?? 0);
  const failures = Number(parseAttr(rootMatch?.[0] ?? "", "failures") ?? 0);
  const skipped = Number(parseAttr(rootMatch?.[0] ?? "", "skipped") ?? 0);

  const files = new Set<string>();
  const fileDurationsMs = new Map<string, number>();

  for (const m of xml.matchAll(/<testsuite\b[^>]*>/g)) {
    const file = parseAttr(m[0], "file");
    if (file) {
      files.add(file.replace(/\\/g, "/"));
    }
  }

  for (const m of xml.matchAll(/<testcase\b[^>]*>/g)) {
    const file = parseAttr(m[0], "file")?.replace(/\\/g, "/");
    const timeSec = Number(parseAttr(m[0], "time") ?? 0);
    if (file) {
      files.add(file);
      const prev = fileDurationsMs.get(file) ?? 0;
      fileDurationsMs.set(file, prev + (Number.isFinite(timeSec) ? timeSec * 1000 : 0));
    }
  }

  return { tests, failures, skipped, files, fileDurationsMs };
}

interface LcovFileRecord {
  readonly fnLines: Map<string, number>;
  readonly fnHits: Map<string, number>;
  readonly daHits: Map<number, number>;
  readonly brdaHits: Map<string, number>;
}

function mergeLcovFiles(lcovPaths: readonly string[], destPath: string): number {
  const files = new Map<string, LcovFileRecord>();

  for (const p of lcovPaths) {
    if (!existsSync(p)) continue;
    const raw = readFileSync(p, "utf8");
    let currentSf: string | null = null;
    let rec: LcovFileRecord | null = null;

    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith("SF:")) {
        currentSf = line.slice(3).trim();
        let existing = files.get(currentSf);
        if (!existing) {
          existing = {
            fnLines: new Map(),
            fnHits: new Map(),
            daHits: new Map(),
            brdaHits: new Map(),
          };
          files.set(currentSf, existing);
        }
        rec = existing;
      } else if (line === "end_of_record") {
        currentSf = null;
        rec = null;
      } else if (!rec || !currentSf) {
        continue;
      } else if (line.startsWith("FN:")) {
        const rest = line.slice(3);
        const comma = rest.indexOf(",");
        if (comma > 0) {
          const lineNo = Number(rest.slice(0, comma));
          const fnName = rest.slice(comma + 1);
          if (Number.isFinite(lineNo)) rec.fnLines.set(fnName, lineNo);
        }
      } else if (line.startsWith("FNDA:")) {
        const rest = line.slice(5);
        const comma = rest.indexOf(",");
        if (comma > 0) {
          const hits = Number(rest.slice(0, comma));
          const fnName = rest.slice(comma + 1);
          if (Number.isFinite(hits)) {
            rec.fnHits.set(fnName, (rec.fnHits.get(fnName) ?? 0) + hits);
          }
        }
      } else if (line.startsWith("DA:")) {
        const parts = line.slice(3).split(",");
        const lineNo = Number(parts[0]);
        const hits = Number(parts[1]);
        if (Number.isFinite(lineNo) && Number.isFinite(hits)) {
          rec.daHits.set(lineNo, (rec.daHits.get(lineNo) ?? 0) + hits);
        }
      } else if (line.startsWith("BRDA:")) {
        const parts = line.slice(5).split(",");
        if (parts.length >= 4) {
          const key = `${parts[0]},${parts[1]},${parts[2]}`;
          const hits = parts[3] === "-" ? 0 : Number(parts[3]);
          rec.brdaHits.set(key, (rec.brdaHits.get(key) ?? 0) + (Number.isFinite(hits) ? hits : 0));
        }
      }
    }
  }

  const outLines: string[] = [];
  for (const [sf, rec] of [...files.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    outLines.push("TN:");
    outLines.push(`SF:${sf}`);
    for (const [fnName, lineNo] of rec.fnLines) {
      outLines.push(`FN:${lineNo},${fnName}`);
    }
    let fnh = 0;
    for (const [fnName, hits] of rec.fnHits) {
      if (hits > 0) fnh += 1;
      outLines.push(`FNDA:${hits},${fnName}`);
    }
    if (rec.fnLines.size > 0 || rec.fnHits.size > 0) {
      outLines.push(`FNF:${Math.max(rec.fnLines.size, rec.fnHits.size)}`);
      outLines.push(`FNH:${fnh}`);
    }
    let brh = 0;
    for (const [key, hits] of rec.brdaHits) {
      if (hits > 0) brh += 1;
      outLines.push(`BRDA:${key},${hits}`);
    }
    if (rec.brdaHits.size > 0) {
      outLines.push(`BRF:${rec.brdaHits.size}`);
      outLines.push(`BRH:${brh}`);
    }
    let lh = 0;
    for (const [lineNo, hits] of [...rec.daHits.entries()].sort((a, b) => a[0] - b[0])) {
      if (hits > 0) lh += 1;
      outLines.push(`DA:${lineNo},${hits}`);
    }
    outLines.push(`LF:${rec.daHits.size}`);
    outLines.push(`LH:${lh}`);
    outLines.push("end_of_record");
  }

  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, `${outLines.join("\n")}\n`, "utf8");
  return files.size;
}

const FLAGS_WITH_VALUE = new Set([
  "-t",
  "--test-name-pattern",
  "--timeout",
  "--seed",
  "--rerun-each",
  "--bail",
  "--max-concurrency",
  "--coverage-dir",
  "--coverage-reporter",
  "--reporter",
  "--reporter-outfile",
]);

interface ParsedCli {
  readonly sequential: boolean;
  readonly coverage: boolean;
  readonly hasPositionalTargets: boolean;
  readonly hasFilterPattern: boolean;
  readonly forwardedFlags: readonly string[];
  readonly rawPassthrough: readonly string[];
}

function parseCliArgs(argv: readonly string[]): ParsedCli {
  let sequential = false;
  let coverage = false;
  let hasPositionalTargets = false;
  let hasFilterPattern = false;
  const forwardedFlags: string[] = [];
  const rawPassthrough: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--sequential") {
      sequential = true;
      continue;
    }
    rawPassthrough.push(arg);

    if (arg === "--coverage") {
      coverage = true;
      continue;
    }
    if (arg === "--coverage-dir" || arg === "--coverage-reporter") {
      // Handled per shard when sharding, or passed raw in sequential mode.
      if (argv[i + 1] && !argv[i + 1]!.startsWith("-")) {
        rawPassthrough.push(argv[i + 1]!);
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("--coverage-dir=") || arg.startsWith("--coverage-reporter=")) {
      continue;
    }

    if (arg.startsWith("-")) {
      forwardedFlags.push(arg);
      if (arg === "-t" || arg === "--test-name-pattern" || arg.startsWith("--test-name-pattern=")) {
        hasFilterPattern = true;
      }
      if (FLAGS_WITH_VALUE.has(arg) && argv[i + 1] && !argv[i + 1]!.startsWith("-")) {
        // `--bail` can be boolean or numeric (`--bail=1` / `--bail 1`)
        if (arg !== "--bail" || /^\d+$/.test(argv[i + 1]!)) {
          forwardedFlags.push(argv[i + 1]!);
          rawPassthrough.push(argv[i + 1]!);
          i += 1;
        }
      }
    } else {
      hasPositionalTargets = true;
    }
  }

  return {
    sequential,
    coverage,
    hasPositionalTargets,
    hasFilterPattern,
    forwardedFlags,
    rawPassthrough,
  };
}

const cli = parseCliArgs(process.argv.slice(2));

if (cli.sequential || cli.hasPositionalTargets) {
  const res = await runCommandStep({
    label: "bun test",
    cmd: ["bun", "test", ...cli.rawPassthrough],
    inheritOutput: true,
  });
  process.exit(res.exitCode);
}

const allFiles: string[] = [];
for (const rootDir of TEST_ROOTS) {
  collectTestFiles(resolve(REPO_ROOT, rootDir), allFiles);
}
allFiles.sort();

const isolatedFiles = allFiles.filter((file) => isIsolatedCpuSensitiveTest(file));
const parallelFiles = allFiles.filter((file) => !isIsolatedCpuSensitiveTest(file));

const overrideWorkers = process.env.INKADE_TEST_WORKERS
  ? Number.parseInt(process.env.INKADE_TEST_WORKERS, 10)
  : Number.NaN;
const workerCount =
  Number.isFinite(overrideWorkers) && overrideWorkers >= 1
    ? Math.min(overrideWorkers, parallelFiles.length || 1)
    : Math.min(6, Math.max(2, Math.floor(availableParallelism() / 2)));

const timingCache = loadTimingCache();
const buckets: Array<{ files: string[]; loadMs: number }> = Array.from(
  { length: workerCount },
  () => ({ files: [], loadMs: 0 }),
);

const sortedByWeight = [...parallelFiles].sort(
  (a, b) => estimateWeightMs(b, timingCache) - estimateWeightMs(a, timingCache) || a.localeCompare(b),
);

for (const file of sortedByWeight) {
  let lightest = buckets[0]!;
  for (const bucket of buckets) {
    if (bucket.loadMs < lightest.loadMs) {
      lightest = bucket;
    }
  }
  lightest.files.push(file);
  lightest.loadMs += estimateWeightMs(file, timingCache);
}

const runTempDir = mkdtempSync(join(tmpdir(), "inkade-test-run-"));
const junitFiles: string[] = [];
const lcovFiles: string[] = [];

function buildShardCmd(
  shardId: string,
  files: readonly string[],
  options?: { readonly disableCoverage?: boolean | undefined },
): string[] {
  const junitPath = join(runTempDir, `${shardId}.junit.xml`);
  junitFiles.push(junitPath);
  const cmd = [
    "bun",
    "test",
    ...cli.forwardedFlags,
    "--reporter=junit",
    `--reporter-outfile=${junitPath}`,
  ];
  if (cli.coverage && !options?.disableCoverage) {
    const covDir = join(runTempDir, `cov-${shardId}`);
    lcovFiles.push(join(covDir, "lcov.info"));
    cmd.push("--coverage", "--coverage-reporter=lcov", `--coverage-dir=${covDir}`);
  }
  cmd.push(...files);
  return cmd;
}

const startedAt = performance.now();
try {
  const phaseAResults = await runParallelSteps(
    buckets
      .filter((b) => b.files.length > 0)
      .map((bucket, idx) => ({
        label: `shard-${idx + 1} (${bucket.files.length} files)`,
        cmd: buildShardCmd(`shard-${idx + 1}`, bucket.files),
      })),
  );

  const phaseBResults =
    isolatedFiles.length > 0
      ? await runParallelSteps(
          isolatedFiles.map((file, idx) => ({
            label: `isolated: ${file}`,
            cmd: buildShardCmd(`isolated-${idx + 1}`, [file], { disableCoverage: true }),
          })),
          { maxConcurrency: 1 },
        )
      : [];

  const allResults = [...phaseAResults, ...phaseBResults];
  let totalPassed = 0;
  let totalFailed = 0;
  let totalSkipped = 0;
  const executedFiles = new Set<string>();
  const updatedTimings: Record<string, number> = { ...timingCache };

  let parsedJunitCount = 0;
  for (const junitPath of junitFiles) {
    if (!existsSync(junitPath)) continue;
    const parsed = parseJunitXml(readFileSync(junitPath, "utf8"));
    parsedJunitCount += 1;
    totalFailed += parsed.failures;
    totalSkipped += parsed.skipped;
    totalPassed += Math.max(0, parsed.tests - parsed.failures - parsed.skipped);
    for (const f of parsed.files) {
      executedFiles.add(f);
    }
    for (const [f, ms] of parsed.fileDurationsMs) {
      if (ms > 0) {
        const prev = updatedTimings[f];
        updatedTimings[f] = prev !== undefined
          ? Math.round(prev * (1 - EMA_ALPHA) + ms * EMA_ALPHA)
          : Math.max(10, Math.round(ms));
      }
    }
  }

  let totalFiles = executedFiles.size;
  if (parsedJunitCount === 0) {
    for (const r of allResults) {
      const counts = parseStdoutSummaryCounts(`${r.stdout}\n${r.stderr}`);
      totalPassed += counts.passed;
      totalFailed += counts.failed;
      totalSkipped += counts.skipped;
      totalFiles += counts.files;
    }
  }

  if (allResults.every((r) => r.exitCode === 0) && !cli.hasFilterPattern) {
    saveTimingCache(updatedTimings);
  }

  let coverageSuffix = "";
  if (cli.coverage) {
    const lcovDest = join(COVERAGE_OUTPUT_DIR, "lcov.info");
    const covFileCount = mergeLcovFiles(lcovFiles, lcovDest);
    coverageSuffix = ` | LCOV merged (${covFileCount} source files -> coverage/lcov.info)`;
  }

  const wallSec = ((performance.now() - startedAt) / 1000).toFixed(2);
  const skipTag = totalSkipped > 0 ? `, ${totalSkipped} skip` : "";
  const banner =
    `[test] ${totalPassed} pass, ${totalFailed} fail${skipTag} across ${totalFiles}/${allFiles.length} files in ${wallSec}s ` +
    `(${workerCount} parallel shards + ${isolatedFiles.length} isolated)${coverageSuffix}`;
  reportAndExitIfFailed(allResults, banner);

  if (!cli.hasFilterPattern && totalFiles !== allFiles.length) {
    console.error(`[test] Expected ${allFiles.length} test files, but executed ${totalFiles}.`);
    process.exit(1);
  }
  if (process.env.CI && totalSkipped > 0) {
    console.error(`[test] CI forbids skipped/todo tests (found ${totalSkipped}).`);
    process.exit(1);
  }
} finally {
  rmSync(runTempDir, { recursive: true, force: true });
}
