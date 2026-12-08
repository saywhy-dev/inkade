import { resolveForwardedOrigin } from "../lib/forwarded-origin.ts";

export const TRUSTED_NATIVE_SHELL_ORIGINS = [
  "tauri://localhost",
  "http://tauri.localhost",
  "https://appassets.androidplatform.net",
  "inkade-app://localhost",
] as const;

const TRUSTED_NATIVE_SHELL_ORIGIN_SET = new Set<string>(TRUSTED_NATIVE_SHELL_ORIGINS);

export const DEFAULT_LOOPBACK_CORS_ORIGINS: readonly string[] = [
  "http://localhost",
  "http://localhost:*",
  "https://localhost",
  "https://localhost:*",
  "http://127.0.0.1",
  "http://127.0.0.1:*",
  "https://127.0.0.1",
  "https://127.0.0.1:*",
  "http://[::1]",
  "http://[::1]:*",
  "https://[::1]",
  "https://[::1]:*",
  ...TRUSTED_NATIVE_SHELL_ORIGINS,
];

export function parseOriginList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function tryExtractOrigin(raw?: string): string | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function canonicalOriginOf(parsed: URL): string | null {
  if (parsed.username || parsed.password) {
    return null;
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    return parsed.origin;
  }
  if (parsed.protocol === "chrome-extension:" || parsed.protocol === "moz-extension:") {
    if (
      !parsed.hostname ||
      parsed.port ||
      (parsed.pathname !== "" && parsed.pathname !== "/") ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}`;
  }
  if (parsed.protocol === "tauri:" || parsed.protocol === "inkade-app:") {
    if (
      parsed.hostname.toLowerCase() !== "localhost" ||
      parsed.port ||
      (parsed.pathname !== "" && parsed.pathname !== "/") ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return `${parsed.protocol}//localhost`;
  }
  return null;
}

export function isTrustedNativeShellOrigin(rawOrigin: string | null | undefined): boolean {
  const trimmed = rawOrigin?.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const canonical = canonicalOriginOf(parsed);
  if (!canonical) {
    return false;
  }
  return (
    trimmed.toLowerCase() === canonical.toLowerCase() &&
    TRUSTED_NATIVE_SHELL_ORIGIN_SET.has(canonical)
  );
}

