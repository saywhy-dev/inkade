import { isPlainRecord } from "@inkade/core";
import { VOICE_RECORDINGS_SUBDIR } from "../capture/native-media-adapter.ts";
import { clearMobilePreferencesSyncMeta } from "../theme/preferences-sync-adapter.ts";
import { notifyMobileThemeResetListeners } from "../theme/theme-prefs.ts";
import { quiesceMobileDraftSafetyController } from "./draft-safety-store.ts";
import { MOBILE_KV_KEYS, MOBILE_KV_PREFIXES, MOBILE_THEME_PREF_KV_KEYS } from "./keys.ts";
import { readKvString, removeKvKey, removeKvKeysByPrefix } from "./kv.ts";
import { clearReadingProgress } from "./reading-progress.ts";

type MobileSessionPurgeListener = () => readonly string[] | void;

const mobileSessionPurgeListeners = new Set<MobileSessionPurgeListener>();

/**
 * Registers a cleanup hook invoked synchronously by `purgeMobileUserKvData()`.
 * Hooks may return additional `persistedUri` local file paths that must be deleted.
 */
export function registerMobileSessionPurgeListener(
  listener: MobileSessionPurgeListener,
): () => void {
  mobileSessionPurgeListeners.add(listener);
  return () => {
    mobileSessionPurgeListeners.delete(listener);
  };
}

function collectPersistedVoiceUrisFromKv(): string[] {
  const raw = readKvString(MOBILE_KV_KEYS.pendingVoiceQueue);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const uris: string[] = [];
    for (const item of parsed) {
      if (!isPlainRecord(item) || !isPlainRecord(item.asset)) continue;
      if (typeof item.asset.persistedUri === "string" && item.asset.persistedUri.trim().length > 0) {
        uris.push(item.asset.persistedUri);
      }
      if (typeof item.asset.uri === "string" && item.asset.uri.trim().length > 0) {
        uris.push(item.asset.uri);
      }
    }
    return uris;
  } catch (err) {
    console.warn("[mobile-session-purge] failed parsing pending voice queue for cleanup", err);
    return [];
  }
}

function loadExpoFileSystemSync(): typeof import("expo-file-system") | null {
  try {
    // Metro requires synchronous require() so persisted audio files are deleted during purge.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("expo-file-system") as typeof import("expo-file-system");
  } catch (err) {
    console.warn("[mobile-session-purge] expo-file-system unavailable during voice purge", err);
    return null;
  }
}

function deletePersistedVoiceFiles(
  fs: typeof import("expo-file-system") | null,
  uris: readonly string[],
): void {
  if (!fs?.File || uris.length === 0) return;
  const uniqueUris = [...new Set(uris.map((u) => u.trim()).filter((u) => u.length > 0))];
  for (const uri of uniqueUris) {
    try {
      const file = new fs.File(uri);
      if (file.exists) {
        file.delete();
      }
    } catch (err) {
      console.warn("[mobile-session-purge] failed deleting queued voice audio file", uri, err);
    }
  }
}

function deletePersistedVoiceRecordingsDirectories(
  fs: typeof import("expo-file-system") | null,
): void {
  if (!fs?.Directory || !fs.Paths) return;
  for (const baseDir of [fs.Paths.document, fs.Paths.cache]) {
    if (!baseDir) continue;
    try {
      const voiceDir = new fs.Directory(baseDir, VOICE_RECORDINGS_SUBDIR);
      if (voiceDir.exists) {
        voiceDir.delete();
      }
    } catch (err) {
      console.warn("[mobile-session-purge] failed deleting voice recordings directory", err);
    }
  }
}

/**
 * Quiesces active draft-safety and reading-progress writers, then wipes all user-scoped local
 * KV keys (reading progress, theme preferences + sync metadata, active workspace ID, recent
 * searches, pending voice queue metadata + persisted audio files, and unsaved crash drafts)
 * and resets in-memory ThemeProvider state while preserving device-level settings such as
 * locale and haptics, as well as physical storage coordination records (`syncKnownNamespaces`,
 * `storageMigrationV3ToV4`, and `sessionGenerationFence`) so an in-progress migration cannot
 * lose its commit marker during a user-scoped KV wipe.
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
  const voiceUris = collectPersistedVoiceUrisFromKv();
  removeKvKey(MOBILE_KV_KEYS.pendingVoiceQueue);
  for (const listener of [...mobileSessionPurgeListeners]) {
    try {
      const extraUris = listener();
      if (Array.isArray(extraUris)) {
        for (const uri of extraUris) {
          if (typeof uri === "string" && uri.trim().length > 0) {
            voiceUris.push(uri);
          }
        }
      }
    } catch (err) {
      console.warn("[mobile-session-purge] session purge listener failed", err);
    }
  }
  const fs = loadExpoFileSystemSync();
  deletePersistedVoiceFiles(fs, voiceUris);
  deletePersistedVoiceRecordingsDirectories(fs);
  removeKvKeysByPrefix(MOBILE_KV_PREFIXES.crashDraft);
  notifyMobileThemeResetListeners();
}
