import { asDocumentId, type DocumentId } from "@inkade/core";
import type { MobileCanvasToHostMessage } from "@inkade/core/pure";
import { enUS, zhCN } from "@inkade/i18n";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import { buildMobileTheme } from "../theme/tokens.ts";
import type { MobileBorderlessTokens } from "../theme/token-types.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";
import type { EditorCanvasWebViewProps } from "./EditorCanvasWebView.tsx";
import {
  META_STRIP_HIDE_SCROLL_Y,
  META_STRIP_SHOW_SCROLL_Y,
  READER_CHROME_HIDE_SCROLL_Y,
  resolveMetaStripVisibleForScroll,
} from "./editor-canvas-mappers.ts";

type ReadSelectionMessage = Extract<
  MobileCanvasToHostMessage,
  { readonly kind: "read_selection_change" }
>;
type RequestEditModeMessage = Extract<
  MobileCanvasToHostMessage,
  { readonly kind: "request_edit_mode" }
>;
type ChromeState = ReturnType<
  typeof import("./useDocumentChromeState.ts").useDocumentChromeState
>;

let useDocumentChromeStateHook: typeof import("./useDocumentChromeState.ts").useDocumentChromeState;
let useDocumentDetailControllerHook: typeof import("./useDocumentDetailController.ts").useDocumentDetailController;
let DocumentCanvasSurface: typeof import("./DocumentCanvasSurface.tsx").DocumentCanvasSurface;
let DocumentMetadataStrip: typeof import("./DocumentReaderChrome.tsx").DocumentMetadataStrip;
let NativeDocumentDetailScreen: React.ComponentType;

let chromeProbe: ChromeState | null = null;
let surfaceCtrl: ReturnType<
  typeof import("./useDocumentDetailController.ts").useDocumentDetailController
> | null = null;
let latestCanvasProps: Partial<EditorCanvasWebViewProps> = {};
let activeScreen: RenderedMobileScreen | null = null;

function createRecordingCanvas(): EditorCanvasWebViewHandle {
  return {
    sendMessage: () => undefined,
    flushNow: () => Promise.resolve(true),
    execCommand: () => undefined,
    insertAtTrigger: () => undefined,
    scrollToHeading: () => undefined,
    setMode: () => undefined,
    applyRewrite: () => undefined,
    setPdfStudyView: () => undefined,
    setImeSuppressed: () => undefined,
    setKeyboardInset: () => undefined,
    clearSelection: () => undefined,
    syncTheme: () => undefined,
    findSetQuery: () => undefined,
    findStep: () => undefined,
    findClose: () => undefined,
  };
}

/**
 * Only the WebView transport boundary is faked: `DocumentCanvasSurface` still receives the real
 * controller, so a missing prop assignment surfaces as `undefined` instead of a passing mock.
 */
const FakeEditorCanvasWebView = React.forwardRef<
  EditorCanvasWebViewHandle,
  EditorCanvasWebViewProps
>(function FakeEditorCanvasWebView(props, ref) {
  latestCanvasProps = props;
  const [handle] = React.useState(createRecordingCanvas);
  React.useImperativeHandle(ref, () => handle, [handle]);
  return React.createElement("div", { "data-testid": "fake-doc-canvas" });
});

