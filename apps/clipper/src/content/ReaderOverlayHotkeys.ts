import { ignoreExpectedError, type DocumentId } from "@inkade/core/clipper-lite";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect, useRef } from "react";
import { clampReaderFontSize } from "../shared/clipper-catalog.ts";
import type { ClipperReaderWidth } from "../shared/storage/types.ts";
import type { ReaderPrefsUpdate } from "./ReaderPrefsPopover.tsx";
import type { ReaderRailTab } from "./ReaderSideRail.tsx";
import type { ReaderLightboxState } from "./ReaderOverlayUtils.ts";
import { isEditableKeyboardTarget, WIDTH_ORDER } from "./ReaderOverlayUtils.ts";

export interface ReaderOverlayHotkeysParams {
  readonly open: boolean;
  readonly backdropRef: RefObject<HTMLDivElement | null>;
  readonly documentId?: DocumentId | undefined;
  readonly onOpenInInkade?: ((documentId: DocumentId) => void) | undefined;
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
  documentId,
  onOpenInInkade,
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
  const savedPageStateRef = useRef<{
    readonly prevOverflow: string;
    readonly scrollX: number;
    readonly scrollY: number;
    readonly activeElement: Element | null;
  } | null>(null);

  // Capture/restore host scroll position, overflow lock, and focus strictly on Reader open/close.
  useEffect(() => {
    if (!open || typeof document === "undefined" || typeof window === "undefined") return;
    savedPageStateRef.current = {
      prevOverflow: document.documentElement.style.overflow,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      activeElement: document.activeElement,
    };
    document.documentElement.style.overflow = "hidden";

    return () => {
      const saved = savedPageStateRef.current;
      savedPageStateRef.current = null;
      if (!saved) return;
      document.documentElement.style.overflow = saved.prevOverflow;
      try {
        window.scrollTo({ left: saved.scrollX, top: saved.scrollY, behavior: "auto" });
      } catch (err) {
        ignoreExpectedError(err, "unsupported_platform");
      }
      if (
        typeof window.HTMLElement === "function" &&
        saved.activeElement instanceof window.HTMLElement &&
        saved.activeElement.isConnected
      ) {
        try {
          saved.activeElement.focus({ preventScroll: true });
        } catch (err) {
          ignoreExpectedError(err, "cleanup_best_effort");
        }
      }
    };
  }, [open]);

  // Layered Escape stack + guarded Reader hotkeys
  useEffect(() => {
    if (!open || typeof document === "undefined") return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        if (documentId && onOpenInInkade) {
          onOpenInInkade(documentId);
        } else {
          void handleSave();
        }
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
      window.removeEventListener("keydown", onKeyDown, false);
    };
  }, [
    backdropRef,
    documentId,
    emitPrefs,
    handleSave,
    isDesktopWide,
    lightbox,
    onClose,
    onOpenInInkade,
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
