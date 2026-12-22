export { encodeUint8ArrayToBase64 as uint8ArrayToBase64 } from "@inkade/core/pure";

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Runtime-neutral strict RFC 4648 Base64 decoder to `Uint8Array`.
 */
export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/[\r\n\s]/g, "");
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) {
    throw new Error("Invalid Base64 length");
  }
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const outputLen = (clean.length / 4) * 3 - padding;
  const bytes = new Uint8Array(outputLen);
  let byteIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const isLast = i + 4 === clean.length;
    const c0 = BASE64_ALPHABET.indexOf(clean[i] ?? "");
    const c1 = BASE64_ALPHABET.indexOf(clean[i + 1] ?? "");
    const c2 = isLast && padding === 2 ? 0 : BASE64_ALPHABET.indexOf(clean[i + 2] ?? "");
    const c3 = isLast && padding > 0 ? 0 : BASE64_ALPHABET.indexOf(clean[i + 3] ?? "");
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error("Invalid Base64 character");
    }

    if (isLast && padding === 2) {
      if ((c1 & 0x0f) !== 0) {
        throw new Error("Non-canonical Base64 trailing padding bits");
      }
      bytes[byteIdx] = (c0 << 2) | (c1 >> 4);
      break;
    }
    if (isLast && padding === 1) {
      if ((c2 & 0x03) !== 0) {
        throw new Error("Non-canonical Base64 trailing padding bits");
      }
      bytes[byteIdx] = (c0 << 2) | (c1 >> 4);
      bytes[byteIdx + 1] = ((c1 & 0x0f) << 4) | (c2 >> 2);
      break;
    }

    bytes[byteIdx] = (c0 << 2) | (c1 >> 4);
    bytes[byteIdx + 1] = ((c1 & 0x0f) << 4) | (c2 >> 2);
    bytes[byteIdx + 2] = ((c2 & 0x03) << 6) | c3;
    byteIdx += 3;
  }
  return bytes;
}
