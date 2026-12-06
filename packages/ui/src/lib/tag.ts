/**
 * Strips leading `#` markers and outer whitespace for UI tag display while preserving case.
 */
export function stripTagPrefix(raw: string): string {
  return raw.trim().replace(/^#+/, "");
}

/**
 * Normalizes a tag string for case-insensitive comparison, hashing, and deduplication.
 */
export function normalizeTagKey(raw: string): string {
  return stripTagPrefix(raw).toLowerCase();
}
