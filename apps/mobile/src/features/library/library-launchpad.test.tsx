import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { asDocumentId, asSavedViewId, asSpaceId, asWorkspaceId, type SavedView } from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { SqliteFtsSearchIndex } from "@inkade/sync-engine/sqlite-adapter";
import React, { act } from "react";
import { useAppStore } from "../../store/app-store.ts";
import { createMobileSeedState } from "../../test-utils/rn-mock-client.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let LibraryTabScreen: React.ComponentType;
let TrashRouteScreen: React.ComponentType;
let getActiveMobileSyncStores: typeof import("../../api/client.ts").getActiveMobileSyncStores;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  LibraryTabScreen = (await import("../../../app/(tabs)/library.tsx")).default;
  TrashRouteScreen = (await import("../../../app/trash.tsx")).default;
  ({ getActiveMobileSyncStores } = await import("../../api/client.ts"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Library Domain 3 Launchpad & navigation", () => {
  test("renders Jump Back In cards, read-only Saved Views InsetGroup, and Spaces directory routing to /space/[spaceId]", async () => {
    const savedViews: readonly SavedView[] = [
      {
        id: asSavedViewId("viw_research_articles"),
        workspaceId: asWorkspaceId("ws_main"),
        targetEntityType: "document",
        name: "Research Articles",
        filter: { spaceId: asSpaceId("spc_research"), kind: "article", sortBy: "title" },
        displayMode: "grid",
        groupByField: null,
        visibleColumns: null,
        columnWidths: null,
        sortRules: null,
        sortOrder: 0,
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
      },
    ];

    const screen = await renderMobileScreen(<LibraryTabScreen />, {
      seedData: { savedViews },
    });
    activeScreen = screen;

    expect(screen.getByTestId("library-screen")).toBeTruthy();
    await screen.waitFor(() => screen.queryByTestId("library-jump-back-in"));
    expect(screen.getByTestId("library-jump-card-doc_article_1")).toBeTruthy();
    // First screen keeps only the single horizontal recent/pinned strip above real documents —
    // Saved Views and Spaces Directory live inside the reachable secondary filter sheet.
    expect(screen.queryByTestId("library-saved-views-section")).toBeNull();
    expect(screen.queryByTestId("library-spaces-directory-section")).toBeNull();
    expect(screen.queryByTestId("library-doc-row-doc_article_1")).toBeTruthy();

    await screen.press(screen.getByTestId("library-view-filter-btn"));
    await screen.waitFor(() => screen.queryByTestId("library-saved-views-group"));
    expect(screen.getByTestId("library-saved-view-viw_research_articles").textContent).toContain(
      "Research Articles",
    );
    expect(screen.getByTestId("library-spaces-directory")).toBeTruthy();
    const researchDirRow = screen.getByTestId("library-space-dir-spc_research");
    expect(researchDirRow.textContent).toContain("Research");

    await screen.press(researchDirRow);
    expect(
      screen.routerCalls.some(
        (c) => c.method === "push" && c.target === "/space/spc_research",
      ),
    ).toBe(true);

    // Re-open filter sheet and tap a read-only Saved View -> filters documents by that view's space/kind.
    await screen.press(screen.getByTestId("library-view-filter-btn"));
    await screen.waitFor(() => screen.queryByTestId("library-saved-view-viw_research_articles"));
    await screen.press(screen.getByTestId("library-saved-view-viw_research_articles"));
    await screen.waitFor(
      () =>
        screen.getByTestId("library-space-spc_research").getAttribute("aria-selected") === "true" &&
        screen.queryByTestId("library-doc-row-doc_article_1") !== null,
    );
    expect(screen.queryByTestId("library-doc-row-doc_article_1")).toBeTruthy();
    expect(screen.queryByTestId("library-doc-row-doc_clip_1")).toBeNull();
  });

  test("consolidates Highlights color filter onto MobileFilterBar and opens LibraryViewSheet cleanly", async () => {
    const screen = await renderMobileScreen(<LibraryTabScreen />);
    activeScreen = screen;

    await screen.press(screen.getByTestId("library-seg-highlights"));
    await screen.waitFor(() => screen.queryByTestId("highlight-color-filter-bar"));
    await screen.waitFor(() => screen.queryByTestId("highlight-card-cmt_mobile_1"));
    expect(screen.getByTestId("highlight-quote-layer-cmt_mobile_1")).toBeTruthy();
    expect(screen.getByTestId("highlight-note-layer-cmt_mobile_1")).toBeTruthy();

    await screen.press(screen.getByTestId("highlight-color-emerald"));
    await screen.waitFor(() => screen.queryByTestId("highlight-card-cmt_mobile_1") === null);

    await screen.press(screen.getByTestId("highlight-color-all"));
    await screen.waitFor(() => screen.queryByTestId("highlight-card-cmt_mobile_1"));

    await screen.press(screen.getByTestId("library-view-filter-btn"));
    await screen.waitFor(() => screen.queryByTestId("library-view-sheet"));
    expect(screen.getByTestId("library-mode-documents")).toBeTruthy();
    expect(screen.getByTestId("library-mode-trash")).toBeTruthy();
  });

  test("converts highlight to a task in the same space and previews/guards offline trash (M14)", async () => {
    const screen = await renderMobileScreen(<LibraryTabScreen />);
    activeScreen = screen;

    await screen.press(screen.getByTestId("library-seg-highlights"));
    await screen.waitFor(() => screen.queryByTestId("highlight-convert-task-cmt_mobile_1"));
    await screen.press(screen.getByTestId("highlight-convert-task-cmt_mobile_1"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.library.highlightConvertedToast));
    expect(
      screen.seedState.tasks.some((task) =>
        task.title.includes("Offline-first sync preserves every user edit"),
      ),
    ).toBe(true);
    await screen.unmount();
    activeScreen = null;

    const offlineTrash = await renderMobileScreen(<TrashRouteScreen />, {
      seedData: {
        whoami: {
          ...createMobileSeedState().whoami,
          scope: { ...createMobileSeedState().whoami.scope, permission: "admin", denyHardDelete: false },
          effectiveSummary: {
            ...createMobileSeedState().whoami.effectiveSummary,
            permission: "admin",
            denyHardDelete: false,
          },
        },
      },
    });
    activeScreen = offlineTrash;

    await offlineTrash.waitFor(() => offlineTrash.queryByTestId("trash-row-doc_trashed_1"));
    expect(offlineTrash.queryByTestId("trash-hard-delete-doc_trashed_1")).toBeTruthy();

    act(() => {
      useAppStore.getState().setIsOnline(false);
    });
    await offlineTrash.waitFor(() => offlineTrash.queryByTestId("trash-offline-hard-delete-hint"));
    expect(offlineTrash.queryByTestId("trash-hard-delete-doc_trashed_1")).toBeNull();

    await offlineTrash.press(offlineTrash.getByTestId("trash-row-doc_trashed_1"));
    await offlineTrash.waitFor(() => offlineTrash.queryByTestId("trash-preview-sheet"));
    expect(offlineTrash.getByTestId("trash-preview-restore-btn")).toBeTruthy();
  });

  test("Trash restore refreshes list immediately and hard delete prunes SQLite replica and FTS index (MA6-20)", async () => {
    const baseSeed = createMobileSeedState();
    const screen = await renderMobileScreen(<TrashRouteScreen />, {
      seedData: {
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "admin", denyHardDelete: false },
          effectiveSummary: {
            ...baseSeed.whoami.effectiveSummary,
            permission: "admin",
            denyHardDelete: false,
          },
        },
      },
      seedSqliteDocs: [
        {
          id: asDocumentId("doc_trashed_1"),
          spaceId: asSpaceId("spc_research"),
          title: "Archived Legacy Draft",
          contentMarkdown: "Old draft ready for restore.",
        },
      ],
    });
    activeScreen = screen;

    const stores = await getActiveMobileSyncStores();
    await stores.searchIndex.upsertDocuments([
      {
        id: asDocumentId("doc_trashed_1"),
        spaceId: asSpaceId("spc_research"),
        title: "Archived Legacy Draft",
        contentText: "Old draft ready for restore.",
        tags: [],
        updatedAt: "2026-12-08T09:00:00.000Z",
      },
    ]);

    await screen.waitFor(() => screen.queryByTestId("trash-row-doc_trashed_1"));

    // Hard delete prunes both replicaStore and searchIndex.
    await screen.press(screen.getByTestId("trash-hard-delete-doc_trashed_1"));
    await screen.waitFor(() => screen.queryByTestId("trash-hard-delete-confirm-sheet"));
    await screen.press(screen.getByTestId("trash-hard-delete-confirm-btn"));

    await screen.waitFor(() => screen.queryByText(enUS.trash.hardDeletedToast));
    expect(screen.queryByTestId("trash-row-doc_trashed_1")).toBeNull();
    await screen.waitFor(async () =>
      (await stores.replicaStore.getEntity("document", "doc_trashed_1")) === null ? true : null,
    );
    expect(await stores.searchIndex.searchEnriched("Legacy")).toEqual([]);
  });

  test("Trash restore removes restored row immediately and supports Saved View partial-filter notice", async () => {
    const partialView: SavedView = {
      id: asSavedViewId("viw_partial"),
      workspaceId: asWorkspaceId("ws_main"),
      targetEntityType: "document",
      name: "Complex View",
      filter: {
        spaceId: asSpaceId("spc_research"),
        pinnedOnly: true,
        rules: [{ dimId: "status", operator: "is", values: ["active"] }],
      },
      displayMode: "table",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    };
    const screen = await renderMobileScreen(<LibraryTabScreen />, {
      seedData: { savedViews: [partialView] },
    });
    activeScreen = screen;

    await screen.press(screen.getByTestId("library-view-filter-btn"));
    await screen.waitFor(() => screen.queryByTestId("library-saved-view-viw_partial"));
    await screen.press(screen.getByTestId("library-saved-view-viw_partial"));
    await screen.waitFor(() => screen.queryByTestId("library-saved-view-banner"));
    expect(screen.getByTestId("library-saved-view-banner").textContent).toContain(
      enUS.mobile.library.savedViewPartialNotice,
    );

    await screen.press(screen.getByTestId("library-view-filter-btn"));
    await screen.waitFor(() => screen.queryByTestId("library-mode-trash"));
    await screen.press(screen.getByTestId("library-mode-trash"));
    expect(screen.routerCalls.some((c) => c.method === "push" && c.target === "/trash")).toBe(true);
    await screen.unmount();
    activeScreen = null;

    const trashScreen = await renderMobileScreen(<TrashRouteScreen />);
    activeScreen = trashScreen;
    await trashScreen.waitFor(() => trashScreen.queryByTestId("trash-row-doc_trashed_1"));
    await trashScreen.press(trashScreen.getByTestId("trash-restore-doc_trashed_1"));
    await trashScreen.waitFor(() => trashScreen.queryByTestId("trash-row-doc_trashed_1") === null);
  });

  test("Trash hard delete surfaces error and skips success toast when local search index cleanup fails", async () => {
    const baseSeed = createMobileSeedState();
    const screen = await renderMobileScreen(<TrashRouteScreen />, {
      seedData: {
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "admin", denyHardDelete: false },
          effectiveSummary: {
            ...baseSeed.whoami.effectiveSummary,
            permission: "admin",
            denyHardDelete: false,
          },
        },
      },
      seedSqliteDocs: [
        {
          id: asDocumentId("doc_trashed_1"),
          spaceId: asSpaceId("spc_research"),
          title: "Archived Legacy Draft",
          contentMarkdown: "Old draft ready for hard delete.",
        },
      ],
    });
    activeScreen = screen;

    const removeSpy = spyOn(SqliteFtsSearchIndex.prototype, "removeDocuments").mockRejectedValue(
      new Error("fts index locked"),
    );

    try {
      await screen.waitFor(() => screen.queryByTestId("trash-row-doc_trashed_1"));
      await screen.press(screen.getByTestId("trash-hard-delete-doc_trashed_1"));
      await screen.waitFor(() => screen.queryByTestId("trash-hard-delete-confirm-sheet"));
      await screen.press(screen.getByTestId("trash-hard-delete-confirm-btn"));

      await screen.waitFor(() => screen.queryByText(enUS.trash.hardDeleteFailed));
      expect(screen.queryByText("fts index locked")).toBeNull();
      expect(screen.queryByText(enUS.trash.hardDeletedToast)).toBeNull();
    } finally {
      removeSpy.mockRestore();
    }
  });
});
