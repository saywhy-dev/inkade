#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runAuthSubcommand } from "./auth-reset.ts";
import { formatDoctorHumanReport, resolveDoctorTimeoutMs, runDoctor } from "./doctor.ts";
import {
  clampHookTimeoutMs,
  runHookCommand,
  writeHookDegradedDiagnostic,
} from "./hook.ts";
import { harnessWakeProfileSchema } from "@inkade/core";
import { composeSignalWithDeadline, isTimeoutError } from "@inkade/sdk";
import { resolveMcpTargetBaseUrlWithSecret } from "./local-discovery.ts";
import { runMcpBridge, type BridgeFetchLike } from "./mcp-bridge.ts";
import { watchStdinLifetime } from "./stdin-lifetime.ts";

export { watchStdinLifetime } from "./stdin-lifetime.ts";
import type { IsPidAliveFn } from "./nudge.ts";
import {
  loadAllHarnessProfiles,
  resolveHarnessProfile,
  resolveInkadeConnectionOptions,
  resolveSessionIdFromContext,
  saveUserHarnessProfile,
} from "./profiles.ts";
import { startWatchBridge } from "./watch.ts";

export interface ParsedCliArgs {
  readonly command: string | undefined;
  readonly positionals: readonly string[];
  readonly flags: Readonly<Record<string, string | boolean>>;
}

const CLI_VALUE_FLAGS = new Set([
  "--harness",
  "--url",
  "--token",
  "--session",
  "--workspace",
  "--workspace-id",
  "--toolsets",
  "--timeout",
  "--email",
  "--password",
  "--db",
]);

function hasStringJsonFlag(argv: readonly string[]): boolean {
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--json=")) {
      return true;
    }
    if (CLI_VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) {
      continue;
    }
    positionals.push(token);
  }
  return positionals[0] === "profile" && positionals[1] === "save";
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      harness: { type: "string" },
      url: { type: "string" },
      token: { type: "string" },
      session: { type: "string" },
      workspace: { type: "string" },
      "workspace-id": { type: "string" },
      toolsets: { type: "string" },
      timeout: { type: "string" },
      critical: { type: "boolean" },
      email: { type: "string" },
      password: { type: "string" },
      db: { type: "string" },
      help: { type: "boolean", short: "h" },
      json: { type: hasStringJsonFlag(argv) ? "string" : "boolean" },
    },
    strict: false,
    allowPositionals: true,
  });

  const flags: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "string" || typeof value === "boolean") {
      flags[key] = value;
    }
  }

  return {
    command: positionals[0],
    positionals: positionals.slice(1),
    flags,
  };
}

