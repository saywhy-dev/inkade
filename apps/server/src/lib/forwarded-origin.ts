function firstHeaderValue(raw?: string | null): string | undefined {
  const val = raw?.split(",")[0]?.trim();
  return val || undefined;
}

/** Schemes a reverse proxy is allowed to assert through `X-Forwarded-Proto`. */
const ALLOWED_FORWARDED_PROTOCOLS: ReadonlySet<string> = new Set(["http", "https"]);

/**
 * Hostname label: alphanumerics/underscore at both ends, hyphens and underscores inside.
 * Anything else (quotes, angle brackets, `@`, `/`, `\`, spaces, control characters, `%`) is
 * rejected so a hostile forwarded host can never reach `new URL()` or an `href`.
 */
const HOST_LABEL_PATTERN = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/i;
const IPV6_LITERAL_PATTERN = /^\[[0-9a-f:.]+\]$/i;
const PORT_PATTERN = /^\d{1,5}$/;
const MAX_HOSTNAME_LENGTH = 253;
const MAX_HOST_HEADER_LENGTH = 253 + 6;

/** Reverse-proxy trust hints resolved once per request by the server composition root. */
export interface ForwardedTrust {
  readonly trustProxy?: boolean | undefined;
}

/** Deployment-level reverse-proxy trust policy derived from one shared env contract. */
export interface ProxyTrustPolicy {
  readonly trustProxy: boolean;
  readonly trustedProxyHops: number;
}

const DEFAULT_TRUSTED_PROXY_HOPS = 1;
const MAX_TRUSTED_PROXY_HOPS = 16;

function parsePositiveHopCount(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return Math.min(parsed, MAX_TRUSTED_PROXY_HOPS);
}

/**
 * Resolves the deployment-level reverse-proxy policy used by origin resolution, CSRF checks,
 * and rate-limit client keying. `INKADE_TRUST_PROXY=true` trusts forwarding headers, and a
 * positive integer is shorthand for that value plus the hop count. An explicit
 * `INKADE_TRUSTED_PROXY_HOPS` always overrides the hop count. All other values fail closed.
 */
export function resolveProxyTrustFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ProxyTrustPolicy {
  const rawTrust = (env.INKADE_TRUST_PROXY ?? "").trim().toLowerCase();
  const explicitHops = parsePositiveHopCount(env.INKADE_TRUSTED_PROXY_HOPS);
  const trustHops = parsePositiveHopCount(rawTrust);
  const trustProxy = rawTrust === "true" || trustHops !== null;
  return {
    trustProxy,
    trustedProxyHops: explicitHops ?? trustHops ?? DEFAULT_TRUSTED_PROXY_HOPS,
  };
}

/**
 * Reads the deployment-level `INKADE_TRUST_PROXY` flag. Positive integer hop counts are trusted
 * shorthand; any other value except `true` fails closed.
 */
export function resolveTrustProxyFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return resolveProxyTrustFromEnv(env).trustProxy;
}

function hasValidHostname(host: string): boolean {
  if (IPV6_LITERAL_PATTERN.test(host)) return true;
  if (host.length === 0 || host.length > MAX_HOSTNAME_LENGTH) return false;
  const labels = host.split(".");
  return labels.every(
    (label) => label.length > 0 && label.length <= 63 && HOST_LABEL_PATTERN.test(label),
  );
}

function splitHostAndPort(value: string): { readonly host: string; readonly port: string | null } | null {
  if (value.startsWith("[")) {
    const close = value.indexOf("]");
    if (close < 0) return null;
    const host = value.slice(0, close + 1);
    const rest = value.slice(close + 1);
    if (rest === "") return { host, port: null };
    if (!rest.startsWith(":")) return null;
    return { host, port: rest.slice(1) };
  }
  const colon = value.lastIndexOf(":");
  if (colon < 0) return { host: value, port: null };
  // More than one colon outside brackets is a malformed (or un-bracketed IPv6) host header.
  if (value.indexOf(":") !== colon) return null;
  return { host: value.slice(0, colon), port: value.slice(colon + 1) };
}

/**
 * Validates a `host[:port]` header value and returns its normalized lowercase form, or
 * `undefined` when the value is not a syntactically legal host. Never throws.
 */
export function sanitizeForwardedHostValue(raw?: string | null): string | undefined {
  const value = firstHeaderValue(raw);
  if (!value || value.length > MAX_HOST_HEADER_LENGTH) return undefined;
  const split = splitHostAndPort(value);
  if (!split) return undefined;
  if (!hasValidHostname(split.host)) return undefined;
  if (split.port !== null) {
    if (!PORT_PATTERN.test(split.port)) return undefined;
    const portNumber = Number.parseInt(split.port, 10);
    if (!Number.isFinite(portNumber) || portNumber < 1 || portNumber > 65_535) return undefined;
  }
  return split.port === null ? split.host.toLowerCase() : `${split.host.toLowerCase()}:${split.port}`;
}

