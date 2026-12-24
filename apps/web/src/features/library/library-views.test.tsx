import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asSavedViewId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type ArticleDocument,
  type DocumentSummary,
  type EntityCommentListItem,
  type PropertyFieldDefinition,
  type SavedView,
  type Space,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestDoc,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import { DocumentPropertiesGrid } from "../docs/DocumentPropertiesGrid.tsx";
import { useUserPreferences } from "../shell/preferences-store.ts";
import { SpaceSchemaEditor, validateSpaceSchemaDrafts } from "../shell/SpaceSchemaEditor.tsx";
import { LibraryBoardColumn } from "./components/LibraryBoardColumn.tsx";
import { DocumentListView } from "./DocumentListView.tsx";
import type { LibraryViewUrlState } from "./types.ts";

const SAMPLE_SCHEMA_FIELDS: readonly PropertyFieldDefinition[] = [
  {
    key: "status",
    label: "Status",
    type: "select",
    options: [
      { value: "draft", label: "Draft", color: "slate" },
      { value: "done", label: "Done", color: "emerald" },
    ],
    showInTable: true,
    showInCard: true,
    requiredByAgent: true,
  },
  {
    key: "budget",
    label: "Budget",
    type: "number",
    options: [],
    numberFormat: "currency",
    numberUnit: "USD",
    showInTable: true,
    showInCard: true,
    requiredByAgent: false,
  },
  {
    key: "tagsMulti",
    label: "Domains",
    type: "multi_select",
    options: [{ value: "core", label: "Core", color: "indigo" }],
    showInTable: true,
    showInCard: false,
    requiredByAgent: false,
  },
  {
    key: "dueDate",
    label: "Due Date",
    type: "date",
    options: [],
    showInTable: true,
    showInCard: false,
    requiredByAgent: false,
  },
  {
    key: "approved",
    label: "Approved",
    type: "checkbox",
    options: [],
    showInTable: true,
    showInCard: false,
    requiredByAgent: false,
  },
  {
    key: "specUrl",
    label: "Spec URL",
    type: "url",
    options: [],
    showInTable: true,
    showInCard: false,
    requiredByAgent: false,
  },
  {
    key: "relatedDoc",
    label: "Parent RFC",
    type: "relation_doc",
    options: [],
    showInTable: false,
    showInCard: false,
    requiredByAgent: false,
  },
];

