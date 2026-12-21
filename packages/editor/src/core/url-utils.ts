import {
  isSafeExportHref,
  isSafeExportSrc,
  isSafeExternalDeepLink,
  isSafeExternalUrl,
  parseInternalDocumentHref,
} from "@inkade/core/pure";

export { parseInternalDocumentHref };

const SAFE_EXTRA_DATA_IMAGE_REGEX =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|ico|svg\+xml);base64,[a-z0-9+/=]+$/i;
const VALID_DOMAIN_HOSTNAME_REGEX =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9]{2,})$/i;
const IPV4_HOSTNAME_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isAllowedHttpHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === "localhost") return true;
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    return /^\[[0-9a-f:]+\]$/i.test(normalized);
  }
  const ipv4Match = IPV4_HOSTNAME_REGEX.exec(normalized);
  if (ipv4Match) {
    return ipv4Match
      .slice(1, 5)
      .every((segment) => Number(segment) >= 0 && Number(segment) <= 255);
  }
  return VALID_DOMAIN_HOSTNAME_REGEX.test(normalized);
}

function normalizeHttpOrHttpsUrl(trimmed: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) {
    return null;
  }
  const candidate = /^https?:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!isSafeExternalUrl(candidate)) {
    return null;
  }
  try {
    const parsed = new URL(candidate);
    if (!isAllowedHttpHostname(parsed.hostname)) {
      return null;
    }
    return /^https?:/i.test(trimmed) ? trimmed : candidate;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

/**
 * Normalizes and validates user-entered link targets while delegating core scheme safety to `@inkade/core`.
 */
export function normalizeExternalUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.startsWith("//")) return null;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) {
    return isSafeExportHref(trimmed) ? trimmed : null;
  }
  if (/^inkade:\/\//i.test(trimmed)) {
    return isSafeExternalDeepLink(trimmed) ? trimmed : null;
  }
  if (/^mailto:/i.test(trimmed)) {
    return isSafeExportHref(trimmed) && /^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/i.test(trimmed)
      ? trimmed
      : null;
  }
  if (/^tel:/i.test(trimmed)) {
    return isSafeExportHref(trimmed) && /^tel:[+\d().-]+$/i.test(trimmed) ? trimmed : null;
  }
  return normalizeHttpOrHttpsUrl(trimmed);
}

/**
 * Normalizes and validates embedded image sources while delegating core URL safety checks to `@inkade/core`.
 */
export function normalizeImageUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.startsWith("//")) return null;
  if (SAFE_EXTRA_DATA_IMAGE_REGEX.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("/")) {
    return isSafeExportSrc(trimmed) ? trimmed : null;
  }
  return normalizeHttpOrHttpsUrl(trimmed);
}
