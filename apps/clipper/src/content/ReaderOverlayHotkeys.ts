import { ignoreExpectedError, type DocumentId } from "@inkade/core/clipper-lite";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect, useRef } from "react";
import { clampReaderFontSize } from "../shared/clipper-catalog.ts";
import type { ClipperReaderWidth } from "../shared/storage/types.ts";
import type { ReaderPrefsUpdate } from "./ReaderPrefsPopover.tsx";
import type { ReaderRailTab } from "./ReaderSideRail.tsx";
import type { ReaderLightboxState } from "./ReaderOverlayUtils.ts";
import { isEditableKeyboardTarget, WIDTH_ORDER } from "./ReaderOverlayUtils.ts";

const FOCUSABLE_SELECTOR =
  "a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex='-1'])";

function deepActive(root: Document | ShadowRoot): Element | null {
  let el: Element | null = root.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function getDeepActiveElement(c?: HTMLElement | null): Element | null {
  const r = c?.getRootNode();
  return (r && r !== document && "activeElement" in r ? deepActive(r as ShadowRoot) : null) ?? deepActive(document);
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.tabIndex >= 0 && !el.closest("[hidden],[aria-hidden='true']"),
  );
}

function resolveEventTarget(event: KeyboardEvent): EventTarget | null {
  return (typeof event.composedPath === "function" ? event.composedPath()[0] : undefined) ?? event.target;
}

function stopEvent(event: KeyboardEvent): void {
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function consumeKeyEvent(event: KeyboardEvent): void {
  event.preventDefault();
  stopEvent(event);
}

function trapReaderTabFocus(event: KeyboardEvent, dialogEl: HTMLElement, lightboxOpen: boolean): void {
  const trapRoot = lightboxOpen
    ? (dialogEl.querySelector<HTMLElement>(".ink-reader-lightbox") ?? dialogEl)
    : dialogEl;
  const focusables = getFocusableElements(trapRoot);
  stopEvent(event);
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (!first || !last) {
    event.preventDefault();
    trapRoot.focus({ preventScroll: true });
    return;
  }
  const active = getDeepActiveElement(trapRoot);
  const inside = Boolean(active && trapRoot.contains(active));
  let wrapTarget: HTMLElement | null = null;
  if (event.shiftKey && (!inside || active === first || active === trapRoot || active === dialogEl)) {
    wrapTarget = last;
  } else if (!event.shiftKey && (!inside || active === last)) {
    wrapTarget = first;
  }
  if (wrapTarget) {
    event.preventDefault();
    wrapTarget.focus({ preventScroll: true });
  }
}

export interface ReaderOverlayHotkeysParams {
  readonly open: boolean;
  readonly dialogRef?: RefObject<HTMLDivElement | null> | undefined;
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
  dialogRef,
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
    const dialogEl = dialogRef?.current;
    const before = getDeepActiveElement(dialogEl);
    const inDialog = Boolean(dialogEl && before && dialogEl.contains(before));
    savedPageStateRef.current = {
      prevOverflow: document.documentElement.style.overflow,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      activeElement: inDialog ? deepActive(document) : before,
    };
    document.documentElement.style.overflow = "hidden";
    if (dialogEl && !inDialog && typeof dialogEl.focus === "function") {
      dialogEl.focus({ preventScroll: true });
    }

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
        saved.activeElement.isConnected &&
        typeof saved.activeElement.focus === "function"
      ) {
        saved.activeElement.focus({ preventScroll: true });
      }
    };
  }, [dialogRef, open]);

  // Layered Escape stack, Tab focus trap, and capture-phase guarded Reader hotkeys
  useEffect(() => {
    if (!open || typeof document === "undefined") return;

    const handleSingleKey = (event: KeyboardEvent): void => {
      const key = event.key.toLowerCase();
      switch (key) {
        case "a": setPrefsOpen((v) => !v); break;
        case "t": setRailTab("toc"); setRailOpen((v) => (railTab === "toc" ? !v : true)); break;
        case "h": setRailTab("highlights"); setRailOpen((v) => (railTab === "highlights" ? !v : true)); break;
        case "z": setZenMode((v) => !v); break;
        case "+":
        case "=": emitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize + 1) }); break;
        case "-": emitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize - 1) }); break;
        case "[":
        case "]": {
          const idx = WIDTH_ORDER.indexOf(width);
          emitPrefs({ readerWidth: WIDTH_ORDER[Math.max(0, Math.min(WIDTH_ORDER.length - 1, idx + (key === "]" ? 1 : -1)))]! });
          break;
        }
        case "j":
        case "k": backdropRef.current?.scrollBy({ top: key === "j" ? 180 : -180, behavior: "smooth" }); break;
        default: return;
      }
      consumeKeyEvent(event);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        consumeKeyEvent(event);
        if (documentId && onOpenInInkade) {
          onOpenInInkade(documentId);
        } else {
          void handleSave();
        }
        return;
      }

      if (event.key === "Escape") {
        consumeKeyEvent(event);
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

      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      if (event.key === "Tab" && dialogRef?.current) {
        trapReaderTabFocus(event, dialogRef.current, Boolean(lightbox));
        return;
      }

      if (isEditableKeyboardTarget(resolveEventTarget(event))) {
        return;
      }

      handleSingleKey(event);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [
    backdropRef,
    dialogRef,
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