function PropertiesProbe() {
  const doc: ArticleDocument = {
    id: asDocumentId("doc_prop_test"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    kind: "article",
    title: "Schema Probe",
    slug: "schema-probe",
    dailyDate: null,
    contentMarkdown: "hello",
    contentText: "hello",
    excerpt: "hello",
    tags: [],
    properties: {
      budget: 2400,
      tagsMulti: ["core"],
      dueDate: "2026-12-01",
      approved: true,
      specUrl: "https://example.com",
      customKey: "customValue",
    },
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-11-25T00:00:00.000Z",
    updatedAt: "2026-11-25T00:00:00.000Z",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    trashGeneration: null,
  };

  return (
    <div className="flex flex-col gap-4">
      <DocumentPropertiesGrid
        addComposerOpen={false}
        doc={doc}
        isReadOnly={false}
        onAddComposerOpenChange={() => {}}
        onUpdateProps={() => {}}
        schemaFields={SAMPLE_SCHEMA_FIELDS}
        workspaceDocs={[]}
      />
    </div>
  );
}

describe("Library views: SpaceSchemaEditor, DocumentPropertiesGrid & interactive Board/Table switching", () => {
  let harness: WebDomHarness | null = null;

  beforeAll(() => {
    initInkadeI18n("en-US");
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("renders SpaceSchemaEditor with typed schema fields and controls", () => {
    initInkadeI18n("en-US");
    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <SpaceSchemaEditor fields={SAMPLE_SCHEMA_FIELDS} onSave={() => {}} />
      </InkadeI18nProvider>,
    );
    expect(html).toContain("space-schema-editor");
    expect(html).toContain("Status");
    expect(html).toContain("Budget");
    expect(html).toContain("Save Schema");
  });

  it("rejects empty labels, empty keys, and duplicate keys in validateSpaceSchemaDrafts", () => {
    const t = ((key: string, params?: Record<string, string>) =>
      params?.key ? `${key}:${params.key}` : key) as unknown as Parameters<
      typeof validateSpaceSchemaDrafts
    >[1];
    const errors = validateSpaceSchemaDrafts(
      [
        { localId: "a", label: "   ", key: "ok" },
        { localId: "b", label: "名称", key: "!!!" },
        { localId: "c", label: "Status", key: "status" },
        { localId: "d", label: "Another", key: "status" },
        { localId: "e", label: "Owner", key: "owner" },
      ],
      t,
    );
    expect(errors).toEqual({
      a: "schema.validationLabelRequired",
      b: "schema.validationKeyRequired",
      d: "schema.validationKeyDuplicate:status",
    });
  });

  it("renders DocumentPropertiesGrid with missing required and populated Space Schema controls while hiding unset optional fields", () => {
    initInkadeI18n("en-US");
    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <PropertiesProbe />
      </InkadeI18nProvider>,
    );
    expect(html).toContain("doc-hero-properties-grid");
    expect(html).toContain("schema-prop-status");
    expect(html).toContain("prop-required-dot-status");
    expect(html).toContain("schema-prop-budget");
    expect(html).toContain("schema-prop-approved");
    expect(html).not.toContain("schema-prop-relatedDoc");
    expect(html).toContain("customKey");
  });

  it("switches DocumentListView interactively between Table and Board with live documents", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space: Space = makeTestSpace({
      id: asSpaceId("spc_research"),
      workspaceId: asWorkspaceId("ws_default"),
      name: "Research",
      slug: "research",
    });
    const docs: DocumentSummary[] = [
      {
        ...makeTestDoc({
          id: asDocumentId("doc_alpha"),
          spaceId: space.id,
          title: "Alpha Draft Spec",
          slug: "alpha-draft-spec",
          excerpt: "Draft excerpt",
        }),
        properties: { status: "draft", budget: 1200 },
      },
      {
        ...makeTestDoc({
          id: asDocumentId("doc_beta"),
          spaceId: space.id,
          title: "Beta Done RFC",
          slug: "beta-done-rfc",
          excerpt: "Done excerpt",
        }),
        properties: { status: "done", budget: 3600 },
      },
    ];

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), [
      {
        id: asEntityPropertySchemaId("eps_space_1"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: space.id,
        entityType: "document",
        scopeType: "space",
        scopeId: space.id,
        fields: SAMPLE_SCHEMA_FIELDS,
        schemaVersion: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ]);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), {
      spaces: [],
      inboxCount: 0,
      attentionThreadsCount: 0,
      runningThreadsCount: 0,
      failedThreadsCount: 0,
      waitingThreadsCount: 0,
      unreadDigestDocsCount: 0,
      failedBriefingsCount: 0,
      tags: [],
      dailyActivity: [],
    });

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
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    function InteractiveLibraryHarness() {
      const [urlState, setUrlState] = useState<LibraryViewUrlState>({ view: "table" });
      return (
        <DocumentListView
          onUrlStateChange={(patch) => setUrlState((prev) => ({ ...prev, ...patch }))}
          urlState={urlState}
        />
      );
    }

    const handle = await renderWithApp(<InteractiveLibraryHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
      await waitForCondition(
        () =>
          container.querySelector("table") !== null &&
          (container.textContent ?? "").includes("Alpha Draft Spec"),
        { label: "initial library table with seeded documents" },
      );

      const findModeBtn = (label: string) =>
        container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

      const tableBtn = findModeBtn("Table");
      const boardBtn = findModeBtn("Board");
      expect(tableBtn).not.toBeNull();
      expect(boardBtn).not.toBeNull();
      expect(tableBtn?.hasAttribute("data-pressed")).toBe(true);
      expect(boardBtn?.hasAttribute("data-pressed")).toBe(false);
      expect(container.textContent).toContain("Alpha Draft Spec");
      expect(container.textContent).toContain("Beta Done RFC");

      // Switch to Board view and verify columns & cards appear while table unmounts
      await act(async () => {
        boardBtn!.click();
        await Promise.resolve();
      });

      await waitForCondition(
        () =>
          container.querySelector("table") === null &&
          container.querySelectorAll('[data-slot="board-lane"]').length >= 2,
        { label: "library board lanes rendered after toggle" },
      );

      expect(findModeBtn("Board")?.hasAttribute("data-pressed")).toBe(true);
      expect(findModeBtn("Table")?.hasAttribute("data-pressed")).toBe(false);
      expect(container.textContent).toContain("Alpha Draft Spec");
      expect(container.textContent).toContain("Beta Done RFC");

      // Board groupBy lives inside unified ViewDisplayPopover (no standalone board toolbar)
      const displayTrigger = container.querySelector<HTMLButtonElement>('[data-testid="view-display-trigger"]')!;
      act(() => {
        displayTrigger.click();
      });
      const groupBySection = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="view-display-group-by"]'),
        { label: "board groupBy section in ViewDisplayPopover" },
      );
      expect(groupBySection.textContent).toContain("Group by");
      act(() => {
        displayTrigger.click();
      });

      // Switch back to Table view
      await act(async () => {
        findModeBtn("Table")!.click();
        await Promise.resolve();
      });
      await waitForCondition(() => container.querySelector("table") !== null, {
        label: "library table restored after toggle back",
      });
      expect(findModeBtn("Table")?.hasAttribute("data-pressed")).toBe(true);
      expect(container.textContent).toContain("Alpha Draft Spec");

      // Bidirectional sort sync between Table column header & ViewDisplayPopover
      const titleHeaderBtn = [...container.querySelectorAll("table thead button")].find((btn) =>
        btn.textContent?.includes("Title"),
      ) as HTMLButtonElement | undefined;
      expect(titleHeaderBtn).toBeDefined();
      act(() => {
        titleHeaderBtn!.click();
      });
      await waitForCondition(() => {
        const firstRowText = container.querySelector("table tbody tr")?.textContent ?? "";
        return firstRowText.includes("Alpha Draft Spec") ? true : null;
      }, { label: "table sorted by title ascending" });

      act(() => {
        displayTrigger.click();
      });
      const sortDirBtn = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="library-sort-dir-toggle"]'),
        { label: "sort direction toggle in ViewDisplayPopover" },
      );
      expect(sortDirBtn.getAttribute("data-value")).toBe("asc");
      act(() => {
        sortDirBtn.click();
      });
      await waitForCondition(() => {
        const firstRowText = container.querySelector("table tbody tr")?.textContent ?? "";
        return firstRowText.includes("Beta Done RFC") ? true : null;
      }, { label: "table reversed to descending from ViewDisplayPopover" });
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("hoists ScrollArea outside max-w-[960px] in full-width list and syncs Highlights/Board/Table toolbar (M4 P0-9, M4-P1-4)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_sync"), name: "Sync Space" });
    const docs: DocumentSummary[] = [
      {
        ...makeTestDoc({
          id: asDocumentId("doc_p3"),
          spaceId: space.id,
          title: "Low Priority Doc",
          excerpt: "Low excerpt",
          tags: ["low"],
        }),
        properties: { priority: "p3" },
      },
      {
        ...makeTestDoc({
          id: asDocumentId("doc_p1"),
          spaceId: space.id,
          title: "High Priority Doc",
          excerpt: "High excerpt",
          tags: ["urgent"],
        }),
        properties: { priority: "p1" },
      },
    ];
    const highlight: EntityCommentListItem = {
      id: asEntityCommentId("cmt_hl_sync_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      targetType: "document",
      targetId: docs[0]!.id,
      parentId: null,
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Synced highlight quote", prefixContext: "", suffixContext: "" },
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
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      deletedAt: null,
      targetTitle: "Low Priority Doc",
      targetTags: [],
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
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
          new Response(JSON.stringify({ comments: [highlight], total: 1, hasMore: false }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    function SyncHarness() {
      const [urlState, setUrlState] = useState<LibraryViewUrlState>({ view: "list" });
      const { preferences, updatePreferences } = useUserPreferences();
      return (
        <div
          data-canvas-width={preferences.layout.workspaceCanvasWidth}
          data-split={String(preferences.library.displayOptions.showSplitPreview)}
        >
          <button
            data-testid="force-full-width-list"
            onClick={() =>
              updatePreferences({
                layout: { workspaceCanvasWidth: "centered" },
                library: {
                  displayOptions: { ...preferences.library.displayOptions, showSplitPreview: false },
                },
              })
            }
            type="button"
          />
          <DocumentListView
            onUrlStateChange={(patch) => setUrlState((prev) => ({ ...prev, ...patch }))}
            urlState={urlState}
          />
        </div>
      );
    }

    const handle = await renderWithApp(<SyncHarness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="force-full-width-list"]')?.click();
      });

      const fullWidthWrapper = await waitForCondition(
        () => container.querySelector<HTMLElement>('[data-testid="library-full-width-list"]'),
        { label: "full width list wrapper" },
      );
      expect(fullWidthWrapper.className).toContain("w-full");
      expect(fullWidthWrapper.className).not.toContain("max-w-[960px]");
      expect(fullWidthWrapper.closest('[data-control-ui="scroll-area"]')).toBeNull();
      const scrollRoots = fullWidthWrapper.querySelectorAll(
        '[data-control-ui="scroll-area"][data-slot="root"]',
      );
      expect(scrollRoots).toHaveLength(1);
      expect(
        fullWidthWrapper.querySelectorAll('[data-control-ui="scroll-area"][data-slot="viewport"]'),
      ).toHaveLength(1);
      const outerScrollRoot = scrollRoots[0];
      expect(outerScrollRoot?.getAttribute("data-lock-axis")).toBe("x");
      expect(outerScrollRoot?.getAttribute("data-scrollbar-gutter")).toBe("auto");
      const contentContainer = fullWidthWrapper.querySelector<HTMLElement>(
        '[data-slot="library-list-content-container"]',
      );
      expect(contentContainer).not.toBeNull();
      expect(contentContainer?.className).toContain("max-w-[960px]");
      expect(contentContainer?.className).toContain("mx-auto");

      // Highlights tab header counter & more menu reflect highlights instead of docs
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="library-surface-highlights"]')?.click();
      });
      await waitForCondition(
        () =>
          container.querySelector('[data-testid="library-header-count"]')?.textContent?.includes("1 highlights")
            ? true
            : null,
        { label: "highlights header count synced" },
      );
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="library-header-more-menu"]')?.click();
      });
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="library-menu-export-highlights-pack"]'),
        { label: "highlights export action in more menu" },
      );
      expect(harness.document.body.querySelector('[data-testid="library-menu-export-context-pack"]')).toBeNull();

      // Switch back to documents -> table view and test non-persistable Priority sort bidirectional sync
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="library-surface-documents"]')?.click();
      });
      const tableBtn = await waitForCondition(
        () => container.querySelector<HTMLButtonElement>('button[aria-label="Table"]'),
        { label: "table view button" },
      );
      act(() => {
        tableBtn.click();
      });
      const tableEl = await waitForCondition(
        () => container.querySelector("table"),
        { label: "table rendered" },
      );

      // Show Priority column via LibraryTableToolbar or open display options after clicking Priority column
      const colsPopoverBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
        (btn) => btn.textContent?.includes("Columns"),
      );
      act(() => {
        colsPopoverBtn?.click();
      });
      const priorityCheckbox = await waitForCondition(
        () => {
          const labels = Array.from(harness!.document.body.querySelectorAll("label"));
          return labels.find((l) => l.textContent?.includes("Priority"))?.querySelector('[role="checkbox"]') ?? null;
        },
        { label: "priority column toggle" },
      );
      act(() => {
        (priorityCheckbox as HTMLElement).click();
      });

      const priorityHeaderBtn = await waitForCondition(
        () =>
          Array.from(tableEl.querySelectorAll("thead button")).find((b) =>
            b.textContent?.includes("Priority"),
          ) ?? null,
        { label: "priority column header" },
      );
      act(() => {
        (priorityHeaderBtn as HTMLButtonElement).click();
      });
      await waitForCondition(
        () =>
          tableEl.querySelector("tbody tr[data-doc-id]")?.getAttribute("data-doc-id") === "doc_p1"
            ? true
            : null,
        { label: "table sorted by priority asc" },
      );

      const displayTrigger = container.querySelector<HTMLButtonElement>('[data-testid="view-display-trigger"]')!;
      act(() => {
        displayTrigger.click();
      });
      const sortDirBtn = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="library-sort-dir-toggle"]'),
        { label: "sort direction toggle reflects priority asc" },
      );
      expect(sortDirBtn.getAttribute("data-value")).toBe("asc");
      expect(harness.document.body.textContent).toContain("Priority");

      act(() => {
        sortDirBtn.click();
      });
      await waitForCondition(
        () =>
          tableEl.querySelector("tbody tr[data-doc-id]")?.getAttribute("data-doc-id") === "doc_p3"
            ? true
            : null,
        { label: "table reversed to priority desc from ViewDisplayPopover" },
      );
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("applies displayOptions and density to LibraryBoardColumn cards (M4-P1-4)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_board_disp"), name: "Board Space" });
    const doc: DocumentSummary = {
      ...makeTestDoc({
        id: asDocumentId("doc_board_card_1"),
        spaceId: space.id,
        title: "Board Card",
        excerpt: "Board hidden excerpt",
        tags: ["alpha"],
      }),
      properties: { priority: "p1" },
    };
    const binding = makeTestBinding({
      id: asThreadBindingId("bnd_board_1"),
      spaceId: space.id,
      target: { entityType: "document", entityId: doc.id },
      status: "running",
    });

    const handle = await renderWithApp(
      <LibraryBoardColumn
        bindingsByDocId={new Map([[doc.id, [binding]]])}
        buildMenuItems={() => []}
        cardSchemaFields={[]}
        column={{ key: space.id, value: space.id, label: space.name }}
        displayOptions={{
          showExcerpt: false,
          showTags: false,
          showProperties: false,
          showAdeBadge: true,
        }}
        docs={[doc]}
        groupFieldKey="__space__"
        isCompact
        onMoveDoc={() => undefined}
        onOpenDoc={() => undefined}
        readOnly={false}
        spaceById={new Map([[space.id, space]])}
      />,
      { container: harness.container },
    );

    try {
      const card = harness.container.querySelector('[data-testid="board-card-doc_board_card_1"]');
      expect(card).not.toBeNull();
      expect(card?.getAttribute("data-density")).toBe("compact");
      expect(card?.textContent).not.toContain("Board hidden excerpt");
      expect(card?.textContent).not.toContain("alpha");
      expect(card?.textContent).not.toContain("P1");
      expect(card?.textContent).toContain("1 session");
    } finally {
      await handle.unmount();
    }
  });

  it("hydrates boardGroup from URL state, syncs boardGroup changes, and lets explicit SavedView override URL boardGroup", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_board_sv"), name: "Board SV Space" });
    const docs: DocumentSummary[] = [
      {
        ...makeTestDoc({
          id: asDocumentId("doc_sv_1"),
          spaceId: space.id,
          title: "Priority One Draft",
        }),
        properties: { priority: "p1", status: "draft" },
      },
      {
        ...makeTestDoc({
          id: asDocumentId("doc_sv_2"),
          spaceId: space.id,
          title: "Priority Three Done",
        }),
        properties: { priority: "p3", status: "done" },
      },
    ];
    const savedView: SavedView = {
      id: asSavedViewId("view_board_status"),
      workspaceId: asWorkspaceId("ws_default"),
      targetEntityType: "document",
      name: "Status Board",
      filter: { viewMode: "board" },
      displayMode: "board",
      groupByField: "status",
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), [
      {
        id: asEntityPropertySchemaId("eps_board_sv"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: space.id,
        entityType: "document",
        scopeType: "space",
        scopeId: space.id,
        fields: SAMPLE_SCHEMA_FIELDS,
        schemaVersion: 1,
        updatedAt: WEB_TEST_ISO,
      },
    ]);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), [savedView]);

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
      if (url.includes("/api/v1/saved-views")) {
        return Promise.resolve(
          new Response(JSON.stringify({ savedViews: [savedView] }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    const patches: Array<Partial<LibraryViewUrlState>> = [];
    function BoardUrlProbe({ activeViewId }: { readonly activeViewId?: SavedView["id"] | undefined }) {
      const [urlState, setUrlState] = useState<LibraryViewUrlState>({
        view: "board",
        boardGroup: "priority",
      });
      return (
        <DocumentListView
          activeViewId={activeViewId}
          onUrlStateChange={(patch) => {
            patches.push(patch);
            setUrlState((prev) => ({ ...prev, ...patch }));
          }}
          urlState={urlState}
        />
      );
    }

    const handle = await renderWithApp(<BoardUrlProbe />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="board-column-p1"]'),
        { label: "board hydrates priority columns from URL boardGroup" },
      );
      expect(harness.container.querySelector('[data-testid="board-column-p3"]')).not.toBeNull();
      expect(harness.container.querySelector('[data-testid="board-column-draft"]')).toBeNull();

      // Applying an explicit SavedView overrides URL boardGroup with the saved view's groupByField
      await handle.rerender(<BoardUrlProbe activeViewId={savedView.id} />);
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="board-column-draft"]'),
        { label: "saved view groupByField=status overrides URL boardGroup=priority" },
      );
      expect(harness.container.querySelector('[data-testid="board-column-done"]')).not.toBeNull();
      expect(harness.container.querySelector('[data-testid="board-column-p1"]')).toBeNull();

      // Clearing activeViewId returns control cleanly to URL boardGroup
      await handle.rerender(<BoardUrlProbe />);
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="board-column-p1"]'),
        { label: "returning from saved view restores URL boardGroup=priority" },
      );
      expect(patches).toEqual([]);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("renders a single zero-hit empty state with split preview enabled and keeps openFirstDoc when results exist", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_split_empty"), name: "Split Space" });
    const docs: DocumentSummary[] = [
      {
        ...makeTestDoc({ id: asDocumentId("doc_sp_1"), spaceId: space.id, title: "Alpha Note" }),
        properties: null,
      },
      {
        ...makeTestDoc({ id: asDocumentId("doc_sp_2"), spaceId: space.id, title: "Beta Note" }),
        properties: null,
      },
    ];
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/documents")) {
        const parsed = new URL(url, "http://localhost");
        const q = parsed.searchParams.get("q");
        const matched = q ? [] : docs;
        return Promise.resolve(
          new Response(JSON.stringify({ documents: matched, total: matched.length, hasMore: false }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    function SplitPrefProbe({ urlState }: { readonly urlState: LibraryViewUrlState }) {
      const { preferences, updatePreferences } = useUserPreferences();
      return (
        <div>
          <button
            data-testid="enable-split-preview"
            onClick={() =>
              updatePreferences({
                library: {
                  viewMode: "list",
                  displayOptions: { ...preferences.library.displayOptions, showSplitPreview: true },
                },
              })
            }
            type="button"
          />
          <DocumentListView onUrlStateChange={() => {}} urlState={urlState} />
        </div>
      );
    }

    const handle = await renderWithApp(
      <SplitPrefProbe urlState={{ view: "list", q: "ZZZ_NO_MATCH_99999" }} />,
      { container: harness.container, client, queryClient },
    );
    try {
      const enableBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="enable-split-preview"]',
      );
      act(() => {
        enableBtn?.click();
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="library-empty-state"]'),
        { label: "left pane zero-hit empty state rendered" },
      );
      expect(harness.container.querySelectorAll('[data-testid="library-empty-state"]')).toHaveLength(1);
      expect(harness.container.querySelector('[data-testid="library-split-empty-placeholder"]')).not.toBeNull();
      const emptyTitleOccurrences = (harness.container.textContent ?? "").split("No matching documents").length - 1;
      expect(emptyTitleOccurrences).toBe(1);
      const resetBtns = Array.from(
        harness.container.querySelectorAll<HTMLButtonElement>("button"),
      ).filter((btn) => btn.textContent?.trim() === "Reset filters");
      expect(resetBtns).toHaveLength(1);

      await handle.rerender(<SplitPrefProbe urlState={{ view: "list" }} />);
      await waitForCondition(
        () => harness!.container.textContent?.includes("Open first article") === true,
        { label: "openFirstDoc CTA remains when docs exist" },
      );
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
