import { homedir } from "node:os";
import { ANY_HOST_KIND, normalizeHostKind } from "@inkade/core";
import {
  buildSidecarSecretFetch,
  resolveMcpTargetBaseUrlWithSecret,
} from "./local-discovery.ts";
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

const DEFAULT_DOCTOR_TIMEOUT_MS = 5_000;
const MIN_DOCTOR_TIMEOUT_MS = 100;
const MAX_DOCTOR_TIMEOUT_MS = 120_000;

/** Parses the CLI `--timeout <ms>` flag into a bounded positive timeout, or undefined for default. */
export function resolveDoctorTimeoutMs(raw: string | number | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = typeof raw === "number" ? raw : Number(raw.trim());
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) return undefined;
  return Math.min(MAX_DOCTOR_TIMEOUT_MS, Math.max(MIN_DOCTOR_TIMEOUT_MS, value));
}

export interface RunDoctorOptions {
  readonly harness?: string | undefined;
  readonly url?: string | undefined;
  readonly token?: string | undefined;
  readonly sidecarSecret?: string | undefined;
  readonly discoveryPath?: string | undefined;
  readonly configDir?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: DoctorFetchFn | undefined;
  readonly isPidAlive?: IsPidAliveFn | undefined;
  readonly timeoutMs?: number | undefined;
  readonly platform?: string | undefined;
  readonly darwinScutilOutput?: string | undefined;
}

async function resolveDoctorContext(options: RunDoctorOptions): Promise<DoctorContext> {
  const env = options.env ?? process.env;
  const conn = resolveInkadeConnectionOptions({
    url: options.url,
    token: options.token,
    env,
  });
  const homeDir = options.homeDir ?? homedir();
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const rawFetchImpl: DoctorFetchFn =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  let baseUrl = conn.baseUrl;
  let sidecarSecret = options.sidecarSecret;
  const hasExplicitUrl = Boolean(
    options.url?.trim() || env.INKADE_URL?.trim() || env.INKADE_BASE_URL?.trim(),
  );
  if (!hasExplicitUrl) {
    const target = await resolveMcpTargetBaseUrlWithSecret({
      env,
      homeDir,
      discoveryPath: options.discoveryPath,
      fetchImpl: rawFetchImpl,
      isPidAlive,
      timeoutMs: options.timeoutMs,
    });
    baseUrl = target.baseUrl;
    sidecarSecret = sidecarSecret ?? target.sidecarSecret;
  }

  const fetchImpl: DoctorFetchFn =
    buildSidecarSecretFetch(sidecarSecret, baseUrl, rawFetchImpl) ?? rawFetchImpl;
  const rawHarness = options.harness?.trim();
  return {
    env,
    baseUrl,
    token: conn.token,
    fetchImpl,
    timeoutMs: options.timeoutMs ?? DEFAULT_DOCTOR_TIMEOUT_MS,
    homeDir,
    configDir: options.configDir ?? getDefaultHarnessesConfigDir(homeDir),
    isPidAlive,
    targetHarness:
      rawHarness && rawHarness.toLowerCase() !== ANY_HOST_KIND
        ? normalizeHostKind(rawHarness)
        : null,
    platform: options.platform,
    darwinScutilOutput: options.darwinScutilOutput,
  };
}

/**
 * Executes a strictly read-only environment & connectivity inspection for Inkade and ADE bridges.
 * Never mutates user config files, harness profiles, or third-party ADE files.
 */
export async function runDoctor(options: RunDoctorOptions = {}): Promise<DoctorReport> {
  const ctx = await resolveDoctorContext(options);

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
