import { existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { HarnessWakeProfile } from "@inkade/core";
import { resolveEnvFileCredentials } from "../nudge.ts";
import type { DoctorCheckResult, DoctorContext } from "./types.ts";

function isRegularFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function probeExecutableCandidate(
  candidate: string,
  env: Readonly<Record<string, string | undefined>>,
): { readonly found: boolean; readonly resolvedPath: string | null } {
  const trimmed = candidate.trim();
  if (!trimmed) return { found: false, resolvedPath: null };

  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return {
      found: isRegularFile(trimmed),
      resolvedPath: isRegularFile(trimmed) ? trimmed : null,
    };
  }

  const pathEnv = env.PATH ?? "";
  const dirs = pathEnv.split(delimiter).filter((d) => d.trim().length > 0);
  const pathExts =
    process.platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
      : [""];

  for (const dir of dirs) {
    for (const ext of pathExts) {
      const full = join(dir, trimmed.endsWith(ext) ? trimmed : `${trimmed}${ext}`);
      if (isRegularFile(full)) {
        return { found: true, resolvedPath: full };
      }
    }
  }
  return { found: false, resolvedPath: null };
}

interface NudgeProbe {
  readonly harness: string;
  readonly binaryFound: boolean;
  readonly ready: boolean;
  readonly [key: string]: unknown;
}

function buildNudgeProbe(profile: HarnessWakeProfile, ctx: DoctorContext): NudgeProbe {
  const nudgeSpec = profile.nudge!;
  const candidates: string[] = [];
  if (profile.name === "codex") {
    const override = ctx.env.INKADE_CODEX_BIN?.trim() || ctx.env.OPEN_ARTIFACT_CODEX_BIN?.trim();
    if (override) candidates.push(override);
  }
  for (const c of nudgeSpec.command) {
    if (typeof c === "string") {
      candidates.push(c);
    } else if (c.length > 0 && c[0]) {
      candidates.push(c[0]);
    }
  }

  let resolvedExecutable: string | null = null;
  for (const cand of candidates) {
    const probe = probeExecutableCandidate(cand, ctx.env);
    if (probe.found) {
      resolvedExecutable = probe.resolvedPath;
      break;
    }
  }

  const envFileSpec = nudgeSpec.envFile;
  const envFileCreds = envFileSpec
    ? resolveEnvFileCredentials(envFileSpec, {
        homeDir: ctx.homeDir,
        isPidAlive: ctx.isPidAlive,
      })
    : null;

  const binaryFound = resolvedExecutable !== null;
  const pidAlive = envFileSpec ? Boolean(envFileCreds) : null;
  const ready = binaryFound && (!envFileSpec || Boolean(envFileCreds));

  return {
    harness: profile.name,
    binaryFound,
    resolvedExecutable,
    candidatesChecked: candidates,
    requiresEnvFile: Boolean(envFileSpec),
    envFileDir: envFileSpec?.dir ?? null,
    envFileFound: envFileSpec ? Boolean(envFileCreds) : null,
    envFilePath: envFileCreds?.filePath ?? null,
    pid: envFileCreds?.pid ?? null,
    pidAlive,
    httpPort: envFileCreds?.httpPort ?? null,
    hasCsrfToken: envFileCreds ? Boolean(envFileCreds.csrfToken) : null,
    ready,
  };
}

export function buildNudgeRuntimeCheck(
  ctx: DoctorContext,
  targetProfiles: readonly HarnessWakeProfile[],
): DoctorCheckResult {
  const nudgeProfiles = targetProfiles.filter((p) => p.nudge !== undefined);
  const nudgeProbes = nudgeProfiles.map((profile) => buildNudgeProbe(profile, ctx));

  if (nudgeProbes.length === 0) {
    return {
      id: "nudge_runtime",
      status: "pass",
      summary: ctx.targetHarness
        ? `Harness "${ctx.targetHarness}" uses hooks/MCP without external nudge runtime`
        : "No nudge-configured profiles in current scope",
      details: { runtimes: [] },
    };
  }

  const readyCount = nudgeProbes.filter((p) => p.ready).length;
  const allReady = readyCount === nudgeProbes.length;
  const targetMissing = ctx.targetHarness !== null && !allReady;
  return {
    id: "nudge_runtime",
    status: allReady ? "pass" : targetMissing ? "warn" : "warn",
    summary: allReady
      ? `All ${nudgeProbes.length} nudge runtime(s) ready`
      : `${readyCount}/${nudgeProbes.length} nudge runtime(s) active/found locally`,
    details: {
      readyCount,
      totalCount: nudgeProbes.length,
      runtimes: nudgeProbes,
    },
  };
}