function readRenderedStyle(element: Element): Record<string, unknown> {
  const raw = element.getAttribute("data-style");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function localizedTagsCount(locale: typeof enUS, count: number): string {
  return locale.mobile.doc.metaStripTagsCount.replace("{{count}}", String(count));
}

function ChromeProbe(): React.ReactElement {
  const [documentId, setDocumentId] = React.useState<DocumentId>(asDocumentId("doc_article_1"));
  const canvasRef = React.useRef<EditorCanvasWebViewHandle | null>(null);
  const chrome = useDocumentChromeStateHook({
    documentId,
    initialMode: "read",
    document: undefined,
    outlineNodes: undefined,
    outlineLoading: false,
    isDirty: false,
    canvasRef,
  });
  chromeProbe = chrome;

  return (
    <div data-testid="chrome-probe">
      <span data-testid="probe-meta-visible">{String(chrome.metaStripVisible)}</span>
      <span data-testid="probe-chrome-hidden">{String(chrome.chromeHidden)}</span>
      <span data-testid="probe-mode">{chrome.mode}</span>
      <button
        data-testid="probe-switch-doc"
        type="button"
        onClick={() => setDocumentId(asDocumentId("doc_daily_today"))}
      >
        switch document
      </button>
    </div>
  );
}

function SurfaceProbe(): React.ReactElement {
  const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
  surfaceCtrl = ctrl;

  return (
    <div data-testid="surface-probe">
      <span data-testid="probe-mode">{ctrl.mode}</span>
      <span data-testid="probe-read-quote">{ctrl.readSelection?.quote ?? "none"}</span>
      {ctrl.document ? (
        <DocumentCanvasSurface
          ctrl={ctrl}
          document={ctrl.document}
          canvasMarginBottom={0}
          readHiddenBottomClearance={0}
        />
      ) : null}
    </div>
  );
}

async function renderChromeProbe(): Promise<RenderedMobileScreen> {
  activeScreen = await renderMobileScreen(React.createElement(ChromeProbe));
  await activeScreen.waitFor(() => activeScreen?.queryByTestId("probe-meta-visible"));
  return activeScreen;
}

async function renderSurfaceProbe(): Promise<RenderedMobileScreen> {
  activeScreen = await renderMobileScreen(React.createElement(SurfaceProbe));
  await activeScreen.waitFor(() => surfaceCtrl?.document);
  return activeScreen;
}

async function renderDocRoute(options: {
  readonly locale?: "en-US" | "zh-CN" | undefined;
  readonly surfacePreference?: "light" | "dark" | undefined;
} = {}): Promise<RenderedMobileScreen> {
  activeScreen = await renderMobileScreen(React.createElement(NativeDocumentDetailScreen), {
    routeParams: { docId: "doc_article_1" },
    ...(options.locale ? { locale: options.locale } : {}),
    ...(options.surfacePreference ? { surfacePreference: options.surfacePreference } : {}),
  });
  await activeScreen.waitFor(() => activeScreen?.queryByTestId("doc-read-header"));
  return activeScreen;
}

function metaStripVisible(): boolean {
  if (!chromeProbe) throw new Error("expected a mounted chrome probe");
  return chromeProbe.metaStripVisible;
}

function chromeHidden(): boolean {
  if (!chromeProbe) throw new Error("expected a mounted chrome probe");
  return chromeProbe.chromeHidden;
}

function scrollTo(direction: "up" | "down", scrollY: number): void {
  if (!chromeProbe) throw new Error("expected a mounted chrome probe");
  const chrome = chromeProbe;
  act(() => {
    chrome.handleScrollDirection({ direction, scrollY }, false);
  });
}

function revealChrome(): void {
  if (!chromeProbe) throw new Error("expected a mounted chrome probe");
  const chrome = chromeProbe;
  act(() => {
    chrome.setChromeHidden(false);
  });
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(FakeEditorCanvasWebView);
  useDocumentChromeStateHook = (await import("./useDocumentChromeState.ts")).useDocumentChromeState;
  useDocumentDetailControllerHook = (
    await import("./useDocumentDetailController.ts")
  ).useDocumentDetailController;
  DocumentCanvasSurface = canvasSurface.DocumentCanvasSurface;
  DocumentMetadataStrip = (await import("./DocumentReaderChrome.tsx")).DocumentMetadataStrip;
  NativeDocumentDetailScreen = (await import("../../app/doc/[docId].tsx")).default;
});

afterAll(async () => {
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(null);
});

