import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

export interface CoverageThreshold {
  readonly prefix: string;
  readonly minLinePct: number;
}

export interface CoverageBucketResult {
  readonly prefix: string;
  readonly linesHit: number;
  readonly linesFound: number;
  readonly linePct: number;
  readonly minLinePct: number;
  readonly passed: boolean;
}

/**
 * Tiered LCOV line-coverage ratchet floors for high-leverage domain, DB, security,
 * clipper, SDK, Web core/editor/task/shell, and mobile core modules
 * (intentionally excludes static JSX presentation shells).
 */
export const DEFAULT_COVERAGE_THRESHOLDS: readonly CoverageThreshold[] = [
  { prefix: "packages/core/src/", minLinePct: 85 },
  { prefix: "packages/db/src/repositories/", minLinePct: 85 },
  { prefix: "apps/server/src/auth/", minLinePct: 85 },
  { prefix: "apps/server/src/mcp/", minLinePct: 80 },
  { prefix: "apps/server/src/realtime/", minLinePct: 85 },
  { prefix: "packages/clipper-core/src/", minLinePct: 80 },
  { prefix: "apps/mobile/app/", minLinePct: 85 },
  { prefix: "apps/mobile/src/storage/", minLinePct: 84 },
  { prefix: "apps/mobile/src/theme/", minLinePct: 90 },
  { prefix: "apps/mobile/src/", minLinePct: 70 },
  { prefix: "packages/sync-engine/src/core/", minLinePct: 75 },
  { prefix: "packages/sdk/src/", minLinePct: 76 },
  { prefix: "apps/web/src/lib/", minLinePct: 66 },
  { prefix: "apps/web/src/features/mobile-editor/", minLinePct: 74 },
  { prefix: "apps/web/src/features/tasks/", minLinePct: 55 },
  { prefix: "apps/web/src/features/shell/", minLinePct: 65 },
];

export function auditLcovRatchet(
  lcovText: string,
  thresholds: readonly CoverageThreshold[] = DEFAULT_COVERAGE_THRESHOLDS,
): { readonly results: readonly CoverageBucketResult[]; readonly passed: boolean } {
  const counts = new Map<string, { hit: number; found: number }>();
  for (const t of thresholds) {
    counts.set(t.prefix, { hit: 0, found: 0 });
  }

  let currentSf: string | null = null;
  let lf = 0;
  let lh = 0;

  for (const rawLine of lcovText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("SF:")) {
      currentSf = line.slice(3).trim().replace(/\\/g, "/");
      lf = 0;
      lh = 0;
    } else if (line.startsWith("LF:")) {
      lf = Number.parseInt(line.slice(3), 10) || 0;
    } else if (line.startsWith("LH:")) {
      lh = Number.parseInt(line.slice(3), 10) || 0;
    } else if (line === "end_of_record" && currentSf) {
      for (const t of thresholds) {
        if (currentSf.startsWith(t.prefix)) {
          const bucket = counts.get(t.prefix)!;
          bucket.hit += lh;
          bucket.found += lf;
        }
      }
      currentSf = null;
    }
  }

  const results: CoverageBucketResult[] = thresholds.map((t) => {
    const bucket = counts.get(t.prefix)!;
    const linePct =
      bucket.found > 0 ? Number(((bucket.hit / bucket.found) * 100).toFixed(2)) : 0;
    return {
      prefix: t.prefix,
      linesHit: bucket.hit,
      linesFound: bucket.found,
      linePct,
      minLinePct: t.minLinePct,
      passed: bucket.found > 0 && linePct >= t.minLinePct,
    };
  });

  return {
    results,
    passed: results.every((r) => r.passed),
  };
}

if (import.meta.main) {
  const lcovPath = resolve(REPO_ROOT, process.argv[2] ?? "coverage/lcov.info");
  if (!existsSync(lcovPath)) {
    console.error(
      `[check:coverage] Missing LCOV report at ${lcovPath}. Run "bun run test --coverage" first.`,
    );
    process.exit(1);
  }
  const { results, passed } = auditLcovRatchet(readFileSync(lcovPath, "utf8"));
  for (const r of results) {
    const status = r.passed ? "PASS" : "FAIL";
    console.log(
      `  [${status}] ${r.prefix.padEnd(38)} ${String(r.linesHit).padStart(5)}/${String(r.linesFound).padStart(5)} (${r.linePct.toFixed(2)}% >= ${r.minLinePct}%)`,
    );
  }
  if (!passed) {
    console.error("[check:coverage] FAIL: One or more core modules fell below coverage ratchet floor.");
    process.exit(1);
  }
  console.log(`[check:coverage] PASS: All ${results.length} core coverage ratchet baselines satisfied.`);
}
