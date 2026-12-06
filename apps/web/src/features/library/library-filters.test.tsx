import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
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
        documentId: doc.id,
        status: "completed",
      }),
      makeTestBinding({
        id: asThreadBindingId("bnd_2"),
        documentId: doc.id,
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
    queryClient.setQueryData(inkadeQueryKeys.spaceSchemas(), []);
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
      expect(urlPatches.at(-1)).toEqual({ tag: "roadmap" });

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
    queryClient.setQueryData(inkadeQueryKeys.spaceSchemas(), []);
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
});
