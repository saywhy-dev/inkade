/**
 * Shared parser for the worker's only connection string (`INKADE_API_BASE_URL`).
 *
 * This value is echoed into startup logs and into every transport error, so it is validated
 * instead of normalised: embedded credentials (`user:pass@host`), query strings and fragments are
 * rejected outright. A raw `@` anywhere in the authority is refused as well, so a percent-encoded
 * or otherwise unusual authority can never smuggle a credential past `URL.username`/`password`.
 */

const AUTHORITY_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i;

function trimTrailingSlashes(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

/**
 * Returns the usable base URL (no trailing slash) or throws without ever echoing a credential.
 * The caller may append `/internal/worker/...` to the result directly.
 */
export function normalizeWorkerApiBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("INKADE_API_BASE_URL is required");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new Error("INKADE_API_BASE_URL is not a valid URL", { cause: err });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`INKADE_API_BASE_URL must be http(s), got "${parsed.protocol}"`);
  }
  const authority = AUTHORITY_PATTERN.exec(trimmed)?.[1];
  if (
    (authority !== undefined && authority.includes("@")) ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    throw new Error(
      "INKADE_API_BASE_URL must not embed credentials; authenticate with INKADE_WORKER_SECRET",
    );
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new Error("INKADE_API_BASE_URL must not carry a query string or fragment");
  }
  return trimTrailingSlashes(trimmed);
}
