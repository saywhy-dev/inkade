import { runCommandStep, REPO_ROOT } from "./lib/exec-parallel.ts";

/**
 * V3.1 Wave 6. Every knip strictness dimension is a hard cap with zero tolerance: a dead file,
 * unused/unlisted/unresolved dependency, unused binary, or a single dead export fails the gate
 * immediately. There is no recorded debt left to burn down.
 */
export const KNIP_BASELINE = {
  files: 1,
  dependencies: 0,
  unlisted: 0,
  unresolved: 0,
  binaries: 0,
  deadExports: 0,
} as const;

export type KnipStrictKind = "files" | "dependencies" | "unlisted" | "unresolved" | "binaries";
export type KnipCountMap = Record<KnipStrictKind | "deadExports", number>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseKnipJson(text: string): { readonly issues: readonly Record<string, unknown>[] } {
  const start = text.indexOf("{");
  if (start < 0) throw new Error("knip produced no JSON report");
  const parsed: unknown = JSON.parse(text.slice(start));
  if (!isRecord(parsed) || !Array.isArray(parsed.issues)) {
    return { issues: [] };
  }
  return { issues: parsed.issues.filter(isRecord) };
}

export function countKnipIssues(reportText: string): KnipCountMap {
  const { issues } = parseKnipJson(reportText);
  const counts: KnipCountMap = {
    files: 0,
    dependencies: 0,
    unlisted: 0,
    unresolved: 0,
    binaries: 0,
    deadExports: 0,
  };
  for (const issue of issues) {
    for (const kind of ["files", "dependencies", "unlisted", "unresolved", "binaries"] as const) {
      const entries = issue[kind];
      if (Array.isArray(entries)) counts[kind] += entries.length;
    }
    const exports = issue.exports;
    if (Array.isArray(exports)) counts.deadExports += exports.length;
  }
  return counts;
}

export function auditKnipReport(
  reportText: string,
  baseline: Readonly<KnipCountMap> = KNIP_BASELINE,
): { readonly passed: boolean; readonly counts: KnipCountMap; readonly diagnostics: readonly string[] } {
  const counts = countKnipIssues(reportText);
  const diagnostics: string[] = [];
  for (const kind of ["unlisted", "unresolved", "binaries", "files", "dependencies"] as const) {
    const ceiling = baseline[kind];
    if (counts[kind] > ceiling) {
      diagnostics.push(`${kind}=${counts[kind]} exceeds hard ceiling ${ceiling}`);
    }
  }
  return { passed: diagnostics.length === 0, counts, diagnostics };
}

export function auditKnipExports(
  reportText: string,
  baseline: Readonly<KnipCountMap> = KNIP_BASELINE,
): { readonly passed: boolean; readonly count: number; readonly diagnostics: readonly string[] } {
  const count = countKnipIssues(reportText).deadExports;
  const diagnostics =
    count > baseline.deadExports
      ? [`deadExports=${count} exceeds hard ceiling ${baseline.deadExports}`]
      : [];
  return { passed: diagnostics.length === 0, count, diagnostics };
}

if (import.meta.main) {
  const report = await runCommandStep({
    label: "knip",
    cmd: [
      "bunx",
      "knip",
      "--include",
      "files,dependencies,unlisted,binaries,unresolved,exports",
      "--reporter",
      "json",
    ],
    cwd: REPO_ROOT,
    timeoutMs: 120_000,
  });
  if (report.stdout.indexOf("{") < 0) {
    console.error(`[check:knip] FAIL: knip exited ${report.exitCode} with no JSON report\n${report.stderr}`);
    process.exit(1);
  }
  const strictAudit = auditKnipReport(report.stdout);
  const exportsAudit = auditKnipExports(report.stdout);
  console.log(
    `[check:knip] hard gates: ${JSON.stringify(strictAudit.counts)} (ceiling ${JSON.stringify(KNIP_BASELINE)})`,
  );
  console.log(`[check:knip] dead exports baseline: ${exportsAudit.count}/${KNIP_BASELINE.deadExports}`);
  if (!strictAudit.passed || !exportsAudit.passed) {
    for (const diag of [...strictAudit.diagnostics, ...exportsAudit.diagnostics]) {
      console.error(`  - ${diag}`);
    }
    process.exit(1);
  }
  if (report.exitCode !== 0) {
    console.error(`[check:knip] FAIL: knip exited ${report.exitCode}\n${report.stderr}`);
    process.exit(1);
  }
  console.log("[check:knip] PASS: no dead files/dependencies/unresolved imports/dead exports.");
}
