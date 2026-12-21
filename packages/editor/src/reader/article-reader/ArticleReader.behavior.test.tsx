import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type EntityCommentRecord,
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
  visibility: "user",
  trustTier: "owner_authored",
  ownerAttestedAt: null,
  ownerAttestedBy: null,
  ownerAttestedHash: null,
  triage: null,
  title: "Scroll Guard Test",
  icon: null,
  docStatus: null,
  slug: "scroll-guard-test",
  dailyDate: null,
  contentMarkdown: "First highlighted phrase in paragraph one.\n\nSecond highlighted phrase in paragraph two.",
  contentText: "First highlighted phrase in paragraph one. Second highlighted phrase in paragraph two.",
  excerpt: "First highlighted phrase",
  tags: [],
  sourceUrl: null,
  sourceMeta: null,
  properties: {},
  pinned: false,
  trashedAt: null,
  trashGeneration: null,
  unreadAgentUpdate: false,
  lastEditedByType: "human",
  version: 1,
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
};

const COMMENTS: readonly EntityCommentRecord[] = [
  {
    id: asEntityCommentId("cmt_1"),
    workspaceId: DOC.workspaceId,
    spaceId: DOC.spaceId,
    targetType: "document",
    targetId: DOC.id,
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: {
      quote: "First highlighted phrase",
      prefixContext: "",
      suffixContext: " in paragraph one.",
    },
    bodyMarkdown: "",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: "usr_1",
    authorName: "Euan",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    deletedAt: null,
  },
  {
    id: asEntityCommentId("cmt_2"),
    workspaceId: DOC.workspaceId,
    spaceId: DOC.spaceId,
    targetType: "document",
    targetId: DOC.id,
    parentId: null,
    anchorKind: "text_quote",
    color: "sky",
    anchor: {
      quote: "Second highlighted phrase",
      prefixContext: "",
      suffixContext: " in paragraph two.",
    },
    bodyMarkdown: "",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: "usr_1",
    authorName: "Euan",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    deletedAt: null,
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

  it("jumps once when activeCommentId changes and does not hijack scroll on unrelated re-renders", () => {
    const scrolledCommentIds: Array<string | null> = [];
    Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement) {
        scrolledCommentIds.push(this.getAttribute("data-comment-id"));
      },
    });

    const mountNode = domEnv?.container;
    if (!mountNode) throw new Error("missing container");
    root = createRoot(mountNode);

    const renderReader = (activeId: typeof COMMENTS[0]["id"], className: string, cmtList = COMMENTS) =>
      act(() => {
        root!.render(
          <InkadeI18nProvider locale="en-US">
            <ArticleReader
              activeCommentId={activeId}
              className={className}
              comments={cmtList}
              document={DOC}
              hideTitleHeader
              hideTypographyControl
              showToc={false}
            />
          </InkadeI18nProvider>,
        );
      });

    renderReader(asEntityCommentId("cmt_1"), "render-1");
    expect(scrolledCommentIds).toEqual(["cmt_1"]);

    renderReader(asEntityCommentId("cmt_1"), "render-2", [...COMMENTS]);
    renderReader(asEntityCommentId("cmt_1"), "render-3", [...COMMENTS]);
    expect(scrolledCommentIds).toEqual(["cmt_1"]);

    renderReader(asEntityCommentId("cmt_2"), "render-4");
    expect(scrolledCommentIds).toEqual(["cmt_1", "cmt_2"]);
  });

  it("does not scroll prose when a new reply arrives on the active thread", () => {
    const scrolledCommentIds: Array<string | null> = [];
    Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement) {
        scrolledCommentIds.push(this.getAttribute("data-comment-id"));
      },
    });
    const mountNode = domEnv?.container;
    if (!mountNode) throw new Error("missing container");
    root = createRoot(mountNode);
    const renderReader = (
      repliesByCommentId: Readonly<Record<string, readonly EntityCommentRecord[]>>,
    ) =>
      act(() => {
        root!.render(
          <InkadeI18nProvider locale="en-US">
            <ArticleReader
              activeCommentId={asEntityCommentId("cmt_1")}
              comments={COMMENTS}
              document={DOC}
              hideTitleHeader
              hideTypographyControl
              repliesByCommentId={repliesByCommentId}
              showToc={false}
            />
          </InkadeI18nProvider>,
        );
      });

    renderReader({});
    expect(scrolledCommentIds).toEqual(["cmt_1"]);
    scrolledCommentIds.length = 0;

    const baseComment = COMMENTS[0];
    if (!baseComment) throw new Error("missing base comment");
    const reply: EntityCommentRecord = {
      ...baseComment,
      id: asEntityCommentId("cmt_1_reply"),
      parentId: asEntityCommentId("cmt_1"),
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "New reply arrives",
      createdAt: "2026-12-06T01:00:00.000Z",
      updatedAt: "2026-12-06T01:00:00.000Z",
    };
    renderReader({ cmt_1: [reply] });
    expect(scrolledCommentIds).toEqual([]);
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
        if (this.hasAttribute("data-comment-id")) {
          return { left: 80, top: 140, right: 240, bottom: 162, width: 160, height: 22, x: 80, y: 140, toJSON() {} };
        }
        return { left: 0, top: 0, right: 700, bottom: 500, width: 700, height: 500, x: 0, y: 0, toJSON() {} };
      },
    });

    const repliesByCommentId: Readonly<Record<string, readonly EntityCommentRecord[]>> = {
      cmt_1: [
        {
          id: asEntityCommentId("cmt_r1"),
          workspaceId: DOC.workspaceId,
          spaceId: DOC.spaceId,
          targetType: "document",
          targetId: DOC.id,
          parentId: asEntityCommentId("cmt_1"),
          anchorKind: "entity",
          color: "amber",
          anchor: null,
          bodyMarkdown: "Follow-up thread reply",
          status: "open",
          trustTier: "owner_authored",
          authorType: "human",
          authorId: "usr_1",
          authorName: "Euan",
          bindingId: null,
          wakeEventId: null,
          sentToAgentAt: null,
          resolvedAt: null,
          resolvedByType: null,
          version: 1,
          createdAt: "2026-12-06T01:00:00.000Z",
          updatedAt: "2026-12-06T01:00:00.000Z",
          deletedAt: null,
        },
        {
          id: asEntityCommentId("cmt_r2"),
          workspaceId: DOC.workspaceId,
          spaceId: DOC.spaceId,
          targetType: "document",
          targetId: DOC.id,
          parentId: asEntityCommentId("cmt_1"),
          anchorKind: "entity",
          color: "amber",
          anchor: null,
          bodyMarkdown: "Second note",
          status: "open",
          trustTier: "owner_authored",
          authorType: "human",
          authorId: "usr_1",
          authorName: "Euan",
          bindingId: null,
          wakeEventId: null,
          sentToAgentAt: null,
          resolvedAt: null,
          resolvedByType: null,
          version: 1,
          createdAt: "2026-12-06T02:00:00.000Z",
          updatedAt: "2026-12-06T02:00:00.000Z",
          deletedAt: null,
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
            commentActions={{ onResolve }}
            comments={COMMENTS}
            document={DOC}
            linkedTasksByCommentId={{
              cmt_1: [{ id: "tsk_1", title: "Open task", completed: false }],
            }}
            onConvertToTask={onConvertToTask}
            repliesByCommentId={repliesByCommentId}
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

    const badge = document.querySelector<HTMLElement>('[data-testid="marginalia-inline-badge-cmt_1"]');
    expect(badge).not.toBeNull();
    expect(document.querySelector('[data-testid="marginalia-inline-badge-count-cmt_1"]')?.textContent).toBe("2");

    const markEl = document.querySelector<HTMLElement>('mark[data-comment-id="cmt_1"]');
    expect(markEl).not.toBeNull();

    await act(async () => {
      markEl?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    const popover = document.querySelector<HTMLElement>('[data-testid="marginalia-inline-popover"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain("Follow-up thread reply");
    expect(popover?.closest('[data-slot="document-canvas"]')).toBeNull();

    const convertBtn = popover?.querySelector<HTMLButtonElement>('[data-testid="marginalia-convert-task-cmt_1"]');
    expect(convertBtn).not.toBeNull();
    const resolveBtn = popover?.querySelector<HTMLButtonElement>('button[aria-label="Mark resolved"]');
    expect(resolveBtn).not.toBeNull();
    await act(async () => {
      resolveBtn?.click();
      await Promise.resolve();
    });
    expect(onResolve).toHaveBeenCalledWith(asEntityCommentId("cmt_1"));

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
        '[role="dialog"]:not([data-testid="marginalia-inline-popover"]) [data-marginalia-comment-id="cmt_1"]',
      ),
    ).not.toBeNull();
  });

  it("keeps n/h/g/j/k active while the reader selection toolbar is open but still blocks external dialogs", async () => {
    const onCreate = mock(() => {});
    const onAskAgent = mock(() => {});
    const mountNode = domEnv?.container;
    if (!mountNode) throw new Error("missing container");
    root = createRoot(mountNode);

    await act(async () => {
      root?.render(
        <InkadeI18nProvider locale="en-US">
          <ArticleReader
            commentActions={{ onCreate }}
            agentActions={{ onAskAgent }}
            document={DOC}
            hideTitleHeader
            hideTypographyControl
            showToc={false}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const prose = document.querySelector<HTMLElement>(".inkade-prose")!;
    const paragraph = prose.querySelector<HTMLElement>("p")!;
    const selectParagraphText = async (): Promise<void> => {
      const textNode = paragraph.firstChild;
      if (!textNode || textNode.nodeType !== Node.TEXT_NODE) throw new Error("missing text node");
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, Math.min(12, textNode.nodeValue?.length ?? 0));
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      await act(async () => {
        paragraph.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true }));
        await Promise.resolve();
      });
    };
    const pressKey = async (key: string): Promise<void> => {
      await act(async () => {
        window.dispatchEvent(
          new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
        await Promise.resolve();
      });
    };
    const toolbar = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-inkade-overlay-owner="inkade-article-reader"]');

    await selectParagraphText();
    expect(toolbar()).not.toBeNull();

    // External dialogs still block reader shortcuts.
    const externalDialog = document.createElement("div");
    externalDialog.setAttribute("data-inkade-ui-overlay", "true");
    externalDialog.setAttribute("role", "dialog");
    document.body.appendChild(externalDialog);
    await pressKey("j");
    expect(prose.querySelector('[data-reader-cursor="true"]')).toBeNull();
    externalDialog.remove();

    await pressKey("j");
    expect(paragraph.getAttribute("data-reader-cursor")).toBe("true");
    await pressKey("k");
    expect(paragraph.getAttribute("data-reader-cursor")).toBe("true");

    await pressKey("g");
    expect(onAskAgent).toHaveBeenCalledTimes(1);
    expect(toolbar()).toBeNull();

    await selectParagraphText();
    await pressKey("h");
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(toolbar()).toBeNull();

    await selectParagraphText();
    await pressKey("n");
    expect(toolbar()?.querySelector("form")).not.toBeNull();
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
        if (this.hasAttribute("data-comment-id")) {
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
          <ArticleReader comments={COMMENTS} document={DOC} showMarginaliaRail showToc={false} />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(document.querySelector('[data-testid="reader-mobile-marginalia"]')).toBeNull();
    const topTrigger = document.querySelector<HTMLButtonElement>('[data-testid="reader-top-marginalia-trigger"]');
    expect(topTrigger).not.toBeNull();
    expect(document.querySelector('[data-testid="marginalia-inline-badge-cmt_1"]')).not.toBeNull();

    const markEl = document.querySelector<HTMLElement>('mark[data-comment-id="cmt_1"]');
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
        '[role="dialog"]:not([data-testid="marginalia-inline-popover"]) [data-marginalia-comment-id="cmt_1"]',
      ),
    ).not.toBeNull();
  });

  it("diff-updates highlight marks without unwrapping on typography preference changes and updates color in place", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const mountNode = domEnv.container;
    root = createRoot(mountNode);

    const renderWith = (measure: "65ch" | "72ch" | "88ch", color: "amber" | "emerald") =>
      root?.render(
        <InkadeI18nProvider locale="en-US">
          <ArticleReader
            comments={COMMENTS.map((c) => ({ ...c, color }))}
            document={DOC}
            readerMeasure={measure}
            showMarginaliaRail={false}
            showToc={false}
          />
        </InkadeI18nProvider>,
      );

    await act(async () => {
      renderWith("72ch", "amber");
      await Promise.resolve();
    });
    const firstMark = document.querySelector<HTMLElement>('mark[data-comment-id="cmt_1"]');
    expect(firstMark).not.toBeNull();
    expect(firstMark?.getAttribute("data-color")).toBe("amber");

    // Changing typography measure must reuse the exact same mark DOM node (no unwrap/reinsert)
    await act(async () => {
      renderWith("88ch", "amber");
      await Promise.resolve();
    });
    const afterMeasureMark = document.querySelector<HTMLElement>('mark[data-comment-id="cmt_1"]');
    expect(afterMeasureMark).toBe(firstMark);

    // Changing comment color must mutate data-color in place on the same DOM node
    await act(async () => {
      renderWith("88ch", "emerald");
      await Promise.resolve();
    });
    const afterColorMark = document.querySelector<HTMLElement>('mark[data-comment-id="cmt_1"]');
    expect(afterColorMark).toBe(firstMark);
    expect(afterColorMark?.getAttribute("data-color")).toBe("emerald");
  });
});
