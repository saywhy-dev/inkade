import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  ANY_HOST_KIND,
  harnessWakeProfileSchema,
  isNeutralHostKind,
  isPlainRecord,
  normalizeBaseUrl,
  normalizeHostKind,
  SHIPPED_HARNESS_WAKE_PROFILES,
  type HarnessWakeProfile,
  HARNESS_PROFILE_LEVELS,
  HOOK_DIALECTS,
} from "@inkade/core";

export function getDefaultHarnessesConfigDir(homeDir: string = homedir()): string {
  return join(homeDir, ".config", "inkade", "harnesses");
}

/**
 * Neutral host-agnostic profile used by `inkade mcp|hook|watch` when `--harness` is omitted
 * (or explicitly `any`). Generic auto-discovery resolves the target from `local-server.json`,
 * env vars, `--url`, or the default connection profile; the generic profile only supplies
 * neutral bridge metadata (host header, wake dialect, idle-wake policy).
 */
export const GENERIC_HARNESS_PROFILE: HarnessWakeProfile = {
  name: ANY_HOST_KIND,
  title: "Any",
  agentName: "Any",
  level: HARNESS_PROFILE_LEVELS.byKey.L3,
  markers: [],
  hookDialect: HOOK_DIALECTS.byKey.ClaudeCode,
  wakesIdle: false,
  source: "shipped",
};

export interface LoadHarnessProfileOptions {
  readonly configDir?: string | undefined;
}

const DISALLOWED_PROFILE_OVERRIDE_KEYS = [
  "remote",
  "remoteUrl",
  "serverOverride",
  "skillsDir",
  "mcp",
] as const;

const SESSION_ID_PAYLOAD_KEYS = [
  "session_id",
  "sessionId",
  "thread_id",
  "threadId",
  "conversation_id",
  "conversationId",
] as const;

/**
 * Validates file permissions (0600 on POSIX), override-key restrictions, and Zod schema
 * for a local user harness profile JSON file. Single source of truth shared by CLI & doctor.
 */
export function inspectLocalHarnessProfileFile(filePath: string): HarnessWakeProfile {
  if (process.platform !== "win32") {
    const st = statSync(filePath);
    if ((st.mode & 0o077) !== 0) {
      throw new Error(
        `Refusing to load harness profile "${filePath}" with insecure permissions (expected 0600)`,
      );
    }
  }
  const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  if (!isPlainRecord(raw)) {
    throw new Error(`Refusing harness profile "${filePath}": expected JSON object`);
  }
  if (
    raw.source === "shipped" ||
    DISALLOWED_PROFILE_OVERRIDE_KEYS.some((key) => key in raw)
  ) {
    throw new Error(
      `Refusing harness profile "${filePath}": disallowed override keys detected`,
    );
  }
  return harnessWakeProfileSchema.parse({
    ...raw,
    source: "user",
  });
}

/**
 * Detects whether the current process is executing inside an active ADE agent session
 * by inspecting environment variable markers from shipped and custom harness profiles.
 */
export function detectActiveAgentMarkers(
  env: Readonly<Record<string, string | undefined>> = process.env,
  extraMarkers: readonly string[] = [],
): readonly string[] {
  const allMarkers = new Set<string>(extraMarkers);
  for (const profile of SHIPPED_HARNESS_WAKE_PROFILES) {
    for (const marker of profile.markers) {
      allMarkers.add(marker);
    }
  }
  const active: string[] = [];
  for (const marker of allMarkers) {
    const val = env[marker];
    if (typeof val === "string" && val.trim().length > 0) {
      active.push(marker);
    }
  }
  return active;
}

/**
 * Refuses modifying local harness profile files from inside an active ADE agent session.
 */
export function assertSafeProfileMutation(
  profile?: Pick<HarnessWakeProfile, "markers">,
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const activeMarkers = detectActiveAgentMarkers(env, profile?.markers ?? []);
  if (activeMarkers.length > 0) {
    throw new Error(
      `Refusing to modify harness configuration inside an active agent session (detected markers: ${activeMarkers.join(", ")})`,
    );
  }
}

