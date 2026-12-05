import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import {
  resetPreferencesStoreForTests,
  usePreferencesStore,
  USER_PREFERENCES_STORAGE_KEY,
} from "./preferences-store.ts";
import {
  buildWorkspaceTabFromMatches,
  DEFAULT_ROUTE_STATIC_DATA,
  mapInspectorOpenTarget,
  resolveRouteStaticData,
} from "./route-meta.ts";
import { useWorkspaceShellStore } from "./workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "./workspace-tabs-store.ts";

function installMemoryWindow() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };

  Object.defineProperty(globalThis, "window", {
    value: {
      localStorage: mockStorage,
      matchMedia: () => ({
        matches: false,
        media: "(prefers-color-scheme: dark)",
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        onchange: null,
        dispatchEvent: () => true,
      }),
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    },
    configurable: true,
    writable: true,
  });

  return store;
}

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");

beforeEach(() => {
  installMemoryWindow();
  resetPreferencesStoreForTests();
  useWorkspaceShellStore.setState({
    activeRightRail: null,
    inspectorTab: "properties",
    inspectorFocusSubTarget: null,
    inspectorFocusSeq: 0,
  });
  useWorkspaceTabsStore.getState().closeSplit();
});

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, "window", originalWindowDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "window");
  }
});

describe("Phase 4 declarative shell architecture", () => {
  test("resolveRouteStaticData merges nested router matches onto defaults without path regexes", () => {
    expect(resolveRouteStaticData(undefined)).toEqual(DEFAULT_ROUTE_STATIC_DATA);
    expect(resolveRouteStaticData([])).toEqual(DEFAULT_ROUTE_STATIC_DATA);

    const resolved = resolveRouteStaticData([
      {
        staticData: {
          hasViewHeader: false,
          paneManaged: false,
          rightRailCapabilities: ["inspector", "ask"],
        },
      },
      {
        staticData: {
          hasViewHeader: true,
          paneManaged: true,
          rightRailCapabilities: ["toc", "inspector", "ask"],
          tabKind: "doc",
        },
      },
    ]);

    expect(resolved).toEqual({
      hasViewHeader: true,
      paneManaged: true,
      rightRailCapabilities: ["toc", "inspector", "ask"],
      isSettings: false,
      isPublic: false,
      tabKind: "doc",
      tabTitleKey: "tabs.untitled",
    });
  });

  test("buildWorkspaceTabFromMatches skips public routes and formats doc/daily/feature tabs", () => {
    const t = (key: string) => `t:${key}`;
    const docId = asDocumentId("doc_alpha");
    const docLookup = new Map([
      [docId, { title: "Alpha Spec", kind: "article" as const }],
    ]);

    expect(
      buildWorkspaceTabFromMatches(
        [{ staticData: { isPublic: true } }],
        "/s/tok_123",
        "",
        t,
        docLookup,
      ),
    ).toBeNull();

    expect(
      buildWorkspaceTabFromMatches(
        [
          {
            params: { docId: "doc_alpha" },
            staticData: { tabKind: "doc", hasViewHeader: true, paneManaged: true },
          },
        ],
        "/docs/doc_alpha",
        "?mode=edit",
        t,
        docLookup,
      ),
    ).toEqual({
      path: "/docs/doc_alpha?mode=edit",
      routeKind: "doc",
      docId,
      kind: "article",
      title: "Alpha Spec",
    });

    const emptyTitleDocId = asDocumentId("doc_empty");
    const emptyLookup = new Map([
      [emptyTitleDocId, { title: "", kind: "article" as const }],
    ]);
    expect(
      buildWorkspaceTabFromMatches(
        [
          {
            params: { docId: "doc_empty" },
            staticData: { tabKind: "doc", hasViewHeader: true, paneManaged: true },
          },
        ],
        "/docs/doc_empty",
        "",
        t,
        emptyLookup,
      ),
    ).toEqual({
      path: "/docs/doc_empty",
      routeKind: "doc",
      docId: emptyTitleDocId,
      kind: "article",
      title: "t:tabs.untitled",
    });

    expect(
      buildWorkspaceTabFromMatches(
        [
          {
            staticData: { tabKind: "doc-new", hasViewHeader: true, paneManaged: true },
          },
        ],
        "/docs/new",
        "?draftKey=d1",
        t,
        docLookup,
      ),
    ).toEqual({
      path: "/docs/new?draftKey=d1",
      routeKind: "doc-new",
      title: "t:tabs.newDraft",
    });

    const tabsStore = useWorkspaceTabsStore.getState();
    tabsStore.resetAll();
    tabsStore.syncRouteToActiveTab({
      path: "/docs/new?draftKey=d1",
      routeKind: "doc-new",
      title: "New Draft",
    });
    tabsStore.openTab(
      {
        path: "/docs/new?draftKey=d2",
        routeKind: "doc-new",
        title: "New Draft",
      },
      { inNewTab: true },
    );
    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);
    useWorkspaceTabsStore.getState().promoteDraftTabToDoc("/docs/new?draftKey=d1", {
      path: "/docs/doc_alpha",
      routeKind: "doc",
      docId,
      kind: "article",
      title: "Alpha Spec",
    });
    expect(useWorkspaceTabsStore.getState().tabs.map((x) => x.path)).toEqual([
      "/docs/doc_alpha",
      "/docs/new?draftKey=d2",
    ]);

    expect(
      buildWorkspaceTabFromMatches(
        [
          {
            params: { date: "2026-12-04" },
            staticData: { tabKind: "daily", hasViewHeader: true, tabTitleKey: "tabs.daily" },
          },
        ],
        "/daily",
        "?tab=focus",
        t,
        docLookup,
      ),
    ).toEqual({
      path: "/daily?tab=focus",
      routeKind: "daily",
      title: "t:tabs.daily · 2026-12-04",
    });

    expect(
      buildWorkspaceTabFromMatches(
        [{ staticData: { tabKind: "threads", hasViewHeader: true, tabTitleKey: "tabs.threads" } }],
        "/threads",
        "",
        t,
        docLookup,
      ),
    ).toEqual({
      path: "/threads",
      routeKind: "threads",
      title: "t:tabs.threads",
    });
  });

  test("mapInspectorOpenTarget resolves properties, relations, and activity sub-targets consistently", () => {
    expect(mapInspectorOpenTarget("properties")).toEqual({ tab: "properties", subTarget: null });
    expect(mapInspectorOpenTarget("info")).toEqual({ tab: "properties", subTarget: null });
    expect(mapInspectorOpenTarget("share")).toEqual({ tab: "properties", subTarget: "share" });
    expect(mapInspectorOpenTarget("backlinks")).toEqual({ tab: "relations", subTarget: null });
    expect(mapInspectorOpenTarget("relations")).toEqual({ tab: "relations", subTarget: null });
    expect(mapInspectorOpenTarget("threads")).toEqual({ tab: "activity", subTarget: "threads" });
    expect(mapInspectorOpenTarget("revisions")).toEqual({
      tab: "activity",
      subTarget: "revisions",
    });
    expect(mapInspectorOpenTarget("activity")).toEqual({ tab: "activity", subTarget: "all" });
  });

  test("useWorkspaceShellStore enforces single active right rail and clears rail on split open", () => {
    const shell = useWorkspaceShellStore;

    shell.getState().toggleRightRail("focus");
    expect(shell.getState().activeRightRail).toBe("focus");

    shell.getState().toggleRightRail("toc");
    expect(shell.getState().activeRightRail).toBe("toc");

    const seqBefore = shell.getState().inspectorFocusSeq;
    shell.getState().openInspectorTab("threads");
    expect(shell.getState().activeRightRail).toBe("inspector");
    expect(shell.getState().inspectorTab).toBe("activity");
    expect(shell.getState().inspectorFocusSubTarget).toBe("threads");
    expect(shell.getState().inspectorFocusSeq).toBe(seqBefore + 1);

    shell.getState().openSplitDocument(asDocumentId("doc_split"));
    expect(shell.getState().activeRightRail).toBeNull();
    expect(useWorkspaceTabsStore.getState().splitOpen).toBe(true);
    expect(useWorkspaceTabsStore.getState().splitDocId).toBe(asDocumentId("doc_split"));
  });

  test("usePreferencesStore persists client pane widths and sidebar collapsed locally without server PATCH", () => {
    const store = installMemoryWindow();
    const prefs = usePreferencesStore;
    resetPreferencesStoreForTests();

    prefs.getState().setPaneWidth("inboxList", 412);
    prefs.getState().setPaneWidth("threadsList", 316);
    prefs.getState().setSidebarCollapsed(true);

    const state = prefs.getState();
    expect(state.paneWidths.inboxList).toBe(412);
    expect(state.paneWidths.threadsList).toBe(316);
    expect(state.sidebarCollapsed).toBe(true);
    expect(state.pendingServerPatch).toBeNull();
    expect(Array.from(store.keys())).toEqual([USER_PREFERENCES_STORAGE_KEY]);
  });
});
