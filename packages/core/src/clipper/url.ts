const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "igsh",
  "ref_src",
  "ref_url",
  "spm",
  "spm_id_from",
  "vd_source",
  "share_source",
  "share_medium",
  "share_plat",
  "share_from",
  "share_tag",
  "chksm",
  "poc_token",
  "from_source",
  "nsukey",
  "mpshare",
  "srcid",
  "_hsenc",
  "_hsmi",
  "vero_id",
  "yclid",
]);

const WECHAT_TRACKING_PARAMS = new Set([
  "chksm",
  "scene",
  "ascene",
  "clicktime",
  "enterid",
  "pass_ticket",
  "exportkey",
  "devicetype",
  "abtest_cookie",
  "subscene",
  "sessionid",
]);

function isTrackingParam(key: string, hostname: string): boolean {
  const lower = key.toLowerCase();
  if (lower.startsWith("utm_")) return true;
  if (TRACKING_QUERY_PARAMS.has(lower)) return true;
  if (hostname === "mp.weixin.qq.com" && WECHAT_TRACKING_PARAMS.has(lower)) return true;
  return false;
}

/**
 * Normalizes a web URL for stable clip deduplication and lookup across extension, web, and server.
 */
export function normalizeClipUrl(
  rawUrl: string,
  options?: { readonly stripTrackingParams?: boolean | undefined },
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  const stripTracking = options?.stripTrackingParams ?? true;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    let port = parsed.port;
    if ((protocol === "http:" && port === "80") || (protocol === "https:" && port === "443")) {
      port = "";
    }
    const host = port ? `${hostname}:${port}` : hostname;
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";

    const entries: Array<[string, string]> = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      if (stripTracking && isTrackingParam(k, hostname)) {
        continue;
      }
      entries.push([k, v]);
    }
    entries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));

    const searchParams = new URLSearchParams();
    for (const [k, v] of entries) {
      searchParams.append(k, v);
    }
    const qs = searchParams.toString();
    return `${protocol}//${host}${pathname}${qs ? `?${qs}` : ""}`;
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return trimmed;
  }
}
