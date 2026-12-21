import { ignoreExpectedError } from "../errors.ts";
import { safeDecodeUriComponent } from "../url-pure.ts";
import { CONTROL_OR_SPACE } from "../url-regex-pure.ts";

const MAX_URL_CHARS = 8192;
const SCHEME_PREFIX = /^([a-z][a-z0-9+.-]*):/i;
const RASTER_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i;
const EXTERNAL_SCHEMES = new Set(["http", "https"]);
const DEEP_LINK_SCHEMES = new Set(["http", "https", "inkade"]);
const EXPORT_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

const OBFUSCATION_ENTITIES: Readonly<Record<string, string>> = {
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
};

function fromCodePointOrEmpty(code: number): string {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return "";
  return String.fromCodePoint(code);
}

/** Decodes `&#58;` / `&colon;` style escapes so a scheme cannot hide behind entities. */
function decodeObfuscationEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]{1,6});/gi, (_full, hex: string) =>
      fromCodePointOrEmpty(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d{1,7});/g, (_full, dec: string) => fromCodePointOrEmpty(Number(dec)))
    .replace(
      /&([a-z]{2,8});/gi,
      (full, name: string) => OBFUSCATION_ENTITIES[name.toLowerCase()] ?? full,
    );
}

/**
 * Trims, decodes entity/percent obfuscation and rejects whitespace/control characters.
 * Percent escapes may not smuggle a scheme (`%6aavascript:`) or a control character
 * (`java%0Ascript:`) past the raw-string checks either.
 */
function normalizeUrlInput(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_CHARS) return null;
  const decoded = decodeObfuscationEntities(trimmed);
  if (CONTROL_OR_SPACE.test(decoded)) return null;
  if (decoded.includes("%")) {
    const percentDecoded = safeDecodeUriComponent(decoded);
    if (percentDecoded !== decoded) {
      if (/[\u0000-\u001f\u007f]/.test(percentDecoded)) return null;
      // `%20` padding would otherwise hide `  javascript:` behind a relative-looking href.
      if (percentDecoded !== percentDecoded.trim()) return null;
      const rawScheme = SCHEME_PREFIX.exec(decoded)?.[1]?.toLowerCase();
      const decodedScheme = SCHEME_PREFIX.exec(percentDecoded)?.[1]?.toLowerCase();
      if (decodedScheme && decodedScheme !== rawScheme) return null;
    }
  }
  return decoded;
}

/**
 * True only for absolute `http:` / `https:` URLs with a host. Blocks `javascript:`,
 * `vbscript:`, `data:`, `file:`, protocol-relative URLs and whitespace/newline tricks.
 */
export function isSafeExternalUrl(raw: string): boolean {
  const value = normalizeUrlInput(raw);
  if (!value) return false;
  const scheme = SCHEME_PREFIX.exec(value)?.[1]?.toLowerCase();
  if (!scheme || !EXTERNAL_SCHEMES.has(scheme)) return false;
  try {
    const parsed = new URL(value);
    return EXTERNAL_SCHEMES.has(parsed.protocol.replace(/:$/, "")) && parsed.hostname.length > 0;
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return false;
  }
}

/**
 * True for relative paths, `#anchor`, `http(s)`, `mailto`, `tel` and base64 raster
 * `data:image/(png|jpeg|gif|webp)` URLs. `data:image/svg+xml` and `data:text/html`
 * are always refused because they execute script.
 */
export function isSafeExportHref(raw: string): boolean {
  const value = normalizeUrlInput(raw);
  if (!value) return false;
  const scheme = SCHEME_PREFIX.exec(value)?.[1]?.toLowerCase();
  if (!scheme) return true;
  if (scheme === "data") return RASTER_DATA_URL.test(value);
  if (!EXPORT_SCHEMES.has(scheme)) return false;
  if (scheme === "mailto" || scheme === "tel") {
    return value.length > scheme.length + 1;
  }
  try {
    const parsed = new URL(value);
    return EXTERNAL_SCHEMES.has(parsed.protocol.replace(/:$/, "")) && parsed.hostname.length > 0;
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return false;
  }
}

/** `<img>`/`<source>` counterpart of {@link isSafeExportHref}. */
export function isSafeExportSrc(raw: string): boolean {
  return isSafeExportHref(raw);
}

/**
 * Validates persisted `deepLink` targets before rendering links or launching external hosts.
 * Allows relative single-slash routes (`/threads/...`), `http(s):` URLs, and `inkade:` URIs.
 */
export function isSafeExternalDeepLink(raw: string): boolean {
  const value = normalizeUrlInput(raw);
  if (!value) return false;
  if (value.startsWith("/")) {
    return !value.startsWith("//");
  }
  const scheme = SCHEME_PREFIX.exec(value)?.[1]?.toLowerCase();
  if (!scheme || !DEEP_LINK_SCHEMES.has(scheme)) return false;
  if (scheme === "http" || scheme === "https") {
    return isSafeExternalUrl(value);
  }
  if (value.startsWith("inkade://")) {
    const rest = value.slice("inkade://".length);
    return rest.length > 0 && !rest.startsWith("/");
  }
  return value.length > "inkade:".length;
}

/**
 * Extracts a display-ready hostname (without leading `www.`) from an HTTP(S) URL.
 */
export function extractSourceDomain(sourceUrl?: string | null): string | null {
  if (!sourceUrl) return null;
  try {
    const parsed = new URL(sourceUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const hostname = parsed.hostname.replace(/^www\./i, "");
    return hostname || null;
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}

/**
 * Trims whitespace and strips trailing slashes from a service or app base URL.
 */
export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

/**
 * Parses an HTTP/HTTPS origin or URL string into a `URL`, returning `null` for invalid or unsupported schemes.
 */
export function tryParseOrigin(raw?: string | null): URL | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed;
    }
    return null;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}
