import { useEffect } from "react";

const TITLE_APP_SUFFIX = " — ";

/**
 * Builds the same shape the server renders for public pages (`Doc · Site — Inkade`) so a
 * client-side navigation between public articles never keeps the previous article's tab title.
 */
export function formatPublicDocumentTitle(
  parts: readonly (string | null | undefined)[],
  appName: string,
): string {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const part of parts) {
    const trimmed = part?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    cleaned.push(trimmed);
  }
  return cleaned.length > 0 ? `${cleaned.join(" · ")}${TITLE_APP_SUFFIX}${appName}` : appName;
}

/**
 * Public surfaces own `document.title` after their payload resolves. `useDocumentTitleSync` leaves
 * public routes untouched (including the server-rendered title on first load), so this effect is the
 * single writer on client-side navigation.
 */
export function usePublicDocumentTitle(title: string | null): void {
  useEffect(() => {
    if (typeof document === "undefined" || !title) return;
    document.title = title;
  }, [title]);
}