function matchesSingleOriginPattern(
  parsedOrigin: URL,
  canonicalOrigin: string,
  rawOrigin: string,
  rawPattern: string,
): boolean {
  const pattern = rawPattern.trim();
  if (!pattern || pattern === "*" || pattern.toLowerCase() === "null") {
    return false;
  }

  if (pattern === "chrome-extension://*" || pattern === "moz-extension://*") {
    const expectedProtocol = pattern.startsWith("chrome-extension://")
      ? "chrome-extension:"
      : "moz-extension:";
    return parsedOrigin.protocol === expectedProtocol && rawOrigin.toLowerCase() === canonicalOrigin;
  }

  const hasPortWildcard = pattern.endsWith(":*");
  const basePattern = hasPortWildcard ? pattern.slice(0, -2) : pattern;
  const schemeSepIdx = basePattern.indexOf("://");
  if (schemeSepIdx <= 0) {
    return false;
  }
  const patternScheme = `${basePattern.slice(0, schemeSepIdx).toLowerCase()}:`;
  if (parsedOrigin.protocol !== patternScheme) {
    return false;
  }

  const authority = basePattern.slice(schemeSepIdx + 3);
  if (!authority || authority.includes("/") || authority.includes("?") || authority.includes("#")) {
    return false;
  }

  if (authority.startsWith("*.")) {
    const rest = authority.slice(2);
    const colonIdx = rest.lastIndexOf(":");
    const hasExplicitPort = colonIdx > 0 && /^\d+$/.test(rest.slice(colonIdx + 1));
    const wildcardDomain = (hasExplicitPort ? rest.slice(0, colonIdx) : rest).toLowerCase();
    const expectedPort = hasExplicitPort ? rest.slice(colonIdx + 1) : "";
    if (!wildcardDomain) return false;

    const host = parsedOrigin.hostname.toLowerCase();
    const dotSuffix = `.${wildcardDomain}`;
    if (!host.endsWith(dotSuffix) || host.length <= dotSuffix.length) {
      return false;
    }
    if (!hasPortWildcard && parsedOrigin.port !== expectedPort) {
      return false;
    }
    return rawOrigin.toLowerCase() === canonicalOrigin.toLowerCase();
  }

  try {
    const parsedPattern = new URL(basePattern);
    if (parsedPattern.protocol !== parsedOrigin.protocol) {
      return false;
    }
    if (parsedPattern.hostname.toLowerCase() !== parsedOrigin.hostname.toLowerCase()) {
      return false;
    }
    if (!hasPortWildcard && parsedPattern.port !== parsedOrigin.port) {
      return false;
    }
    return rawOrigin.toLowerCase() === canonicalOrigin.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * True when `origin` points at the local machine (loopback host).
 */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function buildCorsOriginAllowlist(options: {
  readonly baseURL?: string | undefined;
  readonly appOrigin?: string | undefined;
  readonly trustedOrigins?: readonly string[] | undefined;
  readonly corsOrigins?: readonly string[] | undefined;
  readonly envCorsOrigins?: string | undefined;
  /**
   * Forces loopback HTTP(S) origins into the allowlist even when a non-loopback production
   * `appOrigin`/`baseURL` is configured. Defaults to `true` for local/loopback deployments and
   * `false` once an explicit remote production origin is configured.
   */
  readonly allowLoopbackOrigins?: boolean | undefined;
}): readonly string[] {
  const explicitOrigins = [
    options.baseURL,
    options.appOrigin,
    process.env.INKADE_BASE_URL,
    process.env.INKADE_APP_ORIGIN,
  ]
    .map((configuredOrigin) => tryExtractOrigin(configuredOrigin))
    .filter((origin): origin is string => origin !== null);

  // A deployed public origin must not silently keep trusting `http://localhost:*` (any local
  // process could then drive a credentialed cross-origin request against the public server).
  const hasRemoteProductionOrigin = explicitOrigins.some((origin) => !isLoopbackOrigin(origin));
  const includeLoopbackOrigins = options.allowLoopbackOrigins ?? !hasRemoteProductionOrigin;

  const result = new Set<string>();
  if (includeLoopbackOrigins) {
    for (const origin of DEFAULT_LOOPBACK_CORS_ORIGINS) result.add(origin);
  } else {
    // Native desktop/mobile shells (Tauri, Android asset host) are unforgeable custom schemes and
    // must keep working when the app talks to a remote production server.
    for (const origin of TRUSTED_NATIVE_SHELL_ORIGINS) result.add(origin);
  }
  for (const extracted of explicitOrigins) result.add(extracted);
  for (const origin of options.trustedOrigins ?? []) {
    if (origin.trim()) result.add(origin.trim());
  }
  for (const origin of options.corsOrigins ?? []) {
    if (origin.trim()) result.add(origin.trim());
  }
  for (const origin of parseOriginList(options.envCorsOrigins ?? process.env.INKADE_CORS_ORIGINS)) {
    result.add(origin);
  }
  return [...result];
}

/**
 * Resolves Better Auth trustedOrigins for both local dev loopback and reverse-proxied public domains.
 */
export function buildBetterAuthTrustedOrigins(options: {
  readonly baseURL?: string | undefined;
  readonly appOrigin?: string | undefined;
  readonly trustedOrigins?: readonly string[] | undefined;
  readonly envTrustedOrigins?: string | undefined;
  readonly envCorsOrigins?: string | undefined;
}): string[] {
  const origins = new Set<string>([
    "http://localhost:*",
    "http://127.0.0.1:*",
    "http://[::1]:*",
    "https://localhost:*",
    "https://127.0.0.1:*",
    "https://[::1]:*",
  ]);

  const candidates = [
    tryExtractOrigin(options.baseURL),
    tryExtractOrigin(options.appOrigin),
    tryExtractOrigin(process.env.INKADE_BASE_URL),
    tryExtractOrigin(process.env.INKADE_APP_ORIGIN),
    ...(options.trustedOrigins ?? []),
    ...parseOriginList(options.envTrustedOrigins ?? process.env.INKADE_TRUSTED_ORIGINS),
    ...parseOriginList(options.envCorsOrigins ?? process.env.INKADE_CORS_ORIGINS),
  ];

  for (const item of candidates) {
    if (item?.trim()) {
      origins.add(item.trim());
    }
  }

  return [...origins];
}

export function isAllowedCorsOrigin(
  rawOrigin: string,
  allowedPatterns: readonly string[],
): boolean {
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const canonical = canonicalOriginOf(parsed);
  if (!canonical) {
    return false;
  }
  return allowedPatterns.some((pattern) =>
    matchesSingleOriginPattern(parsed, canonical, trimmed, pattern),
  );
}

export function isSameWebSocketOrigin(rawOrigin: string, req: Request): boolean {
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const canonical = canonicalOriginOf(parsed);
  if (!canonical || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return false;
  }
  if (trimmed.toLowerCase() !== canonical.toLowerCase()) {
    return false;
  }
  try {
    const reqOrigin = new URL(req.url).origin.toLowerCase();
    if (canonical.toLowerCase() === reqOrigin) {
      return true;
    }
    const forwardedOrigin = resolveForwardedOrigin(req).toLowerCase();
    return canonical.toLowerCase() === forwardedOrigin;
  } catch {
    return false;
  }
}
