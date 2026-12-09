/**
 * Pure locale primitives shared by every `@inkade/i18n` entry point.
 *
 * This module intentionally has **zero** i18next/react/catalog dependencies: surfaces that only
 * need locale detection (extension service workers, injected content scripts, storage adapters)
 * can import it without pulling a single translated string into their bundle.
 */

export const SUPPORTED_LOCALES = ["zh-CN", "en-US"] as const;
export type InkadeLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: InkadeLocale = "zh-CN";
export const LOCALE_STORAGE_KEY = "inkade:locale";

export function normalizeInkadeLocale(raw: string | null | undefined): InkadeLocale {
  if (!raw) return DEFAULT_LOCALE;
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith("en")) return "en-US";
  if (lower.startsWith("zh")) return "zh-CN";
  return DEFAULT_LOCALE;
}

export function readStoredLocale(): InkadeLocale | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage?.getItem(LOCALE_STORAGE_KEY);
    return stored === "zh-CN" || stored === "en-US" ? stored : null;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

export function writeStoredLocale(locale: InkadeLocale): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage?.setItem(LOCALE_STORAGE_KEY, locale);
    return true;
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

export function detectInitialLocale(): InkadeLocale {
  const stored = readStoredLocale();
  if (stored) return stored;
  if (typeof navigator !== "undefined" && navigator.language) {
    return normalizeInkadeLocale(navigator.language);
  }
  return DEFAULT_LOCALE;
}

export function syncDocumentLang(locale: InkadeLocale): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale;
  }
}
