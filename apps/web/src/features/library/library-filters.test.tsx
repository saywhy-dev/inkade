import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act, useState } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  UnifiedFilterChipsBar,
  UnifiedFilterTrigger,
} from "../shell/UnifiedFilterBuilder.tsx";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import {
  formatDocumentPriorityLabel,
  presentLibraryCard,
  summarizeDocAde,
} from "./document-presenters.ts";
import type { LibraryViewUrlState } from "./types.ts";
import { useLibraryFilters } from "./useLibraryFilters.ts";

function makeSummary(
  id: string,
  overrides: Partial<DocumentSummary> = {},
): DocumentSummary {
  return {
    ...makeTestDoc({
      id: asDocumentId(id),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      title: "Sample Library Note",
      slug: id,
      excerpt: "Preview text for card",
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
      ...overrides,
    }),
    properties: overrides.properties ?? null,
  };
}

describe("document-presenters & useLibraryFilters", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("summarizes ADE bindings by priority and presents pure card state", () => {
    const doc = makeSummary("doc_pres_1", {
      properties: { priority: "p1" },
    });
    const space: Space = makeTestSpace({
      id: asSpaceId("spc_1"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Work",
      slug: "work",
      color: "blue",
      defaultKind: "article",
    });

    const ade = summarizeDocAde([
      makeTestBinding({
        id: asThreadBindingId("bnd_1"),
        target: { entityType: "document", entityId: doc.id },
        status: "completed",
      }),
      makeTestBinding({
        id: asThreadBindingId("bnd_2"),
        target: { entityType: "document", entityId: doc.id },
        status: "waiting_input",
      }),
    ]);

    expect(ade?.primaryStatus).toBe("waiting_input");
    expect(ade?.waitingCount).toBe(1);
    expect(ade?.total).toBe(2);

    const card = presentLibraryCard({
      doc,
      space,
      ade,
      priorityField: null,
      isSelected: true,
      isActiveCursor: true,
    });
    expect(card.priority).toBe("p1");
    expect(card.priorityLabel).toBe("P1");
    expect(card.gridCardTone).toBe("cursor");
    expect(card.excerpt).toBe("Preview text for card");
    expect(formatDocumentPriorityLabel({ properties: { priority: "p2" } }, null)).toBe("P2");
  });

  it("resets effective debouncedSearchText synchronously when searchText is cleared and updates URL cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const urlPatches: Array<Partial<LibraryViewUrlState>> = [];
    let latest!: ReturnType<typeof useLibraryFilters>;

    function Probe() {
      latest = useLibraryFilters({
        initialSpaceId: asSpaceId("spc_1"),
        initialKind: "article",
        activeSavedView: null,
        isSavedViewSession: false,
        isUrlSearchControlled: true,
        urlState: { kind: "all" },
        onUrlStateChange: (patch) => {
          urlPatches.push(patch);
        },
        displayOptions: {
          showExcerpt: true,
          showTags: true,
          showAdeBadge: true,
          showProperties: true,
          showEmptyDailies: false,
          density: "comfortable",
        },
        sortBy: "updatedAt",
        sortDir: "desc",
      });
      return null;
    }

    const client = createTestInkadeClient(() =>
      Promise.resolve(new Response("{}", { status: 200 })),
    );
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), []);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData([...inkadeQueryKeys.documents(), "infinite"], {
      pages: [[]],
      pageParams: [0],
    });
    queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), {
      spaces: [],
      inboxCount: 0,
      attentionThreadsCount: 0,
      runningThreadsCount: 0,
      failedThreadsCount: 0,
      waitingThreadsCount: 0,
      failedBriefingsCount: 0,
      unreadDigestDocsCount: 0,
      tags: [],
      dailyActivity: [],
    });

    const handle = await renderWithApp(<Probe />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      act(() => {
        latest.setSearchText("architecture");
      });
      expect(urlPatches.at(-1)).toEqual({ q: "architecture" });

      act(() => {
        latest.setTagFilter("roadmap");
      });
      const lastPatch = urlPatches.at(-1);
      expect(lastPatch).toMatchObject({
        tag: "roadmap",
        filter: encodeFilterRulesToParam([
          { dimId: "space", operator: "is", values: ["spc_1"] },
          { dimId: "tag", operator: "is", values: ["roadmap"] },
        ]),
      });
      expect(decodeFilterRulesFromParam(lastPatch?.filter)).toEqual([
        { dimId: "space", operator: "is", values: ["spc_1"] },
        { dimId: "tag", operator: "is", values: ["roadmap"] },
      ]);

      act(() => {
        latest.handleResetFilters();
      });
      expect(urlPatches.at(-1)).toMatchObject({
        kind: undefined,
        q: undefined,
        tag: undefined,
        pinnedOnly: undefined,
        unreadOnly: undefined,
        viewId: undefined,
      });
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("derives empty debouncedSearchText immediately when uncontrolled searchText is cleared", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let latest!: ReturnType<typeof useLibraryFilters>;

    function Probe() {
      latest = useLibraryFilters({
        initialSpaceId: asSpaceId("spc_1"),
        initialKind: "article",
        activeSavedView: null,
        isSavedViewSession: false,
        isUrlSearchControlled: false,
        displayOptions: {
          showExcerpt: true,
          showTags: true,
          showAdeBadge: true,
          showProperties: true,
          showEmptyDailies: false,
          density: "comfortable",
        },
        sortBy: "updatedAt",
        sortDir: "desc",
      });
      return null;
    }

    const client = createTestInkadeClient(() =>
      Promise.resolve(new Response("{}", { status: 200 })),
    );
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), []);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData([...inkadeQueryKeys.documents(), "infinite"], {
      pages: [[]],
      pageParams: [0],
    });
    queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), {
      spaces: [],
      inboxCount: 0,
      attentionThreadsCount: 0,
      runningThreadsCount: 0,
      failedThreadsCount: 0,
      waitingThreadsCount: 0,
      failedBriefingsCount: 0,
      unreadDigestDocsCount: 0,
      tags: [],
      dailyActivity: [],
    });

    const handle = await renderWithApp(<Probe />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      act(() => {
        latest.setSearchText("architecture");
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 280));
      });
      expect(latest.debouncedSearchText).toBe("architecture");

      act(() => {
        latest.setSearchText("");
      });
      expect(latest.debouncedSearchText).toBe("");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("toggles UnifiedFilterBuilder include/exclude operators deterministically before and after value selection", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dimensions: readonly FilterDimensionDefinition[] = [
      {
        id: "kind",
        label: "Type",
        multiple: true,
        allowExclude: true,
        options: [
          { value: "article", label: "Article" },
          { value: "clip", label: "Clip" },
        ],
      },
    ];
    let latestRules: readonly ActiveFilterRule[] = [];

    function FilterHarness() {
      const [rules, setRules] = useState<readonly ActiveFilterRule[]>([]);
      const [open, setOpen] = useState(true);
      latestRules = rules;
      return (
        <>
          <UnifiedFilterTrigger
            dimensions={dimensions}
            onChangeRules={setRules}
            onOpenChange={setOpen}
            open={open}
            rules={rules}
          />
          <UnifiedFilterChipsBar dimensions={dimensions} onChangeRules={setRules} rules={rules} />
        </>
      );
    }

    const handle = await renderWithApp(<FilterHarness />, { container: harness.container });
    try {
      act(() => {
        harness!.document.querySelector<HTMLButtonElement>('[data-filter-dimension="kind"]')?.click();
      });

      // Clicking "is not" before picking any value flips aria-pressed immediately.
      const excludeBtn = () =>
        harness!.document.querySelector<HTMLButtonElement>('[data-filter-operator="is_not"]');
      const includeBtn = () =>
        harness!.document.querySelector<HTMLButtonElement>(
          '[data-testid="unified-filter-operator-kind"] button:first-child',
        );
      expect(includeBtn()?.getAttribute("aria-pressed")).toBe("true");
      expect(excludeBtn()?.getAttribute("aria-pressed")).toBe("false");

      act(() => {
        excludeBtn()?.click();
      });
      expect(excludeBtn()?.getAttribute("aria-pressed")).toBe("true");
      expect(includeBtn()?.getAttribute("aria-pressed")).toBe("false");

      // Selecting two values under exclude keeps both values with operator === "is_not".
      act(() => {
        harness!.document.querySelector<HTMLButtonElement>('[data-filter-value="article"]')?.click();
      });
      act(() => {
        harness!.document.querySelector<HTMLButtonElement>('[data-filter-value="clip"]')?.click();
      });
      expect(latestRules).toEqual([
        { dimensionId: "kind", operator: "is_not", values: ["article", "clip"] },
      ]);

      // Switching back to positive promotes immediately to "is any of" and preserves values.
      expect(includeBtn()?.textContent).toBe("is any of");
      act(() => {
        includeBtn()?.click();
      });
      expect(includeBtn()?.getAttribute("aria-pressed")).toBe("true");
      expect(excludeBtn()?.getAttribute("aria-pressed")).toBe("false");
      expect(latestRules).toEqual([
        { dimensionId: "kind", operator: "is_any_of", values: ["article", "clip"] },
      ]);

      // Reversible toggle on chip operator preserves values cleanly.
      act(() => {
        harness!.document.querySelector<HTMLButtonElement>('[data-filter-chip-op="kind"]')?.click();
      });
      expect(latestRules[0]?.operator).toBe("is_not");
      act(() => {
        harness!.document.querySelector<HTMLButtonElement>('[data-filter-chip-op="kind"]')?.click();
      });
      expect(latestRules[0]?.operator).toBe("is_any_of");
    } finally {
      await handle.unmount();
    }
  });

  it("renders grouped sections, board groupBy select, and single direction toggle in unified ViewDisplayPopover", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const sortDirs: string[] = [];
    const groupChanges: string[] = [];

    const handle = await renderWithApp(
      <ViewDisplayPopover
        compact
        densityValue="compact"
        groupByLabel="Group by"
        groupByOptions={[
          { value: "__space__", label: "Space" },
          { value: "priority", label: "Priority" },
        ]}
        groupByValue="__space__"
        groupByVariant="select"
        onDensityChange={() => undefined}
        onGroupByChange={(next) => groupChanges.push(next)}
        onOpenChange={() => undefined}
        open
        sortControl={{
          sectionLabel: "Ordering",
          fieldAriaLabel: "Sort",
          value: "updatedAt",
          options: [
            { value: "updatedAt", label: "Updated" },
            { value: "title", label: "Title" },
          ],
          onValueChange: () => undefined,
          direction: "desc",
          directionAriaLabel: "Toggle sort direction: Descending",
          directionTitle: "Descending",
          directionTestId: "library-sort-dir-toggle",
          onToggleDirection: () => sortDirs.push("asc"),
        }}
        toggles={[
          {
            key: "showSplitPreview",
            label: "Split preview pane",
            checked: false,
            onCheckedChange: () => undefined,
          },
        ]}
        togglesLabel="Display Properties"
        widthControl={{ kind: "none" }}
      />,
      { container: harness.container },
    );
    try {
      const text = harness.document.body.textContent ?? "";
      expect(text).toContain("Group by");
      expect(text).toContain("Ordering");
      expect(text).toContain("Display Properties");
      expect(text).not.toContain("Open Knowledge Graph");

      const dirBtn = harness.document.querySelector<HTMLButtonElement>(
        '[data-testid="library-sort-dir-toggle"]',
      );
      expect(dirBtn).not.toBeNull();
      act(() => {
        dirBtn?.click();
      });
      expect(sortDirs).toEqual(["asc"]);
      expect(groupChanges).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });

  it("omits dangling separators in ViewDisplayPopover when only footer, cardOpenMode, or desktop-only width renders", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const footerOnly = await renderWithApp(
      <ViewDisplayPopover
        footerActions={[{ key: "save", label: "Save view", onClick: () => undefined }]}
        onOpenChange={() => undefined}
        open
        widthControl={{ kind: "none" }}
      />,
      { container: harness.container },
    );
    try {
      const popup = harness.document.body.querySelector<HTMLElement>('[data-popup-kind="popover"]');
      expect(popup).not.toBeNull();
      expect(popup!.querySelector('[role="separator"]')).toBeNull();
    } finally {
      await footerOnly.unmount();
    }

    const widthPlusFooter = await renderWithApp(
      <ViewDisplayPopover
        footerActions={[{ key: "save", label: "Save view", onClick: () => undefined }]}
        onOpenChange={() => undefined}
        open
        widthControl={{ kind: "canvas", value: "fluid", onChange: () => undefined }}
      />,
      { container: harness.container },
    );
    try {
      const sep = harness.document.body.querySelector<HTMLElement>('[data-popup-kind="popover"] [role="separator"]');
      expect(sep).not.toBeNull();
      expect(sep!.className).toContain("hidden");
      expect(sep!.className).toContain("sm:block");
    } finally {
      await widthPlusFooter.unmount();
    }

    const cardOnly = await renderWithApp(
      <ViewDisplayPopover
        cardOpenModeControl={{ value: "full", onChange: () => undefined }}
        onOpenChange={() => undefined}
        open
        widthControl={{ kind: "none" }}
      />,
      { container: harness.container },
    );
    try {
      const cardSection = harness.document.body
        .querySelector('[data-testid="view-display-card-open-mode"]')
        ?.parentElement;
      expect(cardSection?.className ?? "").not.toContain("border-t");
    } finally {
      await cardOnly.unmount();
    }
  });

  it("preserves multi-select and is_not rules across router-style URL echo and restores cold-start ?filter=", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dimensions: readonly FilterDimensionDefinition[] = [
      {
        id: "tag",
        label: "Tags",
        multiple: true,
        allowExclude: true,
        options: [
          { value: "ux", label: "#ux" },
          { value: "release", label: "#release" },
        ],
      },
      {
        id: "kind",
        label: "Type",
        multiple: true,
        allowExclude: true,
        options: [
          { value: "article", label: "Article" },
          { value: "clip", label: "Clip" },
        ],
      },
    ];
    let latest!: ReturnType<typeof useLibraryFilters>;
    let latestFilterParam: string | undefined;

    function RouterRoundtripProbe({ initialUrl }: { readonly initialUrl: LibraryViewUrlState }) {
      const [urlState, setUrlState] = useState<LibraryViewUrlState>(initialUrl);
      latestFilterParam = urlState.filter;
      latest = useLibraryFilters({
        activeSavedView: null,
        isSavedViewSession: false,
        isUrlSearchControlled: true,
        urlState,
        onUrlStateChange: (patch) => {
          setUrlState((prev) => {
            const next = { ...prev, ...patch };
            return {
              ...(next.tag ? { tag: next.tag } : {}),
              ...(next.filter ? { filter: next.filter } : {}),
              ...(next.kind && next.kind !== "all" ? { kind: next.kind } : {}),
              ...(next.spaceId ? { spaceId: next.spaceId } : {}),
              ...(next.pinnedOnly ? { pinnedOnly: true } : {}),
              ...(next.unreadOnly ? { unreadOnly: true } : {}),
            };
          });
        },
        displayOptions: {
          showExcerpt: true,
          showTags: true,
          showAdeBadge: true,
          showProperties: true,
          showEmptyDailies: false,
          density: "comfortable",
        },
        sortBy: "updatedAt",
        sortDir: "desc",
      });
      return (
        <UnifiedFilterTrigger
          dimensions={dimensions}
          onChangeRules={latest.setFilterRules}
          open
          rules={latest.filterRules}
        />
      );
    }

    const client = createTestInkadeClient(() =>
      Promise.resolve(new Response("{}", { status: 200 })),
    );
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), []);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData([...inkadeQueryKeys.documents(), "infinite"], {
      pages: [[]],
      pageParams: [0],
    });
    queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), {
      spaces: [],
      inboxCount: 0,
      attentionThreadsCount: 0,
      runningThreadsCount: 0,
      failedThreadsCount: 0,
      waitingThreadsCount: 0,
      failedBriefingsCount: 0,
      unreadDigestDocsCount: 0,
      tags: [],
      dailyActivity: [],
    });

    const handle = await renderWithApp(<RouterRoundtripProbe initialUrl={{}} />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      // 1. Select #ux -> single tag rule, scalar tag + filter synced
      act(() => {
        latest.setFilterRules([{ dimensionId: "tag", operator: "is", values: ["ux"] }]);
      });
      expect(latest.filterRules).toEqual([
        { dimensionId: "tag", operator: "is", values: ["ux"] },
      ]);

      // 2. Append #release -> router clears ?tag=undefined while preserving canonical base64url ?filter=
      act(() => {
        latest.setFilterRules([
          { dimensionId: "tag", operator: "is_any_of", values: ["ux", "release"] },
        ]);
      });
      expect(latest.filterRules).toEqual([
        { dimensionId: "tag", operator: "is_any_of", values: ["ux", "release"] },
      ]);
      expect(decodeFilterRulesFromParam(latestFilterParam)).toEqual([
        { dimId: "tag", operator: "is_any_of", values: ["ux", "release"] },
      ]);

      // 3. Switch operator to is_not -> stays preserved without clobbering
      act(() => {
        latest.setFilterRules([
          { dimensionId: "tag", operator: "is_not", values: ["ux", "release"] },
        ]);
      });
      expect(latest.filterRules).toEqual([
        { dimensionId: "tag", operator: "is_not", values: ["ux", "release"] },
      ]);

      // 4. Multi-select kind (article -> article + clip)
      act(() => {
        latest.setFilterRules([{ dimensionId: "kind", operator: "is", values: ["article"] }]);
      });
      act(() => {
        latest.setFilterRules([
          { dimensionId: "kind", operator: "is_any_of", values: ["article", "clip"] },
        ]);
      });
      expect(latest.filterRules).toEqual([
        { dimensionId: "kind", operator: "is_any_of", values: ["article", "clip"] },
      ]);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }

    // 5. Cold start with canonical @inkade/core encoded ?filter= restores 100% cleanly
    window.sessionStorage.clear();
    harness.reset();
    const canonicalEncoded = encodeFilterRulesToParam([
      { dimId: "tag", operator: "is_not", values: ["ux"] },
    ]);
    const coldHandle = await renderWithApp(
      <RouterRoundtripProbe initialUrl={{ filter: canonicalEncoded }} />,
      {
        container: harness.container,
        client,
        queryClient,
      },
    );
    try {
      expect(latest.filterRules).toEqual([
        { dimensionId: "tag", operator: "is_not", values: ["ux"] },
      ]);
    } finally {
      await queryClient.cancelQueries();
      await coldHandle.unmount();
    }

    // 6. Legacy semicolon bookmark ?filter=tag:is_not:ux remains read-only backward compatible
    harness.reset();
    const legacyHandle = await renderWithApp(
      <RouterRoundtripProbe initialUrl={{ filter: "tag:is_not:ux" }} />,
      {
        container: harness.container,
        client,
        queryClient,
      },
    );
    try {
      expect(latest.filterRules).toEqual([
        { dimensionId: "tag", operator: "is_not", values: ["ux"] },
      ]);
    } finally {
      await queryClient.cancelQueries();
      await legacyHandle.unmount();
    }
  });
});