function readStringFlag(
  flags: Readonly<Record<string, string | boolean>>,
  key: string,
): string | undefined {
  const val = flags[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

const SERVER_WORKSPACE_ID_RE = /^ws_[A-Za-z0-9_-]+$/;

/**
 * Resolves an explicit server workspace ID for `x-inkade-workspace` without ever sending a local
 * filesystem path (such as `process.cwd()` or `--workspace /repo/dir`).
 */
export function resolveMcpWorkspaceId(
  workspaceIdFlag?: string,
  workspaceFlag?: string,
): string | undefined {
  const explicitId = workspaceIdFlag?.trim();
  if (explicitId) return explicitId;
  const legacyWorkspace = workspaceFlag?.trim();
  if (
    legacyWorkspace &&
    SERVER_WORKSPACE_ID_RE.test(legacyWorkspace) &&
    !existsSync(legacyWorkspace)
  ) {
    return legacyWorkspace;
  }
  return undefined;
}

function readProfileServerUrl(profile: unknown): string | undefined {
  if (
    typeof profile === "object" &&
    profile !== null &&
    "serverUrl" in profile &&
    typeof (profile as { readonly serverUrl?: unknown }).serverUrl === "string"
  ) {
    return (profile as { readonly serverUrl: string }).serverUrl;
  }
  return undefined;
}

function readProfileServerUrlSafe(harnessName?: string): string | undefined {
  if (!harnessName) return undefined;
  try {
    return readProfileServerUrl(resolveHarnessProfile(harnessName));
  } catch {
    /* invalid harness names are reported cleanly as doctor check failures */
    return undefined;
  }
}

export interface CliWritableLike {
  write(chunk: string): unknown;
}

export interface CliIo {
  readonly stdout?: CliWritableLike | undefined;
  readonly stderr?: CliWritableLike | undefined;
  readonly stdin?: NodeJS.ReadableStream | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly homeDir?: string | undefined;
  readonly discoveryPath?: string | undefined;
  readonly fetchImpl?: BridgeFetchLike | undefined;
  readonly isPidAlive?: IsPidAliveFn | undefined;
}

function resolveDiscoveryFailureReason(
  err: unknown,
  didTimeout: boolean,
  callerAborted: boolean,
): "timeout" | "aborted" | "unreachable" {
  if (isTimeoutError(err) || didTimeout) {
    return "timeout";
  }
  if (callerAborted) {
    return "aborted";
  }
  return "unreachable";
}

function finalizeHookDiscoveryDegraded(params: {
  readonly stderr: CliWritableLike;
  readonly stdout: CliWritableLike;
  readonly reason: "timeout" | "aborted" | "unreachable";
  readonly timeoutMs: number;
  readonly critical: boolean;
}): number {
  writeHookDegradedDiagnostic(params.stderr, {
    reason: params.reason,
    stage: "discovery",
    timeoutMs: params.timeoutMs,
    critical: params.critical,
    heartbeatStatus: "skipped",
    ackOutcomes: [],
  });
  if (!params.critical) {
    params.stdout.write("{}\n");
    return 0;
  }
  return params.reason === "timeout" ? 124 : 1;
}

async function runHookSubcommand(params: {
  readonly eventName: string;
  readonly harnessName: string;
  readonly urlFlag: string | undefined;
  readonly token: string | undefined;
  readonly sessionFlag: string | undefined;
  readonly workspaceFlag: string | undefined;
  readonly timeoutRaw: string | undefined;
  readonly critical: boolean;
  readonly stdout: CliWritableLike;
  readonly stderr: CliWritableLike;
  readonly stdin: NodeJS.ReadableStream | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly io: CliIo | undefined;
}): Promise<number> {
  const timeoutMs = clampHookTimeoutMs(params.timeoutRaw);
  const deadlineAt = Date.now() + timeoutMs;
  const remainingMs = (): number => Math.max(0, deadlineAt - Date.now());
  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const totalDeadline = composeSignalWithDeadline(controller.signal, timeoutMs, {
    message: `Hook timed out after ${timeoutMs}ms`,
    outcomeMayBeUnknown: true,
  });
  try {
    const profile = resolveHarnessProfile(params.harnessName);
    let target: Awaited<ReturnType<typeof resolveMcpTargetBaseUrlWithSecret>>;
    try {
      target = await resolveMcpTargetBaseUrlWithSecret({
        explicitUrl: params.urlFlag,
        profileServerUrl: readProfileServerUrl(profile),
        env: params.env,
        homeDir: params.io?.homeDir,
        discoveryPath: params.io?.discoveryPath,
        fetchImpl: params.io?.fetchImpl,
        isPidAlive: params.io?.isPidAlive,
        timeoutMs: remainingMs(),
        signal: totalDeadline.signal,
      });
    } catch (err) {
      const reason = resolveDiscoveryFailureReason(
        err,
        totalDeadline.didTimeout(),
        controller.signal.aborted,
      );
      return finalizeHookDiscoveryDegraded({
        stderr: params.stderr,
        stdout: params.stdout,
        reason,
        timeoutMs,
        critical: params.critical,
      });
    }

    if (totalDeadline.signal.aborted || remainingMs() <= 0) {
      const reason = totalDeadline.didTimeout() || remainingMs() <= 0 ? "timeout" : "aborted";
      return finalizeHookDiscoveryDegraded({
        stderr: params.stderr,
        stdout: params.stdout,
        reason,
        timeoutMs,
        critical: params.critical,
      });
    }

    const result = await runHookCommand({
      eventName: params.eventName,
      profile,
      baseUrl: target.baseUrl,
      token: params.token,
      sidecarSecret: target.sidecarSecret,
      explicitSessionId: params.sessionFlag,
      explicitWorkspacePath: params.workspaceFlag,
      input: params.stdin,
      output: params.stdout as NodeJS.WritableStream,
      stderr: params.stderr,
      env: params.env,
      fetchImpl: params.io?.fetchImpl,
      timeoutMs: remainingMs(),
      critical: params.critical,
      signal: totalDeadline.signal,
    });
    return result.exitCode;
  } finally {
    totalDeadline.cleanup();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

export async function runCli(argv: readonly string[], io?: CliIo): Promise<number> {
  const stdout = io?.stdout ?? process.stdout;
  const env = io?.env ?? process.env;
  const parsed = parseCliArgs(argv);
  const harnessName = readStringFlag(parsed.flags, "harness") ?? "any";
  const urlFlag = readStringFlag(parsed.flags, "url");
  const tokenFlag = readStringFlag(parsed.flags, "token");
  const sessionFlag = readStringFlag(parsed.flags, "session");
  const workspaceFlag = readStringFlag(parsed.flags, "workspace");
  const workspaceIdFlag = readStringFlag(parsed.flags, "workspace-id");
  const toolsetsFlag = readStringFlag(parsed.flags, "toolsets") ?? env.INKADE_MCP_TOOLSETS;
  const conn = resolveInkadeConnectionOptions({ url: urlFlag, token: tokenFlag, env });

  switch (parsed.command) {
    case "mcp": {
      const profile = resolveHarnessProfile(harnessName);
      const sessionId = resolveSessionIdFromContext(profile, {
        explicitSessionId: sessionFlag,
        env,
      });
      const target = await resolveMcpTargetBaseUrlWithSecret({
        explicitUrl: urlFlag,
        profileServerUrl: readProfileServerUrl(profile),
        env,
        homeDir: io?.homeDir,
        discoveryPath: io?.discoveryPath,
        fetchImpl: io?.fetchImpl,
        isPidAlive: io?.isPidAlive,
      });
      await runMcpBridge({
        baseUrl: target.baseUrl,
        token: conn.token,
        sidecarSecret: target.sidecarSecret,
        profile,
        sessionId,
        workspaceId: resolveMcpWorkspaceId(workspaceIdFlag, workspaceFlag),
        toolsets: toolsetsFlag,
        input: io?.stdin,
        output: stdout,
        stderr: io?.stderr ?? process.stderr,
        fetchImpl: io?.fetchImpl,
      });
      return 0;
    }

    case "hook": {
      return runHookSubcommand({
        eventName: parsed.positionals[0] ?? "SessionStart",
        harnessName,
        urlFlag,
        token: conn.token,
        sessionFlag,
        workspaceFlag,
        timeoutRaw: readStringFlag(parsed.flags, "timeout") ?? env.INKADE_HOOK_TIMEOUT_MS,
        critical: parsed.flags.critical === true,
        stdout,
        stderr: io?.stderr ?? process.stderr,
        stdin: io?.stdin,
        env,
        io,
      });
    }

    case "watch": {
      const profile = resolveHarnessProfile(harnessName);
      const sessionId = resolveSessionIdFromContext(profile, {
        explicitSessionId: sessionFlag,
        env,
      });
      const target = await resolveMcpTargetBaseUrlWithSecret({
        explicitUrl: urlFlag,
        profileServerUrl: readProfileServerUrl(profile),
        env,
        homeDir: io?.homeDir,
        discoveryPath: io?.discoveryPath,
        fetchImpl: io?.fetchImpl,
        isPidAlive: io?.isPidAlive,
      });
      const controller = new AbortController();
      const onSignal = () => controller.abort();
      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);
      const detachStdin = watchStdinLifetime(
        io?.stdin ?? process.stdin,
        onSignal,
        parsed.flags["exit-on-stdin-eof"] === true,
      );
      try {
        const watcher = startWatchBridge({
          baseUrl: target.baseUrl,
          token: conn.token,
          sidecarSecret: target.sidecarSecret,
          profile,
          sessionId,
          workspacePath: workspaceFlag ?? process.cwd(),
          signal: controller.signal,
          output: stdout as NodeJS.WritableStream,
          fetchImpl: io?.fetchImpl,
        });
        await watcher.done;
      } finally {
        detachStdin();
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
      }
      return 0;
    }

    case "profile": {
      const sub = parsed.positionals[0] ?? "list";
      if (sub === "list") {
        const profiles = loadAllHarnessProfiles();
        stdout.write(`${JSON.stringify({ profiles }, null, 2)}\n`);
        return 0;
      }
      if (sub === "show") {
        const target = parsed.positionals[1] ?? harnessName;
        const profile = resolveHarnessProfile(target);
        stdout.write(`${JSON.stringify({ profile }, null, 2)}\n`);
        return 0;
      }
      if (sub === "save") {
        const rawJson = readStringFlag(parsed.flags, "json");
        if (!rawJson) {
          throw new Error("Missing --json payload for `inkade profile save`");
        }
        const rawProfile: unknown = JSON.parse(rawJson);
        const parsedProfile = harnessWakeProfileSchema
          .omit({ source: true })
          .parse(rawProfile);
        const savedPath = saveUserHarnessProfile(parsedProfile, { env });
        stdout.write(`${JSON.stringify({ savedPath })}\n`);
        return 0;
      }
      throw new Error(`Unknown profile subcommand "${sub}"`);
    }

    case "doctor": {
      const jsonOutput = parsed.flags.json === true || parsed.flags.json === "true";
      const targetHarness = readStringFlag(parsed.flags, "harness");
      const timeoutMs = resolveDoctorTimeoutMs(readStringFlag(parsed.flags, "timeout"));
      const target = await resolveMcpTargetBaseUrlWithSecret({
        explicitUrl: urlFlag,
        profileServerUrl: readProfileServerUrlSafe(targetHarness),
        env,
        homeDir: io?.homeDir,
        discoveryPath: io?.discoveryPath,
        fetchImpl: io?.fetchImpl,
        isPidAlive: io?.isPidAlive,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      const report = await runDoctor({
        harness: targetHarness,
        url: target.baseUrl,
        token: tokenFlag,
        sidecarSecret: target.sidecarSecret,
        homeDir: io?.homeDir,
        discoveryPath: io?.discoveryPath,
        env,
        fetchImpl: io?.fetchImpl,
        isPidAlive: io?.isPidAlive,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      if (jsonOutput) {
        stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        stdout.write(formatDoctorHumanReport(report));
      }
      return report.ok ? 0 : 1;
    }

    case "auth":
      return runAuthSubcommand(parsed.positionals, parsed.flags, { stdout, env });

    default: {
      stdout.write(
        "Usage: inkade <mcp|hook|watch|profile|doctor|auth> [--harness <name>] [--url <baseUrl>] [--token <token>] [--toolsets <profiles|sets>] [--timeout <ms>] [--critical] [--session <id>] [--workspace <path>] [--workspace-id <id>] [--email <email>] [--password <newPassword>] [--db <path>] [--json]\n" +
          "       --harness defaults to \"any\" (generic auto-discovery via local-server.json / env / --url).\n",
      );
      return parsed.command === undefined || parsed.flags.help === true ? 0 : 1;
    }
  }
}

export * from "./auth-reset.ts";
export * from "./doctor.ts";
export * from "./profiles.ts";
export * from "./local-discovery.ts";
export * from "./mcp-bridge.ts";
export * from "./hook.ts";
export * from "./nudge.ts";
export * from "./watch.ts";

function isDirectEntrypoint(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

if (isDirectEntrypoint()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
