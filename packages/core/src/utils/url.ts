/**
 * Parses an HTTP/HTTPS origin or URL string into a `URL`, returning `null` for invalid or unsupported schemes.
 */
export function tryParseOrigin(raw?: string | null): URL | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}
