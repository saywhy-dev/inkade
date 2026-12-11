import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asHighlightId,
  asSpaceId,
  asWorkspaceId,
  type DocumentHighlight,
  type DocumentRecord,
} from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ArticleReader } from "../ArticleReader.tsx";

const DOC: DocumentRecord = {
  id: asDocumentId("doc_scroll_guard"),
  workspaceId: asWorkspaceId("ws_default"),
  spaceId: asSpaceId("spc_research"),
  kind: "article",
  title: "Scroll Guard Test",
  slug: "scroll-guard-test",
  dailyDate: null,
  contentMarkdown: "First highlighted phrase in paragraph one.\n\nSecond highlighted phrase in paragraph two.",
  contentText: "First highlighted phrase in paragraph one. Second highlighted phrase in paragraph two.",
  excerpt: "First highlighted phrase",
  tags: [],
  properties: {},
  pinned: false,
  trashedAt: null,
  unreadAgentUpdate: false,
  lastEditedByType: "human",
  version: 1,
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
};

const HIGHLIGHTS: readonly DocumentHighlight[] = [
  {
    id: asHighlightId("hl_1"),
    workspaceId: DOC.workspaceId,
    documentId: DOC.id,
    anchorKind: "quote",
    quote: "First highlighted phrase",
    prefixContext: "",
    suffixContext: " in paragraph one.",
    color: "amber",
    noteMarkdown: "",
    bindingId: null,
    status: "open",
    resolvedAt: null,
    resolvedByType: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  },
  {
    id: asHighlightId("hl_2"),
    workspaceId: DOC.workspaceId,
    documentId: DOC.id,
    anchorKind: "quote",
    quote: "Second highlighted phrase",
    prefixContext: "",
    suffixContext: " in paragraph two.",
    color: "blue",
    noteMarkdown: "",
    bindingId: null,
    status: "open",
    resolvedAt: null,
    resolvedByType: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  },
];

describe("ArticleReader scroll hijack regression guard", () => {
  let restoreDom: (() => void) | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    initInkadeI18n("en-US");
    const dom = new JSDOM("<!doctype html><html><body><div id='reader-root'></div></body></html>", {
      url: "http://localhost/",
    });
    const win = dom.window;
    const prev = {
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"],
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      Node: globalThis.Node,
      Element: globalThis.Element,
      HTMLElement: globalThis.HTMLElement,
      NodeFilter: globalThis.NodeFilter,
      CSS: globalThis.CSS,
      IntersectionObserver: globalThis.IntersectionObserver,
      requestAnimationFrame: globalThis.requestAnimationFrame,
      cancelAnimationFrame: globalThis.cancelAnimationFrame,
    };
    const noopObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    Object.assign(globalThis, {
      IS_REACT_ACT_ENVIRONMENT: true,
      window: win,
      document: win.document,
      navigator: win.navigator,
      Node: win.Node,
      Element: win.Element,
      HTMLElement: win.HTMLElement,
      NodeFilter: win.NodeFilter,
      CSS: { escape: (v: string) => v },
      IntersectionObserver: noopObserver,
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
    });
    restoreDom = () => {
      Object.assign(globalThis, prev);
      win.close();
    };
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

  it("jumps once when activeHighlightId changes and does not hijack scroll on unrelated re-renders", () => {
    const scrolledHighlightIds: Array<string | null> = [];
    Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement) {
        scrolledHighlightIds.push(this.getAttribute("data-highlight-id"));
      },
    });

    const mountNode = document.getElementById("reader-root")!;
    root = createRoot(mountNode);

    const renderReader = (activeId: typeof HIGHLIGHTS[0]["id"], className: string, hlList = HIGHLIGHTS) =>
      act(() => {
        root!.render(
          <InkadeI18nProvider locale="en-US">
            <ArticleReader
              activeHighlightId={activeId}
              className={className}
              document={DOC}
              highlights={hlList}
              hideTitleHeader
              hideTypographyControl
              showToc={false}
            />
          </InkadeI18nProvider>,
        );
      });

    renderReader(asHighlightId("hl_1"), "render-1");
    expect(scrolledHighlightIds).toEqual(["hl_1"]);

    renderReader(asHighlightId("hl_1"), "render-2", [...HIGHLIGHTS]);
    renderReader(asHighlightId("hl_1"), "render-3", [...HIGHLIGHTS]);
    expect(scrolledHighlightIds).toEqual(["hl_1"]);

    renderReader(asHighlightId("hl_2"), "render-4");
    expect(scrolledHighlightIds).toEqual(["hl_1", "hl_2"]);
  });
});
