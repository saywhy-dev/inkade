import { clearMobilePreferencesSyncMeta } from "../theme/preferences-sync-adapter.ts";
import { notifyMobileThemeResetListeners } from "../theme/theme-prefs.ts";
import { quiesceMobileDraftSafetyController } from "./draft-safety-store.ts";
import { MOBILE_KV_KEYS, MOBILE_KV_PREFIXES, MOBILE_THEME_PREF_KV_KEYS } from "./keys.ts";
import { removeKvKey, removeKvKeysByPrefix } from "./kv.ts";
import { clearReadingProgress } from "./reading-progress.ts";

/**
 * Quiesces active draft-safety and reading-progress writers, then wipes all user-scoped local
 * KV keys (reading progress, theme preferences + sync metadata, active workspace ID, recent
 * searches, and unsaved crash drafts) and resets in-memory ThemeProvider state while preserving
 * device-level settings such as locale and haptics.
 */
export function purgeMobileUserKvData(): void {
  quiesceMobileDraftSafetyController();
  clearReadingProgress();
  removeKvKeysByPrefix(MOBILE_KV_PREFIXES.readingProgress);
  clearMobilePreferencesSyncMeta();
  for (const themeKey of MOBILE_THEME_PREF_KV_KEYS) {
    removeKvKey(themeKey);
  }
  removeKvKeysByPrefix(MOBILE_KV_PREFIXES.themeLegacy);
  removeKvKey(MOBILE_KV_KEYS.activeWorkspaceId);
  removeKvKey(MOBILE_KV_KEYS.recentSearches);
  removeKvKeysByPrefix(MOBILE_KV_PREFIXES.crashDraft);
  notifyMobileThemeResetListeners();
}
