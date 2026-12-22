import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  type TaskRecord,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
  makeTestTask,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { usePreferencesStore } from "../shell/preferences-store.ts";
import { resetPreferencesStoreForTests } from "../shell/preferences-store.test-support.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { LibraryBoardColumn } from "./components/LibraryBoardColumn.tsx";
import { LibraryGridCard } from "./components/LibraryGridCard.tsx";
import { DocumentListView } from "./DocumentListView.tsx";
import { presentLibraryCard } from "./document-presenters.ts";
import { LibraryPowerTable } from "./LibraryPowerTable.tsx";
import type { LibraryDisplayOptions, LibraryViewUrlState } from "./types.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";
import { useTasksBatchAndKeyboard } from "../tasks/hooks/useTasksBatchAndKeyboard.ts";

const DISPLAY_OPTIONS: LibraryDisplayOptions = {
  showExcerpt: true,
  showTags: true,
  showAdeBadge: false,
  showProperties: false,
  showEmptyDailies: false,
  density: "comfortable",
};

const noopMutation = {
  isPending: false,
  mutate: () => undefined,
  mutateAsync: () => Promise.resolve(undefined),
} as unknown as LibraryWorkspaceState["togglePinMutation"];

describe("Library Golden Combo opening matrix & Space isolation", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
    resetPreferencesStoreForTests();
    useWorkspaceShellStore.getState().resetTransientNavigationState();
  });

  it("opens SidePeek on Space with stopPropagation across Grid/Board/Table cards and preserves native checkbox/button activation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_lib_space"), name: "Library Space" });
    const gridDoc = makeTestDoc({ id: asDocumentId("doc_grid_space"), spaceId: space.id, title: "Grid Space" });
    const boardDoc = makeTestDoc({ id: asDocumentId("doc_board_space"), spaceId: space.id, title: "Board Space" });
    const tableDoc = makeTestDoc({ id: asDocumentId("doc_table_space"), spaceId: space.id, title: "Table Space" });
    const gridCard = presentLibraryCard({ doc: gridDoc, space });

    let gridOpenCalls = 0;
    let boardOpenCalls = 0;
    let tableOpenCalls = 0;
    let outerParentSpaceCount = 0;

    function SpaceCardsProbe() {
      const scrollViewportRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: typeof tableDoc.id) => void) | null>(null);
      const itemRefs = useRef(new Map<typeof tableDoc.id, HTMLElement>());
      const tableState = {
        t: (k: string) => k,
        isReadOnly: false,
        isLgUp: true,
        isCompact: false,
        displayOptions: DISPLAY_OPTIONS,
        filteredDocs: [tableDoc],
        activeSpaces: [space],
        activeSchemaFields: [],
        allSchemaFields: [],
        tableVisibleColumns: ["select", "title", "actions"],
        setTableVisibleColumns: () => {},
        tableColumnWidths: null,
        setTableColumnWidths: () => {},
        tableSortRules: null,
        setTableSortRules: () => {},
        sortBy: "updatedAt",
        sortDir: "desc",
        applyLibrarySort: () => {},
        spaceById: new Map([[space.id, space]]),
        bindingsByDocId: new Map(),
        allWorkspaceTags: [],
        selectedDocIds: new Set(),
        selectedDocs: [],
        docsQuery: { hasNextPage: false },
        activeCursorDocId: null,
        openPriorityEditorDocId: null,
        setOpenPriorityEditorDocId: () => {},
        kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
        itemRefs,
        toggleDocSelection: () => {},
        toggleSelectAllVisible: () => {},
        handleOpenStudioDoc: () => {
          tableOpenCalls += 1;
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
          onKeyDown={(e) => {
            if (e.key === " ") outerParentSpaceCount += 1;
          }}
        >
          <div data-testid="grid-wrap">
            <LibraryGridCard
              card={gridCard}
              displayOptions={DISPLAY_OPTIONS}
              hasAnyBulkSelected={false}
              isBulkSelected={false}
              isCompact={false}
              isLgUp
              kindLabel="Article"
              onOpen={() => {
                gridOpenCalls += 1;
              }}
              onSplit={() => {}}
              onTogglePin={() => {}}
              onToggleSelection={() => {}}
              registerRef={() => {}}
            />
          </div>
          <div data-testid="board-wrap">
            <LibraryBoardColumn
              bindingsByDocId={new Map()}
              buildMenuItems={() => []}
              cardSchemaFields={[]}
              column={{ key: space.id, value: space.id, label: space.name }}
              displayOptions={DISPLAY_OPTIONS}
              docs={[boardDoc]}
              groupFieldKey="__space__"
              isCompact={false}
              onMoveDoc={() => {}}
              onOpenDoc={() => {
                boardOpenCalls += 1;
              }}
              readOnly={false}
              spaceById={new Map([[space.id, space]])}
            />
          </div>
          <div ref={scrollViewportRef} style={{ height: 300, width: 800, overflow: "auto" }}>
            <LibraryPowerTable
              scrollToDocIdRef={scrollToDocIdRef}
              scrollViewportRef={scrollViewportRef}
              state={tableState}
            />
          </div>
        </div>
      );
    }

    const router = createRouter({
      routeTree: createRootRoute({ component: SpaceCardsProbe }),
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });

    const pressSpace = (el: Element | null) => {
      if (!el) throw new Error("Expected element for Space key");
      act(() => {
        el.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
      });
    };

    // Child checkbox Space must NOT open SidePeek
    pressSpace(harness.container.querySelector('[data-testid="grid-wrap"] [role="checkbox"]'));
    pressSpace(harness.container.querySelector('[data-testid="library-power-table"] tbody tr [role="checkbox"]'));
    expect((router.state.location.search as { readonly peek?: unknown }).peek).toBeUndefined();

    // Focused Grid card Space opens SidePeek and stops propagation
    const gridEl = harness.container.querySelector(`[data-testid="grid-wrap"] [data-doc-id="${gridDoc.id}"]`);
    pressSpace(gridEl);
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${gridDoc.id}`,
      { label: "Space on Grid card opens SidePeek" },
    );
    expect(gridOpenCalls).toBe(0);
    expect(outerParentSpaceCount).toBe(2); // only the 2 checkbox presses bubbled, not gridEl Space

    // Focused Board card Space opens SidePeek and stops propagation
    const boardEl = harness.container.querySelector(`[data-testid="board-card-${boardDoc.id}"]`);
    pressSpace(boardEl);
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${boardDoc.id}`,
      { label: "Space on Board card opens SidePeek" },
    );
    expect(boardOpenCalls).toBe(0);
    expect(outerParentSpaceCount).toBe(2);

    // Focused Table row Space opens SidePeek and stops propagation
    const tableRowEl = harness.container.querySelector(
      `[data-testid="library-power-table"] tbody tr[data-doc-id="${tableDoc.id}"]`,
    );
    pressSpace(tableRowEl);
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${tableDoc.id}`,
      { label: "Space on Table row opens SidePeek" },
    );
    expect(tableOpenCalls).toBe(0);
    expect(outerParentSpaceCount).toBe(2);
  });

  it("persists ViewDisplayPopover cardOpenMode and switches Library Board card primary click from Full Page to Side Peek", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.scrollTo = () => {};
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_board_mode"), name: "Mode Space" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_board_mode_1"),
      spaceId: space.id,
      title: "Kanban Golden Card",
    });

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.documents.list = () => Promise.resolve([doc]);
    client.documents.listPage = () =>
      Promise.resolve({ documents: [doc], total: 1, hasMore: false , nextCursor: null });
    client.propertySchemas.list = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.savedViews.list = () => Promise.resolve([]);

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.infiniteDocuments({}), {
      pages: [[doc]],
      pageParams: [0],
    });
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), []);

    function BoardProbe() {
      const [urlState, setUrlState] = useState<LibraryViewUrlState>({ view: "board" });
      return (
        <DocumentListView
          onUrlStateChange={(patch) => setUrlState((prev) => ({ ...prev, ...patch }))}
          urlState={urlState}
        />
      );
    }

    const rootRoute = createRootRoute();
    const libRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/library",
      component: BoardProbe,
    });
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: () => <div data-testid="full-doc-opened" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([libRoute, docRoute]),
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    // Open ViewDisplayPopover and switch cardOpenMode -> peek
    const displayTrigger = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="view-display-trigger"]'),
      { label: "display options trigger rendered" },
    );
    act(() => {
      displayTrigger.click();
    });
    const peekModeBtn = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="view-display-card-open-mode-peek"]'),
      { label: "cardOpenMode peek option rendered in ViewDisplayPopover" },
    );
    act(() => {
      peekModeBtn.click();
    });
    expect(usePreferencesStore.getState().cardOpenMode).toBe("peek");

    // Primary click on board card now opens URL SidePeek while staying on /library
    const boardCard = await waitForCondition(
      () => harness!.container.querySelector<HTMLElement>(`[data-testid="board-card-${doc.id}"]`),
      { label: "board card rendered" },
    );
    act(() => {
      boardCard.click();
    });
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "Board card primary click opens SidePeek when cardOpenMode is peek" },
    );
    expect(router.state.location.pathname).toBe("/library");

    // Switch back to Full Page -> primary click navigates to /docs/<id>
    act(() => {
      usePreferencesStore.getState().setCardOpenMode("full");
    });
    await waitForCondition(
      () => usePreferencesStore.getState().cardOpenMode === "full",
      { label: "cardOpenMode reset to full" },
    );
    act(() => {
      boardCard.click();
    });
    await waitForCondition(
      () => router.state.location.pathname === `/docs/${doc.id}`,
      { label: "Board card primary click opens Full Page when cardOpenMode is full" },
    );
  });

  it("keeps Tasks Space key strictly bound to task completion without opening SidePeek", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const completedCalls: Array<{ readonly id: string; readonly completed: boolean }> = [];
    const task: TaskRecord = makeTestTask({
      id: asTaskId("tsk_iso_1"),
      spaceId: asSpaceId("spc_tasks"),
      title: "Space toggles task only",
      statusId: asWorkflowStateId("wfs_todo"),
    });

    function TasksKeyboardProbe() {
      const containerRef = useRef<HTMLDivElement | null>(null);
      const rowRefs = useRef(new Map<typeof task.id, HTMLDivElement>());
      const scrollToTaskIdRef = useRef<((taskId: typeof task.id) => void) | null>(null);
      useTasksBatchAndKeyboard({
        isReadOnly: false,
        keyboardEnabled: true,
        allTasks: [task],
        visibleOrderedTasks: [task],
        dispatchTarget: null,
        whenOpenTaskId: null,
        selectedTaskId: task.id,
        setSelectedTaskId: () => {},
        selectedBatchIds: new Set(),
        setSelectedBatchIds: () => {},
        detailTaskId: null,
        clearBatchSelection: () => {},
        rowRefs,
        scrollToTaskIdRef,
        setDispatchTarget: () => {},
        onOpenQuickAdd: () => {},
        setWhenOpenTaskId: () => {},
        onToggleComplete: (t, next) => completedCalls.push({ id: t.id, completed: next }),
        onJumpToContext: () => {},
        onOpenDetail: () => {},
      });
      return <div ref={containerRef} data-testid="tasks-surface" />;
    }

    const router = createRouter({
      routeTree: createRootRoute({ component: TasksKeyboardProbe }),
      history: createMemoryHistory({ initialEntries: ["/tasks"] }),
    });
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      hotkeyScopes: ["shell", "workspace", "view:tasks"],
    });

    act(() => {
      harness!.document.body.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
      );
    });
    expect(completedCalls).toEqual([{ id: task.id, completed: true }]);
    expect((router.state.location.search as { readonly peek?: unknown }).peek).toBeUndefined();
  });
});
