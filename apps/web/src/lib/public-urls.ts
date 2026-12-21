import { getAppBasePath, withBasePath } from "@inkade/editor/base-path";
import { readStorageString } from "./storage.ts";

const DESKTOP_SERVER_URL_KEY = "inkade:desktop:serverUrl";

/**
 * Single source of truth for constructing human-facing absolute app URLs (`origin + basePath`).
 * Honors the configured remote desktop/server base URL when present.
 */
export function resolveWebAppBaseUrl(baseUrl?: string): string {
  const explicit = baseUrl?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  if (typeof window !== "undefined") {
    const configured = readStorageString(window.localStorage, DESKTOP_SERVER_URL_KEY);
    if (configured && /^https?:\/\//i.test(configured)) {
      return configured.replace(/\/+$/, "");
    }
  }
  const basePath = getAppBasePath();
  if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
    return `${window.location.origin.replace(/\/+$/, "")}${basePath}`;
  }
  return basePath;
}

export function buildAbsoluteAppUrl(path: string, baseUrl?: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const base = resolveWebAppBaseUrl(baseUrl);
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function buildAppAttachmentDownloadUrl(attachmentId: string): string {
  return buildAbsoluteAppUrl(`/api/v1/attachments/${encodeURIComponent(attachmentId)}/download`);
}

/**
 * Single source of truth for constructing human-facing public share URLs (`/share/<token>`).
 * Never hand-build `/api/v1/public/shares/<token>` URLs in UI copy or share buttons.
 */
export function buildPublicShareUrl(baseUrl: string, token: string): string {
  const trimmed = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const path = `/share/${encodeURIComponent(token)}`;
  return trimmed ? `${trimmed}${path}` : withBasePath(path);
}
