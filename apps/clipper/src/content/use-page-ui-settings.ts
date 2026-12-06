import type { HighlightColor } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { useEffect, useState } from "react";
import { CLIPPER_STORAGE_KEY } from "../shared/storage/area.ts";
import { loadClipperSettings } from "../shared/storage/settings.ts";
import type { ClipperReaderTheme } from "../shared/storage/types.ts";
import { getWebExt } from "../shared/webext.ts";

/** Settings seeded from the mount-time snapshot, then kept live across open tabs. */
export function usePageUiSettings({
  initialFloatingToolbar,
  initialHighlightColor,
  initialReaderTheme,
  initialReaderFontSize,
}: {
  readonly initialFloatingToolbar: boolean;
  readonly initialHighlightColor: HighlightColor;
  readonly initialReaderTheme: ClipperReaderTheme;
  readonly initialReaderFontSize: number;
}) {
  const [floatingToolbarEnabled, setFloatingToolbarEnabled] = useState(initialFloatingToolbar);
  const [defaultHighlightColor, setDefaultHighlightColor] =
    useState<HighlightColor>(initialHighlightColor);
  const [readerTheme, setReaderTheme] = useState<ClipperReaderTheme>(initialReaderTheme);
  const [readerFontSize, setReaderFontSize] = useState<number>(initialReaderFontSize);

  useEffect(() => {
    const ext = getWebExt();
    if (!ext?.storage?.onChanged) return;
    const onChanged = (changes: Record<string, unknown>, areaName: string) => {
      if ((areaName === "sync" || areaName === "local") && CLIPPER_STORAGE_KEY in changes) {
        void loadClipperSettings()
          .then((next) => {
            initInkadeI18n(next.locale);
            setFloatingToolbarEnabled(next.showFloatingToolbar);
            setDefaultHighlightColor(next.highlightColor);
            setReaderTheme(next.readerTheme);
            setReaderFontSize(next.readerFontSize);
          })
          .catch((err) => {
            console.warn("[Inkade Clipper] Failed to reload page-ui settings:", err);
          });
      }
    };
    ext.storage.onChanged.addListener(onChanged);
    return () => ext.storage?.onChanged?.removeListener?.(onChanged);
  }, []);

  return {
    floatingToolbarEnabled,
    defaultHighlightColor,
    readerTheme,
    readerFontSize,
    setReaderTheme,
    setReaderFontSize,
  };
}