afterEach(async () => {
  chromeProbe = null;
  surfaceCtrl = null;
  latestCanvasProps = {};
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("resolveMetaStripVisibleForScroll hysteresis", () => {
  test("hides only past the 36px threshold and restores only inside the 12px top band", () => {
    expect(META_STRIP_HIDE_SCROLL_Y).toBe(36);
    expect(META_STRIP_SHOW_SCROLL_Y).toBe(12);

    expect(resolveMetaStripVisibleForScroll(true, 0, "read")).toBe(true);
    expect(resolveMetaStripVisibleForScroll(true, META_STRIP_SHOW_SCROLL_Y, "read")).toBe(true);
    expect(resolveMetaStripVisibleForScroll(true, META_STRIP_HIDE_SCROLL_Y, "read")).toBe(true);
    expect(resolveMetaStripVisibleForScroll(true, META_STRIP_HIDE_SCROLL_Y + 1, "read")).toBe(
      false,
    );
    // iOS rubber-band overscroll scrolls negative; the top band still shows the strip.
    expect(resolveMetaStripVisibleForScroll(false, -8, "read")).toBe(true);
  });

  test("preserves prior visibility inside the 12 < scrollY <= 36 deadband", () => {
    for (const scrollY of [13, 18, 24, 30, 35, 36]) {
      expect(resolveMetaStripVisibleForScroll(true, scrollY, "read")).toBe(true);
      expect(resolveMetaStripVisibleForScroll(false, scrollY, "read")).toBe(false);
    }
  });

  test("stays hidden outside read mode at any scroll offset", () => {
    for (const scrollY of [0, 12, 20, 36, 120]) {
      expect(resolveMetaStripVisibleForScroll(true, scrollY, "edit")).toBe(false);
    }
  });
});

describe("chrome state metadata strip hysteresis", () => {
  test("collapses past the threshold, holds through the deadband, and restores at the top", async () => {
    const screen = await renderChromeProbe();
    expect(metaStripVisible()).toBe(true);

    scrollTo("down", 10);
    expect(metaStripVisible()).toBe(true);

    scrollTo("down", 24);
    expect(metaStripVisible()).toBe(true);

    scrollTo("down", META_STRIP_HIDE_SCROLL_Y);
    expect(metaStripVisible()).toBe(true);

    scrollTo("down", META_STRIP_HIDE_SCROLL_Y + 1);
    expect(metaStripVisible()).toBe(false);

    scrollTo("up", META_STRIP_HIDE_SCROLL_Y - 1);
    expect(metaStripVisible()).toBe(false);
    expect(chromeHidden()).toBe(false);

    scrollTo("up", META_STRIP_SHOW_SCROLL_Y);
    expect(metaStripVisible()).toBe(true);
    expect(screen.getByTestId("probe-meta-visible").textContent).toBe("true");
  });

  test("never oscillates while jittering inside the deadband", async () => {
    await renderChromeProbe();
    scrollTo("down", READER_CHROME_HIDE_SCROLL_Y + 20);
    expect(metaStripVisible()).toBe(false);

    const jitter = [
      ["up", 35],
      ["down", 18],
      ["up", 13],
      ["down", 36],
      ["up", 20],
      ["down", 30],
    ] as const;
    for (const [direction, scrollY] of jitter) {
      scrollTo(direction, scrollY);
      expect(metaStripVisible()).toBe(false);
    }

    // A visible strip also survives the same deadband jitter without collapsing.
    scrollTo("up", META_STRIP_SHOW_SCROLL_Y);
    expect(metaStripVisible()).toBe(true);
    for (const [direction, scrollY] of jitter) {
      scrollTo(direction, scrollY);
      expect(metaStripVisible()).toBe(true);
    }
  });

  test("the collapsed-top reveal tap restores both the chrome and the metadata strip", async () => {
    await renderChromeProbe();
    scrollTo("down", READER_CHROME_HIDE_SCROLL_Y + 20);
    expect(chromeHidden()).toBe(true);
    expect(metaStripVisible()).toBe(false);

    revealChrome();
    expect(chromeHidden()).toBe(false);
    expect(metaStripVisible()).toBe(true);

    // The restore is not sticky: scrolling past the hide threshold collapses it again.
    scrollTo("down", META_STRIP_HIDE_SCROLL_Y + 1);
    expect(metaStripVisible()).toBe(false);
  });

  test("preserves scroll anchor across Read<->Edit and resets on document switches", async () => {
    const screen = await renderChromeProbe();
    scrollTo("down", READER_CHROME_HIDE_SCROLL_Y + 20);
    expect(metaStripVisible()).toBe(false);

    if (!chromeProbe) throw new Error("expected a mounted chrome probe");
    const chrome = chromeProbe;
    await act(async () => {
      chrome.enterEditMode();
      await Promise.resolve();
    });
    expect(screen.getByTestId("probe-mode").textContent).toBe("edit");
    expect(metaStripVisible()).toBe(false);

    await act(async () => {
      chrome.exitEditMode();
      await Promise.resolve();
    });
    await screen.waitFor(() => screen.getByTestId("probe-mode").textContent === "read");
    expect(screen.getByTestId("probe-chrome-hidden").textContent).toBe("false");
    // Scroll anchor stays past the top-of-doc strip threshold across Read <-> Edit
    expect(chromeProbe.readerScrollY).toBe(READER_CHROME_HIDE_SCROLL_Y + 20);
    expect(metaStripVisible()).toBe(false);

    await screen.press(screen.getByTestId("probe-switch-doc"));
    await screen.waitFor(() => metaStripVisible() === true);
    expect(screen.getByTestId("probe-chrome-hidden").textContent).toBe("false");
  });
});

describe("metadata strip on the document route", () => {
  test("shows the space dot + name and tag summary, then opens the info sheet on stats", async () => {
    const screen = await renderDocRoute();
    const pill = await screen.waitFor(() => screen.queryByTestId("doc-meta-pill"));
    expect(pill.getAttribute("aria-label")).toBe(enUS.mobile.doc.metaStripA11y);

    const spaceName = await screen.waitFor(() => {
      const node = screen.queryByTestId("doc-meta-space-name");
      return node?.textContent === "Research" ? node : null;
    });
    expect(spaceName.textContent).toBe("Research");
    expect(screen.getByTestId("doc-meta-summary").textContent).toBe(localizedTagsCount(enUS, 2));

    const dotStyle = readRenderedStyle(screen.getByTestId("doc-meta-space-dot"));
    // `emerald` space color resolves through the shared space palette, not a raw palette literal.
    expect(dotStyle.backgroundColor).toBe("#059669");

    await screen.press(pill);
    await screen.waitFor(() => screen.queryByTestId("doc-stats-bento-grid"));
    expect(screen.queryByTestId("doc-relations-sheet")).toBeTruthy();
    // The pill only swaps the sheet, never the read/edit mode.
    expect(screen.getByTestId("doc-read-header")).toBeTruthy();
  });

  test("hides outside read mode and returns after exiting edit mode", async () => {
    const screen = await renderDocRoute();
    await screen.waitFor(() => screen.queryByTestId("doc-meta-pill"));

    await screen.press(screen.getByTestId("doc-header-edit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-edit-header"));
    expect(screen.queryByTestId("doc-meta-pill")).toBeNull();
    expect(screen.queryByTestId("doc-meta-strip")).toBeNull();

    await screen.press(screen.getByTestId("doc-edit-done-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-edit-header") === null);
    await screen.waitFor(() => screen.queryByTestId("doc-meta-pill"));
  });

  test("the collapsed-top reveal tap brings back the header and the pill together", async () => {
    const screen = await renderDocRoute();
    await screen.waitFor(() => screen.queryByTestId("doc-meta-pill"));

    await act(async () => {
      (
        latestCanvasProps.onScrollDirection as (payload: {
          readonly direction: "up" | "down";
          readonly scrollY: number;
        }) => void
      )({ direction: "down", scrollY: READER_CHROME_HIDE_SCROLL_Y + 20 });
      await Promise.resolve();
    });
    await screen.waitFor(() => screen.queryByTestId("doc-read-header") === null);
    expect(screen.queryByTestId("doc-meta-pill")).toBeNull();

    await screen.press(screen.getByTestId("doc-chrome-reveal-zone"));
    await screen.waitFor(() => screen.queryByTestId("doc-read-header"));
    await screen.waitFor(() => screen.queryByTestId("doc-meta-pill"));
  });

  test("renders every label through i18n for zh-CN as well as en-US", async () => {
    const screen = await renderDocRoute({ locale: "zh-CN" });
    const pill = await screen.waitFor(() => screen.queryByTestId("doc-meta-pill"));
    expect(pill.getAttribute("aria-label")).toBe(zhCN.mobile.doc.metaStripA11y);
    expect(pill.getAttribute("aria-label")).not.toBe(enUS.mobile.doc.metaStripA11y);

    await screen.waitFor(
      () => screen.queryByTestId("doc-meta-summary")?.textContent === localizedTagsCount(zhCN, 2),
    );
    expect(screen.getByTestId("doc-meta-summary").textContent).toBe("2 个标签");
    // Space names are user data, not translated copy.
    expect(screen.getByTestId("doc-meta-space-name").textContent).toBe("Research");
  });

  test("draws its surface, hairline, and text from MobileBorderlessTokens in light and dark", async () => {
    for (const surface of ["light", "dark"] as const) {
      const colors = buildMobileTheme({ preference: surface }).colors;
      const borderless: MobileBorderlessTokens = colors;
      const screen = await renderDocRoute({ surfacePreference: surface });
      await screen.waitFor(() => screen.queryByTestId("doc-meta-pill"));

      const stripStyle = readRenderedStyle(screen.getByTestId("doc-meta-strip"));
      expect(stripStyle.backgroundColor).toBe(borderless.canvas);
      expect(stripStyle.borderBottomColor).toBe(borderless.hairline);

      const nameStyle = readRenderedStyle(screen.getByTestId("doc-meta-space-name"));
      expect(nameStyle.color).toBe(colors.foreground);

      const summaryStyle = readRenderedStyle(screen.getByTestId("doc-meta-summary"));
      expect(summaryStyle.color).toBe(colors.mutedForeground);

      await screen.unmount();
      activeScreen = null;
    }
  });
});

describe("DocumentMetadataStrip summary fallback", () => {
  test("falls back to the localized document kind when the document has no tags or space", async () => {
    const screen = await renderMobileScreen(
      React.createElement(DocumentMetadataStrip, {
        space: null,
        kind: "article",
        tagCount: 0,
        onPress: () => undefined,
      }),
      { locale: "zh-CN" },
    );
    activeScreen = screen;
    await screen.waitFor(() => screen.queryByTestId("doc-meta-pill"));

    // A hardcoded kind label would render "Article" here instead of the zh-CN copy.
    expect(screen.getByTestId("doc-meta-summary").textContent).toBe(
      zhCN.mobile.library.kindArticle,
    );
    expect(screen.queryByTestId("doc-meta-space-dot")).toBeNull();
    expect(screen.queryByTestId("doc-meta-space-name")).toBeNull();
  });
});

describe("DocumentCanvasSurface bridge callback wiring", () => {
  test("forwards onReadSelectionChange and onRequestEditMode to the canvas WebView", async () => {
    const screen = await renderSurfaceProbe();
    await screen.waitFor(() => typeof latestCanvasProps.onReadSelectionChange === "function");
    expect(typeof latestCanvasProps.onRequestEditMode).toBe("function");

    await act(async () => {
      (latestCanvasProps.onReadSelectionChange as (message: ReadSelectionMessage) => void)({
        kind: "read_selection_change",
        documentId: "doc_article_1",
        active: true,
        quote: "Offline-first sync notes.",
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId("probe-read-quote").textContent).toBe("Offline-first sync notes.");

    await act(async () => {
      (latestCanvasProps.onReadSelectionChange as (message: ReadSelectionMessage) => void)({
        kind: "read_selection_change",
        documentId: "doc_article_1",
        active: false,
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId("probe-read-quote").textContent).toBe("none");

    expect(screen.getByTestId("probe-mode").textContent).toBe("read");
    await act(async () => {
      (latestCanvasProps.onRequestEditMode as (message: RequestEditModeMessage) => void)({
        kind: "request_edit_mode",
        documentId: "doc_article_1",
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId("probe-mode").textContent).toBe("edit");
  });
});
