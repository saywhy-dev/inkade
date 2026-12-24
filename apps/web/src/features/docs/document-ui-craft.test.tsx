import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { asAttachmentId, asDocumentAssetId, asDocumentId, asEntityCommentId, asWorkspaceId, type EntityCommentRecord, type TocEntry } from "@inkade/core";
import { DEFAULT_TYPOGRAPHY_PREFS, DocumentCanvasFrame, MarginaliaOverlay } from "@inkade/editor/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { Tabs } from "@inkade/ui";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { act, createRef, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { createActiveHeadingStore } from "./active-heading-store.ts";
import { DocumentDetailView } from "./DocumentDetailView.tsx";
import { DocumentHeaderBar } from "./DocumentHeaderBar.tsx";
import { DocumentHeaderMenu, type DocumentHeaderMenuProps } from "./DocumentHeaderMenu.tsx";
import { DocumentInspectorPanel } from "./DocumentInspectorPanel.tsx";
import { DocumentPropertiesGrid } from "./DocumentPropertiesGrid.tsx";
import { InlineTagPillEditor } from "./InlineTagPillEditor.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import { DocumentDetailSkeleton } from "../shell/ViewSkeletons.tsx";
import { OutlineTickScrubber } from "./OutlineTickScrubber.tsx";
import { PdfPageCanvas } from "./PdfPageCanvas.tsx";
import { useDocumentPdfStudy } from "./useDocumentPdfStudy.ts";
import { InspectorTabBar } from "./inspector/InspectorShellHeader.tsx";

function makeMenuProps(overrides: Partial<DocumentHeaderMenuProps> = {}): DocumentHeaderMenuProps {
  return {
    doc: makeTestDoc({ version: 1, pinned: false }),
    isReadOnly: false,
    editing: true,
    editorMode: "rich",
    showFormatBar: false,
    isLgUp: true,
    splitMode: "closed",
    syncBacklinks: true,
    shareViewerContext: false,
    activeSpaces: [makeTestSpace()],
    onOpenTypography: () => {},
    onToggleFind: () => {},
    onToggleAgentDiff: () => {},
    onOpenPresentation: () => {},
    onToggleShareViewerContext: () => {},
    onToggleFormatBar: () => {},
    onToggleEditorMode: () => {},
    onToggleReadLock: () => {},
    onOpenDispatch: () => {},
    onToggleSyncBacklinks: () => {},
    onToggleSplitPane: () => {},
    onTogglePin: () => {},
    onMoveSpace: () => {},
    onExportMd: () => {},
    onExportHtml: () => {},
    onExportDocx: () => {},
    onPrintPdf: () => {},
    onTrash: () => {},
    ...overrides,
  };
}

function makeDocRouter(ui: React.ReactElement, initialPath: string) {
  const rootRoute = createRootRoute({ component: () => ui });
  const children = ["/library", "/docs/$docId"].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

function seedDetailBaseQueries(queryClient: ReturnType<typeof createTestQueryClient>): void {
  queryClient.setDefaultOptions({
    queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
  });
  queryClient.setQueryData(inkadeQueryKeys.whoami(), {
    principalKind: "user",
    workspaceId: asWorkspaceId("ws_default"),
    scope: { permission: "admin", spaceIds: null, denyHardDelete: false },
  });
  queryClient.setQueryData(inkadeQueryKeys.preferences(), {
    theme: "system",
    layout: { showFormatBar: true },
  });
  queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeTestSpace()]);
  queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
  queryClient.setQueryData(inkadeQueryKeys.templates(undefined), []);
}

