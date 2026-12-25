import { spawnSync } from "node:child_process";
import { reportAndExitIfFailed, runParallelSteps, type CommandSpec } from "./lib/exec-parallel.ts";

export interface StaticCheckCliOptions {
  readonly skipRatchetLock: boolean;
  readonly ciAuto: boolean;
  readonly requireDistinctBase: boolean;
  readonly baseRef?: string | undefined;
}

export function resolveAutoUpstreamBaseRef(cwd: string = process.cwd()): string | undefined {
  const headRes = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd,
    encoding: "utf8",
    timeout: 5_000,
  });
  if (headRes.status !== 0) return undefined;
  const headSha = headRes.stdout.trim();
  const candidates = ["@{upstream}", "origin/dev", "origin/main"];
  for (const ref of candidates) {
    const mergeBaseRes = spawnSync("git", ["merge-base", "HEAD", ref], {
      cwd,
      encoding: "utf8",
      timeout: 5_000,
    });
    if (mergeBaseRes.status !== 0) continue;
    const baseSha = mergeBaseRes.stdout.trim();
    if (baseSha && baseSha !== headSha) return baseSha;
  }
  return undefined;
}

export function parseStaticCheckCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  resolveUpstreamBase: () => string | undefined = () => resolveAutoUpstreamBaseRef(),
): StaticCheckCliOptions {
  const skipRatchetLock = argv.includes("--skip-ratchet-lock");
  const requireDistinctBase = argv.includes("--require-distinct-base");
  const ciAuto =
    argv.includes("--ci-auto") || env.CI === "true" || env.GITHUB_ACTIONS === "true";

  let baseRef: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--base-ref") {
      const next = argv[i + 1]?.trim();
      if (!next || next.startsWith("--")) {
        throw new Error("[check:static] --base-ref requires a non-empty git ref");
      }
      baseRef = next;
      i += 1;
    } else if (arg.startsWith("--base-ref=")) {
      const value = arg.slice("--base-ref=".length).trim();
      if (!value) {
        throw new Error("[check:static] --base-ref= requires a non-empty git ref");
      }
      baseRef = value;
    }
  }

  if (!baseRef) {
    const envBase = env.DIFF_BASE?.trim() || env.INKADE_DIFF_BASE?.trim();
    if (envBase) baseRef = envBase;
  }
  if (!baseRef && !ciAuto) {
    baseRef = resolveUpstreamBase();
  }

  return { skipRatchetLock, ciAuto, requireDistinctBase, baseRef };
}

function buildDiffGateCommand(
  scriptName: string,
  options: {
    readonly ciAuto: boolean;
    readonly baseRef?: string | undefined;
    readonly requireDistinctBase?: boolean | undefined;
    readonly supportsDistinctBase: boolean;
  },
): string[] {
  const args: string[] = [];
  if (options.baseRef) {
    args.push("--base-ref", options.baseRef);
  } else if (options.ciAuto) {
    args.push("--ci-auto");
  }
  if (options.supportsDistinctBase && options.requireDistinctBase) {
    args.push("--require-distinct-base");
  }
  return args.length > 0 ? ["bun", "run", scriptName, "--", ...args] : ["bun", "run", scriptName];
}

export function buildStaticCheckSteps(
  skipRatchetLock = false,
  ciAuto = false,
  requireDistinctBase = false,
  baseRef?: string,
): readonly CommandSpec[] {
  const cleanBaseRef = baseRef?.trim() || undefined;
  const testHygieneCmd = buildDiffGateCommand("check:test-hygiene", {
    ciAuto,
    baseRef: cleanBaseRef,
    supportsDistinctBase: false,
  });
  const drizzleImmutabilityCmd = buildDiffGateCommand("check:drizzle-immutability", {
    ciAuto,
    baseRef: cleanBaseRef,
    supportsDistinctBase: false,
  });
  const protectedPathsCmd = buildDiffGateCommand("check:protected-paths", {
    ciAuto,
    baseRef: cleanBaseRef,
    requireDistinctBase,
    supportsDistinctBase: true,
  });
  const ratchetLockCmd = buildDiffGateCommand("check:ratchet-lock", {
    ciAuto,
    baseRef: cleanBaseRef,
    requireDistinctBase,
    supportsDistinctBase: true,
  });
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
  const cli = parseStaticCheckCli(process.argv.slice(2), process.env);
  if (cli.skipRatchetLock) {
    console.log("[check:static] skipping check:ratchet-lock (--skip-ratchet-lock)");
  }
  if (cli.baseRef) {
    console.log(`[check:static] diff base ref: ${cli.baseRef}`);
  }
  const startedAt = performance.now();
  const results = await runParallelSteps(
    buildStaticCheckSteps(cli.skipRatchetLock, cli.ciAuto, cli.requireDistinctBase, cli.baseRef),
  );
  const totalSec = ((performance.now() - startedAt) / 1000).toFixed(2);
  reportAndExitIfFailed(results, `[check:static] all ${results.length} static gates completed in ${totalSec}s`);
}
