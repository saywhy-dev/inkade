import { LOCALE_STORAGE_KEY } from "@inkade/i18n";

/**
 * Single Source of Truth for all 14 local KV / SecureStore keys in `apps/mobile`.
 */
export const MOBILE_KV_KEYS = {
  credentials: "inkade.mobile.credentials.v1",
  readingProgress: "inkade.mobile.readingProgress.v1",
  locale: "inkade:mobile:locale",
  haptics: "inkade:mobile:haptics",
  whoamiCache: "inkade:mobile:whoami-cache",
  syncKnownNamespaces: "inkade:mobile:sync-known-namespaces",
  surface: "inkade:mobile:surface",
  accent: "inkade:mobile:accent",
  uiSkin: "inkade:mobile:ui-skin",
  paper: "inkade:mobile:paper",
  readerFont: "inkade:mobile:reader-font",
  readerFontSize: "inkade:mobile:reader-font-size",
  typeset: "inkade:mobile:typeset",
  motionProfile: "inkade:mobile:motion-profile",
} as const;

/**
 * Shared `localStorage` keys bridged into the embedded `@inkade/web` WebView.
 */
export const WEB_SHELL_STORAGE_KEYS = {
  authToken: "inkade:auth-token",
  locale: LOCALE_STORAGE_KEY,
} as const;
