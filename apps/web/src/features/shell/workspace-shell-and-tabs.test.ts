import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { registerSaveFlushHandler } from "@inkade/ui";
import { asDocumentId } from "@inkade/core";
import {
  usePreferencesStore,
  USER_PREFERENCES_STORAGE_KEY,
} from "./preferences-store.ts";
import { resetPreferencesStoreForTests } from "./preferences-store.test-support.ts";
import {
  buildWorkspaceTabFromMatches,
  DEFAULT_ROUTE_STATIC_DATA,
  mapInspectorOpenTarget,
  resolveRouteStaticData,
} from "./route-meta.ts";
import { useWorkspaceShellStore } from "./workspace-shell-store.ts";
import {
  DEFAULT_SPLIT_PRIMARY_RATIO,
  MAX_SPLIT_PRIMARY_RATIO,
  MIN_SPLIT_PRIMARY_RATIO,
  registerTabCloseDirtyResolver,
  shouldShowWorkspaceTabStrip,
  useWorkspaceTabsStore,
  WORKSPACE_TABS_STORAGE_KEY,
} from "./workspace-tabs-store.ts";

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
    inspectorTab: "outline",
    inspectorFocusSubTarget: null,
    inspectorFocusSeq: 0,
  });
  useWorkspaceTabsStore.getState().resetAll();
});

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, "window", originalWindowDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "window");
  }
});

describe("Workspace declarative shell, route metadata & right rail", () => {
  test("resolveRouteStaticData merges nested router matches onto defaults without path regexes", () => {
    expect(resolveRouteStaticData(undefined)).toEqual(DEFAULT_ROUTE_STATIC_DATA);
    expect(resolveRouteStaticData([])).toEqual(DEFAULT_ROUTE_STATIC_DATA);

    const resolved = resolveRouteStaticData([
      {
        staticData: {
          hasViewHeader: false,
          paneManaged: false,
          rightRailCapabilities: ["inspector"],
        },
      },
      {
        staticData: {
          hasViewHeader: true,
          paneManaged: true,
          rightRailCapabilities: ["toc", "inspector"],
          tabKind: "doc",
        },
      },
    ]);

    expect(resolved).toEqual({
      hasViewHeader: true,
      paneManaged: true,
      rightRailCapabilities: ["toc", "inspector"],
      isSettings: false,
      isPublic: false,
      tabKind: "doc",
      tabTitleKey: undefined,
    });
  });

  test("public surfaces do not inherit the 'untitled tab' title key", () => {
    const publicMeta = resolveRouteStaticData([
      { staticData: { isPublic: true, rightRailCapabilities: [] } },
      { staticData: { isPublic: true, rightRailCapabilities: [] } },
    ]);
    expect(publicMeta.isPublic).toBe(true);
    expect(publicMeta.tabTitleKey).toBeUndefined();

    const settingsMeta = resolveRouteStaticData([
      { staticData: { isSettings: true, tabKind: "settings", tabTitleKey: "tabs.settings" } },
    ]);
    expect(settingsMeta.tabTitleKey).toBe("tabs.settings");
  });

  test("buildWorkspaceTabFromMatches skips public routes and formats doc/daily/feature tabs", () => {
    const t = (key: string) => `t:${key}`;
    const docId = asDocumentId("doc_alpha");
    const docLookup = new Map([[docId, { title: "Alpha Spec", kind: "article" as const }]]);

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
    const emptyLookup = new Map([[emptyTitleDocId, { title: "", kind: "article" as const }]]);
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
        [{ staticData: { tabKind: "inbox", hasViewHeader: true, tabTitleKey: "tabs.inbox" } }],
        "/inbox",
        "",
        t,
        docLookup,
      ),
    ).toEqual({
      path: "/inbox",
      routeKind: "inbox",
      title: "t:tabs.inbox",
    });
  });

  test("mapInspectorOpenTarget resolves outline, annotations, relations, and activity sub-targets consistently", () => {
    expect(mapInspectorOpenTarget("outline")).toEqual({ tab: "outline", subTarget: null });
    expect(mapInspectorOpenTarget("annotations")).toEqual({ tab: "annotations", subTarget: null });
    expect(mapInspectorOpenTarget("share")).toEqual({ tab: "activity", subTarget: "share" });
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

    shell.getState().clearInspectorFocusSubTarget();
    expect(shell.getState().inspectorFocusSubTarget).toBeNull();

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
    prefs.getState().setSidebarCollapsed(true);

    const state = prefs.getState();
    expect(state.paneWidths.inboxList).toBe(412);
    expect(state.sidebarCollapsed).toBe(true);
    expect(state.pendingServerPatch).toBeNull();
    expect(Array.from(store.keys())).toEqual([USER_PREFERENCES_STORAGE_KEY]);
  });
});

