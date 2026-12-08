#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runAuthSubcommand } from "./auth-reset.ts";
import { formatDoctorHumanReport, runDoctor } from "./doctor.ts";
import { runHookCommand } from "./hook.ts";
import { resolveMcpTargetBaseUrlWithSecret } from "./local-discovery.ts";
import { runMcpBridge, type BridgeFetchLike } from "./mcp-bridge.ts";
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
  "--toolsets",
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
      toolsets: { type: "string" },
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

/**
 * Binds the lifetime of a long-running `inkade watch` bridge to its stdin when stdin is not
 * an interactive TTY (supervisor / piped / `/dev/null`). Closing stdin then shuts the bridge
 * down gracefully with exit code 0, matching the Sidecar's own stdin-EOF lifecycle.
 */
export function watchStdinLifetime(
  stream: NodeJS.ReadableStream,
  onClose: () => void,
): () => void {
  if ((stream as { readonly isTTY?: boolean }).isTTY === true) {
    return () => {};
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    onClose();
  };
  if ((stream as { readonly readableEnded?: boolean }).readableEnded === true) {
    close();
    return () => {};
  }
  stream.once("end", close);
  stream.once("close", close);
  stream.once("error", close);
  stream.resume();
  return () => {
    stream.off("end", close);
    stream.off("close", close);
    stream.off("error", close);
  };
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
        workspacePath: workspaceFlag ?? process.cwd(),
        toolsets: toolsetsFlag,
        input: io?.stdin,
        output: stdout,
        stderr: io?.stderr ?? process.stderr,
        fetchImpl: io?.fetchImpl,
      });
      return 0;
    }

    case "hook": {
      const eventName = parsed.positionals[0] ?? "SessionStart";
      const profile = resolveHarnessProfile(harnessName);
      const target = await resolveMcpTargetBaseUrlWithSecret({
        explicitUrl: urlFlag,
        profileServerUrl: readProfileServerUrl(profile),
        env,
        homeDir: io?.homeDir,
        discoveryPath: io?.discoveryPath,
        fetchImpl: io?.fetchImpl,
        isPidAlive: io?.isPidAlive,
      });
      await runHookCommand({
        eventName,
        profile,
        baseUrl: target.baseUrl,
        token: conn.token,
        sidecarSecret: target.sidecarSecret,
        explicitSessionId: sessionFlag,
        explicitWorkspacePath: workspaceFlag,
        input: io?.stdin,
        output: stdout as NodeJS.WritableStream,
        env,
        fetchImpl: io?.fetchImpl,
      });
      return 0;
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
      const detachStdin = watchStdinLifetime(io?.stdin ?? process.stdin, onSignal);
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
        const parsedProfile = JSON.parse(rawJson) as Parameters<typeof saveUserHarnessProfile>[0];
        const savedPath = saveUserHarnessProfile(parsedProfile, { env });
        stdout.write(`${JSON.stringify({ savedPath })}\n`);
        return 0;
      }
      throw new Error(`Unknown profile subcommand "${sub}"`);
    }

    case "doctor": {
      const jsonOutput = parsed.flags.json === true || parsed.flags.json === "true";
      const targetHarness = readStringFlag(parsed.flags, "harness");
      const target = await resolveMcpTargetBaseUrlWithSecret({
        explicitUrl: urlFlag,
        profileServerUrl: readProfileServerUrlSafe(targetHarness),
        env,
        homeDir: io?.homeDir,
        discoveryPath: io?.discoveryPath,
        fetchImpl: io?.fetchImpl,
        isPidAlive: io?.isPidAlive,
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
        "Usage: inkade <mcp|hook|watch|profile|doctor|auth> [--harness <name>] [--url <baseUrl>] [--token <token>] [--toolsets <profiles|sets>] [--session <id>] [--workspace <path>] [--email <email>] [--password <newPassword>] [--db <path>] [--json]\n" +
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
