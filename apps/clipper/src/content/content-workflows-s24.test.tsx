import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  type EntityCommentRecord,
} from "@inkade/core/clipper-lite";
import { initInkadeI18n, t } from "@inkade/i18n/clipper";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { makeSampleArticle } from "../test-helpers/fixtures.ts";
import { computeHighlightOverlayState } from "./highlight-renderer.ts";
import { HighlightOverlay } from "./HighlightOverlay.tsx";
import { isDisallowedSelection } from "./overlay-geometry.ts";
import { ReaderOverlayErrorFallback } from "./ReaderOverlayContent.tsx";
import { ReaderOverlayHeader } from "./ReaderOverlayHeader.tsx";
import { useReaderOverlayHotkeys } from "./ReaderOverlayHotkeys.ts";
import { RegionPicker } from "./RegionPicker.tsx";
import { countRegionImages, isRegionBoxEmpty } from "./region-selector-core.ts";
import { SelectionToolbar } from "./SelectionToolbar.tsx";
import { useReaderState } from "./use-reader-state.ts";
import type { PageTranslate } from "./page-actions.ts";
import { useRef, useState } from "react";

function makeComment(
  id: string,
  quote: string,
  overrides?: Partial<EntityCommentRecord>,
): EntityCommentRecord {
  return {
    id: asEntityCommentId(id),
    workspaceId: "ws_1" as EntityCommentRecord["workspaceId"],
    spaceId: asSpaceId("spc_1"),
    targetType: "document",
    targetId: asDocumentId("doc_s24"),
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: {
      quote,
      prefixContext: "",
      suffixContext: "",
    },
    bodyMarkdown: "",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: null,
    authorName: "",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    deletedAt: null,
    ...overrides,
  };
}

function createDomEnv(html = "<!doctype html><html><body><div id='root'></div></body></html>") {
  const dom = new JSDOM(html, { url: "https://example.com/article" });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedElement = globalThis.Element;
  const savedHTMLElement = globalThis.HTMLElement;
  const savedNode = globalThis.Node;
  const savedMouseEvent = globalThis.MouseEvent;
  const savedKeyboardEvent = globalThis.KeyboardEvent;
  const savedMutationObserver = globalThis.MutationObserver;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;

  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as unknown as { Element: unknown }).Element = dom.window.Element;
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.window.HTMLElement;
  (globalThis as unknown as { Node: unknown }).Node = dom.window.Node;
  (globalThis as unknown as { MouseEvent: unknown }).MouseEvent = dom.window.MouseEvent;
  (globalThis as unknown as { KeyboardEvent: unknown }).KeyboardEvent = dom.window.KeyboardEvent;
  (globalThis as unknown as { MutationObserver: unknown }).MutationObserver =
    dom.window.MutationObserver;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;

  (dom.window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = (
    cb: FrameRequestCallback,
  ) => setTimeout(() => cb(Date.now()), 0);
  (dom.window as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = (
    id: number,
  ) => clearTimeout(id);
  (dom.window as unknown as { scrollTo: unknown }).scrollTo = (
    optsOrX: ScrollToOptions | number,
    y?: number,
  ) => {
    if (typeof optsOrX === "number") {
      (dom.window as { scrollX: number }).scrollX = optsOrX;
      (dom.window as { scrollY: number }).scrollY = y ?? 0;
    } else if (optsOrX && typeof optsOrX === "object") {
      if (typeof optsOrX.left === "number") (dom.window as { scrollX: number }).scrollX = optsOrX.left;
      if (typeof optsOrX.top === "number") (dom.window as { scrollY: number }).scrollY = optsOrX.top;
    }
  };
  Object.defineProperty(dom.window, "scrollX", { configurable: true, writable: true, value: 0 });
  Object.defineProperty(dom.window, "scrollY", { configurable: true, writable: true, value: 0 });
  Object.defineProperty(dom.window, "innerWidth", { configurable: true, writable: true, value: 1280 });
  Object.defineProperty(dom.window, "innerHeight", { configurable: true, writable: true, value: 800 });

  return {
    dom,
    doc: dom.window.document,
    win: dom.window,
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as unknown as { Element: unknown }).Element = savedElement;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = savedHTMLElement;
      (globalThis as unknown as { Node: unknown }).Node = savedNode;
      (globalThis as unknown as { MouseEvent: unknown }).MouseEvent = savedMouseEvent;
      (globalThis as unknown as { KeyboardEvent: unknown }).KeyboardEvent = savedKeyboardEvent;
      (globalThis as unknown as { MutationObserver: unknown }).MutationObserver =
        savedMutationObserver;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
    setScrollY: (y: number) => {
      Object.defineProperty(dom.window, "scrollY", {
        configurable: true,
        writable: true,
        value: y,
      });
    },
  };
}

