export const DEFAULT_LOCAL_EMBEDDING_DIMENSIONS = 128;

export function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Computes a deterministic 64-bit hex fingerprint for embedding change detection.
 */
export function hashTextForEmbedding(text: string): string {
  const h1 = fnv1a32(text, 0x811c9dc5).toString(16).padStart(8, "0");
  const h2 = fnv1a32(text, 0x9e3779b9).toString(16).padStart(8, "0");
  return `${h1}${h2}`;
}
