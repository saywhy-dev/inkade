/**
 * Zod-free URL decoding primitive. Kept separate from the boundary URL schemas so
 * lightweight hosts never pull the zod runtime just to decode a percent escape.
 */
export function safeDecodeUriComponent(raw: string): string {
  try {
    // Canonical safe-wrapper implementation: the try/catch is the guard.
    // eslint-disable-next-line no-restricted-syntax
    return decodeURIComponent(raw);
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return raw;
  }
}
