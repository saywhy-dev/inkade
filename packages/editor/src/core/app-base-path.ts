const SAFE_BASE_PATH_RE = /^\/[a-zA-Z0-9/_-]+$/;

export function sanitizeAppBasePath(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return "";
  const normalized = trimmed.replace(/\/+$/, "");
  if (!normalized || normalized.includes("//") || !SAFE_BASE_PATH_RE.test(normalized)) {
    return "";
  }
  return normalized;
}

declare global {
  interface Window {
    __INKADE_BASE_PATH__?: string | undefined;
  }
}

/**
 * Resolves the deployed app base path from the server-injected meta tag / `<base href>` (or the
 * explicit test/runtime override), keeping every generated link consistent on sub-path mounts.
 */
export function getAppBasePath(): string {
  if (typeof window === "undefined") return "";
  if (typeof window.__INKADE_BASE_PATH__ === "string") {
    return sanitizeAppBasePath(window.__INKADE_BASE_PATH__);
  }
  if (typeof document !== "undefined") {
    const metaEl = document.querySelector('meta[name="inkade-base-path"]');
    const metaContent = metaEl?.getAttribute("content");
    if (metaContent !== null && metaContent !== undefined) {
      return sanitizeAppBasePath(metaContent);
    }
    const baseEl = document.querySelector("base[href]");
    const href = baseEl?.getAttribute("href");
    if (href) {
      try {
        const parsed = new URL(href, window.location.origin);
        return sanitizeAppBasePath(parsed.pathname);
      } catch {
        // intentional-fallback: malformed base href falls back to sanitized raw value
        return sanitizeAppBasePath(href);
      }
    }
  }
  return "";
}

export function withBasePath(path: string): string {
  if (!path) {
    return getAppBasePath() || "/";
  }
  if (/^https?:\/\//i.test(path)) return path;
  const base = getAppBasePath();
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

/**
 * Builds an absolute origin + basePath URL when a browser origin exists, or a base-path-prefixed
 * relative URL in SSR/headless contexts.
 */
function buildAbsoluteAppUrl(path: string, origin?: string | null): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const basePath = getAppBasePath();
  const resolvedOrigin =
    origin ??
    (typeof window !== "undefined" &&
    typeof window.location?.origin === "string" &&
    window.location.origin !== "null"
      ? window.location.origin
      : "");
  const pathWithBase = basePath ? `${basePath}${normalizedPath}` : normalizedPath;
  return resolvedOrigin ? `${resolvedOrigin.replace(/\/+$/, "")}${pathWithBase}` : pathWithBase;
}

export function buildAttachmentDownloadUrl(
  attachmentId: string,
  origin?: string | null,
): string {
  return buildAbsoluteAppUrl(
    `/api/v1/attachments/${encodeURIComponent(attachmentId)}/download`,
    origin,
  );
}
