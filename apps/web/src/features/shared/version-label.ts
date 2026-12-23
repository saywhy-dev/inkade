import type { SharedI18nTranslateFn } from "./formatters.ts";

const SYSTEM_REVISION_SUMMARY_KEYS: Readonly<Record<string, "inbox.initialVersion">> = {
  "Initial version": "inbox.initialVersion",
};

/**
 * Maps canonical system-generated revision summaries (such as `"Initial version"`)
 * onto localized `@inkade/i18n` copy while passing user-authored summaries through untouched.
 */
export function formatVersionSummaryLabel(
  summary: string | null | undefined,
  t: SharedI18nTranslateFn,
): string | undefined {
  if (summary === null || summary === undefined) return undefined;
  const trimmed = summary.trim();
  if (!trimmed) return undefined;
  const key = Object.hasOwn(SYSTEM_REVISION_SUMMARY_KEYS, trimmed)
    ? SYSTEM_REVISION_SUMMARY_KEYS[trimmed]
    : undefined;
  return key ? t(key) : summary;
}
