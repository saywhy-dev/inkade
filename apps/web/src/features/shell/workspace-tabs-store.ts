import { clamp, type DocumentId, type DocumentKind } from "@inkade/core";
import { t } from "@inkade/i18n";
import { inkadeNotifier } from "@inkade/ui";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { flushActiveSaveHandlers } from "../../lib/shortcuts.ts";
import { createSafeWebStorage } from "../../lib/storage.ts";
import { registerScopedClientState } from "../../lib/user-scoped-storage.ts";
import {
  MAX_CLOSED_TABS,
  matchWorkspaceTab,
  reduceCloseTab,
  reduceOpenTab,
  reduceReopenLastClosedTab,
  reduceSyncRouteToActiveTab,
  shouldShowWorkspaceTabStrip as reduceShouldShowWorkspaceTabStrip,
  type SplitPaneMode,
  type WorkspaceTabInput,
  type WorkspaceTabItem,
  type WorkspaceTabRouteKind,
} from "./workspace-tabs-reducers.ts";

export {
  matchWorkspaceTab,
  type SplitPaneMode,
  type WorkspaceTabInput,
  type WorkspaceTabItem,
  type WorkspaceTabRouteKind,
};

/**
 * Shows the internal tab strip in Web browsers only when 2+ tabs are open (collapsing single-tab
 * chrome to reclaim vertical writing canvas), while Tauri Desktop keeps even a single tab visible.
 */
export function shouldShowWorkspaceTabStrip(
  enableWorkspaceTabs: boolean,
  tabCount: number,
  isTauriDesktop = false,
): boolean {
  if (!enableWorkspaceTabs) return false;
  return isTauriDesktop ? tabCount > 0 : reduceShouldShowWorkspaceTabStrip(enableWorkspaceTabs, tabCount);
}

export interface TabCloseDirtyState {
  readonly shouldBlock: boolean;
  readonly confirmMessage?: string | undefined;
  readonly onSaveAndClose?: (() => Promise<boolean> | boolean) | undefined;
  readonly onDiscardAndClose?: (() => void) | undefined;
}

export interface CloseTabOptions {
  readonly force?: boolean | undefined;
  readonly skipFlush?: boolean | undefined;
  readonly confirmDiscard?: ((confirmMessage: string) => boolean) | undefined;
}

export interface RequestCloseTabOptions {
  readonly currentPath?: string | undefined;
  readonly onNavigatePath?: ((nextPath: string) => void) | undefined;
}

export interface PendingTabClosePrompt {
  readonly mode: "single" | "others" | "right";
  readonly tabId: string;
  readonly confirmMessage: string;
  readonly hasSaveAndClose: boolean;
  readonly currentPath?: string | undefined;
  readonly navigateAfterClose?: ((nextPath: string) => void) | undefined;
}

const activeDirtyTabResolvers = new Set<() => TabCloseDirtyState>();
let activeDialogHostCount = 0;

export function registerTabCloseDirtyResolver(
  resolver: () => TabCloseDirtyState,
): () => void {
  activeDirtyTabResolvers.add(resolver);
  return () => {
    activeDirtyTabResolvers.delete(resolver);
  };
}

export function registerTabCloseDialogHost(): () => void {
  activeDialogHostCount += 1;
  return () => {
    activeDialogHostCount = Math.max(0, activeDialogHostCount - 1);
  };
}

function hasTabCloseDialogHost(): boolean {
  return activeDialogHostCount > 0;
}

function resolveDirtyTabCloseState(): TabCloseDirtyState | null {
  for (const resolver of activeDirtyTabResolvers) {
    const state = resolver();
    if (state.shouldBlock) return state;
  }
  return null;
}

