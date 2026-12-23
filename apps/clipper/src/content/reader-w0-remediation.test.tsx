import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { initInkadeI18n, t } from "@inkade/i18n/clipper";
import { JSDOM } from "jsdom";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { makeSampleArticle } from "../test-helpers/fixtures.ts";
import { ReaderOverlay } from "./ReaderOverlay.tsx";
import { ReaderOverlayLightbox } from "./ReaderOverlayContent.tsx";
import { useReaderOverlayHotkeys } from "./ReaderOverlayHotkeys.ts";
import { PAGE_UI_READER_CSS } from "./styles/reader.ts";

function parseHexLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = parseHexLuminance(hexA);
  const l2 = parseHexLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function createDomEnv() {
  const dom = new JSDOM(
    "<!doctype html><html><body><button id='host-trigger'>Open Reader</button><input id='host-input' /><div id='root'></div></body></html>",
    { url: "https://example.com/article" },
  );
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    KeyboardEvent: globalThis.KeyboardEvent,
    MouseEvent: globalThis.MouseEvent,
    Event: globalThis.Event,
    act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT,
  };
  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as unknown as { Element: unknown }).Element = dom.window.Element;
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.window.HTMLElement;
  (globalThis as unknown as { Node: unknown }).Node = dom.window.Node;
  (globalThis as unknown as { KeyboardEvent: unknown }).KeyboardEvent = dom.window.KeyboardEvent;
  (globalThis as unknown as { MouseEvent: unknown }).MouseEvent = dom.window.MouseEvent;
  (globalThis as unknown as { Event: unknown }).Event = dom.window.Event;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT = true;
  (dom.window as unknown as { scrollTo: unknown }).scrollTo = () => undefined;
  Object.defineProperty(dom.window, "innerWidth", { configurable: true, writable: true, value: 1280 });
  Object.defineProperty(dom.window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
  return {
    dom,
    win: dom.window,
    doc: dom.window.document,
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = saved.window;
      (globalThis as unknown as { document: unknown }).document = saved.document;
      (globalThis as unknown as { Element: unknown }).Element = saved.Element;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = saved.HTMLElement;
      (globalThis as unknown as { Node: unknown }).Node = saved.Node;
      (globalThis as unknown as { KeyboardEvent: unknown }).KeyboardEvent = saved.KeyboardEvent;
      (globalThis as unknown as { MouseEvent: unknown }).MouseEvent = saved.MouseEvent;
      (globalThis as unknown as { Event: unknown }).Event = saved.Event;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        saved.act;
      dom.window.close();
    },
  };
}

