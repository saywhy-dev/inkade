import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

describe("LibraryPowerTable inline tag isolation & grouped row measurement", () => {
  it("never rebuilds columns on inline tag typing and attaches data-index + measureElement on grouped rows", () => {
    const webPkgDir = resolve(import.meta.dir, "../../..");
    const script = `
      import { JSDOM } from "jsdom";
      const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
        url: "http://localhost/",
        pretendToBeVisual: true,
      });
      const win = dom.window;
      const observedElements = [];
      class TrackingResizeObserver {
        observe(el) { observedElements.push(el); }
        unobserve() {}
        disconnect() {}
      }
      Object.assign(globalThis, {
        IS_REACT_ACT_ENVIRONMENT: true,
        window: win,
        document: win.document,
        navigator: win.navigator,
        Node: win.Node,
        Element: win.Element,
        HTMLElement: win.HTMLElement,
        HTMLInputElement: win.HTMLInputElement,
        Event: win.Event,
        MouseEvent: win.MouseEvent,
        KeyboardEvent: win.KeyboardEvent,
        ResizeObserver: TrackingResizeObserver,
        MutationObserver: win.MutationObserver,
        getComputedStyle: win.getComputedStyle.bind(win),
        requestAnimationFrame: win.requestAnimationFrame.bind(win),
        cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
      });
      win.ResizeObserver = TrackingResizeObserver;
      if (!win.Element.prototype.getAnimations) {
        win.Element.prototype.getAnimations = () => [];
      }

      const React = await import("react");
      const { act, useRef } = React;
      const { createRoot } = await import("react-dom/client");
      const { asDocumentId, asSpaceId, asWorkspaceId } = await import("@inkade/core");
      const { initInkadeI18n, InkadeI18nProvider } = await import("@inkade/i18n");
      initInkadeI18n("en-US");
      const { LibraryPowerTable } = await import("./src/features/library/LibraryPowerTable.tsx");

      const makeDoc = (idx, priority) => ({
        id: asDocumentId("doc_" + idx),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_1"),
        kind: "article",
        title: "Doc " + idx,
        slug: "doc-" + idx,
        dailyDate: null,
        excerpt: "Excerpt " + idx,
        tags: ["alpha"],
        properties: { priority },
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      });

      let setInlineTagDraftCalls = 0;
      let setOpenTagEditorDocIdCalls = 0;
      const workspaceState = {
        t: (k) => k,
        isReadOnly: false,
        isLgUp: true,
        isCompact: false,
        displayOptions: {
          showProperties: true,
          showTags: true,
          showAdeBadge: false,
          showEmptyDailies: false,
          showExcerpt: false,
        },
        filteredDocs: [makeDoc(1, "high"), makeDoc(2, "high"), makeDoc(3, "low")],
        activeSpaces: [],
        activeSchemaFields: [],
        allSchemaFields: [],
        tableVisibleColumns: null,
        setTableVisibleColumns: () => {},
        tableColumnWidths: null,
        setTableColumnWidths: () => {},
        tableSortRules: null,
        setTableSortRules: () => {},
        sortBy: "updatedAt",
        sortDir: "desc",
        applyLibrarySort: () => {},
        spaceById: new Map(),
        bindingsByDocId: new Map(),
        allWorkspaceTags: ["alpha", "beta", "gamma"],
        selectedDocIds: new Set(),
        activeCursorDocId: null,
        openPriorityEditorDocId: null,
        setOpenPriorityEditorDocId: () => {},
        openTagEditorDocId: null,
        setOpenTagEditorDocId: () => { setOpenTagEditorDocIdCalls += 1; },
        inlineTagDraft: "",
        setInlineTagDraft: () => { setInlineTagDraftCalls += 1; },
        kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
        itemRefs: { current: new Map() },
        toggleDocSelection: () => {},
        toggleSelectAllVisible: () => {},
        handleOpenStudioDoc: () => {},
        handleSplitFromStudio: () => {},
        togglePinMutation: { mutate: () => {}, isPending: false },
        quickMoveSpaceMutation: { mutate: () => {}, isPending: false },
        quickUpdatePriorityMutation: { mutate: () => {}, isPending: false },
        quickUpdateTagsMutation: { mutate: () => {}, isPending: false },
        quickUpdatePropertiesMutation: { mutate: () => {}, isPending: false },
      };

      let hostRenderCount = 0;
      function Host({ state }) {
        hostRenderCount += 1;
        const scrollViewportRef = useRef(null);
        const scrollToDocIdRef = useRef(null);
        return React.createElement(
          InkadeI18nProvider,
          { locale: "en-US" },
          React.createElement(
            "div",
            { ref: scrollViewportRef, style: { height: "400px", overflow: "auto" } },
            React.createElement(LibraryPowerTable, {
              scrollToDocIdRef,
              scrollViewportRef,
              state,
            }),
          ),
        );
      }

      const container = win.document.getElementById("root");
      const root = createRoot(container);
      act(() => {
        root.render(React.createElement(Host, { state: workspaceState }));
      });
      const rendersAfterMount = hostRenderCount;

      const tagBtn = container.querySelector('[data-testid="library-inline-tags-doc_1"]');
      if (!tagBtn) throw new Error("Missing inline tag button");
      await act(async () => {
        tagBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
      });
      if (setOpenTagEditorDocIdCalls !== 0) {
        throw new Error("Expected 0 setOpenTagEditorDocIdCalls, got " + setOpenTagEditorDocIdCalls);
      }

      const tagInput = win.document.body.querySelector('[data-control-ui="popover"][data-slot="content"] input, [data-slot="popover-popup"] input');
      if (!tagInput) throw new Error("Missing popover tag input");

      const desc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
      for (const ch of "new-tag-01") {
        act(() => {
          desc.set.call(tagInput, tagInput.value + ch);
          tagInput.dispatchEvent(new win.Event("input", { bubbles: true }));
        });
      }
      if (setInlineTagDraftCalls !== 0) {
        throw new Error("Expected 0 setInlineTagDraftCalls, got " + setInlineTagDraftCalls);
      }
      if (hostRenderCount !== rendersAfterMount) {
        throw new Error("Expected 0 host/table re-renders during inline typing, delta=" + (hostRenderCount - rendersAfterMount));
      }

      const groupSelectTrigger = container.querySelector('[data-control-ui="select"][data-slot="trigger"], [data-slot="select-trigger"]');
      if (!groupSelectTrigger) throw new Error("Missing group select trigger");
      await act(async () => {
        groupSelectTrigger.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
      });
      const priorityOpt = Array.from(win.document.body.querySelectorAll('[role="option"]'))
        .find((el) => (el.textContent || "").toLowerCase().includes("priority"));
      if (!priorityOpt) throw new Error("Missing priority group option");
      await act(async () => {
        priorityOpt.dispatchEvent(new win.MouseEvent("pointerdown", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.MouseEvent("pointerup", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.MouseEvent("mouseup", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.MouseEvent("click", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await new Promise((r) => setTimeout(r, 40));
      });

      const groupedRows = Array.from(container.querySelectorAll("tbody tr"))
        .filter((tr) => tr.className.includes("bg-muted/40"));
      if (groupedRows.length === 0) throw new Error("Expected grouped rows");
      for (const gr of groupedRows) {
        if (gr.getAttribute("data-index") === null) throw new Error("Grouped row missing data-index");
        if (!observedElements.includes(gr)) throw new Error("Grouped row missing measureElement observation");
      }

      act(() => { root.unmount(); });
      console.log("LIBRARY_POWER_TABLE_PERF_OK groupedRows=" + groupedRows.length);
    `;

    const res = Bun.spawnSync(["bun", "-e", script], {
      cwd: webPkgDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode !== 0) {
      throw new Error(
        `Subprocess failed (${res.exitCode}):\nSTDOUT:\n${res.stdout.toString()}\nSTDERR:\n${res.stderr.toString()}`,
      );
    }
    expect(res.stdout.toString()).toContain("LIBRARY_POWER_TABLE_PERF_OK");
  });

  it("refreshes relative time column cells when locale switches between en-US and zh-CN", () => {
    const webPkgDir = resolve(import.meta.dir, "../../..");
    const script = `
      import { JSDOM } from "jsdom";
      const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
        url: "http://localhost/",
        pretendToBeVisual: true,
      });
      const win = dom.window;
      class NoopResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
      Object.assign(globalThis, {
        IS_REACT_ACT_ENVIRONMENT: true,
        window: win,
        document: win.document,
        navigator: win.navigator,
        Node: win.Node,
        Element: win.Element,
        HTMLElement: win.HTMLElement,
        Event: win.Event,
        ResizeObserver: NoopResizeObserver,
        getComputedStyle: win.getComputedStyle.bind(win),
        requestAnimationFrame: win.requestAnimationFrame.bind(win),
        cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
      });
      win.ResizeObserver = NoopResizeObserver;
      if (!win.Element.prototype.getAnimations) {
        win.Element.prototype.getAnimations = () => [];
      }

      const React = await import("react");
      const { act, useRef } = React;
      const { createRoot } = await import("react-dom/client");
      const { asDocumentId, asSpaceId, asWorkspaceId, formatRelativeTime } = await import("@inkade/core");
      const { initInkadeI18n, setInkadeLocale, InkadeI18nProvider } = await import("@inkade/i18n");
      initInkadeI18n("en-US");
      const { LibraryPowerTable } = await import("./src/features/library/LibraryPowerTable.tsx");

      const twoHoursAgoIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
      const expectedEn = formatRelativeTime(twoHoursAgoIso, { locale: "en-US" });
      const expectedZh = formatRelativeTime(twoHoursAgoIso, { locale: "zh-CN" });
      if (expectedEn === expectedZh) {
        throw new Error("Expected distinct en-US and zh-CN relative time strings");
      }

      const workspaceState = {
        t: (k) => k,
        isReadOnly: false,
        isLgUp: true,
        isCompact: false,
        displayOptions: {
          showProperties: false,
          showTags: false,
          showAdeBadge: false,
          showEmptyDailies: false,
          showExcerpt: false,
        },
        filteredDocs: [{
          id: asDocumentId("doc_locale_1"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_1"),
          kind: "article",
          title: "Locale Doc",
          slug: "locale-doc",
          dailyDate: null,
          excerpt: "Excerpt",
          tags: [],
          properties: null,
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: twoHoursAgoIso,
        }],
        activeSpaces: [],
        activeSchemaFields: [],
        allSchemaFields: [],
        tableVisibleColumns: null,
        setTableVisibleColumns: () => {},
        tableColumnWidths: null,
        setTableColumnWidths: () => {},
        tableSortRules: null,
        setTableSortRules: () => {},
        sortBy: "updatedAt",
        sortDir: "desc",
        applyLibrarySort: () => {},
        spaceById: new Map(),
        bindingsByDocId: new Map(),
        allWorkspaceTags: [],
        selectedDocIds: new Set(),
        activeCursorDocId: null,
        openPriorityEditorDocId: null,
        setOpenPriorityEditorDocId: () => {},
        kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
        itemRefs: { current: new Map() },
        toggleDocSelection: () => {},
        toggleSelectAllVisible: () => {},
        handleOpenStudioDoc: () => {},
        handleSplitFromStudio: () => {},
        togglePinMutation: { mutate: () => {}, isPending: false },
        quickMoveSpaceMutation: { mutate: () => {}, isPending: false },
        quickUpdatePriorityMutation: { mutate: () => {}, isPending: false },
        quickUpdateTagsMutation: { mutate: () => {}, isPending: false },
        quickUpdatePropertiesMutation: { mutate: () => {}, isPending: false },
      };

      function Host() {
        const scrollViewportRef = useRef(null);
        const scrollToDocIdRef = useRef(null);
        return React.createElement(
          InkadeI18nProvider,
          null,
          React.createElement(
            "div",
            { ref: scrollViewportRef, style: { height: "400px", overflow: "auto" } },
            React.createElement(LibraryPowerTable, {
              scrollToDocIdRef,
              scrollViewportRef,
              state: workspaceState,
            }),
          ),
        );
      }

      const container = win.document.getElementById("root");
      const root = createRoot(container);
      act(() => {
        root.render(React.createElement(Host));
      });
      const textEn = container.textContent || "";
      if (!textEn.includes(expectedEn)) {
        throw new Error("Expected English relative time '" + expectedEn + "', got: " + textEn);
      }

      await act(async () => {
        setInkadeLocale("zh-CN");
        await new Promise((r) => setTimeout(r, 20));
      });
      const textZh = container.textContent || "";
      if (!textZh.includes(expectedZh)) {
        throw new Error("Expected Chinese relative time '" + expectedZh + "', got: " + textZh);
      }

      act(() => { root.unmount(); });
      console.log("LIBRARY_POWER_TABLE_LOCALE_OK en=" + expectedEn + " zh=" + expectedZh);
    `;

    const res = Bun.spawnSync(["bun", "-e", script], {
      cwd: webPkgDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode !== 0) {
      throw new Error(
        `Subprocess failed (${res.exitCode}):\nSTDOUT:\n${res.stdout.toString()}\nSTDERR:\n${res.stderr.toString()}`,
      );
    }
    expect(res.stdout.toString()).toContain("LIBRARY_POWER_TABLE_LOCALE_OK");
  });
});
