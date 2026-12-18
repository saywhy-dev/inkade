import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, type DocumentId } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useRef } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestDoc } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { useAppNavigation } from "../shell/navigation.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { LibraryStudioContentPane } from "./components/LibraryStudioContentPane.tsx";
import { LibraryGridCard } from "./components/LibraryGridCard.tsx";
import { presentLibraryCard } from "./document-presenters.ts";
import { RowActionsCell } from "./table/row-cells.tsx";
import type { LibraryDisplayOptions } from "./types.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

const DISPLAY_OPTIONS: LibraryDisplayOptions = {
  showSplitPreview: true,
  showExcerpt: true,
  showTags: true,
  showAdeBadge: true,
  showProperties: false,
  showEmptyDailies: false,
  density: "comfortable",
};

describe("Wave 3A library zero-width actions and table overflow fade", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    useWorkspaceShellStore.getState().clearPeekStack();
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("reserves a flex slot for grid card hover actions without overlapping titles and keeps pinned pins visible", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const doc = makeTestDoc({
      id: asDocumentId("doc_grid_overlay"),
      title: "Grid card title takes the full header width",
    });
    rendered = await renderWithApp(
      <LibraryGridCard
        card={presentLibraryCard({ doc, space: undefined })}
        displayOptions={DISPLAY_OPTIONS}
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
      { container: dom.container },
    );
    const heading = dom.container.querySelector<HTMLHeadingElement>("h2");
    expect(heading).not.toBeNull();
    expect(heading?.className).toContain("flex-1");
    expect(heading?.className).not.toContain("pr-7");
    const header = heading?.parentElement?.parentElement;
    const actions = header?.children[1] as HTMLElement | undefined;
    expect(actions?.className).not.toContain("absolute");
    expect(actions?.className).toContain("shrink-0");
    const peek = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="library-grid-card-peek-doc_grid_overlay"]',
    );
    expect(peek?.className).toContain("pointer-events-none");
    expect(peek?.className).toContain("opacity-0");
    expect(peek?.className).toContain("group-hover:pointer-events-auto");
    expect(peek?.className).toContain("[@media(hover:none)]:opacity-100");
  });

  it("shows pinned grid card pin persistently in its dedicated header slot", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const doc = makeTestDoc({
      id: asDocumentId("doc_grid_pinned"),
      title: "Pinned card",
      pinned: true,
    });
    rendered = await renderWithApp(
      <LibraryGridCard
        card={presentLibraryCard({ doc, space: undefined })}
        displayOptions={DISPLAY_OPTIONS}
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
      { container: dom.container },
    );
    const heading = dom.container.querySelector<HTMLHeadingElement>("h2");
    expect(heading?.className).not.toContain("pr-7");
    const pinButton = dom.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Unpin"]',
    );
    expect(pinButton).not.toBeNull();
    expect(pinButton?.className).not.toContain("opacity-0");
  });

  it("overlays table row actions in a hover cluster while keeping the Open action callable at rest", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const doc = makeTestDoc({ id: asDocumentId("doc_row_overlay") });
    let opened = false;
    function RowActionsProbe() {
      const navigation = useAppNavigation();
      return (
        <RowActionsCell
          doc={doc}
          isLgUp
          onOpen={() => {
            opened = true;
          }}
          onSidePeek={() => {
            navigation.openSidePeek(doc.id);
          }}
          onSplit={() => undefined}
          onTogglePin={() => undefined}
        />
      );
    }
    const router = createRouter({
      routeTree: createRootRoute({ component: RowActionsProbe }),
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: dom.container,
    });
    const peek = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="library-table-row-peek-doc_row_overlay"]',
    );
    expect(peek).not.toBeNull();
    const overlay = peek?.parentElement;
    expect(overlay?.className).toContain("absolute");
    expect(overlay?.className).toContain("opacity-0");
    expect(overlay?.className).toContain("pointer-events-none");
    expect(overlay?.className).toContain("group-hover/row:opacity-100");
    const openButton = Array.from(dom.container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "Open",
    );
    expect(openButton?.className).not.toContain("absolute");
    act(() => {
      openButton?.click();
      peek?.click();
    });
    expect(opened).toBe(true);
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "table row peek opens URL ?peek" },
    );
  });

  it("applies horizontal fade data to the Library table viewport only while it overflows", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;

    function ContentPaneProbe() {
      const studioScrollRef = useRef<HTMLDivElement | null>(null);
      const scrollToDocIdRef = useRef<((docId: DocumentId) => void) | null>(null);
      const state = {
        navigation: { openNewDocument: () => undefined },
        canvasWidth: "fluid",
        viewMode: "table",
        activeSpace: undefined,
        selectedDocs: [],
        displayOptions: DISPLAY_OPTIONS,
        kindFilter: "all",
        setKindFilter: () => undefined,
        searchText: "",
        setSearchText: () => undefined,
        tagFilter: null,
        setTagFilter: () => undefined,
        pinnedOnly: false,
        unreadOnly: false,
        kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
        updateDisplayOptions: () => undefined,
        activeSavedView: null,
        hiddenEmptyDailyCount: 0,
        showEmptyDailiesPill: false,
        isReadOnly: false,
        hasExtraFilters: false,
        isSavedViewModified: false,
        handleResetFilters: () => undefined,
        saveViewLayoutMutation: { mutate: () => undefined, isPending: false },
        docsQuery: { isPending: true, isError: false, hasNextPage: false, isFetchingNextPage: false },
        isCompact: false,
        filteredDocs: [],
      } as unknown as LibraryWorkspaceState;
      return (
        <LibraryStudioContentPane
          onOpenSchemaDialog={() => undefined}
          scrollToDocIdRef={scrollToDocIdRef}
          state={state}
          studioScrollRef={studioScrollRef}
        />
      );
    }

    rendered = await renderWithApp(<ContentPaneProbe />, { container: dom.container });
    const viewport = await waitForCondition(
      () =>
        dom.container.querySelector<HTMLElement>(
          '[data-control-ui="scroll-area"][data-slot="viewport"]',
        ),
      { label: "library scroll viewport rendered" },
    );
    expect(viewport.className).toContain("inkade-scroll-fade-x");
    expect(viewport.getAttribute("data-scroll-fade-x")).toBeNull();

    Object.defineProperty(viewport, "scrollWidth", { configurable: true, get: () => 1280 });
    Object.defineProperty(viewport, "clientWidth", { configurable: true, get: () => 720 });
    Object.defineProperty(viewport, "scrollLeft", { configurable: true, writable: true, value: 0 });
    act(() => {
      viewport.dispatchEvent(new dom.window.Event("scroll", { bubbles: true }));
    });
    expect(viewport.getAttribute("data-scroll-fade-x")).toBe("right");

    viewport.scrollLeft = 560;
    act(() => {
      viewport.dispatchEvent(new dom.window.Event("scroll", { bubbles: true }));
    });
    expect(viewport.getAttribute("data-scroll-fade-x")).toBeNull();
  });
});
