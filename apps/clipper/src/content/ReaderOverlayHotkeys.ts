import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect } from "react";
import { clampReaderFontSize } from "../shared/clipper-catalog.ts";
import type { ClipperReaderWidth } from "../shared/storage/types.ts";
import type { ReaderPrefsUpdate } from "./ReaderPrefsPopover.tsx";
import type { ReaderRailTab } from "./ReaderSideRail.tsx";
import type { ReaderLightboxState } from "./ReaderOverlayUtils.ts";
import { isEditableKeyboardTarget, WIDTH_ORDER } from "./ReaderOverlayUtils.ts";

export interface ReaderOverlayHotkeysParams {
  readonly open: boolean;
  readonly backdropRef: RefObject<HTMLDivElement | null>;
  readonly onClose: () => void;
  readonly handleSave: () => void | Promise<void>;
  readonly emitPrefs: (patch: Partial<ReaderPrefsUpdate>) => void;
  readonly isDesktopWide: boolean;
  readonly lightbox: ReaderLightboxState | null;
  readonly setLightbox: Dispatch<SetStateAction<ReaderLightboxState | null>>;
  readonly prefsOpen: boolean;
  readonly setPrefsOpen: Dispatch<SetStateAction<boolean>>;
  readonly railOpen: boolean;
  readonly setRailOpen: Dispatch<SetStateAction<boolean>>;
  readonly railTab: ReaderRailTab;
  readonly setRailTab: Dispatch<SetStateAction<ReaderRailTab>>;
  readonly zenMode: boolean;
  readonly setZenMode: Dispatch<SetStateAction<boolean>>;
  readonly safeFontSize: number;
  readonly width: ClipperReaderWidth;
}

export function useReaderOverlayHotkeys({
  open,
  backdropRef,
  onClose,
  handleSave,
  emitPrefs,
  isDesktopWide,
  lightbox,
  setLightbox,
  prefsOpen,
  setPrefsOpen,
  railOpen,
  setRailOpen,
  railTab,
  setRailTab,
  zenMode,
  setZenMode,
  safeFontSize,
  width,
}: ReaderOverlayHotkeysParams): void {
  // Lock background page scroll + layered Escape stack + guarded Reader hotkeys
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        void handleSave();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (lightbox) {
          setLightbox(null);
        } else if (prefsOpen) {
          setPrefsOpen(false);
        } else if (railOpen && !isDesktopWide) {
          setRailOpen(false);
        } else if (zenMode) {
          setZenMode(false);
        } else {
          onClose();
        }
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey || isEditableKeyboardTarget(event.target)) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "a") {
        event.preventDefault();
        setPrefsOpen((v) => !v);
      } else if (key === "t") {
        event.preventDefault();
        setRailTab("toc");
        setRailOpen((v) => (railTab === "toc" ? !v : true));
      } else if (key === "h") {
        event.preventDefault();
        setRailTab("highlights");
        setRailOpen((v) => (railTab === "highlights" ? !v : true));
      } else if (key === "z") {
        event.preventDefault();
        setZenMode((v) => !v);
      } else if (key === "+" || key === "=") {
        event.preventDefault();
        emitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize + 1) });
      } else if (key === "-") {
        event.preventDefault();
        emitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize - 1) });
      } else if (key === "[" || key === "]") {
        event.preventDefault();
        const idx = WIDTH_ORDER.indexOf(width);
        const nextIdx = Math.max(0, Math.min(WIDTH_ORDER.length - 1, idx + (key === "]" ? 1 : -1)));
        emitPrefs({ readerWidth: WIDTH_ORDER[nextIdx]! });
      } else if (key === "j" || key === "k") {
        event.preventDefault();
        backdropRef.current?.scrollBy({ top: key === "j" ? 180 : -180, behavior: "smooth" });
      }
    };

    window.addEventListener("keydown", onKeyDown, false);
    return () => {
      document.documentElement.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown, false);
    };
  }, [
    backdropRef,
    emitPrefs,
    handleSave,
    isDesktopWide,
    lightbox,
    onClose,
    open,
    prefsOpen,
    railOpen,
    railTab,
    safeFontSize,
    setLightbox,
    setPrefsOpen,
    setRailOpen,
    setRailTab,
    setZenMode,
    width,
    zenMode,
  ]);
}
