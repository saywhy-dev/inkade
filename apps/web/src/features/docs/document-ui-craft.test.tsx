import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asWorkspaceId, type TocEntry } from "@inkade/core";
import { DEFAULT_TYPOGRAPHY_PREFS } from "@inkade/editor/core";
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
import { act, createRef } from "react";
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
import { DocumentPropertiesGrid } from "./DocumentPropertiesGrid.tsx";
import { InlineTagPillEditor } from "./InlineTagPillEditor.tsx";
import { OutlineTickScrubber } from "./OutlineTickScrubber.tsx";
import { PdfPageCanvas } from "./PdfPageCanvas.tsx";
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

  it("keeps empty Hero identity controls zero-height until group/hero hover/focus and adds touch expand to tag delete", async () => {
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
            onNavigateLibrary: () => {},
            onNavigateSpace: () => {},
            onOpenInspectorProperties: () => {},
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
    expect(emptyHeroHtml).toContain("absolute bottom-full left-0");
    expect(emptyHeroHtml).toContain("group-hover/hero:opacity-100");
    expect(emptyHeroHtml).toContain("group-focus-within/hero:opacity-100");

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
            onNavigateLibrary: () => {},
            onNavigateSpace: () => {},
            onOpenInspectorProperties: () => {},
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
    expect(filledHeroHtml).not.toContain("absolute bottom-full");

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
      const removeBtn = dom.container.querySelector<HTMLButtonElement>('button[aria-label="Remove tag design"]');
      expect(removeBtn).not.toBeNull();
      expect(removeBtn?.getAttribute("data-touch-expand")).toBe("true");
      expect(removeBtn?.className).toContain("--inkade-touch-expand-block-pad");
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

  it("groups DocumentHeaderMenu with MenuGroupLabel, drops duplicate Share & reading meta, and caps read-mode items <= 10", async () => {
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
      expect(popup?.textContent).toContain("编辑");
      expect(popup?.textContent).toContain("文件");
      expect(popup?.textContent).toContain("移入废纸篓");
      expect(popup?.querySelector('[data-testid="document-menu-reading-meta"]')).toBeNull();

      const menuItems = Array.from(popup?.querySelectorAll('[role="menuitem"]') ?? []);
      const labels = menuItems.map((el) => el.textContent?.trim() ?? "");
      expect(labels).not.toContain("分享");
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
      expect(popup?.textContent).toContain("Move to Trash");
      expect(popup?.querySelector('[data-testid="document-menu-reading-meta"]')).toBeNull();
      const labels = Array.from(popup?.querySelectorAll('[role="menuitem"]') ?? []).map((el) => el.textContent?.trim() ?? "");
      expect(labels).not.toContain("Share");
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
      const buttons = Array.from(errCard?.querySelectorAll("button") ?? []);
      expect(buttons[0]?.textContent).toBe("Retry");
      expect(buttons[1]?.textContent).toBe("Back to Library");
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
});
