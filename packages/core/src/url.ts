import { z } from "zod";

import { safeDecodeUriComponent } from "./url-pure.ts";

export { safeDecodeUriComponent } from "./url-pure.ts";

/**
 * Shared URL / regex safety primitives. Every URL that crosses a trust boundary
 * (embed bridge, mobile bridge, DOCX import, Garden & standalone HTML export)
 * must be validated here so the allowlist stays single-sourced.
 */

const MAX_URL_CHARS = 8192;
const MAX_REGEX_PATTERN_CHARS = 256;
const REGEX_CACHE_LIMIT = 512;

const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f]/;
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
  try {
    return String.fromCodePoint(code);
  } catch {
    // intentional-fallback: best-effort parse failed; empty string is a safe fallback
    return "";
  }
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
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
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
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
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

export const safeExternalUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(isSafeExternalUrl, "Unsafe external URL");

/**
 * Trims whitespace and strips trailing slashes from a service or app base URL.
 */
export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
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
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

const HAST_URL_ATTRIBUTES = [
  ["a", "href"],
  ["a", "xlinkhref"],
  ["a", "xlink:href"],
  ["area", "href"],
  ["link", "href"],
  ["use", "href"],
  ["use", "xlinkhref"],
  ["use", "xlink:href"],
  ["img", "src"],
  ["source", "src"],
  ["video", "src"],
  ["audio", "src"],
  ["iframe", "src"],
  ["embed", "src"],
  ["object", "data"],
  ["form", "action"],
  ["form", "formaction"],
  ["button", "formaction"],
  ["input", "formaction"],
] as const;

interface HastLikeNode {
  readonly tagName?: unknown;
  readonly properties?: Record<string, unknown>;
  readonly children?: unknown;
}

/**
 * Rehype-compatible transformer that drops every `href`/`src`/`data`/`action`/`formaction`
 * attribute whose value fails the export allowlist, including `javascript:`, `vbscript:`,
 * `data:text/html`, `data:image/svg+xml` and whitespace/entity obfuscations.
 */
export function sanitizeHastUrlAttributes(tree: unknown): void {
  if (!tree || typeof tree !== "object") return;
  const node = tree as HastLikeNode;
  const tagName = typeof node.tagName === "string" ? node.tagName.toLowerCase() : "";
  const properties = node.properties;
  if (properties && tagName) {
    for (const propKey of Object.keys(properties)) {
      const lowerAttr = propKey.toLowerCase();
      const matched = HAST_URL_ATTRIBUTES.some(
        ([allowedTag, attribute]) => allowedTag === tagName && attribute === lowerAttr,
      );
      if (!matched) continue;
      const current = properties[propKey];
      if (typeof current !== "string") continue;
      const safe =
        lowerAttr === "src" || lowerAttr === "data"
          ? isSafeExportSrc(current)
          : isSafeExportHref(current);
      if (!safe) delete properties[propKey];
    }
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      sanitizeHastUrlAttributes(child);
    }
  }
}

/** Unified plugin wrapper so exporters can `.use(rehypeSafeUrlAttributes)`. */
export function rehypeSafeUrlAttributes(): (tree: unknown) => void {
  return (tree: unknown) => sanitizeHastUrlAttributes(tree);
}

const safeRegexCache = new Map<string, RegExp | null>();

function rememberRegex(key: string, value: RegExp | null): RegExp | null {
  if (safeRegexCache.size >= REGEX_CACHE_LIMIT) {
    const oldest = safeRegexCache.keys().next();
    if (!oldest.done) safeRegexCache.delete(oldest.value);
  }
  safeRegexCache.set(key, value);
  return value;
}

/** Consumes a group prefix (`?:`, `?=`, `?!`, `?<=`, `?<!`, `?<name>`) so its `?` is not read as a quantifier. */
function skipGroupPrefix(pattern: string, openIndex: number): number {
  if (pattern.charAt(openIndex + 1) !== "?") return openIndex;
  if (pattern.charAt(openIndex + 2) !== "<") return openIndex + 1;
  const next = pattern.charAt(openIndex + 3);
  if (next === "=" || next === "!") return openIndex + 3;
  const nameEnd = pattern.indexOf(">", openIndex + 3);
  return nameEnd === -1 ? pattern.length : nameEnd;
}

