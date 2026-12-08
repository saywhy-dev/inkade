const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Runtime-neutral RFC 4648 Base64 encoder for `Uint8Array`
 * (zero `Buffer` or `btoa` dependency; safe in Web, Mobile/Hermes, Worker, Clipper, Bun/Node).
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const chunks: string[] = [];
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;

    const c0 = b0 >> 2;
    const c1 = ((b0 & 0x03) << 4) | (b1 >> 4);
    const c2 = ((b1 & 0x0f) << 2) | (b2 >> 6);
    const c3 = b2 & 0x3f;

    chunks.push(
      `${BASE64_ALPHABET[c0] ?? ""}${BASE64_ALPHABET[c1] ?? ""}${
        hasB1 ? (BASE64_ALPHABET[c2] ?? "") : "="
      }${hasB2 ? (BASE64_ALPHABET[c3] ?? "") : "="}`,
    );
  }
  return chunks.join("");
}

/**
 * Runtime-neutral Base64 decoder to `Uint8Array`.
 */
export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/[\r\n\s]/g, "");
  if (clean.length === 0) return new Uint8Array(0);
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const outputLen = Math.floor((clean.length * 3) / 4) - padding;
  const bytes = new Uint8Array(outputLen);
  let byteIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(clean[i] ?? "A");
    const c1 = BASE64_ALPHABET.indexOf(clean[i + 1] ?? "A");
    const c2 = clean[i + 2] === "=" ? 0 : BASE64_ALPHABET.indexOf(clean[i + 2] ?? "A");
    const c3 = clean[i + 3] === "=" ? 0 : BASE64_ALPHABET.indexOf(clean[i + 3] ?? "A");

    if (byteIdx < outputLen) bytes[byteIdx++] = (c0 << 2) | (c1 >> 4);
    if (byteIdx < outputLen) bytes[byteIdx++] = ((c1 & 0x0f) << 4) | (c2 >> 2);
    if (byteIdx < outputLen) bytes[byteIdx++] = ((c2 & 0x03) << 6) | c3;
  }
  return bytes;
}
