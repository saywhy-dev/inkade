/**
 * CLI runner for `scripts/run-mutation-tests.ts`.
 *
 * Kept strictly one-way (`run-mutation-tests.ts` -> `mutation-cli.ts` -> `mutation-runner.ts`)
 * so `DEFAULT_MUTATION_TARGETS` stays a static literal in the entry file for `readConst`
 * without introducing any circular dependency.
 */
import { REPO_ROOT } from "./exec-parallel.ts";
import {
  collectAstMutants,
  isProtectedMutationSource,
  parseMutationCli,
  runMutationAudit,
  type MutationTargetConfig,
} from "./mutation-runner.ts";
import {
  auditAllProtectedMutationCoverage,
  auditMutationTargetCoverage,
  formatMutationCoverageReport,
} from "./mutation-target-coverage.ts";

export interface RunMutationCliOptions {
  readonly targets: readonly MutationTargetConfig[];
  readonly argv?: readonly string[] | undefined;
  readonly repoRoot?: string | undefined;
}

export async function runMutationCli(options: RunMutationCliOptions): Promise<number> {
  const argv = options.argv ?? process.argv.slice(2);
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const parsed = parseMutationCli(argv);
  if ("error" in parsed) {
    console.error(parsed.error);
    return 2;
  }

  if (parsed.auditTargetCoverage || parsed.auditAllProtected) {
    const inputs = {
      targets: options.targets,
      repoRoot,
      isProtected: isProtectedMutationSource,
      collectMutantCount: (file: string, source: string) =>
        collectAstMutants(file, source, 1).length,
    };
    const coverage = parsed.auditAllProtected
      ? auditAllProtectedMutationCoverage(inputs)
      : auditMutationTargetCoverage({ ...inputs, mutateFiles: parsed.mutateFiles });
    if (parsed.auditAllProtected && coverage.checked.length === 0) {
      console.error("[mutation:coverage] FAIL: repository scan matched no protected sources.");
      return 1;
    }
    if (parsed.json) {
      const status = coverage.passed ? "covered" : "failed";
      const result =
        coverage.checked.length > 0
          ? { ...coverage, status }
          : { ...coverage, status: "not-applicable", passed: null };
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        formatMutationCoverageReport(coverage, parsed.auditAllProtected ? "all" : "changed"),
      );
    }
    return coverage.passed ? 0 : 1;
  }

  const { summaries, passed, failure } = await runMutationAudit({
    targetsOverride: options.targets,
    repoRoot,
    mutateFiles: parsed.mutateFiles.length > 0 ? parsed.mutateFiles : undefined,
    thresholdOverride: Number.isFinite(parsed.thresholdOverride)
      ? parsed.thresholdOverride
      : undefined,
  });
  const totalMutants = summaries.reduce((sum, s) => sum + s.total, 0);
  const totalKilled = summaries.reduce((sum, s) => sum + s.killed, 0);
  const totalTimeouts = summaries.reduce((sum, s) => sum + s.timeouts, 0);
  const totalEvaluated = totalMutants - totalTimeouts;
  const overall =
    totalEvaluated > 0 ? ((totalKilled / totalEvaluated) * 100).toFixed(2) : "100.00";
  console.log(
    `[mutation] Overall: ${totalKilled}/${totalEvaluated} killed (${overall}%) across ${summaries.length} security/core target(s)` +
      (totalTimeouts > 0 ? `; ${totalTimeouts} timeout(s) excluded from the kill rate` : "") +
      ". Report: coverage/mutation-report.json",
  );
  if (failure) {
    console.error(
      `[mutation] FAIL-CLOSED: ${failure.reason} (${failure.files.length} file(s): ${failure.files.join(", ")}).`,
    );
  }
  return passed ? 0 : 1;
}
