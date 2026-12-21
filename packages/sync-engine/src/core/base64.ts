export { encodeUint8ArrayToBase64 as uint8ArrayToBase64 } from "@inkade/core/pure";

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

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
