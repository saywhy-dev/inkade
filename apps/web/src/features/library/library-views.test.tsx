import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityPropertySchemaId,
  asSpaceId,
  asWorkspaceId,
  type ArticleDocument,
  type DocumentSummary,
  type PropertyFieldDefinition,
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
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import { DocumentPropertiesGrid } from "../docs/DocumentPropertiesGrid.tsx";
import { SpaceSchemaEditor, validateSpaceSchemaDrafts } from "../shell/SpaceSchemaEditor.tsx";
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

  it("renders DocumentPropertiesGrid with typed Space Schema controls", () => {
    initInkadeI18n("en-US");
    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <PropertiesProbe />
      </InkadeI18nProvider>,
    );
    expect(html).toContain("doc-hero-properties-grid");
    expect(html).toContain("schema-prop-status");
    expect(html).toContain("schema-prop-budget");
    expect(html).toContain("schema-prop-approved");
    expect(html).toContain("schema-prop-relatedDoc");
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
});
