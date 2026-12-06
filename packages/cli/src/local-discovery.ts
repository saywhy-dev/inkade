import { readFileSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { join, resolve } from "node:path";
import { isoTimestampSchema, jsonRecordSchema, normalizeBaseUrl } from "@inkade/core";
import type { BridgeFetchLike } from "./mcp-bridge.ts";
import { defaultIsPidAlive, type IsPidAliveFn } from "./nudge.ts";
import { resolveInkadeConnectionOptions } from "./profiles.ts";

export const DEFAULT_LOCAL_SIDECAR_HEALTH_TIMEOUT_MS = 1500 as const;

export interface DiscoveredLocalSidecarServer {
  readonly url: string;
  readonly port: number;
  readonly pid: number;
  readonly serverInstanceId: string;
  readonly dataDir: string;
}

export interface DiscoverLocalSidecarServerOptions {
  readonly discoveryPath?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly homeDir?: string | undefined;
  readonly fetchImpl?: BridgeFetchLike | undefined;
  readonly isPidAlive?: IsPidAliveFn | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface ResolveMcpTargetBaseUrlOptions {
  readonly explicitUrl?: string | undefined;
  readonly profileServerUrl?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly homeDir?: string | undefined;
  readonly discoveryPath?: string | undefined;
  readonly fetchImpl?: BridgeFetchLike | undefined;
  readonly isPidAlive?: IsPidAliveFn | undefined;
  readonly timeoutMs?: number | undefined;
}

/**
 * Resolves `${XDG_CONFIG_HOME ?? homedir/.config}/inkade/local-server.json`,
 * matching the path written by `apps/server/src/sidecar-runtime.ts`.
 */
export function resolveDefaultLocalServerDiscoveryPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  homeDir?: string,
): string {
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfigHome) {
    return join(resolve(xdgConfigHome), "inkade", "local-server.json");
  }
  const resolvedHome =
    homeDir?.trim() || env.HOME?.trim() || env.USERPROFILE?.trim() || osHomedir();
  return join(resolve(resolvedHome), ".config", "inkade", "local-server.json");
}

/**
 * Validates raw discovery JSON strictly, accepting only loopback `http://127.0.0.1:<port>` targets.
 */
export function parseLocalServerDiscoveryPayload(
  raw: unknown,
): DiscoveredLocalSidecarServer | null {
  const recordResult = jsonRecordSchema.safeParse(raw);
  if (!recordResult.success) {
    return null;
  }
  const obj = recordResult.data;

  const rawUrl = typeof obj.url === "string" ? obj.url.trim() : "";
  const port = obj.port;
  const pid = obj.pid;
  const serverInstanceId =
    typeof obj.serverInstanceId === "string" ? obj.serverInstanceId.trim() : "";
  const dataDir = typeof obj.dataDir === "string" ? obj.dataDir.trim() : "";

  if (!rawUrl || !serverInstanceId || !dataDir) {
    return null;
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  if (!isoTimestampSchema.safeParse(obj.updatedAt).success) {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return null;
  }

  // Strictly enforce loopback IPv4 HTTP matching the declared port; never trust remote/arbitrary URLs on disk.
  if (
    parsedUrl.protocol !== "http:" ||
    parsedUrl.hostname !== "127.0.0.1" ||
    parsedUrl.port !== String(port) ||
    parsedUrl.username !== "" ||
    parsedUrl.password !== "" ||
    (parsedUrl.pathname !== "/" && parsedUrl.pathname !== "") ||
    parsedUrl.search !== "" ||
    parsedUrl.hash !== ""
  ) {
    return null;
  }

  return {
    url: normalizeBaseUrl(parsedUrl.origin),
    port,
    pid,
    serverInstanceId,
    dataDir,
  };
}

/**
 * Discovers a running local Desktop Sidecar via `local-server.json`, verifying
 * strict loopback origin, OS PID liveness, and a fast `/api/v1/health` probe.
 */
export async function discoverLocalSidecarServer(
  options: DiscoverLocalSidecarServerOptions = {},
): Promise<DiscoveredLocalSidecarServer | null> {
  const env = options.env ?? process.env;
  const discoveryPath =
    options.discoveryPath ?? resolveDefaultLocalServerDiscoveryPath(env, options.homeDir);

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(readFileSync(discoveryPath, "utf8")) as unknown;
  } catch {
    return null;
  }

  const parsed = parseLocalServerDiscoveryPayload(rawJson);
  if (!parsed) {
    return null;
  }

  const isAlive = options.isPidAlive ?? defaultIsPidAlive;
  if (!isAlive(parsed.pid)) {
    return null;
  }

  const fetchFn: BridgeFetchLike =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_LOCAL_SIDECAR_HEALTH_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const res = await fetchFn(`${parsed.url}/api/v1/health`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      return null;
    }
    const bodyRaw = (await res.json()) as unknown;
    const bodyParsed = jsonRecordSchema.safeParse(bodyRaw);
    if (!bodyParsed.success || bodyParsed.data.ok !== true) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves the target server URL for `inkade mcp`, prioritizing explicit flags/env/profile URL
 * and otherwise auto-discovering a live Desktop Local Standalone Sidecar before falling back.
 */
export async function resolveMcpTargetBaseUrl(
  options: ResolveMcpTargetBaseUrlOptions = {},
): Promise<string> {
  const env = options.env ?? process.env;
  const explicit = options.explicitUrl?.trim();
  if (explicit) {
    return normalizeBaseUrl(explicit);
  }
  const envUrl = env.INKADE_URL?.trim() || env.INKADE_BASE_URL?.trim();
  if (envUrl) {
    return normalizeBaseUrl(envUrl);
  }
  const profileUrl = options.profileServerUrl?.trim();
  if (profileUrl) {
    return normalizeBaseUrl(profileUrl);
  }

  const discovered = await discoverLocalSidecarServer({
    discoveryPath: options.discoveryPath,
    env,
    homeDir: options.homeDir,
    fetchImpl: options.fetchImpl,
    isPidAlive: options.isPidAlive,
    timeoutMs: options.timeoutMs,
  });
  if (discovered) {
    return discovered.url;
  }

  return resolveInkadeConnectionOptions({ env }).baseUrl;
}