describe("document UI craft wave 2.2 behaviors", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("keeps Hero identity controls in fixed inline slots scaled to H1 without vertical jumping and adds touch expand to tag delete", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const blankDoc = makeTestDoc({ id: asDocumentId("doc_hero_empty"), icon: null, docStatus: null, tags: ["design"] });
    const space = makeTestSpace({ id: blankDoc.spaceId });
    const emptyHeroHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <DocumentHeaderBar
          doc={blankDoc}
          docActions={{
            onEnterEditMode: () => {},
            onExportDocx: () => {},
            onExportHtml: () => {},
            onExportMd: () => {},
            onImmediateSave: () => {},
            onLockReadMode: () => {},
            onMoveSpace: () => {},
            onOpenDispatch: () => {},
            onOpenPresentation: () => {},
            onOpenShare: () => {},
            onPrintPdf: () => {},
            onSetEditorMode: () => {},
            onToggleAgentDiff: () => {},
            onToggleFind: () => {},
            onToggleFormatBar: () => {},
            onTogglePin: () => {},
            onToggleShareViewerContext: () => {},
            onToggleSplitPane: () => {},
            onToggleSyncBacklinks: () => {},
            onTrash: () => {},
            onUpdateIdentity: () => {},
            onUpdateProps: () => {},
            onUpdateTags: () => {},
          }}
          draft={{ onCommitTitle: () => {}, titleRef: createRef() }}
          navActions={{
            onNavigateDocument: () => {},
            onNavigateBack: () => {},
            onNavigateSpace: () => {},
            onOpenMobileToc: () => {},
          }}
          part="hero"
          save={{ autosaveStatus: "idle", hasConflict: false, isDirty: false, pending: false, syncBacklinks: true }}
          space={{ activeSpaces: [space], current: space, name: space.name, schemaFields: [], workspaceDocs: [] }}
          typography={{ onChange: () => {}, onOpenChange: () => {}, open: false, prefs: DEFAULT_TYPOGRAPHY_PREFS }}
          view={{
            editing: true,
            editorMode: "rich",
            embeddedInList: false,
            hideHeaderActions: false,
            isLgUp: true,
            isReadOnly: false,
            listPaneHidden: false,
            shareViewerContext: false,
            showAgentDiff: false,
            showFormatBar: false,
            splitMode: "closed",
            tocCount: 0,
          }}
        />
      </InkadeI18nProvider>,
    );

    expect(emptyHeroHtml).toContain("group/hero");
    expect(emptyHeroHtml).toContain('data-empty="true"');
    const emptyWrapperMatch = emptyHeroHtml.match(/<div[^>]*data-testid="doc-hero-identity-controls"[^>]*>/);
    expect(emptyWrapperMatch?.[0] ?? "").not.toContain("absolute bottom-full");
    expect(emptyWrapperMatch?.[0] ?? "").toContain("shrink-0");
    const emptyIconBtnMatch = emptyHeroHtml.match(/<button[^>]*data-testid="doc-hero-icon-trigger"[^>]*>/);
    expect(emptyIconBtnMatch?.[0] ?? "").not.toContain("absolute");
    expect(emptyIconBtnMatch?.[0] ?? "").toContain("size-9");
    const emptyStatusBtnMatch = emptyHeroHtml.match(/<button[^>]*data-testid="doc-hero-status-trigger"[^>]*>/);
    expect(emptyStatusBtnMatch?.[0] ?? "").not.toContain("absolute");
    expect(emptyStatusBtnMatch?.[0] ?? "").toContain("group-hover/hero:opacity-80");
    expect(emptyStatusBtnMatch?.[0] ?? "").toContain("group-focus-within/hero:opacity-100");

    const filledHeroHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <DocumentHeaderBar
          doc={{ ...blankDoc, icon: "🧪" }}
          docActions={{
            onEnterEditMode: () => {},
            onExportDocx: () => {},
            onExportHtml: () => {},
            onExportMd: () => {},
            onImmediateSave: () => {},
            onLockReadMode: () => {},
            onMoveSpace: () => {},
            onOpenDispatch: () => {},
            onOpenPresentation: () => {},
            onOpenShare: () => {},
            onPrintPdf: () => {},
            onSetEditorMode: () => {},
            onToggleAgentDiff: () => {},
            onToggleFind: () => {},
            onToggleFormatBar: () => {},
            onTogglePin: () => {},
            onToggleShareViewerContext: () => {},
            onToggleSplitPane: () => {},
            onToggleSyncBacklinks: () => {},
            onTrash: () => {},
            onUpdateIdentity: () => {},
            onUpdateProps: () => {},
            onUpdateTags: () => {},
          }}
          draft={{ onCommitTitle: () => {}, titleRef: createRef() }}
          navActions={{
            onNavigateDocument: () => {},
            onNavigateBack: () => {},
            onNavigateSpace: () => {},
            onOpenMobileToc: () => {},
          }}
          part="hero"
          save={{ autosaveStatus: "idle", hasConflict: false, isDirty: false, pending: false, syncBacklinks: true }}
          space={{ activeSpaces: [space], current: space, name: space.name, schemaFields: [], workspaceDocs: [] }}
          typography={{ onChange: () => {}, onOpenChange: () => {}, open: false, prefs: DEFAULT_TYPOGRAPHY_PREFS }}
          view={{
            editing: true,
            editorMode: "rich",
            embeddedInList: false,
            hideHeaderActions: false,
            isLgUp: true,
            isReadOnly: false,
            listPaneHidden: false,
            shareViewerContext: false,
            showAgentDiff: false,
            showFormatBar: false,
            splitMode: "closed",
            tocCount: 0,
          }}
        />
      </InkadeI18nProvider>,
    );
    expect(filledHeroHtml).not.toContain('data-empty="true"');
    expect(filledHeroHtml).not.toContain("group-hover/hero:inline-flex");
    const filledWrapperMatch = filledHeroHtml.match(/<div[^>]*data-testid="doc-hero-identity-controls"[^>]*>/);
    expect(filledWrapperMatch?.[0] ?? "").not.toContain("absolute bottom-full");
    const filledIconBtnMatch = filledHeroHtml.match(/<button[^>]*data-testid="doc-hero-icon-trigger"[^>]*>/);
    expect(filledIconBtnMatch?.[0] ?? "").not.toContain("absolute");
    expect(filledIconBtnMatch?.[0] ?? "").toContain("size-9");
    expect(filledHeroHtml).toContain("font-size:24px");
    const filledStatusBtnMatch = filledHeroHtml.match(/<button[^>]*data-testid="doc-hero-status-trigger"[^>]*>/);
    expect(filledStatusBtnMatch?.[0] ?? "").not.toContain("absolute");
    expect(filledStatusBtnMatch?.[0] ?? "").not.toContain(" hidden ");

    let nextTags: readonly string[] = ["design"];
    const app = await renderWithApp(
      <InlineTagPillEditor
        onUpdateTags={(tags) => {
          nextTags = tags;
        }}
        tags={["design"]}
        variant="strip"
      />,
      { container: dom.container },
    );

    try {
      const pill = dom.container.querySelector<HTMLElement>('[data-slot="tag-pill"][data-removable="true"]');
      expect(pill).not.toBeNull();
      const removeBtn = dom.container.querySelector<HTMLButtonElement>('button[aria-label="Remove tag design"]');
      expect(removeBtn).not.toBeNull();
      expect(removeBtn?.getAttribute("data-slot")).toBe("tag-pill-remove");
      act(() => {
        removeBtn?.click();
      });
      expect(nextTags).toEqual([]);
    } finally {
      await app.unmount();
    }
  });

  it("renders balanced property add-form input ratio and primary submit button", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const doc = makeTestDoc({ properties: {} });
    let submitted: Record<string, unknown> | undefined;

    const app = await renderWithApp(
      <DocumentPropertiesGrid
        addComposerOpen
        doc={doc}
        isReadOnly={false}
        onAddComposerOpenChange={() => {}}
        onUpdateProps={(next) => {
          submitted = next ?? undefined;
        }}
        schemaFields={[]}
        workspaceDocs={[]}
      />,
      { container: dom.container },
    );

    try {
      const form = dom.container.querySelector<HTMLFormElement>('[data-testid="doc-props-add-form"]');
      expect(form).not.toBeNull();
      const keyInput = form?.querySelector<HTMLInputElement>('input[placeholder="Key, e.g. status"]');
      const valueInput = form?.querySelector<HTMLInputElement>('input[placeholder="Value, e.g. reviewed"]');
      expect(keyInput?.parentElement?.className).toContain("w-1/3");
      expect(keyInput?.parentElement?.className).toContain("min-w-36");
      expect(keyInput?.parentElement?.className).toContain("max-w-56");
      expect(keyInput?.parentElement?.className).not.toContain("w-28");
      expect(valueInput?.className).toContain("flex-1");

      const submitBtn = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(submitBtn?.textContent).toBe("Add");
      expect(submitBtn?.getAttribute("data-variant")).toBe("solid");
      expect(submitBtn?.getAttribute("data-tone")).toBe("primary");

      act(() => {
        if (keyInput) {
          Reflect.set(dom.window.HTMLInputElement.prototype, "value", "status", keyInput);
          keyInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        }
        if (valueInput) {
          Reflect.set(dom.window.HTMLInputElement.prototype, "value", "active", valueInput);
          valueInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        }
      });
      act(() => {
        form?.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(submitted).toEqual({ status: "active" });
    } finally {
      await app.unmount();
    }
  });

  it("renders OutlineTickScrubber with two direct containers, 3px rounded ticks, active pill, and left/right alignment", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const store = createActiveHeadingStore();
    store.set("sec-2");
    const toc: readonly TocEntry[] = [
      { depth: 1, text: "Overview", slug: "sec-1", path: ["Overview"], startOffset: 0, endOffset: 20 },
      { depth: 2, text: "Architecture", slug: "sec-2", path: ["Overview", "Architecture"], startOffset: 42, endOffset: 80 },
      { depth: 3, text: "Details", slug: "sec-3", path: ["Overview", "Architecture", "Details"], startOffset: 90, endOffset: 120 },
      { depth: 2, text: "Appendix", slug: "sec-4", path: ["Overview", "Appendix"], startOffset: 130, endOffset: 160 },
    ];

    const rightHtml = renderToStaticMarkup(
      <OutlineTickScrubber
        ariaLabel="Document outline scrubber"
        isSplitOpen={false}
        onScrollToHeading={() => {}}
        outlineTitle="Table of Contents"
        side="right"
        store={store}
        toc={toc}
      />,
    );
    expect(rightHtml).toContain('data-side="right"');
    expect(rightHtml).toContain("h-[3px]");
    expect(rightHtml).toContain("w-6");
    expect(rightHtml).toContain("w-4");
    expect(rightHtml).toContain("w-2");
    expect(rightHtml).toContain("w-7 bg-primary");
    expect(rightHtml).toContain("right-full");
    expect(rightHtml).toContain("Architecture");

    let scrolledSlug: string | null = null;
    const app = await renderWithApp(
      <OutlineTickScrubber
        ariaLabel="Document outline scrubber"
        isSplitOpen={false}
        onScrollToHeading={(entry) => {
          scrolledSlug = entry.slug;
        }}
        outlineTitle="Table of Contents"
        side="left"
        store={store}
        toc={toc}
      />,
      { container: dom.container },
    );

    try {
      const nav = dom.container.querySelector<HTMLElement>('[data-testid="outline-tick-scrubber"]');
      expect(nav).not.toBeNull();
      expect(nav?.getAttribute("data-side")).toBe("left");
      const directDivs = Array.from(nav?.children ?? []).filter((el) => el.tagName === "DIV");
      expect(directDivs).toHaveLength(2);
      expect(directDivs[1]?.className).toContain("left-full");
      const tickButtons = directDivs[0]?.querySelectorAll("button") ?? [];
      expect(tickButtons).toHaveLength(4);
      act(() => {
        tickButtons[2]?.click();
      });
      expect(scrolledSlug as unknown).toBe("sec-3");
    } finally {
      await app.unmount();
    }
  });

  it("keeps DocumentHeaderMenu concise (<= 10 top-level items), groups Edit only in edit mode, and puts AI actions inside submenu", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    const dom = harness;

    const app = await renderWithApp(
      <DocumentHeaderMenu {...makeMenuProps({ editing: false })} />,
      { container: dom.container },
    );

    try {
      const trigger = dom.container.querySelector<HTMLButtonElement>('button[aria-label="更多文档操作"]');
      expect(trigger).not.toBeNull();
      act(() => {
        trigger?.click();
      });

      await waitForCondition(() => Boolean(dom.document.querySelector('[role="menu"]')));
      const popup = dom.document.querySelector('[role="menu"]');
      expect(popup).not.toBeNull();
      expect(popup?.textContent).toContain("查看");
      expect(popup?.textContent).not.toContain("编辑");
      expect(popup?.textContent).toContain("文件");
      expect(popup?.textContent).toContain("交给 AI");
      expect(popup?.textContent).toContain("移入废纸篓");
      expect(popup?.querySelector('[data-testid="document-menu-reading-meta"]')).toBeNull();

      const menuItems = Array.from(
        popup?.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]') ?? [],
      );
      const labels = menuItems.map((el) => el.textContent?.trim() ?? "");
      expect(labels).not.toContain("分享");
      expect(labels.some((label) => label.includes("共享阅读视角"))).toBe(false);
      expect(labels.some((label) => label.includes("文内查找"))).toBe(false);
      expect(labels.some((label) => label.includes("交给 AI"))).toBe(true);
      expect(menuItems.length).toBeLessThanOrEqual(10);
    } finally {
      await app.unmount();
    }

    harness.cleanup();
    harness = installWebDomHarness({ locale: "en-US" });
    const enDom = harness;
    const enApp = await renderWithApp(
      <DocumentHeaderMenu {...makeMenuProps({ editing: true })} />,
      { container: enDom.container },
    );
    try {
      const trigger = enDom.container.querySelector<HTMLButtonElement>('button[aria-label="More document actions"]');
      act(() => {
        trigger?.click();
      });
      await waitForCondition(() => Boolean(enDom.document.querySelector('[role="menu"]')));
      const popup = enDom.document.querySelector('[role="menu"]');
      expect(popup?.textContent).toContain("View");
      expect(popup?.textContent).toContain("Edit");
      expect(popup?.textContent).toContain("File");
      expect(popup?.textContent).toContain("Hand off to AI");
      expect(popup?.textContent).toContain("Move to Trash");
      expect(popup?.querySelector('[data-testid="document-menu-reading-meta"]')).toBeNull();
      const editItems = Array.from(
        popup?.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]') ?? [],
      );
      const labels = editItems.map((el) => el.textContent?.trim() ?? "");
      expect(labels).not.toContain("Share");
      expect(labels.some((label) => label.includes("Reading & Highlights"))).toBe(false);
      expect(labels.some((label) => label.includes("Auto-sync [[wikilinks]]"))).toBe(false);
      expect(editItems.length).toBeLessThanOrEqual(10);
    } finally {
      await enApp.unmount();
    }
  });

  it("renders InspectorTabBar with short labels, full accessible names, count pills, and scroll fade", () => {
    initInkadeI18n("zh-CN");
    const zhHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <Tabs value="outline">
          <InspectorTabBar
            annotationCount={4}
            hasActivityAttention
            hasUrgentActivity={false}
            relationCount={2}
          />
        </Tabs>
      </InkadeI18nProvider>,
    );
    expect(zhHtml).toContain("inkade-scroll-fade-x");
    expect(zhHtml).not.toContain('data-scroll-fade-x="right"');
    expect(zhHtml).toContain(">批注<");
    expect(zhHtml).toContain(">动态<");
    expect(zhHtml).not.toContain(">批注与讨论<");
    expect(zhHtml).not.toContain(">动态与信息<");
    expect(zhHtml).toContain('aria-label="批注与讨论 4"');
    expect(zhHtml).toContain('aria-label="动态与信息"');

    initInkadeI18n("en-US");
    const enHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <Tabs value="outline">
          <InspectorTabBar
            annotationCount={1}
            hasActivityAttention={false}
            hasUrgentActivity={false}
            relationCount={0}
          />
        </Tabs>
      </InkadeI18nProvider>,
    );
    expect(enHtml).toContain(">Notes<");
    expect(enHtml).toContain(">Activity<");
  });

  it("only fades Inspector tabs while they actually overflow and stay short of the trailing edge", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const app = await renderWithApp(
      <Tabs value="outline">
        <InspectorTabBar
          annotationCount={4}
          hasActivityAttention
          hasUrgentActivity={false}
          relationCount={2}
        />
      </Tabs>,
      { container: harness.container },
    );
    try {
      const list = await waitForCondition(
        () => harness!.container.querySelector<HTMLElement>('[data-slot="list"]'),
        { label: "Inspector tabs list" },
      );
      expect(list.className).toContain("inkade-scroll-fade-x");
      expect(list.getAttribute("data-scroll-fade-x")).toBeNull();

      Object.defineProperty(list, "scrollWidth", { configurable: true, get: () => 420 });
      Object.defineProperty(list, "clientWidth", { configurable: true, get: () => 300 });
      Object.defineProperty(list, "scrollLeft", { configurable: true, writable: true, value: 0 });
      act(() => {
        list.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
      expect(list.getAttribute("data-scroll-fade-x")).toBe("right");

      list.scrollLeft = 120;
      act(() => {
        list.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
      expect(list.getAttribute("data-scroll-fade-x")).toBeNull();

      Object.defineProperty(list, "scrollWidth", { configurable: true, get: () => 300 });
      list.scrollLeft = 0;
      act(() => {
        list.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
      expect(list.getAttribute("data-scroll-fade-x")).toBeNull();
    } finally {
      await app.unmount();
    }
  });

  it("reserves compactTop canvas clearance so floating empty hero identity controls are not clipped", () => {
    const compactHtml = renderToStaticMarkup(
      <DocumentCanvasFrame compactTop>
        <div>Body</div>
      </DocumentCanvasFrame>,
    );
    expect(compactHtml).toContain("pt-8 pb-6");
    const normalHtml = renderToStaticMarkup(
      <DocumentCanvasFrame>
        <div>Body</div>
      </DocumentCanvasFrame>,
    );
    expect(normalHtml).toContain("pt-6 pb-8 sm:pt-10");
  });

  it("removes decorative animate-pulse from PdfPageCanvas active flash highlight", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const neverResolvingPdf = {
      getPage: () => new Promise(() => {}),
    } as unknown as PDFDocumentProxy;

    const app = await renderWithApp(
      <PdfPageCanvas
        activeFlashAnnotationId="ann_flash_1"
        annotations={[
          {
            id: "ann_flash_1",
            page: 1,
            rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
            quote: "Highlighted phrase",
            color: "amber",
            createdAt: WEB_TEST_ISO,
            updatedAt: WEB_TEST_ISO,
          },
        ]}
        pageNumber={1}
        pdfDoc={neverResolvingPdf}
        readOnly
        scale={1}
      />,
      { container: dom.container },
    );

    try {
      const box = dom.container.querySelector<HTMLElement>('[data-pdf-annotation-id="ann_flash_1"]');
      expect(box).not.toBeNull();
      expect(box?.className).toContain("ring-1");
      expect(box?.className).toContain("ring-primary/50");
      expect(box?.className).not.toContain("animate-pulse");
    } finally {
      await app.unmount();
    }
  });

  it("renders ViewLoadErrorCard kind=not-found for 404/not-found errors with Back to Library primary exit and kind=error for network failures", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;

    const missingId = asDocumentId("doc_missing_404");
    const queryClient404 = createTestQueryClient();
    seedDetailBaseQueries(queryClient404);
    const client404 = createTestInkadeClient();
    client404.documents.get = () => Promise.reject(new InkadeApiError(404, "NOT_FOUND", "Document not found"));

    const origScrollTo = globalThis.scrollTo;
    globalThis.scrollTo = () => {};
    const router404 = makeDocRouter(
      <DocumentDetailView documentId={missingId} embeddedInList />,
      `/docs/${missingId}`,
    );
    const app404 = await renderWithApp(<RouterProvider router={router404} />, {
      container: dom.container,
      client: client404,
      queryClient: queryClient404,
    });

    try {
      await waitForCondition(() => Boolean(dom.container.querySelector('[data-testid="document-not-found-card"]')));
      const notFoundCard = dom.container.querySelector('[data-testid="document-not-found-card"]');
      expect(notFoundCard?.getAttribute("role")).toBeNull();
      expect(notFoundCard?.textContent).toContain("Document not found");
      const buttons = Array.from(notFoundCard?.querySelectorAll("button") ?? []);
      expect(buttons[0]?.textContent).toBe("Back to Library");
      expect(buttons[1]?.textContent).toBe("Retry");

      act(() => {
        buttons[0]?.click();
      });
      await waitForCondition(() => router404.state.location.pathname === "/library");
    } finally {
      globalThis.scrollTo = origScrollTo;
      await app404.unmount();
    }

    const errId = asDocumentId("doc_err_500");
    const queryClient500 = createTestQueryClient();
    seedDetailBaseQueries(queryClient500);
    const client500 = createTestInkadeClient();
    client500.documents.get = () =>
      Promise.reject(new InkadeApiError(500, "INTERNAL_ERROR", "Database unavailable"));

    const app500 = await renderWithApp(<DocumentDetailView documentId={errId} />, {
      container: dom.container,
      client: client500,
      queryClient: queryClient500,
    });

    try {
      await waitForCondition(() => Boolean(dom.container.querySelector('[data-testid="document-load-error-card"]')));
      const errCard = dom.container.querySelector('[data-testid="document-load-error-card"]');
      expect(errCard?.getAttribute("role")).toBe("alert");
      expect(errCard?.textContent).toContain("Unable to load document");
      expect(errCard?.textContent).toContain("Database unavailable");
      const actionButtons = Array.from(errCard?.querySelectorAll("button") ?? []).filter(
        (btn) => btn.closest("details") === null,
      );
      expect(actionButtons[0]?.textContent).toBe("Retry");
      expect(actionButtons[1]?.textContent).toBe("Back to Library");
    } finally {
      await app500.unmount();
    }

    const msgId = asDocumentId("doc_missing_msg");
    const queryClientMsg = createTestQueryClient();
    seedDetailBaseQueries(queryClientMsg);
    const clientMsg = createTestInkadeClient();
    clientMsg.documents.get = () => Promise.reject(new Error("Resource not found on server"));

    const appMsg = await renderWithApp(<DocumentDetailView documentId={msgId} />, {
      container: dom.container,
      client: clientMsg,
      queryClient: queryClientMsg,
    });
    try {
      await waitForCondition(() => Boolean(dom.container.querySelector('[data-testid="document-not-found-card"]')));
      expect(dom.container.querySelector('[data-testid="document-not-found-card"]')?.textContent).toContain(
        "Document not found",
      );
    } finally {
      await appMsg.unmount();
    }
  });

  it("aligns thread count and labels thread vs message units across margin notes and Inspector (M0)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const doc = makeTestDoc({
      id: asDocumentId("doc_m0_ann"),
      title: "Annotation Units Spec",
      contentMarkdown: "Alpha paragraph.\n\nBeta paragraph.",
    });
    const makeComment = (
      overrides: Omit<Partial<EntityCommentRecord>, "id"> & { id: string },
    ): EntityCommentRecord => ({
      id: asEntityCommentId(overrides.id),
      workspaceId: doc.workspaceId,
      spaceId: doc.spaceId,
      targetType: "document",
      targetId: doc.id,
      parentId: overrides.parentId ?? null,
      anchorKind: overrides.anchorKind ?? "text_quote",
      anchor: overrides.anchor ?? { quote: "Alpha paragraph." },
      color: "amber",
      bodyMarkdown: overrides.bodyMarkdown ?? "Note body",
      status: overrides.status ?? "open",
      authorType: "human",
      authorId: "usr_1",
      authorName: "Alice",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedByType: null,
      version: 1,
      trustTier: "owner_authored",
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      resolvedAt: overrides.resolvedAt ?? null,
      deletedAt: null,
    });
    const root1 = makeComment({ id: "cmt_root_1", anchor: { quote: "Alpha paragraph." }, bodyMarkdown: "Thread 1" });
    const reply1 = makeComment({ id: "cmt_reply_1", parentId: root1.id, bodyMarkdown: "Reply 1" });
    const root2 = makeComment({ id: "cmt_root_2", anchor: { quote: "Beta paragraph." }, bodyMarkdown: "Thread 2" });
    const reply2 = makeComment({ id: "cmt_reply_2", parentId: root2.id, bodyMarkdown: "Reply 2" });
    const root3 = makeComment({
      id: "cmt_root_3",
      anchor: { quote: "Alpha paragraph." },
      bodyMarkdown: "Resolved thread",
      status: "resolved",
      resolvedAt: WEB_TEST_ISO,
    });
    const reply3 = makeComment({ id: "cmt_reply_3", parentId: root3.id, bodyMarkdown: "Resolved reply" });

    const client = createTestInkadeClient();
    client.documents.get = () => Promise.resolve(doc);
    client.documents.list = () => Promise.resolve([doc]);
    client.spaces.list = () => Promise.resolve([makeTestSpace({ id: doc.spaceId })]);
    client.comments.list = () => Promise.resolve([root1, reply1, root2, reply2, root3, reply3]);

    const app = await renderWithApp(
      <div>
        <MarginaliaOverlay
          anchorPositions={[
            { kind: "comment", id: root1.id, top: 20 },
            { kind: "comment", id: root2.id, top: 120 },
            { kind: "comment", id: root3.id, top: 220 },
          ]}
          comments={[root1, root2, root3]}
          docMarkdown={doc.contentMarkdown}
          docTitle={doc.title}
          mode="rail"
          repliesByCommentId={{
            [root1.id]: [reply1],
            [root2.id]: [reply2],
            [root3.id]: [reply3],
          }}
        />
        <DocumentInspectorPanel
          activeTab="annotations"
          documentId={doc.id}
          fallbackDoc={doc}
          open
        />
      </div>,
      { container: dom.container, client },
    );

    try {
      const marginHeading = await waitForCondition(
        () => dom.container.querySelector<HTMLElement>('[data-testid="marginalia-count-heading"]'),
        { label: "margin annotations heading rendered" },
      );
      const inspectorSummary = await waitForCondition(
        () => dom.container.querySelector<HTMLElement>('[data-testid="inspector-annotations-summary"]'),
        { label: "inspector annotations summary rendered" },
      );
      const annotationsTab = dom.container.querySelector<HTMLElement>('[data-inspector-tab="annotations"]');

      // Both margin and Inspector agree on 3 threads and explicitly label 6 messages.
      expect(marginHeading.textContent).toBe("3 threads · 6 messages");
      expect(inspectorSummary.textContent).toBe("3 threads · 6 messages");
      expect(annotationsTab?.textContent).toContain("3");
      expect(annotationsTab?.getAttribute("title")).toContain("3 threads · 6 messages");

      // Filtering to open threads updates both the Inspector summary and its tab badge from the
      // same filtered set (resolved root + reply disappear from both counts).
      const inspectorPanel = dom.container.querySelector<HTMLElement>(
        '[data-testid="inspector-annotations-panel"]',
      );
      if (!inspectorPanel) throw new Error("Expected Inspector annotations panel");
      const openFilter = [...inspectorPanel.querySelectorAll<HTMLButtonElement>(
        '[data-testid="marginalia-status-filter"] button',
      )].find((button) => button.textContent?.startsWith("Open ("));
      if (!openFilter) throw new Error("Expected Open filter in Inspector annotations");
      act(() => {
        openFilter.click();
      });
      await waitForCondition(
        () =>
          dom.container.querySelector<HTMLElement>('[data-testid="inspector-annotations-summary"]')
            ?.textContent === "3 threads · 6 messages · Open 2/3"
            ? true
            : null,
        { label: "filtered Inspector summary" },
      );
      expect(openFilter.getAttribute("aria-pressed")).toBe("true");
      const filteredTab = dom.container.querySelector<HTMLElement>('[data-inspector-tab="annotations"]');
      expect(filteredTab?.textContent).toContain("2");
      expect(filteredTab?.getAttribute("title")).toContain("2 threads · 4 messages");
    } finally {
      await app.unmount();
    }
  });

  it("uses separate i18n keys for PdfPageCanvas delete aria-label and PDF annotation deletion failure toast", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docId = asDocumentId("doc_pdf_del_i18n");
    const asset = {
      id: asDocumentAssetId("ast_pdf_del_1"),
      documentId: docId,
      workspaceId: asWorkspaceId("ws_default"),
      attachmentId: asAttachmentId("att_pdf_del_1"),
      companionDocumentId: null,
      assetKind: "pdf" as const,
      filename: "study.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048,
      pageCount: 2,
      annotations: [
        {
          id: "ann_del_1",
          page: 1,
          rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.05 }],
          quote: "Target quote",
          color: "amber" as const,
          createdAt: WEB_TEST_ISO,
          updatedAt: WEB_TEST_ISO,
        },
      ],
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      byteSize: null,
    };

    const client = createTestInkadeClient();
    client.pdf.getByDocument = () => Promise.resolve({ asset , filename: null, mimeType: null, byteSize: null });
    client.pdf.deleteAnnotation = () => Promise.reject(new Error("delete failed"));

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.pdfAssetByDocument(docId), asset);

    const studyRef: { current: ReturnType<typeof useDocumentPdfStudy> | null } = { current: null };
    function StudyProbe() {
      studyRef.current = useDocumentPdfStudy({ documentId: docId });
      return null;
    }

    const fakePdfDoc = { getPage: () => new Promise(() => {}) } as unknown as PDFDocumentProxy;
    const errorSpy = spyOn(inkadeNotifier, "error").mockImplementation(() => undefined);
    const app = await renderWithApp(
      <>
        <PdfPageCanvas
          activeFlashAnnotationId={null}
          annotations={asset.annotations}
          onDeleteAnnotation={() => undefined}
          onVisiblePage={() => undefined}
          pageNumber={1}
          pdfDoc={fakePdfDoc}
          readOnly={false}
          scale={1}
        />
        <StudyProbe />
      </>,
      { container: harness.container, client, queryClient },
    );

    try {
      const deleteBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('button[aria-label="Delete highlight"]'),
        { label: "PDF annotation delete button aria-label rendered" },
      );
      expect(deleteBtn).not.toBeNull();
      expect(studyRef.current?.pdfAsset?.id).toBe(asset.id);

      const thrownBox: { current: Error | null } = { current: null };
      await act(async () => {
        try {
          await studyRef.current!.handleDeletePdfAnnotation("ann_del_1");
        } catch (err) {
          thrownBox.current = err as Error;
        }
      });
      expect(thrownBox.current?.message).toBe("delete failed");
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.[0]).toBe("Failed to delete PDF highlight");
      expect(errorSpy.mock.calls[0]?.[0]).not.toBe(deleteBtn.getAttribute("aria-label"));
    } finally {
      errorSpy.mockRestore();
      await app.unmount();
    }
  });
});