function confirmOrBlockDirtyTabClose(
  options: CloseTabOptions | undefined,
): { readonly allowed: boolean; readonly dirtyState: TabCloseDirtyState | null } {
  if (!options?.skipFlush) {
    flushActiveSaveHandlers();
  }
  if (options?.force) {
    return { allowed: true, dirtyState: null };
  }
  const dirtyState = resolveDirtyTabCloseState();
  if (!dirtyState?.shouldBlock) {
    return { allowed: true, dirtyState: null };
  }
  const message = dirtyState.confirmMessage || t("document.unsavedConfirmMessage");
  const confirmed = options?.confirmDiscard ? options.confirmDiscard(message) : false;
  if (!confirmed) {
    if (!options?.confirmDiscard) {
      inkadeNotifier.warning(message);
    }
    return { allowed: false, dirtyState };
  }
  dirtyState.onDiscardAndClose?.();
  return { allowed: true, dirtyState };
}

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

  readonly pendingClosePrompt: PendingTabClosePrompt | null;
  readonly pendingCloseSaving: boolean;

  readonly syncRouteToActiveTab: (
    input: WorkspaceTabInput,
    options?: { readonly historyTraversal?: boolean | undefined },
  ) => void;
  readonly openTab: (
    input: WorkspaceTabInput,
    options?: { readonly inNewTab?: boolean | undefined },
  ) => WorkspaceTabItem;
  readonly activateTab: (tabId: string) => WorkspaceTabItem | null;
  readonly switchToTabIndex: (zeroBasedIndex: number) => WorkspaceTabItem | null;
  readonly closeTab: (tabId?: string, options?: CloseTabOptions) => WorkspaceTabItem | null;
  readonly closeOtherTabs: (keepTabId: string, options?: CloseTabOptions) => WorkspaceTabItem | null;
  readonly closeTabsToRight: (tabId: string, options?: CloseTabOptions) => WorkspaceTabItem | null;
  readonly requestCloseTab: (tabId?: string, options?: RequestCloseTabOptions) => WorkspaceTabItem | null;
  readonly cancelPendingClosePrompt: () => void;
  readonly discardPendingClosePrompt: () => WorkspaceTabItem | null;
  readonly saveAndClosePendingPrompt: () => Promise<boolean>;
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
      pendingClosePrompt: null,
      pendingCloseSaving: false,

      syncRouteToActiveTab: (input, options) => {
        const patch = reduceSyncRouteToActiveTab(get(), input, options);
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

      closeTab: (tabId, options) => {
        const state = get();
        const targetId = tabId ?? state.activeTabId;
        if (!targetId || !state.tabs.some((tab) => tab.id === targetId)) return null;
        if (targetId === state.activeTabId) {
          const check = confirmOrBlockDirtyTabClose(options);
          if (!check.allowed) return null;
        }
        const result = reduceCloseTab(get(), targetId);
        if (!result) return null;
        set(result.patch);
        return result.active;
      },

      closeOtherTabs: (keepTabId, options) => {
        const state = get();
        const kept = state.tabs.find((tab) => tab.id === keepTabId);
        if (!kept) return null;
        if (state.tabs.length <= 1) return kept;
        if (state.activeTabId !== null && state.activeTabId !== keepTabId) {
          const check = confirmOrBlockDirtyTabClose(options);
          if (!check.allowed) return null;
        }
        const latest = get();
        const latestKept = latest.tabs.find((tab) => tab.id === keepTabId);
        if (!latestKept) return null;
        const dropped = latest.tabs.filter((tab) => tab.id !== keepTabId).reverse();
        const nextClosed = [...dropped, ...latest.closedTabs].slice(0, MAX_CLOSED_TABS);
        set({ tabs: [latestKept], activeTabId: latestKept.id, closedTabs: nextClosed });
        return latestKept;
      },

      closeTabsToRight: (tabId, options) => {
        const state = get();
        const idx = state.tabs.findIndex((tab) => tab.id === tabId);
        if (idx < 0 || idx === state.tabs.length - 1) return null;
        const dropped = state.tabs.slice(idx + 1);
        const closesActive =
          state.activeTabId !== null && dropped.some((tab) => tab.id === state.activeTabId);
        if (closesActive) {
          const check = confirmOrBlockDirtyTabClose(options);
          if (!check.allowed) return null;
        }
        const latest = get();
        const latestIdx = latest.tabs.findIndex((tab) => tab.id === tabId);
        if (latestIdx < 0 || latestIdx === latest.tabs.length - 1) return null;
        const remaining = latest.tabs.slice(0, latestIdx + 1);
        const latestDropped = latest.tabs.slice(latestIdx + 1).reverse();
        const nextClosed = [...latestDropped, ...latest.closedTabs].slice(0, MAX_CLOSED_TABS);
        const nextActive =
          remaining.find((tab) => tab.id === latest.activeTabId) ?? remaining[remaining.length - 1]!;
        set({ tabs: remaining, activeTabId: nextActive.id, closedTabs: nextClosed });
        return nextActive;
      },

      requestCloseTab: (tabId, options) => {
        const state = get();
        const targetId = tabId ?? state.activeTabId;
        if (!targetId || !state.tabs.some((tab) => tab.id === targetId)) return null;
        const isClosingActive = targetId === state.activeTabId;
        if (isClosingActive) {
          flushActiveSaveHandlers();
          const dirtyState = resolveDirtyTabCloseState();
          if (dirtyState?.shouldBlock) {
            if (hasTabCloseDialogHost()) {
              set({
                pendingClosePrompt: {
                  mode: "single",
                  tabId: targetId,
                  confirmMessage: dirtyState.confirmMessage || t("document.unsavedConfirmMessage"),
                  hasSaveAndClose: Boolean(dirtyState.onSaveAndClose),
                  currentPath: options?.currentPath,
                  navigateAfterClose: options?.onNavigatePath,
                },
                pendingCloseSaving: false,
              });
              return null;
            }
            const next = get().closeTab(targetId, { skipFlush: true });
            if (next && next.path !== options?.currentPath) {
              options?.onNavigatePath?.(next.path);
            }
            return next;
          }
        }
        const next = get().closeTab(targetId, { force: true, skipFlush: true });
        if (isClosingActive && next && next.path !== options?.currentPath) {
          options?.onNavigatePath?.(next.path);
        }
        return next;
      },

      cancelPendingClosePrompt: () => {
        set({ pendingClosePrompt: null, pendingCloseSaving: false });
      },

      discardPendingClosePrompt: () => {
        const prompt = get().pendingClosePrompt;
        if (!prompt) return null;
        resolveDirtyTabCloseState()?.onDiscardAndClose?.();
        set({ pendingClosePrompt: null, pendingCloseSaving: false });
        const next =
          prompt.mode === "others"
            ? get().closeOtherTabs(prompt.tabId, { force: true, skipFlush: true })
            : prompt.mode === "right"
              ? get().closeTabsToRight(prompt.tabId, { force: true, skipFlush: true })
              : get().closeTab(prompt.tabId, { force: true, skipFlush: true });
        if (next && next.path !== prompt.currentPath) {
          prompt.navigateAfterClose?.(next.path);
        }
        return next;
      },

      saveAndClosePendingPrompt: async () => {
        const prompt = get().pendingClosePrompt;
        if (!prompt) return false;
        const dirtyState = resolveDirtyTabCloseState();
        if (!dirtyState?.onSaveAndClose) {
          set({ pendingClosePrompt: null, pendingCloseSaving: false });
          return false;
        }
        set({ pendingCloseSaving: true });
        try {
          const ok = await Promise.resolve(dirtyState.onSaveAndClose());
          if (!ok) {
            set({ pendingClosePrompt: null, pendingCloseSaving: false });
            return false;
          }
          set({ pendingClosePrompt: null, pendingCloseSaving: false });
          const next =
            prompt.mode === "others"
              ? get().closeOtherTabs(prompt.tabId, { force: true, skipFlush: true })
              : prompt.mode === "right"
                ? get().closeTabsToRight(prompt.tabId, { force: true, skipFlush: true })
                : get().closeTab(prompt.tabId, { force: true, skipFlush: true });
          if (next && next.path !== prompt.currentPath) {
            prompt.navigateAfterClose?.(next.path);
          }
          return true;
        } catch {
          set({ pendingClosePrompt: null, pendingCloseSaving: false });
          return false;
        }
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
          pendingClosePrompt: null,
          pendingCloseSaving: false,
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
