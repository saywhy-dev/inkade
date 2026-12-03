/**
 * Narrows an unknown value to a plain key-value record (excluding `null` and arrays).
 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
