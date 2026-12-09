/**
 * Clipboard-server lookup URLs must not carry secrets: the service worker asks Inkade about
 * the visited page on every navigation, so one-time tokens (`?token=`, OAuth `code`/`state`,
 * signed-URL `sig`, reset links, …) would otherwise land in the server and its access logs.
 */
const SENSITIVE_QUERY_PARAMS = [
  "token",
  "access_token",
  "id_token",
  "code",
  "state",
  "secret",
  "key",
  "api_key",
  "apikey",
  "sig",
  "signature",
  "password",
  "passwd",
  "auth",
  "session",
  "jwt",
  "nonce",
  "ticket",
  "reset_token",
] as const;

const SENSITIVE_QUERY_PARAM_SET = new Set<string>(SENSITIVE_QUERY_PARAMS);

/** Case-insensitive: `?Token=` / `?SECRET=` are just as sensitive as their lowercase forms. */
export function isSensitiveQueryParam(name: string): boolean {
  return SENSITIVE_QUERY_PARAM_SET.has(name.trim().toLowerCase());
}

/**
 * Reduces a visited URL to what the clip lookup actually needs: scheme + host + path +
 * non-sensitive query, with the fragment (which routinely carries OAuth tokens) removed.
 * Returns `""` for anything that is not a fetchable http(s) URL.
 */
export function stripSensitiveUrlQuery(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    // intentional-fallback: unparseable URLs are not looked up at all
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  parsed.hash = "";
  for (const name of [...parsed.searchParams.keys()]) {
    if (isSensitiveQueryParam(name)) parsed.searchParams.delete(name);
  }
  return parsed.toString();
}
