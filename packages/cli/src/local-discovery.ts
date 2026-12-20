import { lstatSync, readFileSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { join, resolve } from "node:path";
import { isoTimestampSchema, jsonRecordSchema, normalizeBaseUrl } from "@inkade/core";
import { composeSignalWithDeadline, type ComposedDeadlineSignal } from "@inkade/sdk";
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
  readonly secret?: string | undefined;
}

export interface ResolvedLocalServerTarget {
  readonly baseUrl: string;
  readonly sidecarSecret?: string | undefined;
}

export interface DiscoverLocalSidecarServerOptions {
  readonly discoveryPath?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly homeDir?: string | undefined;
  readonly fetchImpl?: BridgeFetchLike | undefined;
  readonly isPidAlive?: IsPidAliveFn | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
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
  readonly signal?: AbortSignal | undefined;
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

  let secret: string | undefined;
  if ("secret" in obj && obj.secret !== undefined) {
    if (typeof obj.secret !== "string") {
      return null;
    }
    const trimmedSecret = obj.secret.trim();
    // Reject empty, whitespace, or control chars to prevent HTTP header injection.
    if (!/^[!-~]{1,512}$/.test(trimmedSecret)) {
      return null;
    }
    secret = trimmedSecret;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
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
    ...(secret !== undefined ? { secret } : {}),
  };
}

function raceDiscoveryWithSignal<T>(
  operation: Promise<T>,
  composed: ComposedDeadlineSignal,
  onLateResolve?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const detach = (): void => {
      composed.signal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      detach();
      const reason: unknown = composed.didTimeout()
        ? composed.getTimeoutError()
        : composed.signal.reason;
      reject(reason instanceof Error ? reason : new Error("Local sidecar discovery aborted"));
    };
    if (composed.signal.aborted) {
      void operation.then(undefined, () => undefined);
      onAbort();
      return;
    }
    composed.signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => {
        if (settled) {
          onLateResolve?.(value);
          return;
        }
        settled = true;
        detach();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        detach();
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/**
 * Discovers a running local Desktop Sidecar via `local-server.json`, verifying
 * non-symlink regular file status, strict loopback origin, OS PID liveness, and `/api/v1/health`.
 */
export async function discoverLocalSidecarServer(
  options: DiscoverLocalSidecarServerOptions = {},
): Promise<DiscoveredLocalSidecarServer | null> {
  if (options.signal?.aborted) {
    return null;
  }
  const env = options.env ?? process.env;
  const discoveryPath =
    options.discoveryPath ?? resolveDefaultLocalServerDiscoveryPath(env, options.homeDir);

  let rawJson: unknown;
  try {
    const st = lstatSync(discoveryPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return null;
    }
    rawJson = JSON.parse(readFileSync(discoveryPath, "utf8")) as unknown;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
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
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
      ? options.timeoutMs
      : DEFAULT_LOCAL_SIDECAR_HEALTH_TIMEOUT_MS;
  if (timeoutMs <= 0) {
    return null;
  }

  const composed = composeSignalWithDeadline(options.signal, timeoutMs, {
    message: `Local sidecar health check timed out after ${timeoutMs}ms`,
  });

  try {
    const res = await raceDiscoveryWithSignal(
      fetchFn(`${parsed.url}/api/v1/health`, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: composed.signal,
      }),
      composed,
      (lateRes) => {
        void lateRes.body?.cancel().then(undefined, () => undefined);
      },
    );
    if (!res.ok) {
      return null;
    }
    const bodyRaw = await raceDiscoveryWithSignal(res.json() as Promise<unknown>, composed);
    const bodyParsed = jsonRecordSchema.safeParse(bodyRaw);
    if (!bodyParsed.success || bodyParsed.data.ok !== true) {
      return null;
    }
    return parsed;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  } finally {
    composed.cleanup();
  }
}

/**
 * Resolves the target server URL and optional auto-discovered local Sidecar secret,
 * prioritizing explicit `--url`/env/profile overrides (which never attach local secrets).
 */
export async function resolveMcpTargetBaseUrlWithSecret(
  options: ResolveMcpTargetBaseUrlOptions = {},
): Promise<ResolvedLocalServerTarget> {
  const env = options.env ?? process.env;
  const explicit = options.explicitUrl?.trim();
  if (explicit) {
    return { baseUrl: normalizeBaseUrl(explicit) };
  }
  const envUrl = env.INKADE_URL?.trim() || env.INKADE_BASE_URL?.trim();
  if (envUrl) {
    return { baseUrl: normalizeBaseUrl(envUrl) };
  }
  const profileUrl = options.profileServerUrl?.trim();
  if (profileUrl) {
    return { baseUrl: normalizeBaseUrl(profileUrl) };
  }

  const discovered = await discoverLocalSidecarServer({
    discoveryPath: options.discoveryPath,
    env,
    homeDir: options.homeDir,
    fetchImpl: options.fetchImpl,
    isPidAlive: options.isPidAlive,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  });
  if (discovered) {
    return {
      baseUrl: discovered.url,
      ...(discovered.secret ? { sidecarSecret: discovered.secret } : {}),
    };
  }

  return { baseUrl: resolveInkadeConnectionOptions({ env }).baseUrl };
}

/**
 * Resolves the target server URL for CLI commands, prioritizing explicit flags/env/profile URL
 * and otherwise auto-discovering a live Desktop Local Standalone Sidecar before falling back.
 */
export async function resolveMcpTargetBaseUrl(
  options: ResolveMcpTargetBaseUrlOptions = {},
): Promise<string> {
  return (await resolveMcpTargetBaseUrlWithSecret(options)).baseUrl;
}

/**
 * Wraps a fetch implementation to attach `X-Inkade-Sidecar-Secret` strictly for the
 * expected discovered loopback origin.
 */
export function buildSidecarSecretFetch(
  sidecarSecret?: string,
  targetBaseUrl?: string,
  baseFetch?: BridgeFetchLike,
): BridgeFetchLike | undefined {
  const delegate: BridgeFetchLike =
    baseFetch ?? ((input, init) => globalThis.fetch(input, init));
  const trimmedSecret = sidecarSecret?.trim();
  if (!trimmedSecret) {
    return baseFetch;
  }

  let expectedOrigin: string | null = null;
  if (targetBaseUrl) {
    try {
      expectedOrigin = new URL(normalizeBaseUrl(targetBaseUrl)).origin;
    } catch {
      expectedOrigin = null;
    }
  }

  return (input, init) => {
    const requestUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    let sameOrigin = expectedOrigin === null;
    if (expectedOrigin !== null) {
      try {
        sameOrigin = new URL(requestUrl).origin === expectedOrigin;
      } catch {
        sameOrigin = false;
      }
    }
    if (!sameOrigin) {
      return delegate(input, init);
    }

    const baseHeaders = init?.headers ?? (input instanceof Request ? input.headers : undefined);
    const headers = new Headers(baseHeaders);
    if (!headers.has("x-inkade-sidecar-secret")) {
      headers.set("x-inkade-sidecar-secret", trimmedSecret);
    }
    return delegate(input, { ...init, headers });
  };
}
