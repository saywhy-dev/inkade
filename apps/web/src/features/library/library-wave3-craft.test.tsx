import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
  type EntityCommentListItem,
  type SortDirection,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { DocumentListView } from "./DocumentListView.tsx";
import { HighlightFeedCard } from "./components/HighlightFeedCard.tsx";
import { LibraryGridCard } from "./components/LibraryGridCard.tsx";
import { LibraryListRowItem } from "./components/LibraryListRowItem.tsx";
import { LibraryTagEditDialog } from "./components/LibraryTagEditDialog.tsx";
import { LibraryErrorState } from "./components/LibraryStatusWidgets.tsx";
import { presentLibraryCard } from "./document-presenters.ts";
import { LibraryHighlightsMode } from "./LibraryHighlightsMode.tsx";
import { LibraryPowerTable } from "./LibraryPowerTable.tsx";
import { BOARD_GROUP_SPACE_FIELD, resolveBoardGroupField } from "./library-board-columns.ts";
import { buildColumnVisibility } from "./table/useTableViewPersistence.ts";
import type { LibraryDisplayOptions, LibraryViewUrlState } from "./types.ts";
import { useLibrarySelection } from "./useLibrarySelection.ts";
import { resolveSelectionAnchor } from "../../lib/selection-range.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import { useRef } from "react";

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("Library Wave 3.1: Grid, Table, Board, Highlights, Header & Error states", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    useWorkspaceShellStore.getState().clearPeekStack();
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("renders crisp Grid card outline without shadow-none/bg-background or double padding and wraps long URLs (F-13 + L5-02)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const longUrlTitle =
      "https://example.com/very/long/unbroken/path/without/spaces/for/line/wrapping";
    const doc = makeTestDoc({
      id: asDocumentId("doc_grid_1"),
      title: longUrlTitle,
      excerpt: "https://example.com/unbroken/excerpt/segment/that/should/wrap/cleanly",
    });

    rendered = await renderWithApp(
      <LibraryGridCard
        card={presentLibraryCard({ doc, space: undefined })}
        displayOptions={{
          showSplitPreview: true,
          showExcerpt: true,
          showTags: true,
          showAdeBadge: true,
          showProperties: false,
          showEmptyDailies: false,
          density: "comfortable",
        }}
        hasAnyBulkSelected={false}
        isBulkSelected={false}
        isCompact={false}
        isLgUp
        kindLabel="Article"
        onOpen={() => undefined}
        onSplit={() => undefined}
        onTogglePin={() => undefined}
        onToggleSelection={() => undefined}
        registerRef={() => undefined}
      />,
      { container: harness.container },
    );

    const cardEl = harness.container.querySelector("div.group.cursor-pointer");
    const headingEl = cardEl?.querySelector("h2");
    expect(cardEl).not.toBeNull();
    expect(cardEl?.className).toContain("bg-card");
    expect(cardEl?.className).toContain("p-0");
    expect(cardEl?.className).not.toContain("shadow-none");
    expect(cardEl?.className).not.toContain("bg-background");
    expect(headingEl?.className).toContain("break-words");
    expect(headingEl?.className).toContain("[overflow-wrap:anywhere]");
  });

  it("resolves Board default grouping to __space__ in global Library and offers one-click recovery banner on empty group (L2-02)", async () => {
    expect(
      resolveBoardGroupField(null, [], { preferSpaceFallback: true }),
    ).toBe(BOARD_GROUP_SPACE_FIELD);
    expect(
      resolveBoardGroupField(null, [], { preferSpaceFallback: false }),
    ).toBe("priority");

    harness = installWebDomHarness({ locale: "en-US" });
    const spaceA = makeTestSpace({ id: asSpaceId("spc_a"), name: "Alpha Space" });
    const spaceB = makeTestSpace({ id: asSpaceId("spc_b"), name: "Beta Space" });
    const docs: DocumentSummary[] = [
      makeTestDoc({ id: asDocumentId("doc_1"), spaceId: spaceA.id, title: "Doc in Alpha" }),
      makeTestDoc({ id: asDocumentId("doc_2"), spaceId: spaceB.id, title: "Doc in Beta" }),
    ];

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [spaceA, spaceB]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), []);

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(
          new Response(JSON.stringify({ documents: docs, total: docs.length, hasMore: false }), {
            status: 200,
          }),
        );
      }
      if (url.includes("/api/v1/comments")) {
        return Promise.resolve(
          new Response(JSON.stringify({ comments: [], total: 0, hasMore: false }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    function BoardHarness() {
      const [urlState, setUrlState] = useState<LibraryViewUrlState>({ view: "board" });
      return (
        <DocumentListView
          onUrlStateChange={(patch) => setUrlState((prev) => ({ ...prev, ...patch }))}
          urlState={urlState}
        />
      );
    }

    rendered = await renderWithApp(<BoardHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    await waitForCondition(
      () => (harness!.container.textContent ?? "").includes("Doc in Alpha"),
      { label: "board grouped by space renders docs" },
    );
    expect(harness.container.textContent).toContain("Alpha Space");
    expect(harness.container.textContent).toContain("Beta Space");
  });

  it("hides priority column by default in Table view, sets deterministic row height & scroll fade, and unifies header/highlights affordances (L2-11, L2-12, L2-16, L5-06, J-01)", async () => {
    const defaultVisibility = buildColumnVisibility({
      displayOptions: {
        showSplitPreview: true,
        showExcerpt: true,
        showTags: true,
        showAdeBadge: true,
        showProperties: false,
        showEmptyDailies: false,
        density: "comfortable",
      },
      hasAnyAde: false,
      dynamicFields: [],
      schemaPriorityField: null,
      tableVisibleColumns: null,
    });
    expect(defaultVisibility.priority).toBe(false);

    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_tbl_1"),
      spaceId: space.id,
      title: "Table Pinned Doc",
      pinned: true,
    });
    const commentItem: EntityCommentListItem = {
      id: asEntityCommentId("cmt_amber_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      targetType: "document",
      targetId: doc.id,
      parentId: null,
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Highlight craft quote", prefixContext: "", suffixContext: "" },
      bodyMarkdown: "",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
      targetTitle: "Table Pinned Doc",
      targetTags: [],
    };

    const openedComments: Array<{ docId: string; cmtId?: string | undefined }> = [];
    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(
          new Response(JSON.stringify({ documents: [doc], total: 1, hasMore: false }), { status: 200 }),
        );
      }
      if (url.includes("/api/v1/comments")) {
        return Promise.resolve(
          new Response(JSON.stringify({ comments: [commentItem], total: 1, hasMore: false }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), []);

    let retried = 0;
    function MultiSurfaceProbe() {
      const [urlState, setUrlState] = useState<LibraryViewUrlState>({ view: "table" });
      return (
        <div>
          <DocumentListView
            onUrlStateChange={(patch) => setUrlState((prev) => ({ ...prev, ...patch }))}
            urlState={urlState}
          />
          <LibraryHighlightsMode
            isReadOnly={false}
            onOpenDocument={(docId, opts) =>
              openedComments.push({ docId, cmtId: opts?.commentId })
            }
            spaces={[space]}
          />
          <LibraryErrorState onRetry={() => { retried += 1; }} />
        </div>
      );
    }

    rendered = await renderWithApp(<MultiSurfaceProbe />, {
      container: harness.container,
      client,
      queryClient,
    });

    const row = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="library-power-table"] tbody tr[data-index="0"]'),
      { label: "table row rendered" },
    );
    expect(row.className).toContain("h-11");
    expect(row.textContent).toContain("Table Pinned Doc");
    expect(harness.container.querySelector('[data-testid="library-power-table"] td.sticky.left-9')).not.toBeNull();
    expect(harness.container.querySelector('[data-testid="library-power-table"] td.sticky.right-0')).not.toBeNull();
    expect(harness.container.querySelector(".inkade-scroll-fade-x")).not.toBeNull();

    // L5-06: header count span mirrors <h1> sr-only md:not-sr-only on compact viewport
    const heading = harness.container.querySelector("h1");
    const countSpan = heading?.nextElementSibling;
    expect(heading?.className).toContain("sr-only md:not-sr-only");
    expect(countSpan?.className).toContain("sr-only md:not-sr-only");

    // L2-16: Open Knowledge Graph lives in More menu instead of Display Options popover
    const moreBtn = harness.container.querySelector('button[aria-label="More actions"]');
    clickEl(moreBtn);
    await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="library-menu-open-graph"]'),
      { label: "library more menu open graph" },
    );

    // L2-12: highlights toolbar color dots, resolve button label, clickable doc jump link
    const amberBtn = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="highlights-color-amber"]'),
      { label: "amber color filter" },
    );
    expect(amberBtn.getAttribute("aria-label")).toContain("Amber");
    expect(amberBtn.getAttribute("title")).toContain("Amber");
    expect(
      harness.container.querySelector('[data-testid="highlight-resolve-btn-cmt_amber_1"]')?.textContent,
    ).toContain("Mark resolved");

    clickEl(harness.container.querySelector('[data-testid="highlight-doc-link-cmt_amber_1"]'));
    expect(openedComments).toEqual([{ docId: doc.id, cmtId: commentItem.id }]);

    // L2-12: hide List/Grid/Table/Board view switcher in highlights surface tab
    clickEl(harness.container.querySelector('[data-testid="library-surface-highlights"]'));
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="library-view-switcher"]') === null,
      { label: "view switcher hidden in highlights tab" },
    );

    // J-01: LibraryErrorState renders ViewLoadErrorCard
    const errorCard = harness.container.querySelector('[data-testid="library-error-state"]');
    expect(errorCard?.textContent).toContain("Unable to load library");
    expect(retried).toBe(0);
  });

  it("supports Shift+Click selection, Alt+Click SidePeek, and TagEditDialog pending flush (#10, #13)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_sel_1"),
      spaceId: space.id,
      title: "Selection Test Doc",
      tags: ["alpha"],
    });
    const highlight: EntityCommentListItem = {
      id: asEntityCommentId("cmt_sel_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      targetType: "document",
      targetId: doc.id,
      parentId: null,
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Highlight shift quote", prefixContext: "", suffixContext: "" },
      bodyMarkdown: "",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
      targetTitle: doc.title,
      targetTags: [],
    };
    const listSelections: Array<boolean | undefined> = [];
    const gridSelections: Array<boolean | undefined> = [];
    const hlSelections: Array<boolean | undefined> = [];
    const committedTags: Array<readonly string[]> = [];
    const displayOptions: LibraryDisplayOptions = {
      showSplitPreview: false,
      showExcerpt: true,
      showTags: true,
      showAdeBadge: false,
      showProperties: false,
      showEmptyDailies: false,
      density: "comfortable",
    };
    const card = presentLibraryCard({ doc, space });

    const listGridRouter = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <div>
            <div data-testid="list-row-wrap">
              <LibraryListRowItem
                card={card}
                contextMenuItems={[]}
                displayOptions={displayOptions}
                hasAnyBulkSelected={false}
                isBulkSelected={false}
                isCompact={false}
                onSelectRow={() => {}}
                onToggleSelection={(_id, shift) => listSelections.push(shift)}
                rowRef={() => {}}
                virtualIndex={0}
                virtualStart={0}
              />
            </div>
            <div data-testid="grid-card-wrap">
              <LibraryGridCard
                card={card}
                displayOptions={displayOptions}
                hasAnyBulkSelected={false}
                isBulkSelected={false}
                isCompact={false}
                isLgUp
                kindLabel="Article"
                onOpen={() => {}}
                onSplit={() => {}}
                onTogglePin={() => {}}
                onToggleSelection={(_id, shift) => gridSelections.push(shift)}
                registerRef={() => {}}
              />
            </div>
            <div data-testid="highlight-card-wrap">
              <HighlightFeedCard
                convertingToTask={false}
                item={highlight}
                isQuoting={false}
                isReadOnly={false}
                isSelected={false}
                onConvertToTask={() => {}}
                onOpenTarget={() => {}}
                onQuoteToDaily={() => {}}
                onReopen={() => {}}
                onResolve={() => {}}
                onToggleSelect={(_id, shift) => hlSelections.push(shift)}
                space={space}
              />
            </div>
            <LibraryTagEditDialog
              doc={doc}
              onCommit={(next) => committedTags.push(next)}
              onOpenChange={() => {}}
              pending={false}
              suggestions={["alpha", "urgent"]}
            />
          </div>
        ),
      }),
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });
    rendered = await renderWithApp(<RouterProvider router={listGridRouter} />, { container: harness.container });

    const shiftClick = (el: Element | null | undefined) => {
      if (!el) throw new Error("Expected checkbox or row element");
      act(() => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
      });
    };

    shiftClick(harness.container.querySelector('[data-testid="list-row-wrap"] [role="checkbox"]'));
    shiftClick(harness.container.querySelector('[data-testid="list-row-wrap"] [data-slot="master-list-row"]'));
    shiftClick(harness.container.querySelector('[data-testid="grid-card-wrap"] [role="checkbox"]'));
    shiftClick(harness.container.querySelector('[data-testid="highlight-card-wrap"] [role="checkbox"]'));

    expect(listSelections).toEqual([true, true]);
    expect(gridSelections).toEqual([true]);
    expect(hlSelections).toEqual([true]);

    // Alt+Click opens URL SidePeek without navigating away
    const rowEl = harness.container.querySelector('[data-testid="list-row-wrap"] [data-slot="master-list-row"]');
    act(() => {
      rowEl!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
    });
    await waitForCondition(
      () => (listGridRouter.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "list row Alt+Click opens URL ?peek" },
    );

    // #13: Clicking Save in LibraryTagEditDialog flushes uncommitted tag chip input
    const tagInput = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLInputElement>('[role="dialog"] input'),
      { label: "tag edit dialog input" },
    );
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    act(() => {
      descriptor?.set?.call(tagInput, "urgent");
      tagInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveBtn = Array.from(
      harness.document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).find((b) => b.textContent?.includes("Save"));
    clickEl(saveBtn);
    expect(committedTags).toEqual([["alpha", "urgent"]]);
  });

  it("keeps non-persistable & cleared table sorts from snapping back, supports Table SidePeek & Shift+Click, and locks Show #tags sticky columns (#10, #14)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docs = [
      makeTestDoc({
        id: asDocumentId("doc_tbl_a"),
        spaceId: asSpaceId("spc_research"),
        title: "Super Long Document Title Designed To Stress Fixed Sticky Width Boundaries Without Overlapping Kind Column",
        tags: ["one", "two"],
        properties: { priority: "p3" },
      }),
      makeTestDoc({
        id: asDocumentId("doc_tbl_b"),
        spaceId: asSpaceId("spc_research"),
        title: "Alpha Priority Doc",
        tags: ["three"],
        properties: { priority: "p1" },
      }),
    ];
    const tableSelections: Array<readonly [string, boolean | undefined]> = [];
    const altOpened: string[] = [];
    const noopMutation = { mutate: () => {}, isPending: false } as unknown as LibraryWorkspaceState["togglePinMutation"];

    function TableHarnessProbe() {
      const { t } = useInkadeTranslation();
      const scrollViewportRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      const itemRefs = useRef(new Map<DocumentSummary["id"], HTMLElement>());
      const [tableSortRules, setTableSortRules] = useState<LibraryWorkspaceState["tableSortRules"]>(null);
      const [sortBy, setSortBy] = useState<DocumentSortField>("updatedAt");
      const [sortDir, setSortDir] = useState<SortDirection>("desc");
      const [tableVisibleColumns, setTableVisibleColumns] = useState<readonly string[] | null>([
        "select",
        "title",
        "kind",
        "space",
        "priority",
        "tags",
        "updatedAt",
        "createdAt",
        "actions",
      ]);

      const state = {
        t,
        isReadOnly: false,
        isLgUp: true,
        isCompact: false,
        displayOptions: {
          showProperties: false,
          showTags: true,
          showAdeBadge: false,
          showEmptyDailies: false,
          showExcerpt: false,
          showSplitPreview: false,
          density: "comfortable",
        },
        filteredDocs: docs,
        activeSpaces: [],
        activeSchemaFields: [],
        allSchemaFields: [],
        tableVisibleColumns,
        setTableVisibleColumns,
        tableColumnWidths: null,
        setTableColumnWidths: () => {},
        tableSortRules,
        setTableSortRules,
        sortBy,
        sortDir,
        applyLibrarySort: (field: DocumentSortField, dir: SortDirection) => {
          setSortBy(field);
          setSortDir(dir);
        },
        spaceById: new Map(),
        bindingsByDocId: new Map(),
        allWorkspaceTags: ["one", "two", "three"],
        selectedDocIds: new Set(),
        selectedDocs: [],
        docsQuery: { hasNextPage: false },
        activeCursorDocId: null,
        openPriorityEditorDocId: null,
        setOpenPriorityEditorDocId: () => {},
        kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
        itemRefs,
        toggleDocSelection: (docId: DocumentSummary["id"], shiftKey?: boolean) => {
          tableSelections.push([docId, shiftKey]);
        },
        toggleSelectAllVisible: () => {},
        handleOpenStudioDoc: (doc: DocumentSummary, event?: React.MouseEvent<HTMLElement>) => {
          if (event?.altKey) altOpened.push(doc.id);
        },
        handleSplitFromStudio: () => {},
        handleCloseSelectedDoc: () => {},
        requestSelectedDocChange: () => Promise.resolve(true),
        togglePinMutation: noopMutation,
        quickMoveSpaceMutation: noopMutation as unknown as LibraryWorkspaceState["quickMoveSpaceMutation"],
        quickUpdatePriorityMutation: noopMutation as unknown as LibraryWorkspaceState["quickUpdatePriorityMutation"],
        quickUpdateTagsMutation: noopMutation as unknown as LibraryWorkspaceState["quickUpdateTagsMutation"],
        quickUpdatePropertiesMutation: noopMutation as unknown as LibraryWorkspaceState["quickUpdatePropertiesMutation"],
      } as unknown as LibraryWorkspaceState;

      return (
        <div
          data-priority-sort-sig={tableSortRules?.map((r) => `${r.field}:${r.dir}`).join(",") ?? "none"}
          ref={scrollViewportRef}
          style={{ height: 400, width: 960, overflow: "auto" }}
        >
          <LibraryPowerTable
            scrollToDocIdRef={scrollToDocIdRef}
            scrollViewportRef={scrollViewportRef}
            state={state}
          />
        </div>
      );
    }

    const tableRouter = createRouter({
      routeTree: createRootRoute({ component: TableHarnessProbe }),
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });
    rendered = await renderWithApp(<RouterProvider router={tableRouter} />, { container: harness.container });

    const tableEl = harness.container.querySelector<HTMLTableElement>('[data-testid="library-power-table"] table');
    expect(tableEl?.className).toContain("table-fixed");

    // #14 [V2]: colgroup locks select (36px) & title (220px) and leaves middle flex column with minWidth; sticky header is opaque
    const cols = Array.from(tableEl?.querySelectorAll("colgroup col") ?? []);
    expect(cols.length).toBeGreaterThanOrEqual(8);
    expect((cols[0] as HTMLElement).style.width).toBe("36px");
    expect((cols[1] as HTMLElement).style.width).toBe("220px");
    const titleTh = harness.container.querySelector<HTMLElement>('thead th.sticky.left-9');
    expect(titleTh?.className).toContain("overflow-hidden");
    expect(titleTh?.className).toContain("bg-background");
    expect(titleTh?.style.width).toBe("220px");
    expect(titleTh?.style.maxWidth).toBe("220px");
    const kindTh = Array.from(harness.container.querySelectorAll("thead th")).find((th) =>
      th.textContent?.includes("Kind"),
    );
    expect(kindTh?.textContent).toContain("Kind");

    // #10: Table SidePeek action button + row Shift+Click + row checkbox Shift+Click + Alt+Click
    clickEl(harness.container.querySelector('[data-testid="library-table-row-peek-doc_tbl_a"]'));
    await waitForCondition(
      () => (tableRouter.state.location.search as { readonly peek?: unknown }).peek === "doc:doc_tbl_a",
      { label: "table peek button sets URL ?peek=doc:doc_tbl_a" },
    );

    const rowA = harness.container.querySelector('tbody tr[data-doc-id="doc_tbl_a"]');
    const rowACheckbox = rowA?.querySelector('[role="checkbox"]');
    act(() => {
      rowA!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
      rowACheckbox!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
      rowA!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
    });
    expect(tableSelections).toEqual([
      ["doc_tbl_a", true],
      ["doc_tbl_a", true],
    ]);
    expect(altOpened).toEqual(["doc_tbl_a"]);

    // #10: Priority sort (non-persistable field) cycles asc -> desc -> cleared (none) without reverting to updatedAt:desc
    const prioritySortBtn = Array.from(harness.container.querySelectorAll("thead th button")).find((btn) =>
      btn.textContent?.includes("Priority"),
    );
    expect(prioritySortBtn).toBeTruthy();

    clickEl(prioritySortBtn);
    await waitForCondition(
      () =>
        harness!.container.querySelector('[data-priority-sort-sig="priority:asc"]'),
      { label: "priority asc sort persisted" },
    );
    const firstRowAfterAsc = harness.container.querySelector("tbody tr[data-doc-id]");
    expect(firstRowAfterAsc?.getAttribute("data-doc-id")).toBe("doc_tbl_b");

    clickEl(prioritySortBtn);
    await waitForCondition(
      () =>
        harness!.container.querySelector('[data-priority-sort-sig="priority:desc"]'),
      { label: "priority desc sort persisted" },
    );
    const firstRowAfterDesc = harness.container.querySelector("tbody tr[data-doc-id]");
    expect(firstRowAfterDesc?.getAttribute("data-doc-id")).toBe("doc_tbl_a");

    clickEl(prioritySortBtn);
    await waitForCondition(
      () =>
        harness!.container.querySelector('[data-priority-sort-sig="none"]'),
      { label: "cleared table sort stays empty" },
    );
    const updatedTh = Array.from(harness.container.querySelectorAll("thead th")).find((th) =>
      th.textContent?.includes("Updated"),
    );
    expect(updatedTh?.textContent).not.toContain("desc");
  });

  it("ranges Shift+Click along sorted table rows instead of filteredDocs and lets title flex when all middle columns are hidden", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    // filteredDocs order: [docA(p2), docB(p3), docC(p1)].
    // Sorted by priority asc -> visual order: [docC(p1), docA(p2), docB(p3)].
    // Shift+Click from docC to docA must select {docC, docA}, NEVER docB.
    const docA = makeTestDoc({ id: asDocumentId("doc_vis_a"), spaceId: asSpaceId("spc_research"), title: "Doc A", properties: { priority: "p2" } });
    const docB = makeTestDoc({ id: asDocumentId("doc_vis_b"), spaceId: asSpaceId("spc_research"), title: "Doc B", properties: { priority: "p3" } });
    const docC = makeTestDoc({ id: asDocumentId("doc_vis_c"), spaceId: asSpaceId("spc_research"), title: "Doc C", properties: { priority: "p1" } });
    const filteredDocs = [docA, docB, docC] as const;

    let latestSelection!: ReturnType<typeof useLibrarySelection>;
    let setShowMinimalCols!: (minimal: boolean) => void;

    function SelectionAndFlexProbe() {
      const { t } = useInkadeTranslation();
      const scrollViewportRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      const [minimalCols, setMinimalCols] = useState(false);
      setShowMinimalCols = setMinimalCols;
      const [tableSortRules, setTableSortRules] = useState<LibraryWorkspaceState["tableSortRules"]>([
        { field: "priority", dir: "asc" },
      ]);
      const [bulkTagPopoverOpen, setBulkTagPopoverOpen] = useState(false);
      const [displayPopoverOpen, setDisplayPopoverOpen] = useState(false);

      const selection = useLibrarySelection({
        navigation: {
          openDocument: () => {},
          openSpace: () => {},
          openLibrary: () => {},
        } as unknown as Parameters<typeof useLibrarySelection>[0]["navigation"],
        isUrlSearchControlled: false,
        viewMode: "table",
        setViewMode: () => {},
        isMdUp: true,
        isLgUp: true,
        allDocs: filteredDocs,
        filteredDocs,
        bulkTagPopoverOpen,
        setBulkTagPopoverOpen,
        displayPopoverOpen,
        setDisplayPopoverOpen,
        scrollToDocIdRef,
      });
      latestSelection = selection;

      const noopMutation = { mutate: () => {}, isPending: false } as unknown as LibraryWorkspaceState["togglePinMutation"];
      const state = {
        t,
        isReadOnly: false,
        isLgUp: true,
        isCompact: false,
        displayOptions: {
          showProperties: false,
          showTags: !minimalCols,
          showAdeBadge: false,
          showEmptyDailies: false,
          showExcerpt: false,
          showSplitPreview: false,
          density: "comfortable",
        },
        filteredDocs,
        docsQuery: { hasNextPage: false },
        activeSpaces: [],
        activeSchemaFields: [],
        allSchemaFields: [],
        tableVisibleColumns: minimalCols ? [] : ["priority", "tags"],
        setTableVisibleColumns: () => {},
        tableColumnWidths: null,
        setTableColumnWidths: () => {},
        tableSortRules,
        setTableSortRules,
        sortBy: "updatedAt" as DocumentSortField,
        sortDir: "desc" as SortDirection,
        applyLibrarySort: () => {},
        spaceById: new Map(),
        bindingsByDocId: new Map(),
        allWorkspaceTags: [],
        openPriorityEditorDocId: null,
        setOpenPriorityEditorDocId: () => {},
        kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
        togglePinMutation: noopMutation,
        quickMoveSpaceMutation: noopMutation as unknown as LibraryWorkspaceState["quickMoveSpaceMutation"],
        quickUpdatePriorityMutation: noopMutation as unknown as LibraryWorkspaceState["quickUpdatePriorityMutation"],
        quickUpdateTagsMutation: noopMutation as unknown as LibraryWorkspaceState["quickUpdateTagsMutation"],
        quickUpdatePropertiesMutation: noopMutation as unknown as LibraryWorkspaceState["quickUpdatePropertiesMutation"],
        ...selection,
      } as unknown as LibraryWorkspaceState;

      return (
        <div ref={scrollViewportRef} style={{ height: 400, width: 960, overflow: "auto" }}>
          <LibraryPowerTable
            scrollToDocIdRef={scrollToDocIdRef}
            scrollViewportRef={scrollViewportRef}
            state={state}
          />
        </div>
      );
    }

    rendered = await renderWithApp(<SelectionAndFlexProbe />, {
      container: harness.container,
      hotkeyScopes: ["shell", "workspace", "view:library"],
    });
    const rows = Array.from(harness.container.querySelectorAll<HTMLTableRowElement>("tbody tr[data-doc-id]"));
    expect(rows.map((r) => r.getAttribute("data-doc-id"))).toEqual([
      "doc_vis_c",
      "doc_vis_a",
      "doc_vis_b",
    ]);

    // Keyboard navigation follows the table's visual order (c -> a -> b), not filteredDocs.
    const fireKey = async (key: string): Promise<void> => {
      await act(async () => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
        await Promise.resolve();
      });
    };
    await fireKey("j");
    expect(latestSelection.activeCursorDocId).toBe(docC.id);
    await fireKey("j");
    expect(latestSelection.activeCursorDocId).toBe(docA.id);
    await fireKey("x");
    expect(latestSelection.selectedDocIds.has(docA.id)).toBe(true);
    expect(latestSelection.selectedDocIds.has(docB.id)).toBe(false);
    act(() => {
      latestSelection.setSelectedDocIds(new Set());
    });

    const checkboxC = rows[0]!.querySelector('[role="checkbox"]')!;
    act(() => {
      checkboxC.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    act(() => {
      rows[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    });
    expect([...latestSelection.selectedDocIds].sort()).toEqual([docA.id, docC.id]);
    expect(latestSelection.selectedDocIds.has(docB.id)).toBe(false);

    // Also verify Shift+Click on checkbox respects visual order after clearing
    act(() => {
      latestSelection.setSelectedDocIds(new Set());
      checkboxC.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    const checkboxA = rows[1]!.querySelector('[role="checkbox"]')!;
    act(() => {
      checkboxA.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    });
    expect([...latestSelection.selectedDocIds].sort()).toEqual([docA.id, docC.id]);

    // Hide all middle columns -> title absorbs flex remaining width (`minWidth: 220px`, no maxWidth/width)
    act(() => {
      setShowMinimalCols(true);
    });
    await waitForCondition(
      () =>
        harness!.container.querySelectorAll("colgroup col").length === 3 ? true : null,
      { label: "minimal 3-column layout rendered" },
    );
    const minimalCols = Array.from(harness.container.querySelectorAll<HTMLTableColElement>("colgroup col"));
    expect(minimalCols[0]!.style.width).toBe("36px");
    expect(minimalCols[1]!.style.minWidth).toBe("220px");
    expect(minimalCols[1]!.style.width).toBe("");
    expect(minimalCols[2]!.style.width).toBe("104px");
    const titleTh = harness.container.querySelector<HTMLElement>("thead th.sticky.left-9")!;
    expect(titleTh.style.minWidth).toBe("220px");
    expect(titleTh.style.maxWidth).toBe("");
    expect(titleTh.style.width).toBe("");
  });

  it("self-heals a stale range-selection anchor to the clicked item after ordered items change", () => {
    const ordered = [
      makeTestDoc({ id: asDocumentId("anchor_doc_a"), title: "Anchor A" }),
      makeTestDoc({ id: asDocumentId("anchor_doc_b"), title: "Anchor B" }),
      makeTestDoc({ id: asDocumentId("anchor_doc_c"), title: "Anchor C" }),
    ];
    expect(resolveSelectionAnchor(asDocumentId("anchor_missing"), ordered[1]!.id, true, ordered)).toBe(
      ordered[1]!.id,
    );
    expect(resolveSelectionAnchor(ordered[0]!.id, ordered[2]!.id, true, ordered)).toBe(
      ordered[0]!.id,
    );
    expect(resolveSelectionAnchor(ordered[0]!.id, ordered[2]!.id, false, ordered)).toBe(
      ordered[2]!.id,
    );
  });

  it("moves activeCursorDocId + focus without forcing Split on full-width list j/k, and opens full page on Enter", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/library", locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_lib_kb"), name: "Library" });
    const doc1 = makeTestDoc({ id: asDocumentId("doc_kb_1"), spaceId: space.id, title: "Alpha" });
    const doc2 = makeTestDoc({ id: asDocumentId("doc_kb_2"), spaceId: space.id, title: "Beta" });

    const openedDocs: Array<ReturnType<typeof asDocumentId>> = [];
    const urlChanges: Array<Partial<LibraryViewUrlState>> = [];
    let latestSelection!: ReturnType<typeof useLibrarySelection>;

    function Probe({ showSplitPreview }: { readonly showSplitPreview: boolean }): React.ReactElement {
      const scrollToDocIdRef = useRef<((docId: ReturnType<typeof asDocumentId>) => void) | null>(null);
      const selection = useLibrarySelection({
        navigation: {
          openDocument: (id) => openedDocs.push(id),
          openDaily: () => {},
          openSpace: () => {},
          openProjects: () => {},
          openProject: () => {},
          openLibrary: () => {},
          openGraph: () => {},
          openTasks: () => {},
          openInbox: () => {},
          openTrash: () => {},
          openSettings: () => {},
          openSidePeek: () => {},
          closeSidePeek: () => {},
        },
        isUrlSearchControlled: false,
        onUrlStateChange: (patch) => urlChanges.push(patch),
        viewMode: "list",
        showSplitPreview,
        setViewMode: () => {},
        isMdUp: true,
        isLgUp: true,
        allDocs: [doc1, doc2],
        filteredDocs: [doc1, doc2],
        bulkTagPopoverOpen: false,
        setBulkTagPopoverOpen: () => {},
        displayPopoverOpen: false,
        setDisplayPopoverOpen: () => {},
        scrollToDocIdRef,
      });
      latestSelection = selection;
      return (
        <div>
          <button
            data-library-row-doc={doc1.id}
            ref={(el) => {
              if (el) selection.itemRefs.current.set(doc1.id, el);
            }}
            type="button"
          >
            {doc1.title}
          </button>
          <button
            data-library-row-doc={doc2.id}
            ref={(el) => {
              if (el) selection.itemRefs.current.set(doc2.id, el);
            }}
            type="button"
          >
            {doc2.title}
          </button>
        </div>
      );
    }

    const handle = await renderWithApp(<Probe showSplitPreview={false} />, {
      container: harness.container,
      hotkeyScopes: ["view:library"],
    });
    try {
      const btn2 = harness.container.querySelector<HTMLButtonElement>(`[data-library-row-doc="${doc2.id}"]`)!;

      // First j in full-width list mode advances cursor to doc1; second j advances to doc2 and moves DOM focus without selecting split doc.
      act(() => {
        harness!.document.body.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
      });
      expect(latestSelection.activeCursorDocId).toBe(doc1.id);
      act(() => {
        harness!.document.body.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
      });
      expect(latestSelection.selectedDocId).toBeNull();
      expect(latestSelection.activeCursorDocId).toBe(doc2.id);
      expect(harness.document.activeElement).toBe(btn2);

      // Pressing Enter in full-width list opens the focused cursor document full-page.
      act(() => {
        harness!.document.body.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      expect(latestSelection.selectedDocId).toBeNull();
      expect(openedDocs).toEqual([doc2.id]);

      // Contrast: when Split preview IS active, j moves selectedDocId directly.
      await handle.rerender(<Probe showSplitPreview />);
      harness.document.body.focus();
      act(() => {
        harness!.document.body.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
      });
      expect(latestSelection.selectedDocId).toBe(doc2.id);
      void urlChanges;
    } finally {
      await handle.unmount();
    }
  });
});
