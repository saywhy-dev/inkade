import { clamp, type DocumentId, type DocumentKind } from "@inkade/core";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createSafeWebStorage } from "../../lib/storage.ts";
import { registerScopedClientState } from "../../lib/user-scoped-storage.ts";
import {
  MAX_CLOSED_TABS,
  matchWorkspaceTab,
  reduceCloseTab,
  reduceOpenTab,
  reduceReopenLastClosedTab,
  reduceSyncRouteToActiveTab,
  shouldShowWorkspaceTabStrip,
  type SplitPaneMode,
  type WorkspaceTabInput,
  type WorkspaceTabItem,
  type WorkspaceTabRouteKind,
} from "./workspace-tabs-reducers.ts";

export {
  matchWorkspaceTab,
  shouldShowWorkspaceTabStrip,
  type SplitPaneMode,
  type WorkspaceTabInput,
  type WorkspaceTabItem,
  type WorkspaceTabRouteKind,
};

export const WORKSPACE_TABS_STORAGE_KEY = "inkade:workspace-tabs";
export const DEFAULT_SPLIT_PRIMARY_RATIO = 62;
export const MIN_SPLIT_PRIMARY_RATIO = 30;
export const MAX_SPLIT_PRIMARY_RATIO = 75;

export interface WorkspaceTabsState {
  readonly tabs: readonly WorkspaceTabItem[];
  readonly activeTabId: string | null;
  readonly closedTabs: readonly WorkspaceTabItem[];

  readonly splitOpen: boolean;
  readonly splitMode: SplitPaneMode;
  readonly splitDocId: DocumentId | null;
  readonly splitPrimaryRatio: number;

  readonly syncRouteToActiveTab: (input: WorkspaceTabInput) => void;
  readonly openTab: (
    input: WorkspaceTabInput,
    options?: { readonly inNewTab?: boolean | undefined },
  ) => WorkspaceTabItem;
  readonly activateTab: (tabId: string) => WorkspaceTabItem | null;
  readonly switchToTabIndex: (zeroBasedIndex: number) => WorkspaceTabItem | null;
  readonly closeTab: (tabId?: string) => WorkspaceTabItem | null;
  readonly closeOtherTabs: (keepTabId: string) => WorkspaceTabItem | null;
  readonly reopenLastClosedTab: () => WorkspaceTabItem | null;
  readonly updateTabTitle: (
    matcher: { readonly path?: string | undefined; readonly docId?: DocumentId | undefined },
    title: string,
    kind?: DocumentKind,
  ) => void;
  readonly promoteDraftTabToDoc: (draftPath: string, nextTab: WorkspaceTabInput) => void;

  readonly openSplitDoc: (docId: DocumentId) => void;
  readonly openSplitDaily: () => void;
  readonly setSplitMode: (mode: SplitPaneMode | "closed") => void;
  readonly setSplitDocId: (docId: DocumentId | null) => void;
  readonly setSplitPrimaryRatio: (ratio: number) => void;
  readonly closeSplit: () => void;
  readonly resetAll: () => void;
}

