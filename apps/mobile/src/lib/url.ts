import { isSafeExternalUrl, normalizeBaseUrl } from "@inkade/core";

/**
 * Fast syntactic check for trimmed `http://` or `https://` URLs with non-whitespace body.
 */
export function isHttpUrl(raw: string): boolean {
  return /^https?:\/\/\S+$/i.test(raw.trim());
}

/**
 * Strict boundary validation for external HTTP(S) URLs using `@inkade/core` `isSafeExternalUrl`.
 */
export function isStrictHttpUrl(raw: string): boolean {
  return isSafeExternalUrl(raw);
}

/**
 * Validates and normalizes an Inkade server base URL, stripping trailing slashes.
 */
export function normalizeServerBaseUrl(raw: string): string | null {
  const trimmed = normalizeBaseUrl(raw);
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const pathname = parsed.pathname === "/" ? "" : parsed.pathname;
    return normalizeBaseUrl(`${parsed.protocol}//${parsed.host}${pathname}`);
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}
