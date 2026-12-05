import { spawn } from "node:child_process";
import { resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dirname, "../..");

export interface CommandSpec {
  readonly label: string;
  readonly cmd: readonly string[];
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly inheritOutput?: boolean | undefined;
}

export interface CommandResult {
  readonly label: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Executes a single child command and captures output unless `inheritOutput` is enabled.
 */
export async function runCommandStep(spec: CommandSpec): Promise<CommandResult> {
  const startedAt = performance.now();
  const [exe, ...args] = spec.cmd;
  if (!exe) {
    throw new Error(`CommandSpec "${spec.label}" is missing an executable`);
  }

  return await new Promise<CommandResult>((resolveResult) => {
    const child = spawn(exe, args, {
      cwd: spec.cwd ?? REPO_ROOT,
      env: spec.env ? { ...process.env, ...spec.env } : process.env,
      stdio: spec.inheritOutput ? "inherit" : ["ignore", "pipe", "pipe"],
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    if (!spec.inheritOutput) {
      child.stdout?.on("data", (chunk: Buffer) => outChunks.push(chunk));
      child.stderr?.on("data", (chunk: Buffer) => errChunks.push(chunk));
    }

    child.once("error", (err) => {
      resolveResult({
        label: spec.label,
        exitCode: 1,
        durationMs: performance.now() - startedAt,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: `${Buffer.concat(errChunks).toString("utf8")}\n${String(err)}`,
      });
    });

    child.once("exit", (code, signal) => {
      const stdout = Buffer.concat(outChunks).toString("utf8");
      const stderr = Buffer.concat(errChunks).toString("utf8");
      resolveResult({
        label: spec.label,
        exitCode: code ?? (signal ? 1 : 0),
        durationMs: performance.now() - startedAt,
        stdout,
        stderr: signal ? `${stderr}\n[killed by signal ${signal}]`.trim() : stderr,
      });
    });
  });
}

/**
 * Executes independent command steps concurrently with optional concurrency bound,
 * printing per-step timings and full captured output for any failed steps.
 */
export async function runParallelSteps(
  specs: readonly CommandSpec[],
  options?: { readonly maxConcurrency?: number | undefined },
): Promise<readonly CommandResult[]> {
  const limit = Math.max(1, options?.maxConcurrency ?? specs.length);
  const results: Array<CommandResult | undefined> = Array.from({ length: specs.length });
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      const spec = specs[idx];
      if (!spec) return;
      results[idx] = await runCommandStep(spec);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, specs.length) }, () => worker()));
  return results.filter((item): item is CommandResult => item !== undefined);
}

export function reportAndExitIfFailed(results: readonly CommandResult[], banner?: string): void {
  const failed = results.filter((r) => r.exitCode !== 0);
  if (banner) {
    console.log(banner);
  }
  for (const r of results) {
    const status = r.exitCode === 0 ? "PASS" : `FAIL(${r.exitCode})`;
    console.log(`  [${status}] ${r.label} (${(r.durationMs / 1000).toFixed(2)}s)`);
  }
  if (failed.length > 0) {
    for (const r of failed) {
      console.error(`\n--- [${r.label}] exit=${r.exitCode} ---`);
      if (r.stdout.trim()) console.error(r.stdout.trimEnd());
      if (r.stderr.trim()) console.error(r.stderr.trimEnd());
    }
    process.exit(1);
  }
}
