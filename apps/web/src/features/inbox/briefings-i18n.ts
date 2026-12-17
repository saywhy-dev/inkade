import type { useInkadeTranslation } from "@inkade/i18n";

/**
 * Normalizes backend briefing summary strings (including legacy English audit messages)
 * into clean localized copy across both BriefingsPanel and Inbox Digest cards.
 */
export function formatLocalizedBriefingSummary(
  summary: string | null | undefined,
  fallback: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  const raw = summary?.trim() ?? "";
  if (!raw) return fallback;
  const completedMatch = /^Briefing ".*" completed \((\d+) citations?\)$/i.exec(raw);
  if (completedMatch) {
    return t("briefings.runCompletedSummary", {
      count: Number.parseInt(completedMatch[1] ?? "0", 10),
    });
  }
  return raw;
}

const BRIEFING_ERROR_PATTERNS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly key:
    | "errors.tokenRevoked"
    | "errors.unauthorized"
    | "errors.forbidden"
    | "errors.notFound"
    | "errors.rateLimited"
    | "errors.timeout"
    | "errors.conflict"
    | "errors.validationError"
    | "errors.networkError"
    | "errors.internalError";
}> = [
  { pattern: /\btoken\b.*(?:revoked|expired)|revoked token/i, key: "errors.tokenRevoked" },
  { pattern: /\b401\b|unauthorized|invalid api key|authentication required/i, key: "errors.unauthorized" },
  {
    pattern: /\b403\b|forbidden|permission denied|insufficient scope|scope violation|access denied/i,
    key: "errors.forbidden",
  },
  { pattern: /\b404\b|not found/i, key: "errors.notFound" },
  { pattern: /\b429\b|rate[- ]?limit|too many requests|quota exceeded/i, key: "errors.rateLimited" },
  { pattern: /\b408\b|\b504\b|timed out|timeout|aborted/i, key: "errors.timeout" },
  { pattern: /\b409\b|conflict/i, key: "errors.conflict" },
  {
    pattern: /\b400\b|\b422\b|validation error|invalid request|bad request/i,
    key: "errors.validationError",
  },
  {
    pattern: /econnrefused|enotfound|econnreset|network ?error|failed to fetch|fetch failed|socket hang up/i,
    key: "errors.networkError",
  },
  {
    pattern: /\b50[023]\b|internal server error|service unavailable|bad gateway|empty response/i,
    key: "errors.internalError",
  },
];

/**
 * Translates raw briefing error codes/messages into localized user-facing text and
 * falls back cleanly without leaking raw stack traces or unlocalized server errors.
 */
export function formatLocalizedBriefingError(
  errorMessage: string | null | undefined,
  fallback: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  const raw = errorMessage?.trim() ?? "";
  if (!raw) return fallback;
  for (const rule of BRIEFING_ERROR_PATTERNS) {
    if (rule.pattern.test(raw)) {
      return t(rule.key);
    }
  }
  return fallback;
}
