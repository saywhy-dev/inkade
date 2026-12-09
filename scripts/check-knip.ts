import { runCommandStep, REPO_ROOT } from "./lib/exec-parallel.ts";

/**
 * W3-A baseline. Dead files/dependencies/unlisted/unresolved imports are hard
 * caps: new regressions fail immediately. Dead exports are recorded so W3-B
 * can drive them down and Wave 4 can tighten the ceiling.
 */
export const KNIP_BASELINE = {
  files: 4,
  dependencies: 0,
  unlisted: 0,
  unresolved: 0,
  binaries: 0,
  deadExports: 434,
} as const;

export type KnipStrictKind = "files" | "dependencies" | "unlisted" | "unresolved" | "binaries";
export type KnipCountMap = Record<KnipStrictKind | "deadExports", number>;

function parseKnipJson(text: string): { readonly issues: readonly Record<string, unknown>[] } {
  const start = text.indexOf("{");
  if (start < 0) throw new Error("knip produced no JSON report");
  const parsed = JSON.parse(text.slice(start)) as {
    readonly issues?: readonly Record<string, unknown>[];
  };
  return { issues: Array.isArray(parsed.issues) ? parsed.issues : [] };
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
      ? [`deadExports=${count} exceeds recording ceiling ${baseline.deadExports}`]
      : [];
  return { passed: diagnostics.length === 0, count, diagnostics };
}

if (import.meta.main) {
  const strict = await runCommandStep({
    label: "knip strict",
    cmd: [
      "bunx",
      "knip",
      "--include",
      "files,dependencies,unlisted,binaries,unresolved",
      "--reporter",
      "json",
    ],
    cwd: REPO_ROOT,
    timeoutMs: 120_000,
  });
  if (strict.exitCode !== 0) {
    console.error(`[check:knip] FAIL: knip exited ${strict.exitCode}\n${strict.stderr}`);
    process.exit(1);
  }
  const strictAudit = auditKnipReport(strict.stdout);
  console.log(
    `[check:knip] hard gates: ${JSON.stringify(strictAudit.counts)} (ceiling ${JSON.stringify(KNIP_BASELINE)})`,
  );
  if (!strictAudit.passed) {
    for (const diag of strictAudit.diagnostics) console.error(`  - ${diag}`);
    process.exit(1);
  }

  const exportsRun = await runCommandStep({
    label: "knip exports",
    cmd: ["bunx", "knip", "--include", "exports", "--reporter", "json"],
    cwd: REPO_ROOT,
    timeoutMs: 120_000,
  });
  const exportsAudit = auditKnipExports(exportsRun.stdout);
  console.log(`[check:knip] dead exports baseline: ${exportsAudit.count}/${KNIP_BASELINE.deadExports}`);
  if (!exportsAudit.passed || exportsRun.stdout.indexOf("{") < 0) {
    for (const diag of exportsAudit.diagnostics) console.error(`  - ${diag}`);
    if (exportsRun.stdout.indexOf("{") < 0) console.error(exportsRun.stderr || "no JSON report");
    process.exit(1);
  }
  console.log("[check:knip] PASS: no new dead files/dependencies/unresolved imports; dead exports within recorded baseline.");
}
