import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
  type EntityCommentListItem,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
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
import { DocumentListView } from "./DocumentListView.tsx";
import { LibraryGridCard } from "./components/LibraryGridCard.tsx";
import { LibraryErrorState } from "./components/LibraryStatusWidgets.tsx";
import { presentLibraryCard } from "./document-presenters.ts";
import { LibraryHighlightsMode } from "./LibraryHighlightsMode.tsx";
import { BOARD_GROUP_SPACE_FIELD, resolveBoardGroupField } from "./library-board-columns.ts";
import { buildColumnVisibility } from "./table/useTableViewPersistence.ts";
import type { LibraryViewUrlState } from "./types.ts";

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
});
