function firstHeaderValue(raw?: string | null): string | undefined {
  const val = raw?.split(",")[0]?.trim();
  return val || undefined;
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

/**
 * Resolves the external request origin (`scheme://host`) respecting reverse-proxy headers.
 */
export function resolveForwardedOrigin(
  req: Request,
  headers?: Pick<Headers, "get">,
): string {
  const h = headers ?? req.headers;
  const reqUrl = new URL(req.url);
  const forwardedHost = firstHeaderValue(h.get("x-forwarded-host")) ?? firstHeaderValue(h.get("host"));
  const forwardedProto = firstHeaderValue(h.get("x-forwarded-proto"));
  if (forwardedHost) {
    const proto = forwardedProto || reqUrl.protocol.replace(":", "");
    return `${proto}://${forwardedHost}`;
  }
  return reqUrl.origin;
}

/**
 * Resolves the forwarded host (without scheme normalization beyond header priority) for host checks.
 */
export function resolveForwardedHost(
  req: Request,
  headers?: Pick<Headers, "get">,
): string {
  const h = headers ?? req.headers;
  return firstHeaderValue(h.get("x-forwarded-host")) ?? firstHeaderValue(h.get("host")) ?? new URL(req.url).host;
}

/**
 * Resolves origin + sanitized reverse-proxy prefix (suitable for MCP card base URLs & webhooks).
 */
export function resolveForwardedBaseUrl(
  req: Request,
  fallbackBasePath = "",
  headers?: Pick<Headers, "get">,
): { readonly origin: string; readonly prefix: string; readonly baseUrl: string } {
  const h = headers ?? req.headers;
  const origin = resolveForwardedOrigin(req, h).replace(/\/+$/, "");
  const prefix = sanitizeForwardedPrefix(h.get("x-forwarded-prefix") ?? fallbackBasePath);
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