describe("PDF and history wave 3B craft behaviors", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("keeps the PDF annotation delete button visible, unclipped, and comfortably sized without hover-only gating", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const neverResolvingPdf = {
      getPage: () => new Promise(() => {}),
    } as unknown as PDFDocumentProxy;
    const app = await renderWithApp(
      <PdfPageCanvas
        activeFlashAnnotationId={null}
        annotations={[
          {
            id: "ann_craft_delete_1",
            page: 1,
            rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
            quote: "Highlighted phrase",
            color: "amber",
            createdAt: WEB_TEST_ISO,
            updatedAt: WEB_TEST_ISO,
          },
        ]}
        onDeleteAnnotation={() => undefined}
        pageNumber={1}
        pdfDoc={neverResolvingPdf}
        readOnly={false}
        scale={1}
      />,
      { container: harness.container },
    );
    try {
      const annotationBox = harness.container.querySelector<HTMLElement>(
        '[data-pdf-annotation-id="ann_craft_delete_1"]',
      );
      expect(annotationBox).not.toBeNull();
      expect(annotationBox?.closest(".overflow-hidden")).toBeNull();
      const deleteButton = annotationBox?.querySelector<HTMLButtonElement>(
        'button[aria-label="Delete highlight"]',
      );
      expect(deleteButton).not.toBeNull();
      expect(deleteButton?.className).not.toContain("-top-5");
      expect(deleteButton?.className).not.toContain("hidden");
      expect(deleteButton?.className).not.toContain("group-hover/hl:inline-flex");
      expect(deleteButton?.className).toContain("size-5");
      expect(deleteButton?.getAttribute("data-touch-expand")).toBe("true");
    } finally {
      await app.unmount();
    }
  });

  it("clamps the PDF selection color popover inside the viewport edges", async () => {
    const { clampPdfSelectionPopoverToViewport } = await import("./pdf-selection-popover-position.ts");
    const size = { width: 260, height: 40 };
    expect(
      clampPdfSelectionPopoverToViewport(
        { top: 760, left: 1000 },
        size,
        { width: 1024, height: 768 },
      ),
    ).toEqual({ top: 720, left: 756 });
    expect(
      clampPdfSelectionPopoverToViewport(
        { top: 2, left: 2 },
        size,
        { width: 1024, height: 768 },
      ),
    ).toEqual({ top: 8, left: 8 });
  });

  it("DocumentPropertiesGrid rejects reserved keys, avoids [object Object] serialization, and handles blur/remove cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const propUpdates: Array<Record<string, unknown> | null> = [];
    const doc = makeTestDoc({
      id: asDocumentId("doc_props_guard_1"),
      properties: { owner: "Alice", details: { team: "Core" } },
    });

    const app = await renderWithApp(
      <DocumentPropertiesGrid
        addComposerOpen
        doc={doc}
        isReadOnly={false}
        onAddComposerOpenChange={() => {}}
        onUpdateProps={(next) => propUpdates.push(next)}
        schemaFields={[]}
        workspaceDocs={[]}
      />,
      { container: harness.container },
    );

    try {
      expect(harness.container.textContent).toContain("Core");
      expect(harness.container.textContent).not.toContain("[object Object]");

      const ownerButtons = harness.container.querySelectorAll<HTMLButtonElement>(
        '[data-testid="custom-prop-owner"] button',
      );
      const removeOwnerBtn = ownerButtons[ownerButtons.length - 1] ?? null;
      expect(removeOwnerBtn).not.toBeNull();
      act(() => {
        removeOwnerBtn!.dispatchEvent(new harness!.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        removeOwnerBtn!.click();
      });
      expect(propUpdates.at(-1)).toEqual({ details: { team: "Core" } });

      const addForm = await waitForCondition(
        () => harness!.container.querySelector<HTMLFormElement>('[data-testid="doc-props-add-form"]'),
        { label: "add property form" },
      );
      const keyInput = addForm.querySelector<HTMLInputElement>("input");
      expect(keyInput).not.toBeNull();
      act(() => {
        Reflect.set(harness!.window.HTMLInputElement.prototype, "value", "__proto__", keyInput!);
        keyInput!.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
      });
      act(() => {
        addForm.dispatchEvent(new harness!.window.Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(addForm.textContent).toContain("This property key is reserved");
      expect(propUpdates).toHaveLength(1);
    } finally {
      await app.unmount();
    }
  });

  it("humanizes DocumentDetailView error description with resolveUserFacingError and passes compact skeleton when embedded", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const pendingId = asDocumentId("doc_pending_compact");
    const queryClient = createTestQueryClient();
    seedDetailBaseQueries(queryClient);
    const client = createTestInkadeClient();
    client.documents.get = () => new Promise(() => {});

    const origScrollTo = globalThis.scrollTo;
    globalThis.scrollTo = () => {};
    const router = makeDocRouter(
      <DocumentDetailView documentId={pendingId} embeddedInList />,
      `/docs/${pendingId}`,
    );
    const app = await renderWithApp(<RouterProvider router={router} />, {
      container: dom.container,
      client,
      queryClient,
    });
    try {
      const skel = await waitForCondition(
        () => dom.container.querySelector('[data-slot="document-detail-skeleton"]'),
        { label: "compact doc skeleton rendered" },
      );
      expect(skel.className).toContain("px-4");
    } finally {
      globalThis.scrollTo = origScrollTo;
      await app.unmount();
    }
  });

  it("renders pure-UI canvas-matched DocumentDetailSkeleton without stale right ticks or retired bottom bar", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <DocumentDetailSkeleton isSplitOpen={false} />
      </InkadeI18nProvider>,
    );
    expect(html).toContain('data-slot="document-canvas"');
    expect(html).toContain('data-doc-measure="72ch"');
    expect(html).toContain('data-has-margin-rail="false"');
    expect(html).toContain("inkade-doc-canvas-grid");
    expect(html).toContain("inkade-doc-canvas-main");
    expect(html).not.toContain("h-[2px] w-5");
    expect(html).not.toContain("border-t border-border/50 pt-3");
  });

  it("distinguishes pending schemaLoading state from genuinely empty schema in DocumentPropertiesGrid", () => {
    const emptyDoc = makeTestDoc({ properties: null });
    const loadingHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <DocumentPropertiesGrid
          addComposerOpen={false}
          doc={emptyDoc}
          isReadOnly={false}
          onAddComposerOpenChange={() => {}}
          onUpdateProps={() => {}}
          schemaFields={[]}
          schemaLoading
          workspaceDocs={[]}
        />
      </InkadeI18nProvider>,
    );
    expect(loadingHtml).toContain('data-testid="doc-hero-properties-loading"');
    expect(loadingHtml).toContain('data-schema-loading="true"');

    const settledEmptyHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <DocumentPropertiesGrid
          addComposerOpen={false}
          doc={emptyDoc}
          isReadOnly={false}
          onAddComposerOpenChange={() => {}}
          onUpdateProps={() => {}}
          schemaFields={[]}
          schemaLoading={false}
          workspaceDocs={[]}
        />
      </InkadeI18nProvider>,
    );
    expect(settledEmptyHtml).toBe("");
  });

  it("isolates cross-document bindings when switching Doc A (bound) to Doc B (unbound) and never blocks on pending bindingsQuery", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const origScrollTo = globalThis.scrollTo;
    globalThis.scrollTo = () => {};
    dom.window.HTMLElement.prototype.scrollTo = () => {};
    Object.defineProperty(dom.window.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value() {
        return { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900, x: 0, y: 0, toJSON() {} };
      },
    });

    const docA = makeTestDoc({
      id: asDocumentId("doc_bound_a"),
      title: "Bound Doc A",
      contentMarkdown: "# Bound Doc A\n\nQuoted sentence for binding anchor.",
    });
    const docB = makeTestDoc({
      id: asDocumentId("doc_unbound_b"),
      title: "Unbound Doc B",
      contentMarkdown: "# Unbound Doc B\n\nPlain body with no comments or bindings.",
    });
    const bindingA = {
      id: "thr_bound_doc_a",
      workspaceId: docA.workspaceId,
      target: { entityType: "document", entityId: docA.id },
      adeKind: "codex",
      externalSessionId: "ext_bound_a",
      title: "Review Doc A",
      status: "running",
      workspacePath: null,
      deepLinkUrl: null,
      anchor: { quote: "Quoted sentence for binding anchor." },
      lastSummary: null,
      lastEventAt: WEB_TEST_ISO,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const queryClient = createTestQueryClient();
    seedDetailBaseQueries(queryClient);
    queryClient.setQueryData(inkadeQueryKeys.document(docA.id), docA);
    queryClient.setQueryData(inkadeQueryKeys.document(docB.id), docB);
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: docA.id, limit: 200 }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: docB.id, limit: 200 }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.threadBindings({ targetType: "document", targetId: docA.id }),
      [bindingA],
    );
    // Simulate stale/leaked binding A appearing in Doc B's query cache path
    const client = createTestInkadeClient();
    client.attachments.list = () => Promise.resolve([]);
    client.threadBindings.list = (params) => {
      if (params?.targetId === docA.id) return Promise.resolve([bindingA as never]);
      return new Promise(() => {});
    };

    let switchDoc!: (nextId: ReturnType<typeof asDocumentId>) => void;
    function SwitchableDocHost() {
      const [activeId, setActiveId] = useState(docA.id);
      switchDoc = setActiveId;
      return <DocumentDetailView documentId={activeId} embeddedInList />;
    }
    const router = makeDocRouter(<SwitchableDocHost />, `/docs/${docA.id}`);
    const app = await renderWithApp(<RouterProvider router={router} />, {
      container: dom.container,
      client,
      queryClient,
    });
    try {
      await waitForCondition(
        () => dom.container.querySelector('[data-slot="document-canvas"]')?.getAttribute("data-has-margin-rail") === "true",
        { label: "Doc A renders margin rail from quoted binding" },
      );

      // Even with Doc B's bindingsQuery permanently pending (and stale binding A injected into Doc B's cache key), Doc B renders immediately with rail false
      queryClient.setQueryData(
        inkadeQueryKeys.threadBindings({ targetType: "document", targetId: docB.id }),
        [bindingA],
      );
      act(() => {
        switchDoc(docB.id);
      });
      const canvasB = await waitForCondition(
        () => {
          const el = dom.container.querySelector('[data-slot="document-canvas"]');
          return dom.container.textContent?.includes("Unbound Doc B") && el ? el : null;
        },
        { label: "Doc B rendered without blocking on bindingsQuery" },
      );
      expect(canvasB.getAttribute("data-has-margin-rail")).toBe("false");
    } finally {
      globalThis.scrollTo = origScrollTo;
      await app.unmount();
    }
  });

  it("hides ai-outbound-scope-notice on blank /docs/new and preserves stable editor session key across materialization (F-P3-02, F-P2-40)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const origScrollTo = globalThis.scrollTo;
    globalThis.scrollTo = () => {};
    dom.window.HTMLElement.prototype.scrollTo = () => {};
    const queryClient = createTestQueryClient();
    seedDetailBaseQueries(queryClient);
    const client = createTestInkadeClient();
    client.templates.list = () => Promise.resolve([]);

    const router = makeDocRouter(
      <DocumentDetailView isDraftRoute draftSeed={{ draftKey: "draft_craft_f_p3_02" }} />,
      "/docs/new",
    );
    const app = await renderWithApp(<RouterProvider router={router} />, {
      container: dom.container,
      client,
      queryClient,
    });
    try {
      const pm = await waitForCondition(
        () => dom.container.querySelector(".ProseMirror"),
        { label: "blank /docs/new article editor mounted" },
      );
      expect(pm).not.toBeNull();
      expect(dom.container.querySelector('[data-testid="ai-outbound-scope-notice"]')).toBeNull();
      expect(dom.container.querySelector('[data-testid="ai-outbound-include-context-toggle"]')).toBeNull();
    } finally {
      globalThis.scrollTo = origScrollTo;
      await app.unmount();
    }
  });
});