describe("Clipper Reader W0-02/W0-03/W0-04 remediations", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;

  beforeEach(() => {
    initInkadeI18n("en-US");
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    restoreDom?.();
    restoreDom = null;
  });

  test("W0-02: lightbox close button fixes high-contrast light fg, focus ring, and localized aria-label", () => {
    const closeRuleMatch = /\.ink-reader-lightbox-close \.ink-icon-btn\s*\{([^}]+)\}/.exec(
      PAGE_UI_READER_CSS,
    );
    expect(closeRuleMatch).not.toBeNull();
    const closeRule = closeRuleMatch![1]!;
    expect(closeRule).toMatch(/color:\s*#f4f4f5/);
    expect(closeRule).toMatch(/background:\s*rgba\(24,\s*24,\s*27,\s*0?\.78\)/);
    expect(PAGE_UI_READER_CSS).toMatch(
      /\.ink-reader-lightbox-close \.ink-icon-btn:focus-visible\s*\{[^}]*outline:\s*2px solid #fff/,
    );
    // Contrast holds >= 4.5:1 both on dark scrim (#090a0e) and worst-case white compositing (#4b4b4b).
    expect(contrastRatio("#f4f4f5", "#090a0e")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#f4f4f5", "#4b4b4b")).toBeGreaterThanOrEqual(4.5);

    const html = renderToStaticMarkup(
      <ReaderOverlayLightbox
        lightbox={{ src: "https://example.com/img.png", caption: "Diagram" }}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain(`aria-label="${t("common.close")}"`);
    expect(html).toContain('aria-label="Diagram"');
  });

  test("W0-03: capture-phase hotkeys stop propagation before host page listeners and clean up on close", () => {
    const env = createDomEnv();
    restoreDom = env.restore;
    const hostKeys: string[] = [];
    const hostSpy = (ev: Event) => {
      hostKeys.push((ev as KeyboardEvent).key);
    };
    env.win.addEventListener("keydown", hostSpy);

    const scrolled: number[] = [];
    const closeCalls: number[] = [];
    let toggleOpen!: (next: boolean) => void;

    function Harness() {
      const [open, setOpen] = useState(true);
      const [prefsOpen, setPrefsOpen] = useState(false);
      const [railOpen, setRailOpen] = useState(false);
      const [railTab, setRailTab] = useState<"toc" | "highlights">("toc");
      const [zenMode, setZenMode] = useState(false);
      const dialogRef = useRef<HTMLDivElement | null>(null);
      const backdropRef = useRef<HTMLDivElement | null>(null);
      toggleOpen = setOpen;

      useReaderOverlayHotkeys({
        open,
        dialogRef,
        backdropRef,
        onClose: () => {
          closeCalls.push(1);
          setOpen(false);
        },
        handleSave: () => undefined,
        emitPrefs: () => undefined,
        isDesktopWide: true,
        lightbox: null,
        setLightbox: () => undefined,
        prefsOpen,
        setPrefsOpen,
        railOpen,
        setRailOpen,
        railTab,
        setRailTab,
        zenMode,
        setZenMode,
        safeFontSize: 17,
        width: "default",
      });

      return (
        <div
          aria-modal="true"
          data-testid="reader-dialog"
          ref={(el) => {
            dialogRef.current = el;
            if (el) {
              (el as unknown as { scrollBy: (opts: { top: number }) => void }).scrollBy = (opts) => {
                scrolled.push(opts.top);
              };
            }
            backdropRef.current = el;
          }}
          role="dialog"
          tabIndex={-1}
        >
          <button id="reader-first" type="button">First</button>
          <button id="reader-last" type="button">Last</button>
        </div>
      );
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    const dispatchKey = (target: EventTarget, key: string, init?: KeyboardEventInit) => {
      const ev = new env.win.KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      });
      act(() => {
        target.dispatchEvent(ev);
      });
      return ev;
    };

    const dialog = env.doc.querySelector("[data-testid='reader-dialog']")!;
    for (const key of ["j", "k", "t", "a", "h", "z", "+", "=", "-", "[", "]"]) {
      const ev = dispatchKey(dialog, key);
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(scrolled).toEqual([180, -180]);
    expect(hostKeys).toEqual([]);

    // Also blocks direct window dispatch (stopImmediatePropagation).
    const winEv = dispatchKey(env.win, "j");
    expect(winEv.defaultPrevented).toBe(true);
    expect(hostKeys).toEqual([]);

    // Editable targets still pass through undisturbed.
    const hostInput = env.doc.getElementById("host-input")!;
    const inputEv = dispatchKey(hostInput, "j");
    expect(inputEv.defaultPrevented).toBe(false);
    expect(hostKeys).toEqual(["j"]);

    // Escape closes prefs/zen/rail layers before closing Reader and never leaks to host.
    hostKeys.length = 0;
    dispatchKey(dialog, "Escape"); // closes prefs (opened by "a")
    dispatchKey(dialog, "Escape"); // closes zen (opened by "z")
    dispatchKey(dialog, "Escape"); // closes Reader
    expect(closeCalls).toEqual([1]);
    expect(hostKeys).toEqual([]);

    // After closing, capture listener is removed so host receives keys normally again.
    dispatchKey(env.doc.body, "j");
    expect(hostKeys).toEqual(["j"]);

    act(() => {
      toggleOpen(false);
    });
    env.win.removeEventListener("keydown", hostSpy);
  });

  test("W0-04: Reader dialog focuses on open, traps Tab/Shift+Tab (including lightbox), restores focus on close, and reveals Zen bar on :focus-within", () => {
    expect(PAGE_UI_READER_CSS).toMatch(
      /\.ink-reader-backdrop\.zen \.ink-reader-bar:focus-within[\s\S]*?opacity:\s*1;[\s\S]*?pointer-events:\s*auto;/,
    );

    const env = createDomEnv();
    restoreDom = env.restore;
    const trigger = env.doc.getElementById("host-trigger")!;
    trigger.focus();

    let setOpenExternal!: (next: boolean) => void;
    let setLightboxExternal!: (next: { src: string; caption: string } | null) => void;

    function TrapHarness() {
      const [open, setOpen] = useState(true);
      const [lightbox, setLightbox] = useState<{ src: string; caption: string } | null>(null);
      const dialogRef = useRef<HTMLDivElement | null>(null);
      const backdropRef = useRef<HTMLDivElement | null>(null);
      setOpenExternal = setOpen;
      setLightboxExternal = setLightbox;

      useReaderOverlayHotkeys({
        open,
        dialogRef,
        backdropRef,
        onClose: () => setOpen(false),
        handleSave: () => undefined,
        emitPrefs: () => undefined,
        isDesktopWide: true,
        lightbox,
        setLightbox,
        prefsOpen: false,
        setPrefsOpen: () => undefined,
        railOpen: false,
        setRailOpen: () => undefined,
        railTab: "toc",
        setRailTab: () => undefined,
        zenMode: false,
        setZenMode: () => undefined,
        safeFontSize: 17,
        width: "default",
      });

      if (!open) return null;
      return (
        <div aria-modal="true" id="dlg" ref={dialogRef} role="dialog" tabIndex={-1}>
          <button id="first-btn" type="button">First</button>
          <button id="last-btn" type="button">Last</button>
          {lightbox ? (
            <div aria-modal="true" className="ink-reader-lightbox" role="dialog" tabIndex={-1}>
              <button id="lightbox-close-btn" type="button">Close</button>
            </div>
          ) : null}
        </div>
      );
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<TrapHarness />);
    });

    const dlg = env.doc.getElementById("dlg")!;
    const firstBtn = env.doc.getElementById("first-btn")!;
    const lastBtn = env.doc.getElementById("last-btn")!;
    expect(env.doc.activeElement).toBe(dlg);

    // Shift+Tab from dialog container wraps to last focusable.
    act(() => {
      dlg.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(env.doc.activeElement).toBe(lastBtn);

    // Tab from last focusable wraps to first focusable.
    act(() => {
      lastBtn.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(env.doc.activeElement).toBe(firstBtn);

    // Shift+Tab from first focusable wraps to last focusable.
    act(() => {
      firstBtn.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(env.doc.activeElement).toBe(lastBtn);

    // When lightbox opens, Tab traps focus inside lightbox close button.
    act(() => {
      setLightboxExternal({ src: "https://example.com/a.png", caption: "A" });
    });
    const lightboxClose = env.doc.getElementById("lightbox-close-btn")!;
    act(() => {
      lastBtn.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(env.doc.activeElement).toBe(lightboxClose);

    // Closing Reader restores focus to host trigger.
    act(() => {
      setOpenExternal(false);
    });
    expect(env.doc.activeElement).toBe(trigger);

    // ReaderOverlay static markup exposes dialog semantics and tabIndex=-1.
    const article = makeSampleArticle({ title: "Accessible Article" });
    const markup = renderToStaticMarkup(
      <ReaderOverlay
        article={article}
        onClip={() => Promise.resolve()}
        onClose={() => undefined}
        open
      />,
    );
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('tabindex="-1"');
    expect(markup).toContain('aria-label="Accessible Article"');
  });

  test("W0-04: Reader restores focus to the exact trigger element inside a ShadowRoot (not the shadow host)", () => {
    const env = createDomEnv();
    restoreDom = env.restore;

    const host = env.doc.createElement("div");
    host.id = "inkade-clipper-root";
    env.doc.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });
    const shadowTrigger = env.doc.createElement("button");
    shadowTrigger.id = "shadow-trigger-btn";
    shadowTrigger.type = "button";
    shadowTrigger.textContent = "Open Reader";
    const mountEl = env.doc.createElement("div");
    shadow.appendChild(shadowTrigger);
    shadow.appendChild(mountEl);

    let shadowActive: Element | null = shadowTrigger;
    Object.defineProperty(shadow, "activeElement", {
      configurable: true,
      get: () => shadowActive,
    });
    let restoredShadowFocus = false;
    shadowTrigger.focus = () => {
      restoredShadowFocus = true;
      shadowActive = shadowTrigger;
    };

    let setOpenExternal!: (next: boolean) => void;
    function ShadowReaderHarness() {
      const [open, setOpen] = useState(true);
      const dialogRef = useRef<HTMLDivElement | null>(null);
      const backdropRef = useRef<HTMLDivElement | null>(null);
      setOpenExternal = setOpen;

      useReaderOverlayHotkeys({
        open,
        dialogRef,
        backdropRef,
        onClose: () => setOpen(false),
        handleSave: () => undefined,
        emitPrefs: () => undefined,
        isDesktopWide: true,
        lightbox: null,
        setLightbox: () => undefined,
        prefsOpen: false,
        setPrefsOpen: () => undefined,
        railOpen: false,
        setRailOpen: () => undefined,
        railTab: "toc",
        setRailTab: () => undefined,
        zenMode: false,
        setZenMode: () => undefined,
        safeFontSize: 17,
        width: "default",
      });

      if (!open) return null;
      return (
        <div aria-modal="true" id="shadow-dlg" ref={dialogRef} role="dialog" tabIndex={-1}>
          <button id="shadow-close-btn" type="button">Close</button>
        </div>
      );
    }

    root = createRoot(mountEl);
    act(() => {
      root?.render(<ShadowReaderHarness />);
    });
    shadowActive = shadow.getElementById("shadow-dlg");

    act(() => {
      setOpenExternal(false);
    });
    expect(restoredShadowFocus).toBe(true);
    expect(shadow.activeElement).toBe(shadowTrigger);
  });
});