/**
 * Validates `X-Forwarded-Proto` against the strict `http` / `https` allowlist so a poisoned
 * header can never inject a `javascript://` (or any other) scheme into generated URLs.
 */
export function sanitizeForwardedProtoValue(raw?: string | null): "http" | "https" | undefined {
  const value = firstHeaderValue(raw)?.toLowerCase();
  if (!value || !ALLOWED_FORWARDED_PROTOCOLS.has(value)) return undefined;
  return value === "https" ? "https" : "http";
}

/**
 * Validates and normalizes `X-Forwarded-Prefix` / configured reverse-proxy base path.
 * Rejects protocol-relative URLs, embedded schemes, spaces, and HTML/script characters.
 */
export function sanitizeForwardedPrefix(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return "";
  const normalized = trimmed.replace(/\/+$/, "");
  if (!normalized || normalized.includes("//") || !/^\/[a-zA-Z0-9/_-]+$/.test(normalized)) {
    return "";
  }
  return normalized;
}

function parseRequestUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    // intentional-fallback: a malformed request URL cannot yield an origin; callers fail closed.
    return null;
  }
}

function resolveTrust(trust?: ForwardedTrust): boolean {
  return trust?.trustProxy ?? resolveTrustProxyFromEnv();
}

/**
 * Resolves the external request origin (`scheme://host`) respecting reverse-proxy headers.
 *
 * Forwarded headers are consulted **only** when the deployment trusts a proxy, and even then
 * both `X-Forwarded-Host` and `X-Forwarded-Proto` are strictly validated: an illegal value is
 * ignored (falling back to the request URL origin) instead of being interpolated into a URL.
 * This function never throws, so a hostile header can never surface as a 500 that echoes it.
 */
export function resolveForwardedOrigin(
  req: Request,
  headers?: Pick<Headers, "get">,
  trust?: ForwardedTrust,
): string {
  const h = headers ?? req.headers;
  const reqUrl = parseRequestUrl(req.url);
  const fallbackOrigin = reqUrl?.origin ?? "http://localhost";
  if (!resolveTrust(trust)) return fallbackOrigin;

  const forwardedHost = sanitizeForwardedHostValue(h.get("x-forwarded-host"));
  if (!forwardedHost) return fallbackOrigin;

  const proto =
    sanitizeForwardedProtoValue(h.get("x-forwarded-proto")) ??
    (reqUrl?.protocol === "https:" ? "https" : "http");
  try {
    const composed = new URL(`${proto}://${forwardedHost}`);
    return composed.origin;
  } catch {
    // intentional-fallback: defensive net; unparseable combinations fall back to the real origin.
    return fallbackOrigin;
  }
}

/**
 * Resolves the effective request host (without scheme) for host checks.
 *
 * `X-Forwarded-Host` wins only when the proxy is trusted; the raw `Host` header is always
 * syntax-validated before use so no header value can escape into a URL or an HTML attribute.
 */
export function resolveForwardedHost(
  req: Request,
  headers?: Pick<Headers, "get">,
  trust?: ForwardedTrust,
): string {
  const h = headers ?? req.headers;
  const reqUrl = parseRequestUrl(req.url);
  if (resolveTrust(trust)) {
    const forwardedHost = sanitizeForwardedHostValue(h.get("x-forwarded-host"));
    if (forwardedHost) return forwardedHost;
  }
  const hostHeader = sanitizeForwardedHostValue(h.get("host"));
  if (hostHeader) return hostHeader;
  return reqUrl?.host ?? "localhost";
}

/**
 * Resolves origin + sanitized reverse-proxy prefix (suitable for MCP card base URLs & webhooks).
 */
export function resolveForwardedBaseUrl(
  req: Request,
  fallbackBasePath = "",
  headers?: Pick<Headers, "get">,
  trust?: ForwardedTrust,
): { readonly origin: string; readonly prefix: string; readonly baseUrl: string } {
  const h = headers ?? req.headers;
  const origin = resolveForwardedOrigin(req, h, trust).replace(/\/+$/, "");
  // A mounted sub-path is only taken from the forwarded header when the proxy is trusted; an
  // invalid or absent value falls back to the deployment's configured base path.
  const forwardedPrefix = resolveTrust(trust) ? h.get("x-forwarded-prefix") : null;
  const prefix =
    sanitizeForwardedPrefix(forwardedPrefix) || sanitizeForwardedPrefix(fallbackBasePath);
  return {
    origin,
    prefix,
    baseUrl: `${origin}${prefix}`,
  };
}

/**
 * Extracts caller browser origin from `Origin` or `Referer` request headers.
 */
export function extractClientOriginFromHeaders(
  originHeader?: string | null,
  refererHeader?: string | null,
): string | undefined {
  const direct = originHeader?.trim();
  if (direct && direct !== "null") {
    return direct;
  }
  const ref = refererHeader?.trim();
  if (!ref) return undefined;
  try {
    return new URL(ref).origin;
  } catch {
    // intentional-fallback: best-effort lookup failed; undefined is a valid fallback
    return undefined;
  }
}
