import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { ignoreExpectedError } from "../../packages/core/src/errors.ts";

export const REPO_ROOT = resolve(import.meta.dirname, "../..");

export interface CommandSpec {
  readonly label: string;
  readonly cmd: readonly string[];
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly inheritOutput?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface CommandResult {
  readonly label: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean | undefined;
}

const activeChildren = new Set<ChildProcess>();
let signalHooksInstalled = false;

function terminateActiveChildren(signal: NodeJS.Signals): void {
  for (const child of activeChildren) {
    if (!child.killed && child.exitCode === null) {
      try {
        child.kill(signal);
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
    }
  }
}

function handleProcessSignal(signal: NodeJS.Signals): void {
  terminateActiveChildren("SIGTERM");
  setTimeout(() => terminateActiveChildren("SIGKILL"), 1_500).unref();
  process.exit(signal === "SIGINT" ? 130 : 143);
}

const onSigint = (): void => {
  handleProcessSignal("SIGINT");
};

const onSigterm = (): void => {
  handleProcessSignal("SIGTERM");
};

function attachSignalHooks(): void {
  if (signalHooksInstalled) return;
  signalHooksInstalled = true;
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
}

function releaseSignalHooksIfIdle(): void {
  if (!signalHooksInstalled || activeChildren.size > 0) return;
  signalHooksInstalled = false;
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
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
    activeChildren.add(child);
    attachSignalHooks();

    let timedOut = false;
    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let killHandle: ReturnType<typeof setTimeout> | undefined;

    if (spec.timeoutMs && spec.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGTERM");
        } catch (err) {
          ignoreExpectedError(err, "cleanup_best_effort");
        }
        killHandle = setTimeout(() => {
          if (!child.killed && child.exitCode === null) {
            try {
              child.kill("SIGKILL");
            } catch (err) {
              ignoreExpectedError(err, "cleanup_best_effort");
            }
          }
        }, 3_000);
        killHandle.unref();
      }, spec.timeoutMs);
      timeoutHandle.unref();
    }

    const cleanup = (): void => {
      activeChildren.delete(child);
      releaseSignalHooksIfIdle();
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (killHandle) clearTimeout(killHandle);
    };

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    if (!spec.inheritOutput) {
      child.stdout?.on("data", (chunk: Buffer) => outChunks.push(chunk));
      child.stderr?.on("data", (chunk: Buffer) => errChunks.push(chunk));
    }

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveResult({
        label: spec.label,
        exitCode: 1,
        durationMs: performance.now() - startedAt,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: `${Buffer.concat(errChunks).toString("utf8")}\n${String(err)}`,
        timedOut,
      });
    });

    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      const stdout = Buffer.concat(outChunks).toString("utf8");
      const stderr = Buffer.concat(errChunks).toString("utf8");
      let suffix = "";
      if (timedOut) {
        suffix = `[timed out after ${spec.timeoutMs}ms]`;
      } else if (signal) {
        suffix = `[killed by signal ${signal}]`;
      }
      resolveResult({
        label: spec.label,
        exitCode: timedOut ? 124 : (code ?? (signal ? 1 : 0)),
        durationMs: performance.now() - startedAt,
        stdout,
        stderr: suffix ? `${stderr}\n${suffix}`.trim() : stderr,
        timedOut,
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
