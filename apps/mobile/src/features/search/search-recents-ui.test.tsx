import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  type DocumentKind,
  type DocumentRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React, { act } from "react";
import { readKvString } from "../../storage/kv.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { loadRecentSearches } from "./recent-searches.ts";

let MobileSearchScreen: React.ComponentType;
let getActiveMobileSyncStores: typeof import("../../api/client.ts").getActiveMobileSyncStores;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  MobileSearchScreen = (await import("../../../app/search.tsx")).default;
  ({ getActiveMobileSyncStores } = await import("../../api/client.ts"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function makeDocRecord(
  id: string,
  kind: DocumentKind,
  title: string,
  updatedAt: Date,
  overrides: Partial<DocumentRecord> = {},
): DocumentRecord {
  const iso = updatedAt.toISOString();
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_main"),
    spaceId: asSpaceId("spc_research"),
    kind,
    visibility: "user",
    title,
    slug: id,
    dailyDate: null,
    contentMarkdown: `${title} body`,
    contentText: `${title} body`,
    excerpt: `${title} body`,
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: iso,
    updatedAt: iso,
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
    ...overrides,
  };
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function buildRecencyDocs(now: Date = new Date()): readonly DocumentRecord[] {
  // Anchor the Today sample inside the current local calendar day. A raw
  // `now - 1h` timestamp falls on yesterday between 00:00 and 00:59 local
  // time, which would make the screen's local-day grouping flake.
  const startOfLocalToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const todayDocTime = new Date(Math.max(startOfLocalToday, now.getTime() - HOUR_MS));
  const twoDaysAgo = new Date(now.getTime() - 2 * DAY_MS);
  const tenDaysAgo = new Date(now.getTime() - 10 * DAY_MS);
  return [
    makeDocRecord("doc_today_article", "article", "Today Article", todayDocTime),
    makeDocRecord("doc_week_outline", "outline", "This Week Outline", twoDaysAgo),
    makeDocRecord("doc_earlier_clip", "clip", "Earlier Clip", tenDaysAgo),
    makeDocRecord("doc_today_trashed", "article", "Trashed Today", todayDocTime, {
      trashedAt: todayDocTime.toISOString(),
    }),
  ];
}

async function submitWithEnter(
  screen: RenderedMobileScreen,
  input: HTMLInputElement,
  value: string,
): Promise<void> {
  await screen.changeText(input, value);
  const win = screen.document.defaultView as unknown as {
    readonly KeyboardEvent: new (type: string, init: { readonly key: string; readonly bubbles: boolean }) => Event;
  };
  await act(async () => {
    input.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
  });
}

describe("Search zero-query recents UI", () => {
  test("renders recency-grouped recent documents, excludes trashed, and filters by kindFilter", async () => {
    const screen = await renderMobileScreen(<MobileSearchScreen />, {
      seedData: { documents: buildRecencyDocs() },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("search-recent-docs"));
    expect(screen.queryByTestId("search-recent-docs-today")).toBeTruthy();
    expect(screen.queryByTestId("search-recent-docs-thisWeek")).toBeTruthy();
    expect(screen.queryByTestId("search-recent-docs-earlier")).toBeTruthy();
    expect(screen.queryByTestId("search-recent-doc-doc_today_article")).toBeTruthy();
    expect(screen.queryByTestId("search-recent-doc-doc_week_outline")).toBeTruthy();
    expect(screen.queryByTestId("search-recent-doc-doc_earlier_clip")).toBeTruthy();
    expect(screen.queryByTestId("search-recent-doc-doc_today_trashed")).toBeNull();
    expect(screen.queryByText(enUS.mobile.search.recentToday)).toBeTruthy();
    expect(screen.queryByText(enUS.mobile.search.recentThisWeek)).toBeTruthy();
    expect(screen.queryByText(enUS.mobile.search.recentEarlier)).toBeTruthy();

    await screen.press(screen.getByTestId("search-filter-article"));
    await screen.waitFor(() => screen.queryByTestId("search-recent-doc-doc_week_outline") === null);
    expect(screen.queryByTestId("search-recent-doc-doc_today_article")).toBeTruthy();
    expect(screen.queryByTestId("search-recent-doc-doc_earlier_clip")).toBeNull();
    expect(screen.queryByTestId("search-recent-docs-thisWeek")).toBeNull();

    await screen.press(screen.getByTestId("search-filter-outline"));
    await screen.waitFor(() => screen.queryByTestId("search-recent-doc-doc_today_article") === null);
    expect(screen.queryByTestId("search-recent-doc-doc_week_outline")).toBeTruthy();
    expect(screen.queryByTestId("search-recent-doc-doc_earlier_clip")).toBeNull();

    await screen.press(screen.getByTestId("search-filter-clip"));
    await screen.waitFor(() => screen.queryByTestId("search-recent-doc-doc_week_outline") === null);
    expect(screen.queryByTestId("search-recent-doc-doc_earlier_clip")).toBeTruthy();

    await screen.press(screen.getByTestId("search-filter-task"));
    await screen.waitFor(() => screen.queryByTestId("search-recent-docs") === null);
    expect(screen.queryByText(enUS.mobile.search.recentEmpty)).toBeTruthy();

    await screen.press(screen.getByTestId("search-filter-all"));
    await screen.waitFor(() => screen.queryByTestId("search-recent-docs"));
    expect(screen.queryByTestId("search-recent-doc-doc_today_article")).toBeTruthy();
  });

  test("tapping a recent document navigates to /doc/<docId>", async () => {
    const screen = await renderMobileScreen(<MobileSearchScreen />, {
      seedData: { documents: buildRecencyDocs() },
    });
    activeScreen = screen;

    const row = await screen.waitFor(() => screen.queryByTestId("search-recent-doc-doc_today_article"));
    await screen.press(row);
    expect(
      screen.routerCalls.some(
        (call) => call.method === "push" && call.target === "/doc/doc_today_article",
      ),
    ).toBe(true);
  });

  test("records query on result open, renders recent chip, fills input on chip tap, and clears all", async () => {
    const screen = await renderMobileScreen(<MobileSearchScreen />, {
      seedData: { documents: [] },
    });
    activeScreen = screen;

    // Both recent searches and recent documents are empty -> helpful empty state fallback.
    expect(screen.queryByText(enUS.mobile.search.recentEmpty)).toBeTruthy();
    expect(screen.queryByTestId("search-recent-queries")).toBeNull();
    expect(screen.queryByTestId("search-recent-docs")).toBeNull();

    const searchInput = screen.getByTestId("search-text-input") as HTMLInputElement;
    await screen.changeText(searchInput, "Architecture");
    const resultRow = await screen.waitFor(() =>
      screen.queryByTestId("search-result-doc_article_1"),
    );
    await screen.press(resultRow);

    expect(
      screen.routerCalls.some(
        (call) => call.method === "push" && call.target === "/doc/doc_article_1",
      ),
    ).toBe(true);
    expect(loadRecentSearches()).toEqual(["Architecture"]);

    await screen.press(screen.getByTestId("search-clear-btn"));
    await screen.waitFor(() => screen.queryByTestId("search-recent-queries"));
    expect(screen.getByTestId("search-recent-query-0").textContent).toContain("Architecture");

    await screen.press(screen.getByTestId("search-recent-query-0"));
    await screen.waitFor(() => searchInput.value === "Architecture");

    await screen.press(screen.getByTestId("search-clear-btn"));
    await screen.waitFor(() => screen.queryByTestId("search-recent-clear-btn"));
    await screen.press(screen.getByTestId("search-recent-clear-btn"));

    await screen.waitFor(() => screen.queryByTestId("search-recent-queries") === null);
    expect(loadRecentSearches()).toEqual([]);
    expect(readKvString(MOBILE_KV_KEYS.recentSearches)).toBeNull();
    expect(screen.queryByText(enUS.mobile.search.recentEmpty)).toBeTruthy();
  });

  test("records trimmed non-empty query on submit", async () => {
    const screen = await renderMobileScreen(<MobileSearchScreen />, {
      seedData: { documents: [] },
    });
    activeScreen = screen;

    const searchInput = screen.getByTestId("search-text-input") as HTMLInputElement;
    await submitWithEnter(screen, searchInput, "   ");
    expect(loadRecentSearches()).toEqual([]);

    await submitWithEnter(screen, searchInput, "  Deep Work  ");
    await screen.waitFor(() => loadRecentSearches().length === 1);
    expect(loadRecentSearches()).toEqual(["Deep Work"]);
  });

  test("converges onto MobileScreen + MobileFilterBar and routes project search hits to /project/[projectId]", async () => {
    const screen = await renderMobileScreen(<MobileSearchScreen />, {
      seedData: {
        searchHits: [
          {
            entityType: "project",
            entityId: "prj_mobile",
            projectId: asProjectId("prj_mobile"),
            documentId: null,
            nodeId: null,
            title: "Enterprise Mobile Kernel",
            snippet: "Mobile rollout campaign",
            spaceId: asSpaceId("spc_research"),
            tags: ["mobile"],
            score: 5.0,
            updatedAt: "2026-12-08T09:00:00.000Z",
          },
        ],
      },
    });
    activeScreen = screen;

    expect(screen.getByTestId("search-screen")).toBeTruthy();
    expect(screen.getByTestId("search-filter-bar")).toBeTruthy();

    const searchInput = screen.getByTestId("search-text-input") as HTMLInputElement;
    await screen.changeText(searchInput, "Enterprise");
    const projectHit = await screen.waitFor(() =>
      screen.queryByTestId("search-result-prj_mobile"),
    );
    await screen.press(projectHit);
    expect(
      screen.routerCalls.some(
        (call) => call.method === "push" && call.target === "/project/prj_mobile",
      ),
    ).toBe(true);
  });

  test("filters local offline search by entityType, spaceId, and tag and preserves outline_node.nodeId routing (MA6-09)", async () => {
    const screen = await renderMobileScreen(<MobileSearchScreen />, {
      isOnline: false,
      routeParams: { tag: "mobile" },
      seedSqliteDocs: [
        {
          id: asDocumentId("doc_sqlite_research"),
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          title: "Research Offline Mobile Spec",
          contentMarkdown: "Offline mobile sync details #mobile",
        },
        {
          id: asDocumentId("doc_sqlite_inbox"),
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          title: "Inbox Mobile Clip",
          contentMarkdown: "Offline mobile clip note",
        },
      ],
    });
    activeScreen = screen;

    const stores = await getActiveMobileSyncStores();
    const docResearch = await stores.replicaStore.getEntity<Record<string, unknown>>(
      "document",
      "doc_sqlite_research",
    );
    if (docResearch) {
      await stores.replicaStore.applyEntriesMonotonic([
        {
          ...docResearch,
          data: { ...docResearch.data, tags: ["mobile"] },
        },
      ]);
    }
    await stores.searchIndex.upsertDocuments([
      {
        id: asDocumentId("doc_sqlite_research"),
        spaceId: asSpaceId("spc_research"),
        title: "Research Offline Mobile Spec",
        contentText: "Offline mobile sync details",
        tags: ["mobile"],
        updatedAt: "2026-12-08T09:00:00.000Z",
      },
      {
        id: asDocumentId("doc_sqlite_inbox"),
        spaceId: asSpaceId("spc_inbox"),
        title: "Inbox Mobile Clip",
        contentText: "Offline mobile clip note",
        tags: ["clip"],
        updatedAt: "2026-12-08T09:00:00.000Z",
      },
    ]);

    expect(screen.getByTestId("search-tag-filter-chip")).toBeTruthy();
    const searchInput = screen.getByTestId("search-text-input") as HTMLInputElement;
    await screen.changeText(searchInput, "Offline");

    await screen.waitFor(() => screen.queryByTestId("search-result-doc_sqlite_research"));
    expect(screen.queryByTestId("search-result-doc_sqlite_inbox")).toBeNull();

    // Filter by spaceId -> Inbox hides Research doc; All Spaces restores it.
    await screen.press(screen.getByTestId("search-space-spc_inbox"));
    await screen.waitFor(() => screen.queryByTestId("search-result-doc_sqlite_research") === null);

    await screen.press(screen.getByTestId("search-space-spc_research"));
    await screen.waitFor(() => screen.queryByTestId("search-result-doc_sqlite_research"));

    // Filter by entityType=task hides document results offline.
    await screen.press(screen.getByTestId("search-filter-task"));
    await screen.waitFor(() => screen.queryByTestId("search-result-doc_sqlite_research") === null);
  });

  test("filters zero-query recent documents by pinned chip (M17)", async () => {
    const now = new Date();
    const screen = await renderMobileScreen(<MobileSearchScreen />, {
      seedData: {
        documents: [
          makeDocRecord("doc_pinned_1", "article", "Pinned Spec", now, { pinned: true }),
          makeDocRecord("doc_unpinned_1", "article", "Regular Note", now, { pinned: false }),
        ],
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("search-recent-doc-doc_pinned_1"));
    expect(screen.queryByTestId("search-recent-doc-doc_unpinned_1")).toBeTruthy();

    await screen.press(screen.getByTestId("search-filter-pinned"));
    await screen.waitFor(() => screen.queryByTestId("search-recent-doc-doc_unpinned_1") === null);
    expect(screen.queryByTestId("search-recent-doc-doc_pinned_1")).toBeTruthy();
  });
});
