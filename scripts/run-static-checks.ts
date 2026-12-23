import { reportAndExitIfFailed, runParallelSteps, type CommandSpec } from "./lib/exec-parallel.ts";

export function buildStaticCheckSteps(
  skipRatchetLock = false,
  ciAuto = false,
  requireDistinctBase = false,
): readonly CommandSpec[] {
  const testHygieneCmd = ciAuto
    ? ["bun", "run", "check:test-hygiene", "--", "--ci-auto"]
    : ["bun", "run", "check:test-hygiene"];
  const drizzleImmutabilityCmd = ciAuto
    ? ["bun", "run", "check:drizzle-immutability", "--", "--ci-auto"]
    : ["bun", "run", "check:drizzle-immutability"];
  const protectedPathsCmd = ciAuto
    ? ["bun", "run", "check:protected-paths", "--", "--ci-auto"]
    : ["bun", "run", "check:protected-paths"];
  const diffBudgetCmd = ciAuto
    ? ["bun", "run", "check:diff-budget", "--", "--ci-auto"]
    : ["bun", "run", "check:diff-budget"];
  let ratchetLockCmd: string[] = ["bun", "run", "check:ratchet-lock"];
  if (ciAuto) {
    ratchetLockCmd = ["bun", "run", "check:ratchet-lock", "--", "--ci-auto"];
  } else if (requireDistinctBase) {
    ratchetLockCmd = ["bun", "run", "check:ratchet-lock", "--", "--require-distinct-base"];
  }
  const steps: CommandSpec[] = [
    { label: "check:licenses", cmd: ["bun", "run", "check:licenses"] },
    { label: "check:privacy-hygiene", cmd: ["bun", "run", "check:privacy-hygiene"] },
    { label: "check:version-parity", cmd: ["bun", "run", "check:version-parity"] },
    { label: "check:i18n", cmd: ["bun", "run", "check:i18n"] },
    { label: "check:motion", cmd: ["bun", "run", "check:motion"] },
    { label: "check:css-tokens", cmd: ["bun", "run", "check:css-tokens"] },
    { label: "check:icons", cmd: ["bun", "run", "check:icons"] },
    { label: "check:test-hygiene", cmd: testHygieneCmd },
    { label: "check:protected-paths", cmd: protectedPathsCmd },
    { label: "check:diff-budget", cmd: diffBudgetCmd },
    { label: "check:mcp-ssot", cmd: ["bun", "run", "check:mcp-ssot"] },
    { label: "check:knip", cmd: ["bun", "run", "check:knip"] },
    { label: "check:deps", cmd: ["bun", "run", "check:deps"] },
    { label: "check:health:strict", cmd: ["bun", "run", "check:health:strict"] },
    { label: "check:artifacts", cmd: ["bun", "run", "check:artifacts"] },
    { label: "check:orphans", cmd: ["bun", "run", "check:orphans"] },
    { label: "check:fts-schema", cmd: ["bun", "run", "check:fts-schema"] },
    { label: "check:drizzle-immutability", cmd: drizzleImmutabilityCmd },
    { label: "check:domain-literals", cmd: ["bun", "run", "check:domain-literals", "--", "--strict"] },
    { label: "verify:native-plugins", cmd: ["bun", "run", "verify:native-plugins"] },
  ];
  if (!skipRatchetLock) {
    steps.push({ label: "check:ratchet-lock", cmd: ratchetLockCmd });
  }
  return steps;
}

if (import.meta.main) {
  const skipRatchetLock = process.argv.includes("--skip-ratchet-lock");
  const requireDistinctBase = process.argv.includes("--require-distinct-base");
  const ciAuto =
    process.argv.includes("--ci-auto") ||
    process.env.CI === "true" ||
    process.env.GITHUB_ACTIONS === "true";
  if (skipRatchetLock) {
    console.log("[check:static] skipping check:ratchet-lock (--skip-ratchet-lock)");
  }
  const startedAt = performance.now();
  const results = await runParallelSteps(
    buildStaticCheckSteps(skipRatchetLock, ciAuto, requireDistinctBase),
  );
  const totalSec = ((performance.now() - startedAt) / 1000).toFixed(2);
  reportAndExitIfFailed(results, `[check:static] all ${results.length} static gates completed in ${totalSec}s`);
}
