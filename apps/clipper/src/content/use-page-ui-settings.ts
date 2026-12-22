import type { CommentColor } from "@inkade/core/clipper-lite";
import { initInkadeI18n } from "@inkade/i18n/clipper";
import { useEffect, useState } from "react";
import { isHostnameBlocked } from "../shared/hostname-match.ts";
import { CLIPPER_STORAGE_KEY } from "../shared/storage/area.ts";
import { loadClipperSettings } from "../shared/storage/settings.ts";
import type {
  ClipperAccentPreset,
  ClipperReaderFontFamily,
  ClipperReaderLineHeight,
  ClipperReaderTheme,
  ClipperReaderWidth,
  ClipperSurfaceTheme,
} from "../shared/storage/types.ts";
import { getWebExt } from "../shared/webext.ts";

export { isHostnameBlocked };

/** Settings seeded from the mount-time snapshot, then kept live across open tabs. */
export function usePageUiSettings({
  initialFloatingToolbar,
  initialHighlightColor,
  initialReaderTheme,
  initialReaderFontSize,
  initialReaderFontFamily,
  initialReaderLineHeight,
  initialReaderWidth,
  initialSurfaceTheme,
  initialAccentPreset,
  initialDisabledToolbarDomains,
  initialAiActionsEnabled = false,
}: {
  readonly initialFloatingToolbar: boolean;
  readonly initialHighlightColor: CommentColor;
  readonly initialReaderTheme: ClipperReaderTheme;
  readonly initialReaderFontSize: number;
  readonly initialReaderFontFamily: ClipperReaderFontFamily;
  readonly initialReaderLineHeight: ClipperReaderLineHeight;
  readonly initialReaderWidth: ClipperReaderWidth;
  readonly initialSurfaceTheme: ClipperSurfaceTheme;
  readonly initialAccentPreset: ClipperAccentPreset;
  readonly initialDisabledToolbarDomains: readonly string[];
  readonly initialAiActionsEnabled?: boolean | undefined;
}) {
  const [floatingToolbarEnabled, setFloatingToolbarEnabled] = useState(initialFloatingToolbar);
  const [aiActionsEnabled, setAiActionsEnabled] = useState(initialAiActionsEnabled);
  const [defaultHighlightColor, setDefaultHighlightColor] =
    useState<CommentColor>(initialHighlightColor);
  const [readerTheme, setReaderTheme] = useState<ClipperReaderTheme>(initialReaderTheme);
  const [readerFontSize, setReaderFontSize] = useState<number>(initialReaderFontSize);
  const [readerFontFamily, setReaderFontFamily] =
    useState<ClipperReaderFontFamily>(initialReaderFontFamily);
  const [readerLineHeight, setReaderLineHeight] =
    useState<ClipperReaderLineHeight>(initialReaderLineHeight);
  const [readerWidth, setReaderWidth] = useState<ClipperReaderWidth>(initialReaderWidth);
  const [surfaceTheme, setSurfaceTheme] = useState<ClipperSurfaceTheme>(initialSurfaceTheme);
  const [accentPreset, setAccentPreset] = useState<ClipperAccentPreset>(initialAccentPreset);
  const [disabledToolbarDomains, setDisabledToolbarDomains] = useState<readonly string[]>(
    initialDisabledToolbarDomains,
  );

  useEffect(() => {
    const ext = getWebExt();
    if (!ext?.storage?.onChanged) return;
    const onChanged = (changes: Record<string, unknown>, areaName: string) => {
      if ((areaName === "sync" || areaName === "local") && CLIPPER_STORAGE_KEY in changes) {
        void loadClipperSettings()
          .then((next) => {
            initInkadeI18n(next.locale);
            setFloatingToolbarEnabled(next.showFloatingToolbar);
            setAiActionsEnabled(next.aiProvider.enabled);
            setDefaultHighlightColor(next.highlightColor);
            setReaderTheme(next.readerTheme);
            setReaderFontSize(next.readerFontSize);
            setReaderFontFamily(next.readerFontFamily);
            setReaderLineHeight(next.readerLineHeight);
            setReaderWidth(next.readerWidth);
            setSurfaceTheme(next.surfaceTheme);
            setAccentPreset(next.accentPreset);
            setDisabledToolbarDomains(next.disabledToolbarDomains);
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
    aiActionsEnabled,
    defaultHighlightColor,
    readerTheme,
    readerFontSize,
    readerFontFamily,
    readerLineHeight,
    readerWidth,
    surfaceTheme,
    accentPreset,
    disabledToolbarDomains,
    setDisabledToolbarDomains,
    setReaderTheme,
    setReaderFontSize,
    setReaderFontFamily,
    setReaderLineHeight,
    setReaderWidth,
  };
}
