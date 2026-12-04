import { homedir } from "node:os";
import { normalizeHostKind } from "@inkade/core";
import { defaultIsPidAlive, type IsPidAliveFn } from "./nudge.ts";
import { getDefaultHarnessesConfigDir, resolveInkadeConnectionOptions } from "./profiles.ts";
import { buildHarnessProfileCheck } from "./checks/harness-profile.ts";
import { buildNudgeRuntimeCheck } from "./checks/nudge-runtime.ts";
import { buildSandboxPostureCheck } from "./checks/sandbox-posture.ts";
import { buildServerConnectivityCheck } from "./checks/server-connectivity.ts";
import { buildTokenScopeCheck } from "./checks/token-scope.ts";
import type {
  DoctorCheckResult,
  DoctorContext,
  DoctorFetchFn,
  SandboxPosture,
} from "./checks/types.ts";

export type {
  DoctorCheckId,
  DoctorCheckResult,
  DoctorCheckStatus,
  DoctorFetchFn,
  SandboxPosture,
} from "./checks/types.ts";
export { maskTokenSecret } from "./checks/token-scope.ts";
export { probeExecutableCandidate } from "./checks/nudge-runtime.ts";
export { evaluateSandboxPosture, inspectLoopbackProxyBypass } from "./checks/sandbox-posture.ts";
export type { LoopbackProxyCheckResult } from "./checks/sandbox-posture.ts";

export interface DoctorReport {
  readonly ok: boolean;
  readonly readOnly: true;
  readonly checkedAt: string;
  readonly baseUrl: string;
  readonly targetHarness: string | null;
  readonly sandboxPosture: SandboxPosture;
  readonly checks: readonly DoctorCheckResult[];
  readonly summary: {
    readonly pass: number;
    readonly warn: number;
    readonly fail: number;
  };
}

export interface RunDoctorOptions {
  readonly harness?: string | undefined;
  readonly url?: string | undefined;
  readonly token?: string | undefined;
  readonly configDir?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: DoctorFetchFn | undefined;
  readonly isPidAlive?: IsPidAliveFn | undefined;
  readonly timeoutMs?: number | undefined;
  readonly platform?: string | undefined;
  readonly darwinScutilOutput?: string | undefined;
}

function resolveDoctorContext(options: RunDoctorOptions): DoctorContext {
  const env = options.env ?? process.env;
  const conn = resolveInkadeConnectionOptions({
    url: options.url,
    token: options.token,
    env,
  });
  const homeDir = options.homeDir ?? homedir();
  const rawHarness = options.harness?.trim();
  return {
    env,
    baseUrl: conn.baseUrl,
    token: conn.token,
    fetchImpl: options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init)),
    timeoutMs: options.timeoutMs ?? 5_000,
    homeDir,
    configDir: options.configDir ?? getDefaultHarnessesConfigDir(homeDir),
    isPidAlive: options.isPidAlive ?? defaultIsPidAlive,
    targetHarness:
      rawHarness && rawHarness.toLowerCase() !== "any" ? normalizeHostKind(rawHarness) : null,
    platform: options.platform,
    darwinScutilOutput: options.darwinScutilOutput,
  };
}

/**
 * Executes a strictly read-only environment & connectivity inspection for Inkade and ADE bridges.
 * Never mutates user config files, harness profiles, or third-party ADE files.
 */
export async function runDoctor(options: RunDoctorOptions = {}): Promise<DoctorReport> {
  const ctx = resolveDoctorContext(options);

  const server = await buildServerConnectivityCheck(ctx);
  const tokenScopeCheck = await buildTokenScopeCheck(ctx, server);
  const harness = buildHarnessProfileCheck(ctx);
  const nudgeCheck = buildNudgeRuntimeCheck(ctx, harness.targetProfiles);
  const sandbox = buildSandboxPostureCheck(ctx);

  const checks: readonly DoctorCheckResult[] = [
    server.check,
    tokenScopeCheck,
    harness.check,
    nudgeCheck,
    sandbox.check,
  ];

  const pass = checks.filter((c) => c.status === "pass").length;
  const warn = checks.filter((c) => c.status === "warn").length;
  const fail = checks.filter((c) => c.status === "fail").length;

  return {
    ok: fail === 0,
    readOnly: true,
    checkedAt: new Date().toISOString(),
    baseUrl: ctx.baseUrl,
    targetHarness: ctx.targetHarness,
    sandboxPosture: sandbox.posture,
    checks,
    summary: { pass, warn, fail },
  };
}

export function formatDoctorHumanReport(report: DoctorReport): string {
  const lines: string[] = [
    `Inkade Doctor (${report.readOnly ? "read-only" : ""}) — ${report.baseUrl}`,
    `Result: ${report.ok ? "OK" : "FAILED"} (pass=${report.summary.pass}, warn=${report.summary.warn}, fail=${report.summary.fail}) | Sandbox: ${report.sandboxPosture}`,
    "",
  ];
  for (const check of report.checks) {
    const tag = check.status.toUpperCase().padEnd(4, " ");
    lines.push(`[${tag}] ${check.id}: ${check.summary}`);
  }
  return `${lines.join("\n")}\n`;
}
