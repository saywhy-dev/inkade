import { Temporal } from "temporal-polyfill";

/**
 * Validates a caller-supplied IANA timezone identifier or UTC offset string,
 * falling back to `"UTC"` if empty or unrecognized by `Temporal`.
 */
export function sanitizeTimeZone(tz: string | null | undefined): string {
  const candidate = tz?.trim();
  if (!candidate) return "UTC";
  try {
    Temporal.Now.zonedDateTimeISO(candidate);
    return candidate;
  } catch {
    // intentional-fallback: caller-supplied timezones are untrusted; fallback to UTC
    return "UTC";
  }
}
