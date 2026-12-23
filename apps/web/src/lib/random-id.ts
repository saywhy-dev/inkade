let fallbackCounter = 0;

/**
 * Generates a short random hex token backed by Web Crypto (`crypto.getRandomValues` /
 * `crypto.randomUUID`), falling back to a monotonic sequence only in non-crypto runtimes.
 */
export function createRandomToken(byteLength = 6): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const bytes = new Uint8Array(Math.max(1, byteLength));
    cryptoObj.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID().replaceAll("-", "").slice(0, Math.max(2, byteLength * 2));
  }
  fallbackCounter += 1;
  return `${Date.now().toString(36)}_${fallbackCounter.toString(36)}`;
}

/** Generates a prefixed unique identifier without relying on `Math.random()`. */
export function createRandomId(prefix: string): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return `${prefix}_${cryptoObj.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${createRandomToken(6)}`;
}
