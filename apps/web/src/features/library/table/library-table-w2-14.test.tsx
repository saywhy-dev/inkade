import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, type PropertyFieldDefinition } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { makeTestDoc } from "../../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { SchemaInlineCellEditor } from "./cells.tsx";
import { BUILTIN_COLUMN_IDS, getTableStickyColumnClass } from "./column-registry.ts";
import { InlineTagEditorCell } from "./tag-cell.tsx";
import { LibraryTableFooter, LibraryTableToolbar } from "./sections.tsx";
import { LibraryPowerTable } from "../LibraryPowerTable.tsx";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useInkadeTranslation } from "@inkade/i18n";

const URL_FIELD: PropertyFieldDefinition = {
  key: "website",
  label: "Website",
  type: "url",
  options: [],
  showInTable: true,
  showInCard: false,
  requiredByAgent: false,
};

describe("W2-14 PowerTable refinements", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("uses opaque surface-matched background on highlighted sticky columns", () => {
    const highlighted = getTableStickyColumnClass(BUILTIN_COLUMN_IDS.title, {
      isHighlighted: true,
    });
    expect(highlighted).toContain("bg-[color-mix(in_srgb,var(--accent)_40%,var(--background))]");
    expect(highlighted).not.toContain("bg-muted");
  });

  it("renders a pencil edit trigger for URL cells and skips blur commits when value is unchanged or escaped", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const saved: unknown[] = [];
    const doc = makeTestDoc({
      id: asDocumentId("doc_url_cell"),
      properties: { website: "https://example.com" },
    });
    rendered = await renderWithApp(
      <SchemaInlineCellEditor
        doc={doc}
        field={URL_FIELD}
        onSaveValue={(next) => saved.push(next)}
        readOnly={false}
      />,
      { container: dom.container },
    );

    const editBtn = dom.container.querySelector<HTMLButtonElement>('button[aria-label="Edit"]');
    expect(editBtn).not.toBeNull();
    expect(editBtn?.querySelector("svg")?.getAttribute("data-lucide") ?? editBtn?.innerHTML).not.toContain("M5 12h14");

    act(() => {
      editBtn?.click();
    });
    const input = await waitForCondition(
      () => dom.container.querySelector<HTMLInputElement>('input[aria-label="Website"]'),
      { label: "URL inline input opened" },
    );
    act(() => {
      input.dispatchEvent(new dom.window.FocusEvent("blur", { bubbles: true }));
    });
    expect(saved).toEqual([]);

    act(() => {
      dom.container.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')?.click();
    });
    const input2 = await waitForCondition(
      () => dom.container.querySelector<HTMLInputElement>('input[aria-label="Website"]'),
      { label: "URL inline input reopened" },
    );
    let propagated = false;
    const parentListener = () => {
      propagated = true;
    };
    dom.document.addEventListener("keydown", parentListener);
    act(() => {
      input2.value = "https://changed.example.com";
      input2.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      input2.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      input2.dispatchEvent(new dom.window.FocusEvent("blur", { bubbles: true }));
    });
    dom.document.removeEventListener("keydown", parentListener);
    expect(propagated).toBe(false);
    expect(saved).toEqual([]);
  });

  it("renders a single remove hitbox per tag inside InlineTagEditorCell popover while preserving hover affordance", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const changes: unknown[] = [];
    const doc = makeTestDoc({
      id: asDocumentId("doc_tag_cell"),
      tags: ["research"],
    });
    rendered = await renderWithApp(
      <InlineTagEditorCell
        allWorkspaceTags={["research", "notes"]}
        doc={doc}
        isPending={false}
        isReadOnly={false}
        onChangeTags={(_id, change) => changes.push(change)}
      />,
      { container: dom.container },
    );

    const trigger = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="library-inline-tags-doc_tag_cell"]',
    );
    expect(trigger?.querySelector('[data-slot="tag-cell-add-hint"]')?.className).toContain("hidden");
    expect(trigger?.querySelector(".bg-gradient-to-l")).toBeNull();
    act(() => {
      trigger?.click();
    });
    const pill = await waitForCondition(
      () => dom.document.querySelector<HTMLElement>('[data-slot="tag-pill"][data-removable="true"]'),
      { label: "removable tag pill rendered" },
    );
    const removeButtons = pill.querySelectorAll("button");
    expect(removeButtons.length).toBe(1);
    act(() => {
      removeButtons[0]?.click();
    });
    expect(changes).toEqual([{ removeTags: ["research"] }]);
  });

  it("shows client-side sort warning when sorting a non-persistable field with unloaded pages", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    rendered = await renderWithApp(
      <LibraryTableToolbar
        groupableSelectFields={[]}
        grouping={[]}
        hasNextPage
        isClientOnlySort
        onExportCsv={() => undefined}
        onGroupingChange={() => undefined}
        onToggleColVisibility={() => undefined}
        toggleableColumns={[]}
      />,
      { container: dom.container },
    );
    expect(
      dom.container.querySelector('[data-testid="library-table-client-sort-hint"]')?.textContent,
    ).toContain("Sorting loaded rows only");
  });

  it("deduplicates priority option when schema also defines a priority select field", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const priorityField: PropertyFieldDefinition = {
      key: "priority",
      label: "Priority",
      type: "select",
      options: [
        { value: "P0", label: "P0" },
        { value: "P1", label: "P1" },
      ],
      showInTable: true,
      showInCard: true,
      requiredByAgent: false,
    };
    const statusField: PropertyFieldDefinition = {
      key: "status",
      label: "Status",
      type: "select",
      options: [
        { value: "Open", label: "Open" },
        { value: "Done", label: "Done" },
      ],
      showInTable: true,
      showInCard: true,
      requiredByAgent: false,
    };
    rendered = await renderWithApp(
      <LibraryTableToolbar
        groupableSelectFields={[priorityField, statusField]}
        grouping={[]}
        hasNextPage={false}
        isClientOnlySort={false}
        onExportCsv={() => undefined}
        onGroupingChange={() => undefined}
        onToggleColVisibility={() => undefined}
        toggleableColumns={[]}
      />,
      { container: dom.container },
    );
    const trigger = dom.container.querySelector<HTMLButtonElement>('button[aria-label="Group by"]');
    expect(trigger).not.toBeNull();
    act(() => {
      trigger?.click();
    });
    const options = await waitForCondition(
      () => {
        const list = Array.from(
          dom.document.querySelectorAll<HTMLElement>('[role="option"]'),
        );
        return list.length > 0 ? list : null;
      },
      { label: "group by options opened" },
    );
    const priorityOptions = options.filter((el) => el.textContent?.trim() === "Priority");
    expect(priorityOptions.length).toBe(1);
    expect(options.some((el) => el.textContent?.trim() === "Status")).toBe(true);
  });

  it("matches footer count cell to title column id instead of hardcoded index", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const fakeCols = [
      { id: BUILTIN_COLUMN_IDS.title },
      { id: BUILTIN_COLUMN_IDS.kind },
    ] as unknown as Parameters<typeof LibraryTableFooter>[0]["visibleColumns"];
    rendered = await renderWithApp(
      <table>
        <LibraryTableFooter
          numericSums={new Map()}
          totalCount={7}
          visibleColumns={fakeCols}
        />
      </table>,
      { container: dom.container },
    );
    const cells = dom.container.querySelectorAll("tfoot td");
    expect(cells[0]?.textContent).toContain("7");
    expect(cells[1]?.textContent).toBe("");
  });

  it("resets columnSizing when switching to a saved view without saved column widths", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const doc = makeTestDoc({ id: asDocumentId("doc_width_reset"), title: "Reset Widths" });
    let setWidths!: (next: Readonly<Record<string, number>> | null) => void;

    function WidthResetProbe() {
      const { t } = useInkadeTranslation();
      const [widths, setWidthsState] = useState<Readonly<Record<string, number>> | null>({
        title: 320,
      });
      setWidths = setWidthsState;
      const scrollViewportRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: typeof doc.id) => void) | null>(null);
      const itemRefs = useRef(new Map<string, HTMLElement>());
      const noopMutation = { mutate: () => undefined, isPending: false };
      const state = {
        t,
        isReadOnly: false,
        isLgUp: true,
        isCompact: false,
        displayOptions: {
          showProperties: false,
          showTags: false,
          showAdeBadge: false,
          showEmptyDailies: false,
          showExcerpt: false,
          showSplitPreview: false,
          density: "comfortable",
        },
        filteredDocs: [doc],
        docsQuery: { hasNextPage: false },
        activeSpaces: [],
        activeSchemaFields: [],
        allSchemaFields: [],
        tableVisibleColumns: ["kind"],
        setTableVisibleColumns: () => undefined,
        tableColumnWidths: widths,
        setTableColumnWidths: () => undefined,
        tableSortRules: null,
        setTableSortRules: () => undefined,
        sortBy: "updatedAt",
        sortDir: "desc",
        applyLibrarySort: () => undefined,
        spaceById: new Map(),
        bindingsByDocId: new Map(),
        allWorkspaceTags: [],
        selectedDocIds: new Set(),
        selectedDocs: [],
        activeCursorDocId: null,
        openPriorityEditorDocId: null,
        setOpenPriorityEditorDocId: () => undefined,
        kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
        itemRefs,
        toggleDocSelection: () => undefined,
        toggleSelectAllVisible: () => undefined,
        handleOpenStudioDoc: () => undefined,
        handleSplitFromStudio: () => undefined,
        togglePinMutation: noopMutation,
        quickMoveSpaceMutation: noopMutation,
        quickUpdatePriorityMutation: noopMutation,
        quickUpdateTagsMutation: noopMutation,
        quickUpdatePropertiesMutation: noopMutation,
      } as unknown as LibraryWorkspaceState;

      return (
        <div ref={scrollViewportRef} style={{ height: 300, width: 800, overflow: "auto" }}>
          <LibraryPowerTable
            scrollToDocIdRef={scrollToDocIdRef}
            scrollViewportRef={scrollViewportRef}
            state={state}
          />
        </div>
      );
    }

    const router = createRouter({
      routeTree: createRootRoute({ component: WidthResetProbe }),
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });
    rendered = await renderWithApp(<RouterProvider router={router} />, { container: dom.container });

    const getTitleColWidth = () =>
      dom.container.querySelectorAll<HTMLTableColElement>("colgroup col")[1]?.style.width;
    expect(getTitleColWidth()).toBe("320px");

    act(() => {
      setWidths(null);
    });
    await waitForCondition(() => (getTitleColWidth() === "220px" ? true : null), {
      label: "title column width resets to default 220px",
    });
  });

  it("formats UpdatedAtTableCell title with local-full timestamp and appends exact time for >=1h ages", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const origNow = Date.now;
    const fixedNow = Date.parse("2026-12-24T15:30:00.000Z");
    Date.now = () => fixedNow;
    try {
      const twoHoursAgo = new Date(fixedNow - 2 * 60 * 60 * 1000).toISOString();
      const doc = makeTestDoc({
        id: asDocumentId("doc_updated_fmt"),
        title: "Updated Timestamp Doc",
        updatedAt: twoHoursAgo,
      });
      function TimestampProbe() {
        const { t } = useInkadeTranslation();
        const scrollViewportRef = useRef<HTMLDivElement | null>(null);
        const scrollToDocIdRef = useRef<((docId: typeof doc.id) => void) | null>(null);
        const itemRefs = useRef(new Map<string, HTMLElement>());
        const noopMutation = { mutate: () => undefined, isPending: false };
        const state = {
          t,
          isReadOnly: false,
          isLgUp: true,
          isCompact: false,
          displayOptions: {
            showProperties: false,
            showTags: false,
            showAdeBadge: false,
            showEmptyDailies: false,
            showExcerpt: false,
            showSplitPreview: false,
            density: "comfortable",
          },
          filteredDocs: [doc],
          docsQuery: { hasNextPage: false },
          activeSpaces: [],
          activeSchemaFields: [],
          allSchemaFields: [],
          tableVisibleColumns: ["updatedAt"],
          setTableVisibleColumns: () => undefined,
          tableColumnWidths: null,
          setTableColumnWidths: () => undefined,
          tableSortRules: null,
          setTableSortRules: () => undefined,
          sortBy: "updatedAt",
          sortDir: "desc",
          applyLibrarySort: () => undefined,
          spaceById: new Map(),
          bindingsByDocId: new Map(),
          allWorkspaceTags: [],
          selectedDocIds: new Set(),
          selectedDocs: [],
          activeCursorDocId: null,
          openPriorityEditorDocId: null,
          setOpenPriorityEditorDocId: () => undefined,
          kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
          itemRefs,
          toggleDocSelection: () => undefined,
          toggleSelectAllVisible: () => undefined,
          handleOpenStudioDoc: () => undefined,
          handleSplitFromStudio: () => undefined,
          togglePinMutation: noopMutation,
          quickMoveSpaceMutation: noopMutation,
          quickUpdatePriorityMutation: noopMutation,
          quickUpdateTagsMutation: noopMutation,
          quickUpdatePropertiesMutation: noopMutation,
        } as unknown as LibraryWorkspaceState;
        return (
          <div ref={scrollViewportRef} style={{ height: 300, width: 900, overflow: "auto" }}>
            <LibraryPowerTable
              scrollToDocIdRef={scrollToDocIdRef}
              scrollViewportRef={scrollViewportRef}
              state={state}
            />
          </div>
        );
      }
      rendered = await renderWithApp(<TimestampProbe />, { container: dom.container });
      const cellSpan = await waitForCondition(
        () => dom.container.querySelector<HTMLSpanElement>('tbody td span[title]'),
        { label: "updatedAt cell span rendered" },
      );
      expect(cellSpan.getAttribute("title")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
      expect(cellSpan.textContent).toMatch(/· \d{2}:\d{2}$/);
    } finally {
      Date.now = origNow;
    }
  });
});
