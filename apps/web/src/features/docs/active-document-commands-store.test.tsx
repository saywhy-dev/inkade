import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { initInkadeI18n, inkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  buildActiveDocumentExtraActions,
} from "../../components/command-palette/command-document-actions.tsx";
import type { CommandPaletteAction } from "../../components/command-palette/CommandPalette.tsx";
import { useDocumentPaletteActions } from "../../components/command-palette/use-document-palette-actions.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  selectActiveDocumentCommandEntry,
  useActiveDocumentCommandsStore,
  type ActiveDocumentCommandEntry,
} from "./active-document-commands-store.ts";

function makeEntry(
  overrides: Partial<ActiveDocumentCommandEntry> & {
    readonly surface: "page" | "peek";
    readonly docId: string;
  },
): ActiveDocumentCommandEntry {
  const spaceId = asSpaceId("spc_cmd_test");
  return {
    surface: overrides.surface,
    documentId: asDocumentId(overrides.docId),
    capabilities: {
      kind: "article",
      isReadOnly: false,
      editing: true,
      supportsDirectMarkdown: true,
      shareViewerContext: false,
      syncBacklinks: true,
      pinned: false,
      spaceId,
      title: `Title ${overrides.docId}`,
      ...overrides.capabilities,
    },
    callbacks: {
      onToggleViewerContext: () => {},
      onToggleReadingLock: () => {},
      onToggleSyncBacklinks: () => {},
      onFind: () => {},
      onExportContextPack: () => {},
      ...overrides.callbacks,
    },
  };
}

describe("activeDocumentCommandsStore multi-slot bridge", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    const store = useActiveDocumentCommandsStore.getState();
    for (const token of Array.from(store.entries.keys())) {
      store.unregister(token);
    }
    harness?.cleanup();
    harness = null;
  });

  it("prioritizes peek over page and falls back cleanly to page when peek unregisters", () => {
    const pageToken = Symbol("page");
    const peekToken = Symbol("peek");
    const store = useActiveDocumentCommandsStore.getState();

    store.register(pageToken, makeEntry({ surface: "page", docId: "doc_page" }));
    expect(selectActiveDocumentCommandEntry(useActiveDocumentCommandsStore.getState().entries)?.documentId)
      .toBe(asDocumentId("doc_page"));

    store.register(peekToken, makeEntry({ surface: "peek", docId: "doc_peek" }));
    expect(selectActiveDocumentCommandEntry(useActiveDocumentCommandsStore.getState().entries)?.documentId)
      .toBe(asDocumentId("doc_peek"));

    store.unregister(peekToken);
    expect(selectActiveDocumentCommandEntry(useActiveDocumentCommandsStore.getState().entries)?.documentId)
      .toBe(asDocumentId("doc_page"));
  });

  it("exposes SidePeek document commands on non-/docs routes with exact capability guards", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/library", locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_cmd_test"), name: "Cmd Space" });
    const peekDoc = makeTestDoc({
      id: asDocumentId("doc_peek_cmd"),
      spaceId: space.id,
      title: "Peeked Note",
    });

    let findCalls = 0;
    let viewerCalls = 0;
    let lockCalls = 0;
    let backlinkCalls = 0;
    let packCalls = 0;
    let currentActions: CommandPaletteAction[] = [];

    function Probe() {
      const { t } = useInkadeTranslation();
      currentActions = useDocumentPaletteActions({
        t,
        docById: new Map([[peekDoc.id, peekDoc]]),
        activeSpaces: [space],
      });
      return <div data-testid="cmd-count">{currentActions.length}</div>;
    }

    const rootRoute = createRootRoute({ component: Probe });
    const libraryRoute = createRoute({ getParentRoute: () => rootRoute, path: "/library", component: () => null });
    const router = createRouter({
      routeTree: rootRoute.addChildren([libraryRoute]),
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });

    const app = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      expect(currentActions).toHaveLength(0);

      const peekToken = Symbol("peek-cmd");
      act(() => {
        useActiveDocumentCommandsStore.getState().register(
          peekToken,
          makeEntry({
            surface: "peek",
            docId: peekDoc.id,
            callbacks: {
              onFind: () => { findCalls += 1; },
              onToggleViewerContext: () => { viewerCalls += 1; },
              onToggleReadingLock: () => { lockCalls += 1; },
              onToggleSyncBacklinks: () => { backlinkCalls += 1; },
              onExportContextPack: () => { packCalls += 1; },
            },
          }),
        );
      });

      await waitForCondition(() => (currentActions.length > 0 ? true : null), {
        label: "peek commands exposed on /library",
      });

      const byId = new Map(currentActions.map((a) => [a.id, a]));
      expect(byId.has("doc.find")).toBe(true);
      expect(byId.has("doc.toggleViewerContext")).toBe(true);
      expect(byId.has("doc.toggleReadingLock")).toBe(true);
      expect(byId.has("doc.toggleSyncBacklinks")).toBe(true);
      expect(byId.has("doc.exportDocumentContextPack")).toBe(true);
      expect(byId.get("doc.exportDocumentContextPack")?.label).toBe("Pack this document for external AI");

      byId.get("doc.find")?.onSelect();
      byId.get("doc.toggleViewerContext")?.onSelect();
      byId.get("doc.toggleReadingLock")?.onSelect();
      byId.get("doc.toggleSyncBacklinks")?.onSelect();
      byId.get("doc.exportDocumentContextPack")?.onSelect();
      expect([findCalls, viewerCalls, lockCalls, backlinkCalls, packCalls]).toEqual([1, 1, 1, 1, 1]);

      // Verify capability gating for read-only & non-editing views
      const roEntry = makeEntry({
        surface: "peek",
        docId: peekDoc.id,
        capabilities: {
          kind: "article",
          isReadOnly: true,
          editing: false,
          supportsDirectMarkdown: true,
          shareViewerContext: false,
          syncBacklinks: true,
          pinned: false,
          spaceId: space.id,
          title: peekDoc.title,
        },
      });
      initInkadeI18n("en-US");
      const roIds = buildActiveDocumentExtraActions(
        inkadeI18n.getFixedT("en-US"),
        roEntry,
        peekDoc.title,
        "Doc",
      ).map((a) => a.id);
      expect(roIds).toEqual(["doc.find", "doc.exportDocumentContextPack"]);
    } finally {
      await app.unmount();
    }
  });
});
