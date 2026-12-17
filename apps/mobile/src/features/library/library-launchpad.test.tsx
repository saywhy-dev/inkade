import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asSavedViewId, asSpaceId, asWorkspaceId, type SavedView } from "@inkade/core";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let LibraryTabScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  LibraryTabScreen = (await import("../../../app/(tabs)/library.tsx")).default;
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

    // Tapping a read-only Saved View filters documents by that view's space/kind.
    await screen.press(screen.getByTestId("library-saved-view-viw_research_articles"));
    await screen.waitFor(
      () =>
        screen.getByTestId("library-space-spc_research").getAttribute("aria-selected") === "true",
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

    await screen.press(screen.getByTestId("highlight-color-emerald"));
    await screen.waitFor(() => screen.queryByTestId("highlight-card-cmt_mobile_1") === null);

    await screen.press(screen.getByTestId("highlight-color-all"));
    await screen.waitFor(() => screen.queryByTestId("highlight-card-cmt_mobile_1"));

    await screen.press(screen.getByTestId("library-view-filter-btn"));
    await screen.waitFor(() => screen.queryByTestId("library-view-sheet"));
    expect(screen.getByTestId("library-mode-documents")).toBeTruthy();
  });
});
