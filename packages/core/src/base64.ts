import { InkadeError } from "./errors.ts";

const STANDARD_BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const BASE64_DECODE_TABLE = new Int8Array(128).fill(-1);
for (let i = 0; i < STANDARD_BASE64_ALPHABET.length; i += 1) {
  BASE64_DECODE_TABLE[STANDARD_BASE64_ALPHABET.charCodeAt(i)] = i;
}

const ASCII_WHITESPACE_EDGE_RE = /^[ \t\r\n]+|[ \t\r\n]+$/g;
const ASCII_WHITESPACE_ALL_RE = /[ \t\r\n]+/g;
const MEDIA_TYPE_RE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;
const MEDIA_PARAM_RE =
  /^[A-Za-z0-9!#$&^_.+-]+=(?:[A-Za-z0-9!#$&^_.+-]+|"[^",;\r\n\x00-\x1f\x7f]*")$/;

function invalidBase64(label: string, detail: string): InkadeError {
  return new InkadeError("VALIDATION_ERROR", `Invalid ${label}: ${detail}`);
}

/** Validates RFC 2397 `data:<type>/<subtype>(;param=val)*;base64` header strictly. */
function assertValidDataUriHeader(header: string, label: string): void {
  const withoutScheme = header.slice(5); // strip "data:"
  const segments = withoutScheme.split(";");
  if (segments.length < 2) {
    throw invalidBase64(label, "data URI must specify a MIME type and ;base64");
  }
  const encodingToken = (segments[segments.length - 1] ?? "").replace(ASCII_WHITESPACE_EDGE_RE, "");
  if (encodingToken.toLowerCase() !== "base64") {
    throw invalidBase64(label, "data URI must end with ;base64");
  }
  const mediaType = (segments[0] ?? "").replace(ASCII_WHITESPACE_EDGE_RE, "");
  if (!MEDIA_TYPE_RE.test(mediaType)) {
    throw invalidBase64(label, "data URI MIME type is invalid");
  }
  for (let i = 1; i < segments.length - 1; i += 1) {
    const param = (segments[i] ?? "").replace(ASCII_WHITESPACE_EDGE_RE, "");
    if (!MEDIA_PARAM_RE.test(param)) {
      throw invalidBase64(label, "data URI parameter is invalid");
    }
  }
}

/** Extracts the raw Base64 payload segment from either plain Base64 or a valid `data:` URI. */
function extractBase64Segment(raw: string, label: string): string {
  const trimmed = raw.replace(ASCII_WHITESPACE_EDGE_RE, "");
  if (!trimmed) {
    throw invalidBase64(label, "payload is empty");
  }
  if (/^data:/i.test(trimmed)) {
    const commaIdx = trimmed.indexOf(",");
    if (commaIdx < 0) {
      throw invalidBase64(label, "data URI is missing comma separator");
    }
    assertValidDataUriHeader(trimmed.slice(0, commaIdx), label);
    return trimmed.slice(commaIdx + 1);
  }
  if (trimmed.includes(",")) {
    throw invalidBase64(label, "unexpected comma outside a valid data URI");
  }
  return trimmed;
}

/** Looks up a single standard Base64 character code, failing closed on non-alphabet bytes. */
function decodeCharCode(charCode: number, label: string): number {
  if (charCode >= 128) {
    throw invalidBase64(label, "contains non-ASCII characters");
  }
  const value = BASE64_DECODE_TABLE[charCode] ?? -1;
  if (value < 0) {
    throw invalidBase64(label, "contains characters outside the standard Base64 alphabet");
  }
  return value;
}

/**
 * Decodes strict canonical RFC 4648 standard Base64 (with optional RFC 2397 `data:...;base64,`
 * prefix and optional ASCII whitespace `\r`, `\n`, `\t`, ` `) into raw bytes.
 *
 * Rejects empty payloads, malformed `data:` headers, bare commas, URL-safe `-`/`_`, control
 * characters, Unicode, bad length, misplaced/excess padding, and non-canonical trailing pad bits.
 */
export function decodeStrictBase64(raw: string, label = "Base64 payload"): Uint8Array {
  if (typeof raw !== "string") {
    throw invalidBase64(label, "expected a string");
  }
  const segment = extractBase64Segment(raw, label);
  const clean = segment.replace(ASCII_WHITESPACE_ALL_RE, "");
  if (clean.length === 0) {
    throw invalidBase64(label, "payload is empty");
  }
  if (clean.length % 4 !== 0) {
    throw invalidBase64(label, "length must be a multiple of 4");
  }

  const firstPad = clean.indexOf("=");
  const paddingCount = firstPad === -1 ? 0 : clean.length - firstPad;
  if (paddingCount > 2 || (paddingCount === 2 && clean.charCodeAt(clean.length - 1) !== 61)) {
    throw invalidBase64(label, "invalid padding placement");
  }

  const outputLength = (clean.length / 4) * 3 - paddingCount;
  const out = new Uint8Array(outputLength);
  let outOffset = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const a = decodeCharCode(clean.charCodeAt(i), label);
    const b = decodeCharCode(clean.charCodeAt(i + 1), label);
    const isLast = i + 4 === clean.length;

    if (isLast && paddingCount === 2) {
      if ((b & 0x0f) !== 0) {
        throw invalidBase64(label, "non-canonical trailing padding bits");
      }
      out[outOffset] = (a << 2) | (b >> 4);
      break;
    }

    const c = decodeCharCode(clean.charCodeAt(i + 2), label);
    if (isLast && paddingCount === 1) {
      if ((c & 0x03) !== 0) {
        throw invalidBase64(label, "non-canonical trailing padding bits");
      }
      out[outOffset] = (a << 2) | (b >> 4);
      out[outOffset + 1] = ((b & 0x0f) << 4) | (c >> 2);
      break;
    }

    const d = decodeCharCode(clean.charCodeAt(i + 3), label);
    out[outOffset] = (a << 2) | (b >> 4);
    out[outOffset + 1] = ((b & 0x0f) << 4) | (c >> 2);
    out[outOffset + 2] = ((c & 0x03) << 6) | d;
    outOffset += 3;
  }

  return out;
}
