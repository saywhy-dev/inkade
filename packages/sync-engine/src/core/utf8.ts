/**
 * Lazy UTF-8 helpers. `new TextEncoder()` at module scope throws on import in runtimes whose
 * globals are not installed yet (workers bootstraps, edge sandboxes, older Node test harnesses),
 * which would take the whole module graph down with it; encoding on first use cannot.
 */
let cachedEncoder: TextEncoder | null = null;

function getEncoder(): TextEncoder | null {
  if (cachedEncoder) return cachedEncoder;
  if (typeof TextEncoder === "undefined") return null;
  cachedEncoder = new TextEncoder();
  return cachedEncoder;
}

/** Encodes `text` to UTF-8 bytes without requiring global `TextEncoder`. */
export function utf8Encode(text: string): Uint8Array {
  const encoder = getEncoder();
  if (encoder) return encoder.encode(text);
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f),
        );
        i += 1;
      } else {
        bytes.push(0xef, 0xbf, 0xbd);
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      bytes.push(0xef, 0xbf, 0xbd);
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

/** Returns the UTF-8 byte length of `text` without throwing in runtimes lacking `TextEncoder`. */
export function utf8Length(text: string): number {
  const encoder = getEncoder();
  if (encoder) return encoder.encode(text).byteLength;
  let total = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      total += 1;
    } else if (code < 0x800) {
      total += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        total += 4;
        i += 1;
      } else {
        total += 3;
      }
    } else {
      total += 3;
    }
  }
  return total;
}
