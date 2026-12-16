import { setInkadeLocale, useInkadeLocale } from "@inkade/i18n";
import { useEffect } from "react";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import {
  CLIPPER_LOCAL_SECRETS_KEY,
  CLIPPER_OFFLINE_QUEUE_KEY,
  CLIPPER_SCOPE_QUARANTINE_KEY,
  CLIPPER_STORAGE_KEY,
} from "../../shared/storage/area.ts";
import { loadClipperSettings } from "../../shared/storage/settings.ts";
import { getWebExt } from "../../shared/webext.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { syncClipperSystemTheme } from "../theme.ts";

/**
 * Keeps theme CSS tokens, extension settings, locale, and the offline queue projection synchronized
 * across `chrome.storage.onChanged` in any extension surface.
 *
 * A queue write notification only triggers a re-read of the background's authoritative snapshot; the
 * surface never derives the badge from the raw queue key, so a notification racing an enqueue
 * acknowledgement cannot double count or roll the number back (P2-23).
 */
export function useClipperThemeAndStorageSync(options?: {
  readonly surfaceThemeOverride?: ClipperSettings["surfaceTheme"] | undefined;
  readonly accentPresetOverride?: ClipperSettings["accentPreset"] | undefined;
  readonly onSettingsExternalChange?: ((next: ClipperSettings) => void | Promise<void>) | undefined;
  readonly onOfflineQueueExternalChange?: (() => void | Promise<void>) | undefined;
  readonly onQuarantineExternalChange?: (() => void | Promise<void>) | undefined;
}): void {
  const settings = useClipperSettingsStore((s) => s.settings);
  const setSettings = useClipperSettingsStore((s) => s.setSettings);
  const refreshOfflineQueueSnapshot = useClipperSettingsStore(
    (s) => s.refreshOfflineQueueSnapshot,
  );
  const { setLocale } = useInkadeLocale();

  const surfaceTheme = options?.surfaceThemeOverride ?? settings.surfaceTheme;
  const accentPreset = options?.accentPresetOverride ?? settings.accentPreset;
  const onSettingsExternalChange = options?.onSettingsExternalChange;
  const onOfflineQueueExternalChange = options?.onOfflineQueueExternalChange;
  const onQuarantineExternalChange = options?.onQuarantineExternalChange;

  useEffect(
    () => syncClipperSystemTheme({ surfaceTheme, accentPreset }),
    [surfaceTheme, accentPreset],
  );

  useEffect(() => {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.lang = settings.locale;
    }
  }, [settings.locale]);

  useEffect(() => {
    const ext = getWebExt();
    if (!ext?.storage?.onChanged) return;
    const onChanged = (changes: Record<string, unknown>, areaName: string) => {
      if (
        (areaName === "sync" || areaName === "local") &&
        (CLIPPER_STORAGE_KEY in changes || CLIPPER_LOCAL_SECRETS_KEY in changes)
      ) {
        void loadClipperSettings()
          .then((next) => {
            setSettings(next);
            setInkadeLocale(next.locale);
            setLocale(next.locale);
            // A connection change re-scopes the queue: re-project it from the same single writer.
            void refreshOfflineQueueSnapshot();
            if (onSettingsExternalChange) {
              void onSettingsExternalChange(next);
            }
          })
          .catch((err) => {
            console.warn("[Inkade Clipper] Failed to reload settings on storage change:", err);
          });
      }
      if (CLIPPER_OFFLINE_QUEUE_KEY in changes) {
        void refreshOfflineQueueSnapshot();
        if (onOfflineQueueExternalChange) {
          void onOfflineQueueExternalChange();
        }
      }
      if (CLIPPER_SCOPE_QUARANTINE_KEY in changes && onQuarantineExternalChange) {
        void onQuarantineExternalChange();
      }
    };
    ext.storage.onChanged.addListener(onChanged);
    return () => ext.storage?.onChanged?.removeListener?.(onChanged);
  }, [
    onOfflineQueueExternalChange,
    onQuarantineExternalChange,
    onSettingsExternalChange,
    refreshOfflineQueueSnapshot,
    setLocale,
    setSettings,
  ]);
}