function mockSelection(
  doc: Document,
  textNode: Node,
  start: number,
  end: number,
  top = 120,
): () => void {
  const win = doc.defaultView!;
  const rect = {
    left: 100,
    top,
    right: 260,
    bottom: top + 20,
    width: 160,
    height: 20,
    x: 100,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
  const range = doc.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  (range as unknown as { getClientRects: () => DOMRect[] }).getClientRects = () => [rect];
  (range as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => rect;
  const text = range.toString();
  const fakeSel = {
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: textNode,
    focusNode: textNode,
    toString: () => text,
    getRangeAt: () => range,
    removeAllRanges: () => undefined,
  } as unknown as Selection;
  const origGetSelection = win.getSelection.bind(win);
  win.getSelection = () => fakeSel;
  return () => {
    win.getSelection = origGetSelection;
  };
}

describe("@inkade/clipper S2.4 C06/C07/C08 content workflows", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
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

  test("C06: isDisallowedSelection rejects inputs, password fields, textareas, and contenteditable regions", () => {
    const env = createDomEnv(`
      <!doctype html><html><body>
        <article><p id="prose">Readable article content here.</p></article>
        <form id="form">
          <input id="txt" type="text" value="hello world" />
          <input id="pwd" type="password" value="secret123" />
          <textarea id="ta">textarea content</textarea>
          <div id="ce" contenteditable="plaintext-only">editable text</div>
        </form>
      </body></html>
    `);
    restoreDom = env.restore;

    const proseNode = env.doc.getElementById("prose")!.firstChild!;
    const form = env.doc.getElementById("form")!;
    const pwd = env.doc.getElementById("pwd") as HTMLInputElement;
    const ceNode = env.doc.getElementById("ce")!.firstChild!;
    const ta = env.doc.getElementById("ta") as HTMLTextAreaElement;

    const makeSel = (node: Node, range: Range): Selection =>
      ({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: node,
        focusNode: node,
        toString: () => range.toString(),
        getRangeAt: () => range,
      }) as unknown as Selection;

    const proseRange = env.doc.createRange();
    proseRange.selectNodeContents(proseNode);
    expect(isDisallowedSelection(makeSel(proseNode, proseRange))).toBe(false);

    const ceRange = env.doc.createRange();
    ceRange.selectNodeContents(ceNode);
    expect(isDisallowedSelection(makeSel(ceNode, ceRange))).toBe(true);

    const taRange = env.doc.createRange();
    taRange.selectNodeContents(ta);
    expect(isDisallowedSelection(makeSel(ta, taRange))).toBe(true);

    // Chrome-style password input selection where anchorNode falls on parent <form>
    pwd.focus();
    pwd.setSelectionRange(0, 6);
    const pwdRange = env.doc.createRange();
    pwdRange.selectNode(pwd);
    (pwdRange as unknown as { intersectsNode: (n: Node) => boolean }).intersectsNode = (n) =>
      n === pwd;
    expect(isDisallowedSelection(makeSel(form, pwdRange))).toBe(true);
  });

  test("C06: SelectionToolbar orders primary actions first, hides AI when switched off, prevents mousedown focus steal, and layers Esc without losing drafts", async () => {
    const env = createDomEnv(
      "<!doctype html><html><body><article><p id='p'>This is a selectable article sentence for testing.</p></article><div id='root'></div></body></html>",
    );
    restoreDom = env.restore;
    const restoreSel = mockSelection(env.doc, env.doc.getElementById("p")!.firstChild!, 0, 26);

    try {
      const disableCalls: number[] = [];
      root = createRoot(env.rootEl);
      const renderToolbar = (showAiAction: boolean) => {
        act(() => {
          root?.render(
            <SelectionToolbar
              enabled
              onAskAde={() => Promise.resolve(true)}
              onClipSelection={() => Promise.resolve(true)}
              onCopied={() => undefined}
              onCreateHighlight={() => Promise.resolve(true)}
              onDisableSite={() => disableCalls.push(1)}
              showAiAction={showAiAction}
            />,
          );
        });
      };

      renderToolbar(false);
      await act(async () => {
        env.doc.dispatchEvent(new env.win.MouseEvent("mouseup", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 40));
      });

      const pill = env.rootEl.querySelector(".ink-toolbar-pill");
      expect(pill).not.toBeNull();
      const labels = Array.from(pill!.querySelectorAll("button")).map((b) =>
        b.getAttribute("aria-label"),
      );
      expect(labels[0]).toBe(t("clipper.toolbarCopyQuote"));
      expect(labels).not.toContain(t("clipper.toolbarAskAde"));

      // Clicking pill must preventDefault on mousedown so focus/selection stays put.
      const md = new env.win.MouseEvent("mousedown", { bubbles: true, cancelable: true });
      act(() => {
        pill!.dispatchEvent(md);
      });
      expect(md.defaultPrevented).toBe(true);

      // With AI enabled, AI button appears at the end before visibility toggle.
      renderToolbar(true);
      const labelsWithAi = Array.from(pill!.querySelectorAll("button")).map((b) =>
        b.getAttribute("aria-label"),
      );
      const copyIdx = labelsWithAi.indexOf(t("clipper.toolbarCopyQuote"));
      const noteIdx = labelsWithAi.indexOf(t("clipper.toolbarAddNote"));
      const clipIdx = labelsWithAi.indexOf(t("clipper.toolbarClipSelection"));
      const aiIdx = labelsWithAi.indexOf(t("clipper.toolbarAskAde"));
      expect(copyIdx).toBeLessThan(noteIdx);
      expect(noteIdx).toBeLessThan(clipIdx);
      expect(clipIdx).toBeLessThan(aiIdx);

      // Open note drawer, type a draft, press Esc once -> closes drawer, keeps toolbar & draft.
      const noteBtn = Array.from(pill!.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label") === t("clipper.toolbarAddNote"),
      )!;
      act(() => {
        noteBtn.click();
      });
      const textarea = env.rootEl.querySelector("textarea")!;
      expect(textarea).not.toBeNull();
      const setterDesc = Object.getOwnPropertyDescriptor(
        env.win.HTMLTextAreaElement.prototype,
        "value",
      );
      act(() => {
        setterDesc?.set?.call(textarea, "draft thought");
        textarea.dispatchEvent(new env.win.Event("input", { bubbles: true }));
      });
      act(() => {
        env.doc.dispatchEvent(
          new env.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
      expect(env.rootEl.querySelector("textarea")).toBeNull();
      expect(env.rootEl.querySelector(".ink-toolbar-pill")).not.toBeNull();

      // Reopen note drawer -> draft is preserved!
      const reopenedNoteBtn = env.rootEl.querySelector(".ink-toolbar-note-btn") as HTMLButtonElement;
      expect(reopenedNoteBtn.getAttribute("aria-label")).toBe(t("clipper.toolbarHasDraftAria"));
      act(() => {
        reopenedNoteBtn.click();
      });
      expect(env.rootEl.querySelector("textarea")?.value).toBe("draft thought");

      // Open visibility menu -> exposes both Hide Page and Disable Site.
      const visBtn = Array.from(env.rootEl.querySelectorAll(".ink-toolbar-pill button")).find(
        (b) => b.getAttribute("aria-label") === t("clipper.toolbarVisibilityMenuAria"),
      ) as HTMLButtonElement;
      act(() => {
        visBtn.click();
      });
      expect(env.rootEl.textContent).toContain(t("clipper.toolbarHidePage"));
      expect(env.rootEl.textContent).toContain(t("clipper.toolbarDisableSite"));
      const disableBtn = Array.from(env.rootEl.querySelectorAll("[role='menuitem']")).find((b) =>
        b.textContent?.includes(t("clipper.toolbarDisableSite")),
      ) as HTMLButtonElement;
      act(() => {
        disableBtn.click();
      });
      expect(disableCalls).toEqual([1]);
    } finally {
      restoreSel();
    }
  });

  test("C06: unanchored highlights never silently stick to wrong context and render quote excerpt + relocate UI", () => {
    const env = createDomEnv(
      "<!doctype html><html><body><p>Completely rewritten page copy with no match.</p><div id='root'></div></body></html>",
    );
    restoreDom = env.restore;
    const drifted = makeComment("cmt_drifted", "original quote that disappeared from page", {
      bodyMarkdown: "my preserved margin note",
      anchor: {
        quote: "original quote that disappeared from page",
        prefixContext: "different prefix ",
        suffixContext: " different suffix",
      },
    });

    const state = computeHighlightOverlayState(env.doc, [drifted], env.doc.querySelector("p"));
    expect(state.geometries).toHaveLength(0);
    expect(state.driftedHighlights.map((h) => h.id)).toEqual([drifted.id]);

    const located: string[] = [];
    root = createRoot(env.rootEl);
    act(() => {
      root?.render(
        <HighlightOverlay
          documentId={asDocumentId("doc_s24")}
          highlights={[drifted]}
          onAskAde={() => Promise.resolve()}
          onDeleteHighlight={() => Promise.resolve()}
          onLocateHighlight={(id) => {
            located.push(id);
            return false;
          }}
          onOpenInInkade={() => undefined}
          onUpdateHighlight={() => Promise.resolve()}
          rootNode={env.doc.querySelector("p")}
        />,
      );
    });

    const pill = env.rootEl.querySelector(".ink-drifted-pill") as HTMLButtonElement;
    expect(pill).not.toBeNull();
    expect(pill.textContent).toContain("1");
    act(() => {
      pill.click();
    });
    expect(env.rootEl.textContent).toContain("original quote that disappeared from page");
    expect(env.rootEl.textContent).toContain("my preserved margin note");

    const relocateBtn = Array.from(env.rootEl.querySelectorAll(".ink-drifted-popover button")).find(
      (b) => b.textContent?.includes(t("clipper.overlayRelocateBtn")),
    ) as HTMLButtonElement;
    act(() => {
      relocateBtn.click();
    });
    expect(located).toEqual([drifted.id]);
  });

  test("C07: RegionPicker disables empty region submit, retains selection on save failure, and restores focus/scroll on layered Esc", async () => {
    const env = createDomEnv(`
      <!doctype html><html><body>
        <button id="origin-focus">Focus Origin</button>
        <div id="empty-box" style="width:120px;height:40px"></div>
        <article id="filled-box"><p>Picked region prose</p><img src="https://example.com/a.png" /></article>
        <div id="root"></div>
      </body></html>
    `);
    restoreDom = env.restore;

    const standaloneImg = env.doc.querySelector("img")!;
    expect(countRegionImages(standaloneImg)).toBe(1);
    expect(countRegionImages(env.doc.getElementById("filled-box")!)).toBe(1);
    expect(isRegionBoxEmpty({ charCount: 0, imageCount: 0 })).toBe(true);
    expect(isRegionBoxEmpty({ charCount: 0, imageCount: 1 })).toBe(false);

    const originBtn = env.doc.getElementById("origin-focus")!;
    const emptyBox = env.doc.getElementById("empty-box")!;
    const filledBox = env.doc.getElementById("filled-box")!;
    originBtn.focus();
    env.setScrollY(240);

    (emptyBox as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
      ({ left: 10, top: 100, width: 120, height: 40, right: 130, bottom: 140, x: 10, y: 100, toJSON: () => ({}) });
    (filledBox as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
      ({ left: 10, top: 160, width: 220, height: 80, right: 230, bottom: 240, x: 10, y: 160, toJSON: () => ({}) });

    let currentPointEl: Element = emptyBox;
    (env.doc as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => currentPointEl;

    const attempts: boolean[] = [];
    let cancelled = false;
    root = createRoot(env.rootEl);
    act(() => {
      root?.render(
        <RegionPicker
          active
          onCancel={() => {
            cancelled = true;
          }}
          onSelectElement={() => {
            const ok = attempts.length > 0;
            attempts.push(ok);
            return Promise.resolve(ok);
          }}
        />,
      );
    });

    // Hover & lock empty region -> Confirm disabled + explicit reason shown + Enter blocked.
    act(() => {
      env.doc.dispatchEvent(new env.win.MouseEvent("mousemove", { clientX: 20, clientY: 110, bubbles: true }));
      env.doc.dispatchEvent(new env.win.MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(env.rootEl.textContent).toContain(t("clipper.regionEmptyDisabledReason"));
    const emptyConfirm = Array.from(env.rootEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes(t("clipper.regionConfirmClipBtn")),
    ) as HTMLButtonElement;
    expect(emptyConfirm.disabled).toBe(true);
    act(() => {
      env.doc.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(attempts).toHaveLength(0);

    // First Esc unlocks back to hover mode (does not cancel).
    act(() => {
      env.doc.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(cancelled).toBe(false);

    // Hover & lock filled region, confirm fails -> retains locked selection + error hint.
    currentPointEl = filledBox;
    act(() => {
      env.doc.dispatchEvent(new env.win.MouseEvent("mousemove", { clientX: 20, clientY: 180, bubbles: true }));
      env.doc.dispatchEvent(new env.win.MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    const confirmBtn = Array.from(env.rootEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes(t("clipper.regionConfirmClipBtn")),
    ) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);
    await act(async () => {
      confirmBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(attempts).toEqual([false]);
    expect(env.rootEl.textContent).toContain(t("clipper.regionSaveFailedHint"));
    expect(env.rootEl.textContent).toContain(t("clipper.regionLockedBadge"));

    // Retry succeeds.
    await act(async () => {
      confirmBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(attempts).toEqual([false, true]);

    // Unlock then Esc exits and restores scroll & focus.
    act(() => {
      env.doc.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(cancelled).toBe(false);
    act(() => {
      env.doc.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(cancelled).toBe(true);
    expect(env.win.scrollY).toBe(240);
    expect(env.doc.activeElement).toBe(originBtn);
  });

  test("C08: useReaderState retains overlay with error fallback on extraction failure and ReaderOverlayHotkeys restores scroll/focus and avoids duplicate Cmd+S save", async () => {
    const env = createDomEnv(
      "<!doctype html><html><body><button id='reader-trigger'>Read</button><div id='root'></div></body></html>",
    );
    restoreDom = env.restore;
    const triggerBtn = env.doc.getElementById("reader-trigger")!;
    triggerBtn.focus();
    env.setScrollY(480);

    let fail = true;
    const savedCalls: number[] = [];
    const openedDocIds: string[] = [];
    let readerState!: ReturnType<typeof useReaderState>;
    const tFn = ((key: string) => key) as PageTranslate;

    function Harness() {
      const [open, setOpen] = useState(true);
      const [prefsOpen, setPrefsOpen] = useState(false);
      const backdropRef = useRef<HTMLDivElement | null>(null);
      readerState = useReaderState({
        pushToast: () => undefined,
        t: tFn,
        extractArticle: () =>
          fail ? Promise.reject(new Error("Extraction blocked")) : Promise.resolve(makeSampleArticle()),
      });
      useReaderOverlayHotkeys({
        open,
        backdropRef,
        documentId: asDocumentId("doc_already_saved"),
        onOpenInInkade: (id) => openedDocIds.push(id),
        onClose: () => setOpen(false),
        handleSave: () => {
          savedCalls.push(1);
        },
        emitPrefs: () => undefined,
        isDesktopWide: true,
        lightbox: null,
        setLightbox: () => undefined,
        prefsOpen,
        setPrefsOpen,
        railOpen: false,
        setRailOpen: () => undefined,
        railTab: "toc",
        setRailTab: () => undefined,
        zenMode: false,
        setZenMode: () => undefined,
        safeFontSize: 17,
        width: "default",
      });
      return (
        <div>
          <button id="toggle-prefs" onClick={() => setPrefsOpen((v) => !v)} type="button">
            prefs
          </button>
          <span data-open={String(open)} />
        </div>
      );
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    // Toggling prefs must NOT overwrite captured host scroll/focus.
    env.setScrollY(12);
    act(() => {
      env.doc.getElementById("toggle-prefs")!.click();
    });
    // Cmd+S on already-saved page opens existing document instead of duplicating save.
    act(() => {
      env.win.dispatchEvent(
        new env.win.KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(savedCalls).toHaveLength(0);
    expect(openedDocIds).toEqual(["doc_already_saved"]);

    // First Esc closes prefs; second Esc closes Reader and restores scrollY=480 & triggerBtn focus.
    act(() => {
      env.win.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(env.rootEl.querySelector("[data-open]")?.getAttribute("data-open")).toBe("true");
    act(() => {
      env.win.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(env.rootEl.querySelector("[data-open]")?.getAttribute("data-open")).toBe("false");
    expect(env.win.scrollY).toBe(480);
    expect(env.doc.activeElement).toBe(triggerBtn);

    // Extraction failure keeps reader open with readerError and allows retry.
    act(() => {
      readerState.toggleReader();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readerState.readerOpen).toBe(true);
    expect(readerState.readerArticle).toBeNull();
    expect(readerState.readerError.length).toBeGreaterThan(0);

    fail = false;
    act(() => {
      readerState.retryExtract();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readerState.readerOpen).toBe(true);
    expect(readerState.readerError).toBe("");
    expect(readerState.readerArticle).not.toBeNull();

    // Static markup assertions for fallback & already-saved primary button.
    const fallbackHtml = renderToStaticMarkup(
      <ReaderOverlayErrorFallback
        documentId={asDocumentId("doc_already_saved")}
        error="Blocked"
        onClose={() => undefined}
        onOpenInInkade={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(fallbackHtml).toContain(t("clipper.readerExtractFailedTitle"));
    expect(fallbackHtml).toContain(t("clipper.readerRetryExtractBtn"));
    expect(fallbackHtml).toContain(t("clipper.readerReturnToPageBtn"));

    const headerHtml = renderToStaticMarkup(
      <ReaderOverlayHeader
        article={makeSampleArticle()}
        documentId={asDocumentId("doc_already_saved")}
        highlightsCount={0}
        loading={false}
        onClose={() => undefined}
        onCopyMarkdown={() => undefined}
        onOpenInInkade={() => undefined}
        onPrint={() => undefined}
        onSave={() => undefined}
        onTogglePrefs={() => undefined}
        onToggleRail={() => undefined}
        onZenHover={() => undefined}
        prefsOpen={false}
        railOpen={false}
        saving={false}
        stickyTitleRef={{ current: null }}
        zenMode={false}
      />,
    );
    expect(headerHtml).toContain(t("clipper.readerSavedOpenBtn"));
    expect(headerHtml).not.toContain(t("clipper.readerClipBtn"));
  });

  test("F-P1-20 & F-P2-33: clears cached text index across SPA DOM swap and observes document.body mutations and resizes when rootNode is omitted", async () => {
    const env = createDomEnv(
      `<!doctype html><html><body><p id="b">ALPHA_SPA_MARKER</p><div id="root"></div></body></html>`,
    );
    restoreDom = env.restore;

    const observedTargets: Element[] = [];
    let resizeCallback: ResizeObserverCallback | null = null;
    const savedRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe(el: Element): void {
        observedTargets.push(el);
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    (env.win as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;

    let currentTop = 120;
    const origGetClientRectsDesc = Object.getOwnPropertyDescriptor(
      env.win.Range.prototype,
      "getClientRects",
    );
    env.win.Range.prototype.getClientRects = function (this: Range) {
      // Returning empty rects for detached Text nodes catches stale textIndexCacheRef reuse.
      if (!this.startContainer.isConnected) return [] as unknown as DOMRectList;
      return [
        {
          left: 24,
          top: currentTop,
          right: 224,
          bottom: currentTop + 20,
          width: 200,
          height: 20,
          x: 24,
          y: currentTop,
          toJSON: () => ({}),
        } as DOMRect,
      ] as unknown as DOMRectList;
    };

    const hl = makeComment("cmt_spa_1", "ALPHA_SPA_MARKER");
    const renderOverlay = (highlights: readonly EntityCommentRecord[]) => {
      act(() => {
        root?.render(
          <HighlightOverlay
            highlights={highlights}
            onAskAde={() => Promise.resolve()}
            onDeleteHighlight={() => Promise.resolve()}
            onOpenInInkade={() => undefined}
            onUpdateHighlight={() => Promise.resolve()}
            rootNode={undefined}
            scrollContainer={undefined}
          />,
        );
      });
    };

    try {
      const mountHost = env.doc.createElement("div");
      env.doc.body.appendChild(mountHost);
      root = createRoot(mountHost);
      renderOverlay([hl]);

      const initialRect = mountHost.querySelector<HTMLElement>(".ink-hl-rect.amber");
      expect(initialRect).not.toBeNull();
      expect(initialRect?.style.top).toBe("120px");
      expect(mountHost.querySelector(".ink-drifted-pill")).toBeNull();
      expect(observedTargets).toContain(env.doc.body);

      // F-P1-20: SPA leaves route (highlights=[]), replaces body DOM with fresh Text node of same text, returns.
      renderOverlay([]);
      const oldP = env.doc.getElementById("b")!;
      const freshP = env.doc.createElement("p");
      freshP.id = "b";
      freshP.textContent = "ALPHA_SPA_MARKER";
      oldP.replaceWith(freshP);
      renderOverlay([hl]);

      expect(mountHost.querySelector(".ink-hl-rect.amber")).not.toBeNull();
      expect(mountHost.querySelector(".ink-drifted-pill")).toBeNull();

      // F-P2-33: Dynamic top banner inserted into document.body triggers debounced MutationObserver re-measure.
      currentTop = 192;
      const banner = env.doc.createElement("div");
      banner.textContent = "Announcement banner";
      await act(async () => {
        env.doc.body.insertBefore(banner, env.doc.body.firstChild);
        await new Promise((resolve) => setTimeout(resolve, 180));
      });
      expect(mountHost.querySelector<HTMLElement>(".ink-hl-rect.amber")?.style.top).toBe("192px");

      // F-P2-33: ResizeObserver skips initial mount callback, then re-measures on subsequent layout change.
      currentTop = 240;
      const roCb = resizeCallback as ResizeObserverCallback | null;
      expect(roCb).not.toBeNull();
      await act(async () => {
        roCb?.([], {} as ResizeObserver);
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(mountHost.querySelector<HTMLElement>(".ink-hl-rect.amber")?.style.top).toBe("192px");
      await act(async () => {
        roCb?.([], {} as ResizeObserver);
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(mountHost.querySelector<HTMLElement>(".ink-hl-rect.amber")?.style.top).toBe("240px");
    } finally {
      if (origGetClientRectsDesc) {
        Object.defineProperty(env.win.Range.prototype, "getClientRects", origGetClientRectsDesc);
      }
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = savedRO;
    }
  });

  test("R1-P1-1: SelectionToolbar keeps noteText, adePrompt, selection, and open state when handlers return false (authRequired)", async () => {
    const env = createDomEnv(
      "<!doctype html><html><body><article><p id='p'>This is a selectable article sentence for auth testing.</p></article><div id='root'></div></body></html>",
    );
    restoreDom = env.restore;
    const restoreSel = mockSelection(env.doc, env.doc.getElementById("p")!.firstChild!, 0, 26);
    let removeAllRangesCalls = 0;
    const sel = env.win.getSelection()!;
    sel.removeAllRanges = () => {
      removeAllRangesCalls += 1;
    };

    const setTextareaValue = (el: HTMLTextAreaElement, value: string) => {
      const setterDesc = Object.getOwnPropertyDescriptor(
        env.win.HTMLTextAreaElement.prototype,
        "value",
      );
      act(() => {
        setterDesc?.set?.call(el, value);
        el.dispatchEvent(new env.win.Event("input", { bubbles: true }));
      });
    };

    try {
      let highlightCalls = 0;
      let clipCalls = 0;
      let adeCalls = 0;
      root = createRoot(env.rootEl);
      act(() => {
        root?.render(
          <SelectionToolbar
            enabled
            onAskAde={() => {
              adeCalls += 1;
              return Promise.resolve(false);
            }}
            onClipSelection={() => {
              clipCalls += 1;
              return Promise.resolve(false);
            }}
            onCopied={() => undefined}
            onCreateHighlight={() => {
              highlightCalls += 1;
              return Promise.resolve(false);
            }}
            showAiAction
          />,
        );
      });

      await act(async () => {
        env.doc.dispatchEvent(new env.win.MouseEvent("mouseup", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 40));
      });

      // 1. Note popover returns false -> toolbar, popover, selection, and noteText all preserved.
      const noteBtn = Array.from(
        env.rootEl.querySelectorAll<HTMLButtonElement>(".ink-toolbar-pill button"),
      ).find((b) => b.getAttribute("aria-label") === t("clipper.toolbarAddNote"))!;
      act(() => {
        noteBtn.click();
      });
      const noteTextarea = env.rootEl.querySelector<HTMLTextAreaElement>("textarea")!;
      setTextareaValue(noteTextarea, "Draft note must survive 401");
      const saveNoteBtn = Array.from(
        env.rootEl.querySelectorAll<HTMLButtonElement>(".ink-toolbar-drawer button"),
      ).find((b) => (b.textContent ?? "").includes(t("clipper.toolbarSaveNoteBtn")))!;
      await act(async () => {
        saveNoteBtn.click();
        await Promise.resolve();
      });
      expect(highlightCalls).toBe(1);
      expect(removeAllRangesCalls).toBe(0);
      expect(env.rootEl.querySelector(".ink-toolbar-pill")).not.toBeNull();
      expect(env.rootEl.querySelector<HTMLTextAreaElement>(".ink-toolbar-drawer textarea")?.value).toBe(
        "Draft note must survive 401",
      );

      // 2. Clip selection returns false -> toolbar and selection stay open.
      const clipBtn = Array.from(
        env.rootEl.querySelectorAll<HTMLButtonElement>(".ink-toolbar-pill button"),
      ).find((b) => b.getAttribute("aria-label") === t("clipper.toolbarClipSelection"))!;
      await act(async () => {
        clipBtn.click();
        await Promise.resolve();
      });
      expect(clipCalls).toBe(1);
      expect(removeAllRangesCalls).toBe(0);
      expect(env.rootEl.querySelector(".ink-toolbar-pill")).not.toBeNull();

      // 3. ADE popover returns false -> toolbar, popover, selection, and adePrompt all preserved.
      const adeBtn = Array.from(
        env.rootEl.querySelectorAll<HTMLButtonElement>(".ink-toolbar-pill button"),
      ).find((b) => b.getAttribute("aria-label") === t("clipper.toolbarAskAde"))!;
      act(() => {
        adeBtn.click();
      });
      const adeTextarea = env.rootEl.querySelector<HTMLTextAreaElement>("textarea")!;
      setTextareaValue(adeTextarea, "ADE prompt must survive 401");
      const sendAdeBtn = Array.from(
        env.rootEl.querySelectorAll<HTMLButtonElement>(".ink-toolbar-drawer button"),
      ).find((b) => (b.textContent ?? "").includes(t("clipper.toolbarAskAdeSend")))!;
      await act(async () => {
        sendAdeBtn.click();
        await Promise.resolve();
      });
      expect(adeCalls).toBe(1);
      expect(removeAllRangesCalls).toBe(0);
      expect(env.rootEl.querySelector(".ink-toolbar-pill")).not.toBeNull();
      expect(env.rootEl.querySelector<HTMLTextAreaElement>(".ink-toolbar-drawer textarea")?.value).toBe(
        "ADE prompt must survive 401",
      );
    } finally {
      restoreSel();
    }
  });
});
