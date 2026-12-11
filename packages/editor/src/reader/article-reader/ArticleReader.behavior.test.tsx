import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import {
  asDocumentId,
  asHighlightCommentId,
  asHighlightId,
  asSpaceId,
  asWorkspaceId,
  type DocumentHighlight,
  type DocumentRecord,
  type HighlightComment,
} from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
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
  let domEnv: EditorDomEnv | null = null;
  let prevCss: typeof globalThis.CSS;
  let prevIntersectionObserver: typeof globalThis.IntersectionObserver;
  let root: Root | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    prevCss = globalThis.CSS;
    prevIntersectionObserver = globalThis.IntersectionObserver;
    const noopObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    Object.assign(globalThis, {
      CSS: { escape: (v: string) => v },
      IntersectionObserver: noopObserver,
    });
  });

  afterEach(async () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    await flushEditorTasks();
    Object.assign(globalThis, {
      CSS: prevCss,
      IntersectionObserver: prevIntersectionObserver,
    });
    domEnv?.cleanup();
    domEnv = null;
  });

  it("jumps once when activeHighlightId changes and does not hijack scroll on unrelated re-renders", () => {
    const scrolledHighlightIds: Array<string | null> = [];
    Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement) {
        scrolledHighlightIds.push(this.getAttribute("data-highlight-id"));
      },
    });

    const mountNode = domEnv?.container;
    if (!mountNode) throw new Error("missing container");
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

  it("closes 768px-1151px standalone dead zone with top drawer trigger, inline badge count, and in-place popover", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: true,
        media: "(min-width: 768px)",
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: HTMLElement) {
        if (this.getAttribute("data-slot") === "document-canvas") {
          return { left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700, x: 0, y: 0, toJSON() {} };
        }
        if (this.hasAttribute("data-highlight-id")) {
          return { left: 80, top: 140, right: 240, bottom: 162, width: 160, height: 22, x: 80, y: 140, toJSON() {} };
        }
        return { left: 0, top: 0, right: 700, bottom: 500, width: 700, height: 500, x: 0, y: 0, toJSON() {} };
      },
    });

    const commentsByHighlightId: Readonly<Record<string, readonly HighlightComment[]>> = {
      hl_1: [
        {
          id: asHighlightCommentId("cmt_1"),
          workspaceId: DOC.workspaceId,
          highlightId: asHighlightId("hl_1"),
          documentId: DOC.id,
          authorType: "human",
          authorId: "usr_1",
          authorName: "Euan",
          bodyMarkdown: "Follow-up thread reply",
          sentToAgentAt: null,
          wakeEventId: null,
          createdAt: "2026-12-06T01:00:00.000Z",
        },
        {
          id: asHighlightCommentId("cmt_2"),
          workspaceId: DOC.workspaceId,
          highlightId: asHighlightId("hl_1"),
          documentId: DOC.id,
          authorType: "human",
          authorId: "usr_1",
          authorName: "Euan",
          bodyMarkdown: "Second note",
          sentToAgentAt: null,
          wakeEventId: null,
          createdAt: "2026-12-06T02:00:00.000Z",
        },
      ],
    };
    const onConvertToTask = mock(() => {});
    const onResolve = mock(() => {});
    const mountNode = domEnv?.container;
    if (!mountNode) throw new Error("missing container");
    root = createRoot(mountNode);

    await act(async () => {
      root?.render(
        <InkadeI18nProvider locale="en-US">
          <ArticleReader
            commentsByHighlightId={commentsByHighlightId}
            document={DOC}
            highlightActions={{ onResolve }}
            highlights={HIGHLIGHTS}
            linkedTasksByHighlightId={{
              hl_1: [{ id: "tsk_1", title: "Open task", completed: false }],
            }}
            onConvertToTask={onConvertToTask}
            showMarginaliaRail
            showToc={false}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(document.querySelector('[data-testid="document-canvas-margin-rail"]')).toBeNull();
    expect(document.querySelector('[data-testid="reader-mobile-marginalia"]')).toBeNull();
    const topTrigger = document.querySelector<HTMLButtonElement>('[data-testid="reader-top-marginalia-trigger"]');
    expect(topTrigger).not.toBeNull();

    const badge = document.querySelector<HTMLElement>('[data-testid="marginalia-inline-badge-hl_1"]');
    expect(badge).not.toBeNull();
    expect(document.querySelector('[data-testid="marginalia-inline-badge-count-hl_1"]')?.textContent).toBe("2");

    const markEl = document.querySelector<HTMLElement>('mark[data-highlight-id="hl_1"]');
    expect(markEl).not.toBeNull();

    await act(async () => {
      markEl?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    const popover = document.querySelector<HTMLElement>('[data-testid="marginalia-inline-popover"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain("Follow-up thread reply");
    expect(popover?.closest('[data-slot="document-canvas"]')).toBeNull();

    const convertBtn = popover?.querySelector<HTMLButtonElement>('[data-testid="marginalia-convert-task-hl_1"]');
    expect(convertBtn).not.toBeNull();
    const resolveBtn = popover?.querySelector<HTMLButtonElement>('button[aria-label="Mark resolved"]');
    expect(resolveBtn).not.toBeNull();
    await act(async () => {
      resolveBtn?.click();
      await Promise.resolve();
    });
    expect(onResolve).toHaveBeenCalledWith(asHighlightId("hl_1"));

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="marginalia-inline-popover"]')).toBeNull();

    await act(async () => {
      topTrigger?.click();
      await Promise.resolve();
    });
    expect(
      document.querySelector(
        '[role="dialog"]:not([data-testid="marginalia-inline-popover"]) [data-marginalia-highlight-id="hl_1"]',
      ),
    ).not.toBeNull();
  });

  it("uses top drawer trigger and inline popover below 768px with zero bottom marginalia block", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: false,
        media: "(min-width: 768px)",
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: HTMLElement) {
        if (this.getAttribute("data-slot") === "document-canvas") {
          return { left: 0, top: 0, right: 390, bottom: 700, width: 390, height: 700, x: 0, y: 0, toJSON() {} };
        }
        if (this.hasAttribute("data-highlight-id")) {
          return { left: 24, top: 140, right: 184, bottom: 162, width: 160, height: 22, x: 24, y: 140, toJSON() {} };
        }
        return { left: 0, top: 0, right: 390, bottom: 500, width: 390, height: 500, x: 0, y: 0, toJSON() {} };
      },
    });
    const mountNode = domEnv?.container;
    if (!mountNode) throw new Error("missing container");
    root = createRoot(mountNode);

    await act(async () => {
      root?.render(
        <InkadeI18nProvider locale="en-US">
          <ArticleReader document={DOC} highlights={HIGHLIGHTS} showMarginaliaRail showToc={false} />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(document.querySelector('[data-testid="reader-mobile-marginalia"]')).toBeNull();
    const topTrigger = document.querySelector<HTMLButtonElement>('[data-testid="reader-top-marginalia-trigger"]');
    expect(topTrigger).not.toBeNull();
    expect(document.querySelector('[data-testid="marginalia-inline-badge-hl_1"]')).not.toBeNull();

    const markEl = document.querySelector<HTMLElement>('mark[data-highlight-id="hl_1"]');
    await act(async () => {
      markEl?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="marginalia-inline-popover"]')).not.toBeNull();

    await act(async () => {
      topTrigger?.click();
      await Promise.resolve();
    });
    expect(
      document.querySelector(
        '[role="dialog"]:not([data-testid="marginalia-inline-popover"]) [data-marginalia-highlight-id="hl_1"]',
      ),
    ).not.toBeNull();
  });
});