export const useWorkspaceTabsStore = create<WorkspaceTabsState>()(
  persist(
    (set, get) => ({
      tabs: [],
      activeTabId: null,
      closedTabs: [],
      splitOpen: false,
      splitMode: "doc",
      splitDocId: null,
      splitPrimaryRatio: DEFAULT_SPLIT_PRIMARY_RATIO,

      syncRouteToActiveTab: (input) => {
        const patch = reduceSyncRouteToActiveTab(get(), input);
        if (patch) set(patch);
      },

      openTab: (input, options) => {
        const { tab, patch } = reduceOpenTab(get(), input, options);
        set(patch);
        return tab;
      },

      activateTab: (tabId) => {
        const state = get();
        const found = state.tabs.find((tab) => tab.id === tabId) ?? null;
        if (!found) return null;
        if (state.activeTabId !== found.id) set({ activeTabId: found.id });
        return found;
      },

      switchToTabIndex: (zeroBasedIndex) => {
        const state = get();
        if (state.tabs.length === 0 || zeroBasedIndex < 0) return null;
        const targetIndex =
          zeroBasedIndex === 8 && state.tabs.length < 9
            ? state.tabs.length - 1
            : zeroBasedIndex;
        const found = state.tabs[targetIndex] ?? null;
        if (!found) return null;
        if (state.activeTabId !== found.id) set({ activeTabId: found.id });
        return found;
      },

      closeTab: (tabId) => {
        const result = reduceCloseTab(get(), tabId);
        if (!result) return null;
        set(result.patch);
        return result.active;
      },

      closeOtherTabs: (keepTabId) => {
        const state = get();
        const kept = state.tabs.find((tab) => tab.id === keepTabId);
        if (!kept) return null;
        const dropped = state.tabs.filter((tab) => tab.id !== keepTabId).reverse();
        const nextClosed = [...dropped, ...state.closedTabs].slice(0, MAX_CLOSED_TABS);
        set({ tabs: [kept], activeTabId: kept.id, closedTabs: nextClosed });
        return kept;
      },

      reopenLastClosedTab: () => {
        const result = reduceReopenLastClosedTab(get());
        if (!result) return null;
        set(result.patch);
        return result.tab;
      },

      updateTabTitle: (matcher, title, kind) => {
        const cleanTitle = title.trim();
        if (!cleanTitle) return;
        const state = get();
        let changed = false;
        const nextTabs = state.tabs.map((tab) => {
          const matchesPath = matcher.path !== undefined && tab.path === matcher.path;
          const matchesDoc = matcher.docId !== undefined && tab.docId === matcher.docId;
          if (!matchesPath && !matchesDoc) return tab;
          if (tab.title === cleanTitle && (kind === undefined || tab.kind === kind)) return tab;
          changed = true;
          return { ...tab, title: cleanTitle, ...(kind !== undefined ? { kind } : {}) };
        });
        if (changed) set({ tabs: nextTabs });
      },

      promoteDraftTabToDoc: (draftPath, nextTab) => {
        const state = get();
        const draftBasePath = draftPath.split("?")[0] ?? draftPath;
        const idx = state.tabs.findIndex(
          (tab) =>
            tab.routeKind === "doc-new" &&
            (tab.path === draftPath || (tab.path.split("?")[0] ?? tab.path) === draftBasePath),
        );
        if (idx < 0) return;
        const target = state.tabs[idx]!;
        const nextTabs = [...state.tabs];
        nextTabs[idx] = { id: target.id, ...nextTab };
        set({ tabs: nextTabs });
      },

      openSplitDoc: (docId) => set({ splitOpen: true, splitMode: "doc", splitDocId: docId }),
      openSplitDaily: () => set({ splitOpen: true, splitMode: "daily" }),
      setSplitMode: (mode) => {
        if (mode === "closed") {
          set({ splitOpen: false });
          return;
        }
        set({ splitOpen: true, splitMode: mode });
      },
      setSplitDocId: (docId) =>
        set((prev) => ({
          splitDocId: docId,
          splitOpen: docId ? true : prev.splitOpen,
          splitMode: docId ? "doc" : prev.splitMode,
        })),
      setSplitPrimaryRatio: (ratio) =>
        set((prev) => {
          const clamped = Number.isFinite(ratio)
            ? clamp(Math.round(ratio), MIN_SPLIT_PRIMARY_RATIO, MAX_SPLIT_PRIMARY_RATIO)
            : DEFAULT_SPLIT_PRIMARY_RATIO;
          return Math.abs(prev.splitPrimaryRatio - clamped) < 0.25
            ? prev
            : { splitPrimaryRatio: clamped };
        }),
      closeSplit: () => set({ splitOpen: false }),
      resetAll: () =>
        set({
          tabs: [],
          activeTabId: null,
          closedTabs: [],
          splitOpen: false,
          splitMode: "doc",
          splitDocId: null,
          splitPrimaryRatio: DEFAULT_SPLIT_PRIMARY_RATIO,
        }),
    }),
    {
      name: WORKSPACE_TABS_STORAGE_KEY,
      storage: createJSONStorage(() => createSafeWebStorage()),
      partialize: (state) => ({
        tabs: state.tabs,
        activeTabId: state.activeTabId,
        closedTabs: state.closedTabs,
        splitOpen: state.splitOpen,
        splitMode: state.splitMode,
        splitDocId: state.splitDocId,
        splitPrimaryRatio: state.splitPrimaryRatio,
      }),
    },
  ),
);

registerScopedClientState("workspace-tabs", {
  scope: "workspace",
  storageKey: WORKSPACE_TABS_STORAGE_KEY,
  reset: () => {
    useWorkspaceTabsStore.getState().resetAll();
  },
});
