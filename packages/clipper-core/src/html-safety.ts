import { safeDecodeUriComponent } from "@inkade/core/clipper-lite";

/**
 * Host-neutral HTML/URL safety primitives shared by the Markdown pipeline and the
 * Liquid template engine.
 *
 * Threat model: every string that reaches these helpers may come from an untrusted
 * page (`<title>`, `og:*`, `description`, `author`, arbitrary `<a href>` / `<img src>`).
 * Nothing here is allowed to emit a live `javascript:`/`vbscript:`/`data:text/html`
 * URL, nor raw executable HTML, into a Markdown host (Obsidian, Inkade editor, GitHub…).
 */

const CONTROL_AND_INVISIBLE_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\uFEFF]/g;

/** Whitespace, control characters, and invisible formatting characters stripped while probing a URL scheme. */
const URL_PROBE_STRIP_RE = /[\u0000-\u0020\u007F-\u009F\u200B-\u200F\u2028\u2029\uFEFF]/g;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  colon: ":",
  semi: ";",
  sol: "/",
  bsol: "\\",
  percnt: "%",
  num: "#",
  lpar: "(",
  rpar: ")",
  period: ".",
  comma: ",",
  excl: "!",
  quest: "?",
  equals: "=",
  plus: "+",
  ast: "*",
  dollar: "$",
  grave: "`",
  tab: "\t",
  newline: "\n",
  commat: "@",
  tilde: "~",
  lowbar: "_",
  hyphen: "-",
};

function isValidCodePoint(code: number): boolean {
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff;
}

/**
 * Decodes numeric and the (small, security-relevant) named HTML entity set.
 * Unknown named entities are preserved verbatim so ordinary prose is never mangled.
 */
export function decodeHtmlEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (match, body: string) => {
    if (body[0] === "#") {
      const isHex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
      return isValidCodePoint(code) ? String.fromCodePoint(code) : "";
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

/** Removes control characters and invisible bidi/zero-width formatting characters. */
export function stripControlChars(raw: string): string {
  return raw.replace(CONTROL_AND_INVISIBLE_RE, "");
}

export type MarkdownUrlKind = "link" | "image";

const SAFE_LINK_SCHEMES: ReadonlySet<string> = new Set(["http", "https", "mailto"]);
const SAFE_IMAGE_SCHEMES: ReadonlySet<string> = new Set(["http", "https"]);

/** Only raster `data:` images are allowed; SVG can execute script in a document context. */
const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]*$/i;

const URL_SCHEME_RE = /^([a-z][a-z0-9+.-]*):/;

function decodePercentEscapes(raw: string): string {
  if (!raw.includes("%")) return raw;
  return safeDecodeUriComponent(raw);
}

/**
 * Percent-encodes characters that would terminate or escape a Markdown link destination
 * (`)`, `(`, quotes, angle brackets, backslashes, spaces, control characters).
 */
export function encodeMarkdownUrlTarget(raw: string): string {
  return stripControlChars(raw)
    .replace(/ /g, "%20")
    .replace(/[()<>"'`\\]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

/**
 * Validates a Markdown link destination / image source against a strict scheme allowlist.
 *
 * Accepts: `http:`, `https:` (and `mailto:` for links), protocol-relative `//host`,
 * root/relative paths, and `#fragment`. Images additionally accept raster
 * `data:image/(png|jpeg|jpg|gif|webp|avif);base64,` payloads.
 *
 * Rejects (returns `null`): `javascript:`, `vbscript:`, `data:text/html`,
 * `data:image/svg+xml`, and any other scheme — after HTML-entity and percent decoding
 * and after stripping whitespace/control characters, so `java\tscript:` and
 * `&#106;avascript:` cannot slip through.
 */
export function sanitizeMarkdownUrl(raw: string, kind: MarkdownUrlKind): string | null {
  if (typeof raw !== "string") return null;
  const decoded = stripControlChars(decodeHtmlEntities(raw)).trim();
  if (!decoded) return null;

  const probe = decodePercentEscapes(decoded).replace(URL_PROBE_STRIP_RE, "").toLowerCase();
  if (!probe) return null;

  const scheme = URL_SCHEME_RE.exec(probe)?.[1];
  if (scheme) {
    if (kind === "link") {
      if (!SAFE_LINK_SCHEMES.has(scheme)) return null;
    } else if (scheme === "data") {
      if (!SAFE_IMAGE_DATA_URL_RE.test(probe)) return null;
    } else if (!SAFE_IMAGE_SCHEMES.has(scheme)) {
      return null;
    }
  }

  return encodeMarkdownUrlTarget(decoded);
}

/** Escapes `"` / `\` / line breaks inside a Markdown link or image title attribute. */
export function sanitizeMarkdownTitle(raw: string | null | undefined): string {
  if (!raw) return "";
  return stripControlChars(decodeHtmlEntities(raw))
    .replace(/[\r\n]+/g, " ")
    .replace(/(["\\])/g, "\\$1")
    .trim();
}