/**
 * Static guard for user-supplied regular expressions. Refuses quantified groups that
 * already contain a quantifier or an alternation, backreferences and more than one
 * unbounded quantifier — the shapes that turn a 40 character URL into quadratic or
 * exponential backtracking.
 */
export function isSafeRegexPattern(pattern: string): boolean {
  if (typeof pattern !== "string" || !pattern) return false;
  if (pattern.length > MAX_REGEX_PATTERN_CHARS) return false;
  if (CONTROL_OR_SPACE.test(pattern)) return false;
  // Backreferences cannot be bounded by this check.
  if (/\\[1-9]|\\k</.test(pattern)) return false;

  let unboundedQuantifiers = 0;
  interface GroupState {
    unbounded: boolean;
    alternation: boolean;
    bounded: boolean;
  }
  const groups: GroupState[] = [];
  // Risk carried by the group that just closed and may be quantified next:
  // hard = contains an unbounded quantifier, soft = only an alternation,
  // bounded = only counted repeats like `{1,5}`.
  let pendingRisk: "none" | "bounded" | "soft" | "hard" = "none";
  let escaped = false;
  let inClass = false;

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern.charAt(i);
    if (escaped) {
      escaped = false;
      pendingRisk = "none";
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      pendingRisk = "none";
      continue;
    }
    if (ch === "(") {
      groups.push({ unbounded: false, alternation: false, bounded: false });
      pendingRisk = "none";
      i = skipGroupPrefix(pattern, i);
      continue;
    }
    if (ch === ")") {
      const closed = groups.pop();
      if (!closed) return false;
      pendingRisk = closed.unbounded
        ? "hard"
        : closed.alternation
          ? "soft"
          : closed.bounded
            ? "bounded"
            : "none";
      if (pendingRisk !== "none" && groups.length > 0) {
        const parent = groups.at(-1);
        if (!parent) return false;
        if (closed.unbounded) parent.unbounded = true;
        if (closed.alternation) parent.alternation = true;
        parent.bounded = true;
      }
      continue;
    }
    if (ch === "|") {
      const parent = groups.at(-1);
      if (parent) parent.alternation = true;
      pendingRisk = "none";
      continue;
    }

    let isQuantifier = false;
    let unbounded = false;
    if (ch === "*" || ch === "+") {
      isQuantifier = true;
      unbounded = true;
    } else if (ch === "?") {
      isQuantifier = true;
    } else if (ch === "{") {
      const bounds = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(i));
      if (bounds) {
        isQuantifier = true;
        // `{n,}` repeats indefinitely; `{n}` / `{n,m}` are bounded.
        unbounded = bounds[2] !== undefined && bounds[2] === "";
        i += bounds[0].length - 1;
      }
    }

    if (!isQuantifier) {
      pendingRisk = "none";
      continue;
    }
    // `(a+)+` / `(a{1,5}){1,5}` explode, `(a|aa)+` overlaps, `(www\.|m\.)?` is safe.
    if (pendingRisk === "hard") return false;
    if (pendingRisk === "bounded") return false;
    if (pendingRisk === "soft" && unbounded) return false;
    if (unbounded) {
      unboundedQuantifiers += 1;
      if (unboundedQuantifiers > 1) return false;
      const parent = groups.at(-1);
      if (parent) parent.unbounded = true;
    } else {
      const parent = groups.at(-1);
      if (parent) parent.bounded = true;
    }
    pendingRisk = "none";
  }

  return !escaped && !inClass && groups.length === 0;
}

/** Compiles a pattern only when {@link isSafeRegexPattern} accepts it (512 entry LRU). */
export function compileSafeRegex(pattern: string, flags = "i"): RegExp | null {
  if (!isSafeRegexPattern(pattern)) return null;
  const key = `${flags}\u0000${pattern}`;
  const cached = safeRegexCache.get(key);
  if (cached !== undefined) return cached;
  try {
    return rememberRegex(key, new RegExp(pattern, flags));
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return rememberRegex(key, null);
  }
}
