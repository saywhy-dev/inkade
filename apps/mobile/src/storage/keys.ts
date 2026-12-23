import { LOCALE_STORAGE_KEY } from "@inkade/i18n";

/**
 * Single Source of Truth for all local KV / SecureStore keys in `apps/mobile`.
 */
export const MOBILE_KV_KEYS = {
  credentials: "inkade.mobile.credentials.v1",
  readingProgress: "inkade.mobile.readingProgress.v1",
  activeWorkspaceId: "inkade.mobile.activeWorkspaceId",
  locale: "inkade:mobile:locale",
  haptics: "inkade:mobile:haptics",
  whoamiCache: "inkade:mobile:whoami-cache",
  syncKnownNamespaces: "inkade:mobile:sync-known-namespaces",
  storageMigrationV3ToV4: "inkade:mobile:storage-migration-v3-v4",
  sessionGenerationFence: "inkade:mobile:session-generation-fence",
  localVaultRegistry: "inkade:mobile:local-vault-registry",
  activeSessionMode: "inkade:mobile:active-session-mode",
  firstBindMigrationState: "inkade:mobile:first-bind-migration-v1",
  surface: "inkade:mobile:surface",
  accent: "inkade:mobile:accent",
  paper: "inkade:mobile:paper",
  readerToolbarPinned: "inkade:mobile:reader-toolbar-pinned",
  readerFont: "inkade:mobile:reader-font",
  readerFontSize: "inkade:mobile:reader-font-size",
  typeset: "inkade:mobile:typeset",
  motionProfile: "inkade:mobile:motion-profile",
  themePrefsSyncMeta: "inkade:mobile:surface:sync-meta",
  pendingDeepLink: "inkade:mobile:pending-deep-link",
  pendingVoiceQueue: "inkade:mobile:pending-voice-queue",
  pendingVoiceQueueBackup: "inkade:mobile:pending-voice-queue-corrupt-backup",
  recentSearches: "inkade:mobile:recent-searches",
  widgetActionSecret: "inkade:mobile:widget-action-secret",
} as const;

/**
 * Prefix namespaces for dynamic/user-scoped mobile KV entries wiped on sign-out or session purge.
 */
export const MOBILE_KV_PREFIXES = {
  readingProgress: "inkade.mobile.readingProgress",
  crashDraft: "inkade.mobile.crashDraft:",
  isolatedPersonalDraft: "inkade:mobile:isolated-personal-draft:",
  themeLegacy: "inkade.mobile.theme.",
} as const;

/**
 * Exact set of persisted user theme preference KV keys (mirrors `THEME_PREF_SPECS`).
 */
export const MOBILE_THEME_PREF_KV_KEYS = [
  MOBILE_KV_KEYS.surface,
  MOBILE_KV_KEYS.accent,
  MOBILE_KV_KEYS.paper,
  MOBILE_KV_KEYS.readerFont,
  MOBILE_KV_KEYS.readerFontSize,
  MOBILE_KV_KEYS.typeset,
  MOBILE_KV_KEYS.motionProfile,
] as const;

/**
 * Shared `localStorage` keys bridged into the embedded `@inkade/web` WebView.
 */
export const WEB_SHELL_STORAGE_KEYS = {
  authToken: "inkade:auth-token",
  locale: LOCALE_STORAGE_KEY,
} as const;
