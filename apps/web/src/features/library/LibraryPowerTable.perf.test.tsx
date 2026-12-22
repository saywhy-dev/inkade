import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  formatRelativeTime,
  type DocumentSummary,
} from "@inkade/core";
import { setInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { act, useEffect, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestDoc } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { LibraryPowerTable } from "./LibraryPowerTable.tsx";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

const FIXED_NOW_MS = Date.parse("2026-12-01T12:00:00.000Z");

function makeLibraryDocSummary(
  idx: number,
  overrides: Partial<DocumentSummary> = {},
): DocumentSummary {
  const base = makeTestDoc({
    id: asDocumentId(`doc_${idx}`),
    spaceId: asSpaceId("spc_1"),
    title: `Doc ${idx}`,
    slug: `doc-${idx}`,
    excerpt: `Excerpt ${idx}`,
    tags: ["alpha"],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  return {
    ...base,
    properties: null,
    ...overrides,
  };
}

function makeWorkspaceStateBase(
  t: LibraryWorkspaceState["t"],
  docs: readonly DocumentSummary[],
  overrides: Partial<LibraryWorkspaceState> = {},
): LibraryWorkspaceState {
  const noopMutation = { mutate: () => {}, isPending: false } as unknown as LibraryWorkspaceState["togglePinMutation"];
  return {
    t,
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
    filteredDocs: docs,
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
    selectedDocs: [],
    docsQuery: { hasNextPage: false },
    activeCursorDocId: null,
    openPriorityEditorDocId: null,
    setOpenPriorityEditorDocId: () => {},
    kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
    itemRefs: { current: new Map() },
    toggleDocSelection: () => {},
    toggleSelectAllVisible: () => {},
    handleOpenStudioDoc: () => {},
    handleSplitFromStudio: () => {},
    handleCloseSelectedDoc: () => {},
    requestSelectedDocChange: () => Promise.resolve(true),
    togglePinMutation: noopMutation,
    quickMoveSpaceMutation: noopMutation as unknown as LibraryWorkspaceState["quickMoveSpaceMutation"],
    quickUpdatePriorityMutation: noopMutation as unknown as LibraryWorkspaceState["quickUpdatePriorityMutation"],
    quickUpdateTagsMutation: noopMutation as unknown as LibraryWorkspaceState["quickUpdateTagsMutation"],
    quickUpdatePropertiesMutation: noopMutation as unknown as LibraryWorkspaceState["quickUpdatePropertiesMutation"],
    ...overrides,
  } as LibraryWorkspaceState;
}

describe("LibraryPowerTable inline tag isolation & grouped row measurement", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("never rebuilds columns on inline tag typing and attaches data-index + measureElement on grouped rows", async () => {
    const observedElements: Element[] = [];
    class TrackingResizeObserver {
      observe(el: Element) {
        observedElements.push(el);
      }
      unobserve() {}
      disconnect() {}
    }

    harness = installWebDomHarness({
      locale: "en-US",
      pretendToBeVisual: true,
      resizeObserver: TrackingResizeObserver,
    });
    Date.now = () => FIXED_NOW_MS;

    const docs = [
      makeLibraryDocSummary(1, { properties: { priority: "p1" } }),
      makeLibraryDocSummary(2, { properties: { priority: "p1" } }),
      makeLibraryDocSummary(3, { properties: { priority: "p3" } }),
    ];

    let hostRenderCount = 0;

    function Host() {
      hostRenderCount += 1;
      const { t } = useInkadeTranslation();
      const scrollViewportRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      const state = makeWorkspaceStateBase(t, docs);
      return (
        <div ref={scrollViewportRef} style={{ height: "400px", overflow: "auto" }}>
          <LibraryPowerTable
            scrollToDocIdRef={scrollToDocIdRef}
            scrollViewportRef={scrollViewportRef}
            state={state}
          />
        </div>
      );
    }

    const handle = await renderWithApp(<Host />, { container: harness.container });

    try {
      const container = harness.container;
      const win = harness.window;
      const rendersAfterMount = hostRenderCount;

      const tagBtn = container.querySelector<HTMLElement>('[data-testid="library-inline-tags-doc_1"]');
      expect(tagBtn).not.toBeNull();
      await act(async () => {
        tagBtn!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });

      const tagInput = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLInputElement>(
            '[data-control-ui="popover"][data-slot="content"] input, [data-slot="popover-popup"] input',
          ),
        { label: "inline tag popover input" },
      );

      const valueDesc = Object.getOwnPropertyDescriptor(
        win.HTMLInputElement.prototype,
        "value",
      );
      for (const ch of "new-tag-01") {
        act(() => {
          valueDesc?.set?.call(tagInput, tagInput.value + ch);
          tagInput.dispatchEvent(new win.Event("input", { bubbles: true }));
        });
      }
      expect(tagInput.value).toBe("new-tag-01");
      expect(hostRenderCount).toBe(rendersAfterMount);

      const groupSelectTrigger = container.querySelector<HTMLElement>(
        '[data-control-ui="select"][data-slot="trigger"], [data-slot="select-trigger"]',
      );
      expect(groupSelectTrigger).not.toBeNull();
      await act(async () => {
        groupSelectTrigger!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });

      const priorityOpt = await waitForCondition(
        () =>
          Array.from(harness!.document.body.querySelectorAll<HTMLElement>('[role="option"]')).find(
            (el) => (el.textContent ?? "").toLowerCase().includes("priority"),
          ),
        { label: "priority group option" },
      );

      await act(async () => {
        priorityOpt.dispatchEvent(new win.MouseEvent("pointerdown", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.MouseEvent("pointerup", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.MouseEvent("mouseup", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.MouseEvent("click", { bubbles: true, button: 0 }));
        priorityOpt.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await Promise.resolve();
      });

      // Identify grouped header rows structurally (single spanning cell, excluding virtual spacer rows)
      const groupedRows = await waitForCondition(
        () => {
          const matches = Array.from(container.querySelectorAll("tbody tr")).filter((tr) => {
            if (tr.getAttribute("aria-hidden") === "true") return false;
            const cells = tr.querySelectorAll("td");
            return cells.length === 1 && cells[0]?.hasAttribute("colspan");
          });
          return matches.length >= 2 ? matches : null;
        },
        { label: "grouped table rows" },
      );

      expect(groupedRows.length).toBeGreaterThanOrEqual(2);
      const groupedText = groupedRows.map((tr) => tr.textContent ?? "").join(" ");
      expect(groupedText.toLowerCase()).toContain("p1");
      expect(groupedText.toLowerCase()).toContain("p3");
      for (const gr of groupedRows) {
        expect(gr.getAttribute("data-index")).not.toBeNull();
        expect(observedElements.includes(gr)).toBe(true);
      }
    } finally {
      await handle.unmount();
    }
  });

  it("refreshes relative time column cells when locale switches between en-US and zh-CN", async () => {
    harness = installWebDomHarness({
      locale: "en-US",
      pretendToBeVisual: true,
    });
    Date.now = () => FIXED_NOW_MS;

    const twoHoursAgoIso = new Date(FIXED_NOW_MS - 2 * 3600 * 1000).toISOString();
    const expectedEn = formatRelativeTime(twoHoursAgoIso, { locale: "en-US" });
    const expectedZh = formatRelativeTime(twoHoursAgoIso, { locale: "zh-CN" });
    expect(expectedEn).not.toBe(expectedZh);

    const localeDoc = makeLibraryDocSummary(1, {
      id: asDocumentId("doc_locale_1"),
      title: "Locale Doc",
      slug: "locale-doc",
      tags: [],
      properties: null,
      updatedAt: twoHoursAgoIso,
    });

    function Host() {
      const { t } = useInkadeTranslation();
      const scrollViewportRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      const state = makeWorkspaceStateBase(t, [localeDoc], {
        displayOptions: {
          showProperties: false,
          showTags: false,
          showAdeBadge: false,
          showEmptyDailies: false,
          showExcerpt: false,
          showSplitPreview: false,
          density: "comfortable",
        },
        allWorkspaceTags: [],
      });
      return (
        <div ref={scrollViewportRef} style={{ height: "400px", overflow: "auto" }}>
          <LibraryPowerTable
            scrollToDocIdRef={scrollToDocIdRef}
            scrollViewportRef={scrollViewportRef}
            state={state}
          />
        </div>
      );
    }

    const handle = await renderWithApp(<Host />, { container: harness.container });

    try {
      expect(harness.container.textContent).toContain(expectedEn);

      await act(async () => {
        setInkadeLocale("zh-CN");
        await Promise.resolve();
      });

      await waitForCondition(() => (harness!.container.textContent ?? "").includes(expectedZh), {
        label: "zh-CN relative time cell update",
      });
      expect(harness.container.textContent).toContain(expectedZh);
    } finally {
      await handle.unmount();
    }
  });

  it("preserves open inline tag popover state and DOM identity when mutation objects and selection state update", async () => {
    harness = installWebDomHarness({
      locale: "en-US",
      pretendToBeVisual: true,
    });
    Date.now = () => FIXED_NOW_MS;

    const docs = [makeLibraryDocSummary(1), makeLibraryDocSummary(2)];

    function Host() {
      const { t } = useInkadeTranslation();
      const [tick, setTick] = useState(0);
      const scrollViewportRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      useEffect(() => {
        const win = scrollViewportRef.current?.ownerDocument.defaultView;
        if (!win) return;
        const onRerender = () => setTick((n) => n + 1);
        win.addEventListener("test-library-rerender", onRerender);
        return () => win.removeEventListener("test-library-rerender", onRerender);
      }, []);
      const base = makeWorkspaceStateBase(t, docs, {
        selectedDocIds: tick > 0 ? new Set([docs[1]!.id]) : new Set(),
        allWorkspaceTags: tick > 0 ? ["alpha", "beta", "gamma", "delta"] : ["alpha", "beta", "gamma"],
      });
      const state: LibraryWorkspaceState = {
        ...base,
        quickUpdateTagsMutation: { ...base.quickUpdateTagsMutation },
        quickMoveSpaceMutation: { ...base.quickMoveSpaceMutation },
        quickUpdatePriorityMutation: { ...base.quickUpdatePriorityMutation },
        quickUpdatePropertiesMutation: { ...base.quickUpdatePropertiesMutation },
      };
      return (
        <div ref={scrollViewportRef} style={{ height: "400px", overflow: "auto" }}>
          <LibraryPowerTable
            scrollToDocIdRef={scrollToDocIdRef}
            scrollViewportRef={scrollViewportRef}
            state={state}
          />
        </div>
      );
    }

    const handle = await renderWithApp(<Host />, { container: harness.container });
    try {
      const container = harness.container;
      const win = harness.window;
      const tagBtnBefore = container.querySelector<HTMLElement>('[data-testid="library-inline-tags-doc_1"]');
      expect(tagBtnBefore).not.toBeNull();

      await act(async () => {
        tagBtnBefore!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });

      const tagInput = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLInputElement>(
            '[data-control-ui="popover"][data-slot="content"] input, [data-slot="popover-popup"] input',
          ),
        { label: "inline tag popover input before re-render" },
      );

      const valueDesc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
      act(() => {
        valueDesc?.set?.call(tagInput, "keep-open-tag");
        tagInput.dispatchEvent(new win.Event("input", { bubbles: true }));
      });
      expect(tagInput.value).toBe("keep-open-tag");

      await act(async () => {
        win.dispatchEvent(new win.CustomEvent("test-library-rerender"));
        await Promise.resolve();
      });

      const tagBtnAfter = container.querySelector<HTMLElement>('[data-testid="library-inline-tags-doc_1"]');
      expect(tagBtnAfter).toBe(tagBtnBefore);
      expect(tagInput.isConnected).toBe(true);
      expect(tagInput.value).toBe("keep-open-tag");
    } finally {
      await handle.unmount();
    }
  });

  it("closes the priority popover immediately on option click before mutation settles", async () => {
    harness = installWebDomHarness({
      locale: "en-US",
      pretendToBeVisual: true,
    });
    Date.now = () => FIXED_NOW_MS;

    const docs = [makeLibraryDocSummary(1)];
    const selectedPriorities: string[] = [];

    function Host() {
      const { t } = useInkadeTranslation();
      const [openDocId, setOpenDocId] = useState<DocumentSummary["id"] | null>(null);
      const scrollViewportRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      const base = makeWorkspaceStateBase(t, docs, {
        tableVisibleColumns: ["select", "title", "priority"],
        openPriorityEditorDocId: openDocId,
        setOpenPriorityEditorDocId: setOpenDocId,
      });
      const state: LibraryWorkspaceState = {
        ...base,
        quickUpdatePriorityMutation: {
          ...base.quickUpdatePriorityMutation,
          mutate: ({ priority }) => {
            selectedPriorities.push(priority);
            // Intentionally never resolve immediately so UI must have already closed the popover on click
          },
        },
      };
      return (
        <div ref={scrollViewportRef} style={{ height: "400px", overflow: "auto" }}>
          <LibraryPowerTable
            scrollToDocIdRef={scrollToDocIdRef}
            scrollViewportRef={scrollViewportRef}
            state={state}
          />
        </div>
      );
    }

    const handle = await renderWithApp(<Host />, { container: harness.container });
    try {
      const container = harness.container;
      const win = harness.window;
      const prioTrigger = await waitForCondition(
        () => container.querySelector<HTMLElement>('[data-testid="library-inline-priority-doc_1"]'),
        { label: "priority trigger" },
      );
      await act(async () => {
        prioTrigger.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });

      const p1Btn = await waitForCondition(
        () =>
          Array.from(harness!.document.body.querySelectorAll<HTMLButtonElement>("button")).find(
            (b) => (b.textContent ?? "").trim() === "P1",
          ),
        { label: "P1 priority option" },
      );
      await act(async () => {
        p1Btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });

      expect(selectedPriorities).toEqual(["p1"]);
      expect(prioTrigger.getAttribute("aria-expanded")).toBe("false");
    } finally {
      await handle.unmount();
    }
  });

  it("renders valid tbody > tr structure with zero nested <div> console errors, preserves context menu, and bounds virtualized DOM rows", async () => {
    harness = installWebDomHarness({
      locale: "en-US",
      pretendToBeVisual: true,
    });
    Date.now = () => FIXED_NOW_MS;

    const consoleErrors: string[] = [];
    const origConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      consoleErrors.push(args.map((a) => String(a)).join(" "));
    };

    const docs = Array.from({ length: 120 }, (_, idx) =>
      makeLibraryDocSummary(idx + 1, {
        title: `Virtual Doc ${idx + 1}`,
        tags: [],
      }),
    );

    function Host() {
      const { t } = useInkadeTranslation();
      const scrollViewportRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      const state = makeWorkspaceStateBase(t, docs, {
        tableVisibleColumns: ["select", "title"],
      });
      return (
        <div ref={scrollViewportRef} style={{ height: "360px", overflow: "auto" }}>
          <LibraryPowerTable
            scrollToDocIdRef={scrollToDocIdRef}
            scrollViewportRef={scrollViewportRef}
            state={state}
          />
        </div>
      );
    }

    let handle: Awaited<ReturnType<typeof renderWithApp>> | null = null;
    try {
      handle = await renderWithApp(<Host />, { container: harness.container });
      const tbody = harness.container.querySelector("tbody");
      expect(tbody).not.toBeNull();

      // Every direct child of <tbody> must be a <tr> (never a wrapper <div>).
      const directChildren = Array.from(tbody!.children);
      expect(directChildren.length).toBeGreaterThan(0);
      for (const child of directChildren) {
        expect(child.tagName).toBe("TR");
      }
      expect(tbody!.querySelector(":scope > div")).toBeNull();

      // Virtualized DOM keeps rendered rows bounded well below the 120 total docs.
      const dataRows = Array.from(tbody!.querySelectorAll("tr[data-doc-id]"));
      expect(dataRows.length).toBeGreaterThan(0);
      expect(dataRows.length).toBeLessThan(docs.length);

      // Right-click context menu still opens on the <tr> trigger.
      const firstRow = dataRows[0]!;
      await act(async () => {
        firstRow.dispatchEvent(
          new harness!.window.MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 40,
            clientY: 40,
          }),
        );
        await Promise.resolve();
      });

      const menuPopup = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[role="menu"]'),
        { label: "table row context menu popup" },
      );
      expect(menuPopup).not.toBeNull();

      // Zero React invalid DOM nesting errors for <tbody> > <div>.
      const domNestingErrors = consoleErrors.filter((msg) =>
        msg.includes("cannot contain a nested <div>") || msg.includes("validateDOMNesting"),
      );
      expect(domNestingErrors).toEqual([]);
    } finally {
      console.error = origConsoleError;
      if (handle) await handle.unmount();
    }
  });
});