export function loadAllHarnessProfiles(
  options?: LoadHarnessProfileOptions,
): readonly HarnessWakeProfile[] {
  const byName = new Map<string, HarnessWakeProfile>();
  for (const shipped of SHIPPED_HARNESS_WAKE_PROFILES) {
    byName.set(shipped.name, shipped);
  }

  const configDir = options?.configDir ?? getDefaultHarnessesConfigDir();
  if (!existsSync(configDir)) {
    return [...byName.values()];
  }

  const entries = readdirSync(configDir).filter((name) => name.endsWith(".json")).sort();
  for (const entry of entries) {
    const parsed = inspectLocalHarnessProfileFile(join(configDir, entry));
    byName.set(parsed.name, parsed);
  }

  return [...byName.values()];
}

export function resolveHarnessProfile(
  harnessName: string,
  options?: LoadHarnessProfileOptions,
): HarnessWakeProfile {
  const requested = harnessName.trim().toLowerCase();
  if (isNeutralHostKind(requested)) {
    return GENERIC_HARNESS_PROFILE;
  }
  const normalized = normalizeHostKind(requested);
  const profiles = loadAllHarnessProfiles(options);
  const found = profiles.find((p) => p.name === normalized);
  if (!found) {
    throw new Error(
      `Unknown harness "${harnessName}". Known harnesses: ${profiles.map((p) => p.name).join(", ")}. Omit --harness (or pass --harness any) for generic auto-discovery.`,
    );
  }
  return found;
}

export function saveUserHarnessProfile(
  profile: Omit<HarnessWakeProfile, "source">,
  options?: {
    readonly configDir?: string | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  },
): string {
  const validated = harnessWakeProfileSchema.parse({
    ...profile,
    source: "user",
  });
  assertSafeProfileMutation(validated, options?.env ?? process.env);

  const configDir = resolve(options?.configDir ?? getDefaultHarnessesConfigDir());
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const targetPath = join(configDir, `${validated.name}.json`);
  writeFileSync(targetPath, JSON.stringify(validated, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  if (process.platform !== "win32") {
    chmodSync(targetPath, 0o600);
  }
  return targetPath;
}

export function resolveSessionIdFromContext(
  profile: Pick<HarnessWakeProfile, "sessionEnv">,
  options?: {
    readonly explicitSessionId?: string | undefined;
    readonly stdinPayload?: Readonly<Record<string, unknown>> | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  },
): string | undefined {
  if (options?.explicitSessionId?.trim()) {
    return options.explicitSessionId.trim();
  }
  const payload = options?.stdinPayload;
  if (payload) {
    for (const key of SESSION_ID_PAYLOAD_KEYS) {
      const value = payload[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
    }
  }
  const env = options?.env ?? process.env;
  if (profile.sessionEnv) {
    const envVal = env[profile.sessionEnv];
    if (typeof envVal === "string" && envVal.trim().length > 0) {
      return envVal.trim();
    }
  }
  return undefined;
}

/**
 * Single source of truth for the clean-environment fallback origin. Must stay in lockstep with
 * the Server/Desktop Sidecar default port (`PORT` default 3456, see docs/DEPLOYMENT.md) so a
 * `doctor`/`mcp` run with no `--url`, no `INKADE_URL`, and no `local-server.json` still reaches
 * the documented default server.
 */
export const INKADE_DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:3456";

export function resolveInkadeConnectionOptions(options?: {
  readonly url?: string | undefined;
  readonly token?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}): { readonly baseUrl: string; readonly token?: string | undefined } {
  const env = options?.env ?? process.env;
  const rawUrl =
    options?.url?.trim() ||
    env.INKADE_URL?.trim() ||
    env.INKADE_BASE_URL?.trim() ||
    INKADE_DEFAULT_LOCAL_BASE_URL;
  const token = options?.token?.trim() || env.INKADE_TOKEN?.trim() || undefined;
  return {
    baseUrl: normalizeBaseUrl(rawUrl),
    ...(token ? { token } : {}),
  };
}
