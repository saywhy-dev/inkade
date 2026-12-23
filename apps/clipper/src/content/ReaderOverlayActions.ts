import type { ExtractedArticle } from "@inkade/clipper-core/dom";
import { READER_FONT_FAMILIES, TYPESET_PRESETS } from "@inkade/core/clipper-lite";
import type { Dispatch, SetStateAction } from "react";
import { useCallback, useRef, useState } from "react";
import { CLIPPER_READER_FONT_SIZE } from "../shared/clipper-catalog.ts";
import type { ReaderPrefsUpdate } from "./ReaderPrefsPopover.tsx";
import type { ClipperReaderFontFamily, ClipperReaderLineHeight, ClipperReaderTheme, ClipperReaderWidth } from "../shared/storage/types.ts";

interface ReaderOverlayActionsParams {
  readonly article: ExtractedArticle | null;
  readonly theme: ClipperReaderTheme;
  readonly safeFontSize: number;
  readonly fontFamily: ClipperReaderFontFamily;
  readonly lineHeight: ClipperReaderLineHeight;
  readonly width: ClipperReaderWidth;
  readonly setZenMode: Dispatch<SetStateAction<boolean>>;
  readonly onPrefsChange?: ((prefs: ReaderPrefsUpdate) => void) | undefined;
  readonly onCopiedMarkdown?: (() => void) | undefined;
  readonly onClip: (article: ExtractedArticle) => Promise<void>;
}

export interface ReaderOverlayActions {
  readonly saving: boolean;
  readonly emitPrefs: (patch: Partial<ReaderPrefsUpdate>) => void;
  readonly handleSave: () => Promise<void>;
  readonly handleCopyMarkdown: () => Promise<void>;
  readonly handleResetDefaults: () => void;
}

export function useReaderOverlayActions({
  article,
  theme,
  safeFontSize,
  fontFamily,
  lineHeight,
  width,
  setZenMode,
  onPrefsChange,
  onCopiedMarkdown,
  onClip,
}: ReaderOverlayActionsParams): ReaderOverlayActions {
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const emitPrefs = useCallback(
    (patch: Partial<ReaderPrefsUpdate>) => {
      onPrefsChange?.({
        readerTheme: patch.readerTheme ?? theme,
        readerFontSize: patch.readerFontSize ?? safeFontSize,
        readerFontFamily: patch.readerFontFamily ?? fontFamily,
        readerLineHeight: patch.readerLineHeight ?? lineHeight,
        readerWidth: patch.readerWidth ?? width,
      });
    },
    [fontFamily, lineHeight, onPrefsChange, safeFontSize, theme, width],
  );

  const handleSave = useCallback(async () => {
    if (!article || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await onClip(article);
    } catch {
      // Caller surfaces error feedback.
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [article, onClip]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!article) return;
    try {
      await navigator.clipboard.writeText(article.markdown);
      onCopiedMarkdown?.();
    } catch (err) {
      console.warn("[Inkade Clipper] Failed to copy reader markdown:", err);
    }
  }, [article, onCopiedMarkdown]);

  const handleResetDefaults = useCallback(() => {
    emitPrefs({
      readerTheme: "sepia",
      readerFontSize: CLIPPER_READER_FONT_SIZE.default,
      readerFontFamily: READER_FONT_FAMILIES.byKey.Sans,
      readerLineHeight: TYPESET_PRESETS.byKey.Standard,
      readerWidth: "default",
    });
    setZenMode(false);
  }, [emitPrefs, setZenMode]);

  return { saving, emitPrefs, handleSave, handleCopyMarkdown, handleResetDefaults };
}
