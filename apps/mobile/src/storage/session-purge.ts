import { MOBILE_KV_KEYS, MOBILE_KV_PREFIXES, MOBILE_THEME_PREF_KV_KEYS } from "./keys.ts";
import { removeKvKey, removeKvKeysByPrefix } from "./kv.ts";
import { clearReadingProgress } from "./reading-progress.ts";

/**
 * Wipes all user-scoped local KV keys (reading progress, theme preferences, active workspace ID,
 * recent searches, and unsaved crash drafts) while preserving device-level settings such as
 * locale and haptics.
 */
export function purgeMobileUserKvData(): void {
  clearReadingProgress();
  removeKvKeysByPrefix(MOBILE_KV_PREFIXES.readingProgress);
  for (const themeKey of MOBILE_THEME_PREF_KV_KEYS) {
    removeKvKey(themeKey);
  }
  removeKvKeysByPrefix(MOBILE_KV_PREFIXES.themeLegacy);
  removeKvKey(MOBILE_KV_KEYS.activeWorkspaceId);
  removeKvKey(MOBILE_KV_KEYS.recentSearches);
  removeKvKeysByPrefix(MOBILE_KV_PREFIXES.crashDraft);
}
