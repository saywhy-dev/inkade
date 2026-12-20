let cachedTextEncoder: TextEncoder | undefined;

function getNativeTextEncoder(): TextEncoder | null {
  if (typeof TextEncoder !== "function") {
    return null;
  }
  if (cachedTextEncoder === undefined) {
    cachedTextEncoder = new TextEncoder();
  }
  return cachedTextEncoder;
}

/**
 * Computes the UTF-8 byte length of a JavaScript string without allocating an encoded byte buffer
 * and without requiring global `TextEncoder` (safe for Hermes and stripped JS runtimes).
 * Matches WHATWG Encoding standard replacement (`U+FFFD` = 3 bytes) for unpaired UTF-16 surrogates.
 */
export function utf8ByteLength(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; i += 1) {
    const codeUnit = input.charCodeAt(i);
    if (codeUnit < 0x80) {
      bytes += 1;
      continue;
    }
    if (codeUnit < 0x800) {
      bytes += 2;
      continue;
    }
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
        continue;
      }
      bytes += 3;
      continue;
    }
    bytes += 3;
  }
  return bytes;
}

/**
 * Encodes a JavaScript string to UTF-8 bytes without requiring a top-level `TextEncoder`
 * constructor at module load time (safe for Hermes and other stripped JS runtimes).
 * Matches WHATWG Encoding standard replacement (`U+FFFD`) for unpaired UTF-16 surrogates.
 */
export function encodeUtf8(input: string): Uint8Array {
  const nativeEncoder = getNativeTextEncoder();
  if (nativeEncoder !== null) {
    return nativeEncoder.encode(input);
  }

  const out: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const codeUnit = input.charCodeAt(i);
    if (codeUnit < 0x80) {
      out.push(codeUnit);
      continue;
    }
    if (codeUnit < 0x800) {
      out.push(0xc0 | (codeUnit >> 6), 0x80 | (codeUnit & 0x3f));
      continue;
    }
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + (((codeUnit - 0xd800) << 10) | (next - 0xdc00));
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f),
        );
        i += 1;
        continue;
      }
      // Unpaired high surrogate -> U+FFFD
      out.push(0xef, 0xbf, 0xbd);
      continue;
    }
    if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      // Unpaired low surrogate -> U+FFFD
      out.push(0xef, 0xbf, 0xbd);
      continue;
    }
    out.push(
      0xe0 | (codeUnit >> 12),
      0x80 | ((codeUnit >> 6) & 0x3f),
      0x80 | (codeUnit & 0x3f),
    );
  }
  return new Uint8Array(out);
}