describe("Workspace Tabs & Split View store", () => {
  test("shouldShowWorkspaceTabStrip auto-hides single tab on Web while keeping single tab visible on Desktop", () => {
    expect(shouldShowWorkspaceTabStrip(false, 0)).toBe(false);
    expect(shouldShowWorkspaceTabStrip(false, 1)).toBe(false);
    expect(shouldShowWorkspaceTabStrip(false, 4)).toBe(false);
    expect(shouldShowWorkspaceTabStrip(false, 1, true)).toBe(false);
    expect(shouldShowWorkspaceTabStrip(true, 0)).toBe(false);
    expect(shouldShowWorkspaceTabStrip(true, 1)).toBe(false);
    expect(shouldShowWorkspaceTabStrip(true, 2)).toBe(true);
    expect(shouldShowWorkspaceTabStrip(true, 5)).toBe(true);
    expect(shouldShowWorkspaceTabStrip(true, 0, true)).toBe(false);
    expect(shouldShowWorkspaceTabStrip(true, 1, true)).toBe(true);
    expect(shouldShowWorkspaceTabStrip(true, 2, true)).toBe(true);
  });

  test("closeTab flushes active save handlers and blocks closing dirty active tab unless confirmed", () => {
    const store = useWorkspaceTabsStore.getState();
    store.syncRouteToActiveTab({ path: "/daily", title: "Daily", routeKind: "daily" });
    const tabAlpha = store.openTab(
      {
        path: "/docs/doc_alpha",
        title: "Alpha",
        routeKind: "doc",
        docId: asDocumentId("doc_alpha"),
        kind: "article",
      },
      { inNewTab: true },
    );

    const events: string[] = [];
    let isDirty = true;
    const unregisterFlush = registerSaveFlushHandler(() => {
      events.push("flush");
    });
    const unregisterDirty = registerTabCloseDirtyResolver(() => ({
      shouldBlock: isDirty,
      confirmMessage: "Unsaved draft",
      onDiscardAndClose: () => {
        events.push("discard");
        isDirty = false;
      },
    }));

    try {
      // Closing active dirty tab flushes save handlers first, then blocks when confirmDiscard returns false.
      const blocked = store.closeTab(tabAlpha.id, {
        confirmDiscard: (msg) => {
          events.push(`confirm:${msg}`);
          return false;
        },
      });
      expect(blocked).toBeNull();
      expect(events).toEqual(["flush", "confirm:Unsaved draft"]);
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);

      // Closing an inactive background tab is never blocked by the active tab's dirty state.
      const dailyTabId = useWorkspaceTabsStore.getState().tabs[0]!.id;
      const afterInactiveClose = store.closeTab(dailyTabId);
      expect(afterInactiveClose?.id).toBe(tabAlpha.id);
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(1);

      // Confirming discard runs onDiscardAndClose and closes the dirty active tab cleanly.
      const afterConfirm = store.closeTab(tabAlpha.id, {
        confirmDiscard: () => true,
      });
      expect(afterConfirm?.path).toBe("/daily");
      expect(events).toEqual(["flush", "confirm:Unsaved draft", "flush", "discard"]);
    } finally {
      unregisterDirty();
      unregisterFlush();
    }
  });

  test("closeTab fails closed without invoking window.confirm when no confirmDiscard callback is supplied", () => {
    const store = useWorkspaceTabsStore.getState();
    store.syncRouteToActiveTab({ path: "/daily", title: "Daily", routeKind: "daily" });
    const tabAlpha = store.openTab(
      {
        path: "/docs/doc_no_confirm",
        title: "NoConfirm",
        routeKind: "doc",
        docId: asDocumentId("doc_no_confirm"),
        kind: "article",
      },
      { inNewTab: true },
    );
    let confirmCalled = false;
    Object.defineProperty(globalThis.window, "confirm", {
      configurable: true,
      value: () => {
        confirmCalled = true;
        return true;
      },
    });
    const unregisterDirty = registerTabCloseDirtyResolver(() => ({
      shouldBlock: true,
      confirmMessage: "Unsaved draft",
    }));
    try {
      const blocked = store.closeTab(tabAlpha.id);
      expect(blocked).toBeNull();
      expect(confirmCalled).toBe(false);
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);
    } finally {
      unregisterDirty();
    }
  });

  test("manages multi-tab navigation, Cmd+W close, Cmd+Shift+T reopen, and keeps splitDocId intact across tab close", () => {
    const store = useWorkspaceTabsStore.getState();

    // Initial route sync creates the first tab
    store.syncRouteToActiveTab({
      path: "/daily",
      title: "Daily",
      routeKind: "daily",
    });
    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(1);

    const docAlphaId = asDocumentId("doc_alpha");
    const docSplitId = asDocumentId("doc_split_123");
    store.openSplitDoc(docSplitId);

    // Explicitly opening new tabs appends & activates them
    const tab2 = store.openTab(
      {
        path: "/docs/doc_alpha",
        title: "Alpha Architecture",
        routeKind: "doc",
        docId: docAlphaId,
        kind: "article",
      },
      { inNewTab: true },
    );
    const tab3 = store.openTab(
      {
        path: "/graph",
        title: "Graph",
        routeKind: "graph",
      },
      { inNewTab: true },
    );

    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(3);
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(tab3.id);

    // Cmd+1 switches to first tab; Cmd+9 jumps to last tab when fewer than 9 tabs exist
    const switchedFirst = store.switchToTabIndex(0);
    expect(switchedFirst?.path).toBe("/daily");
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(switchedFirst?.id ?? null);

    const switchedLast = store.switchToTabIndex(8);
    expect(switchedLast?.id).toBe(tab3.id);

    // Close active tab (Cmd+W) -> pushes to closedTabs, selects adjacent tab, and preserves splitDocId
    const nextAfterClose = store.closeTab();
    expect(nextAfterClose?.id).toBe(tab2.id);
    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);
    expect(useWorkspaceTabsStore.getState().closedTabs.map((t) => t.path)).toEqual(["/graph"]);
    expect(useWorkspaceTabsStore.getState().splitDocId).toBe(docSplitId);

    // Reopen closed tab (Cmd+Shift+T) -> restores /graph
    const reopened = store.reopenLastClosedTab();
    expect(reopened?.path).toBe("/graph");
    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(3);
    expect(useWorkspaceTabsStore.getState().closedTabs).toHaveLength(0);

    // Update doc tab title in place
    store.updateTabTitle({ docId: docAlphaId }, "Alpha v2", "outline");
    const renamed = useWorkspaceTabsStore
      .getState()
      .tabs.find((t) => t.path === "/docs/doc_alpha");
    expect(renamed?.title).toBe("Alpha v2");
    expect(renamed?.kind).toBe("outline");
    expect(useWorkspaceTabsStore.getState().splitDocId).toBe(docSplitId);
  });

  test("persists Split View document, mode, and clamped ratio across store rehydration", async () => {
    const storageMap = installMemoryWindow();
    useWorkspaceTabsStore.getState().resetAll();

    const docSplitId = asDocumentId("doc_split_123");
    const store = useWorkspaceTabsStore.getState();
    expect(store.splitOpen).toBe(false);
    expect(store.splitPrimaryRatio).toBe(DEFAULT_SPLIT_PRIMARY_RATIO);

    store.openSplitDoc(docSplitId);
    store.setSplitPrimaryRatio(12); // clamps to MIN_SPLIT_PRIMARY_RATIO
    expect(useWorkspaceTabsStore.getState().splitPrimaryRatio).toBe(MIN_SPLIT_PRIMARY_RATIO);

    store.setSplitPrimaryRatio(95); // clamps to MAX_SPLIT_PRIMARY_RATIO
    expect(useWorkspaceTabsStore.getState().splitPrimaryRatio).toBe(MAX_SPLIT_PRIMARY_RATIO);

    store.setSplitPrimaryRatio(58.4);
    expect(useWorkspaceTabsStore.getState().splitPrimaryRatio).toBe(58);
    expect(useWorkspaceTabsStore.getState().splitOpen).toBe(true);
    expect(useWorkspaceTabsStore.getState().splitMode).toBe("doc");
    expect(useWorkspaceTabsStore.getState().splitDocId).toBe(docSplitId);

    const rawPersisted = storageMap.get(WORKSPACE_TABS_STORAGE_KEY);
    expect(rawPersisted).toBeDefined();

    // Reset in-memory state, restore persisted snapshot into storage, then rehydrate
    useWorkspaceTabsStore.getState().resetAll();
    expect(useWorkspaceTabsStore.getState().splitOpen).toBe(false);
    storageMap.set(WORKSPACE_TABS_STORAGE_KEY, rawPersisted!);
    await useWorkspaceTabsStore.persist.rehydrate();

    const rehydrated = useWorkspaceTabsStore.getState();
    expect(rehydrated.splitOpen).toBe(true);
    expect(rehydrated.splitMode).toBe("doc");
    expect(rehydrated.splitDocId).toBe(docSplitId);
    expect(rehydrated.splitPrimaryRatio).toBe(58);

    // Switch to daily mode then close
    rehydrated.openSplitDaily();
    expect(useWorkspaceTabsStore.getState().splitMode).toBe("daily");
    rehydrated.setSplitMode("closed");
    expect(useWorkspaceTabsStore.getState().splitOpen).toBe(false);
  });

  test("reopen + navigation converges to a single tab per document", () => {
    const docId = asDocumentId("doc_reopen_dup");
    useWorkspaceTabsStore.getState().syncRouteToActiveTab({
      path: "/daily",
      title: "Daily",
      routeKind: "daily",
    });
    useWorkspaceTabsStore.getState().openTab(
      {
        path: "/docs/doc_reopen_dup",
        title: "Dup",
        routeKind: "doc",
        docId,
        kind: "article",
      },
      { inNewTab: true },
    );
    useWorkspaceTabsStore.getState().openTab(
      { path: "/graph", title: "Graph", routeKind: "graph" },
      { inNewTab: true },
    );

    const target = useWorkspaceTabsStore.getState().tabs.find((tab) => tab.docId === docId);
    expect(target).toBeDefined();
    useWorkspaceTabsStore.getState().closeTab(target!.id);
    const restored = useWorkspaceTabsStore.getState().reopenLastClosedTab();
    expect(restored?.docId).toBe(docId);

    // A late navigation to the restored doc must activate it, not append a duplicate.
    useWorkspaceTabsStore.getState().openTab(
      {
        path: "/docs/doc_reopen_dup",
        title: "Dup",
        routeKind: "doc",
        docId,
        kind: "article",
      },
      { inNewTab: true },
    );
    const duplicates = useWorkspaceTabsStore
      .getState()
      .tabs.filter((tab) => tab.docId === docId);
    expect(duplicates).toHaveLength(1);
  });
});
