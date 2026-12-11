import type { DocumentId } from "@inkade/core";
import { create } from "zustand";
import { DEFAULT_SETTINGS_SECTION } from "../../pages/settings/types.ts";
import { mapInspectorOpenTarget } from "./route-meta.ts";
import type {
  UnsavedBlockerRegistration,
  WorkspaceShellState,
} from "./workspace-shell-types.ts";
import { useWorkspaceTabsStore } from "./workspace-tabs-store.ts";

export type * from "./workspace-shell-types.ts";

const EMPTY_BLOCKER: UnsavedBlockerRegistration = {
  shouldBlock: false,
  confirmMessage: "",
};

export function setUnsavedNavigationBlocker(next: UnsavedBlockerRegistration): void {
  useWorkspaceShellStore.getState().setActiveUnsavedBlocker(next);
}

export function clearUnsavedNavigationBlocker(): void {
  useWorkspaceShellStore.getState().clearActiveUnsavedBlocker();
}

export function getUnsavedNavigationBlocker(): UnsavedBlockerRegistration {
  return useWorkspaceShellStore.getState().activeUnsavedBlocker;
}

export function allowNextDraftMaterializationNavigation(docId: DocumentId): void {
  useWorkspaceShellStore.getState().setPendingDraftMaterializePath(`/docs/${docId}`);
}

export function consumeDraftMaterializationBypass(nextPathname: string): boolean {
  return useWorkspaceShellStore.getState().consumePendingDraftMaterializePath(nextPathname);
}

export const useWorkspaceShellStore = create<WorkspaceShellState>()((set, get) => ({
  activeUnsavedBlocker: EMPTY_BLOCKER,
  pendingDraftMaterializePath: null,
  setActiveUnsavedBlocker: (next) => set({ activeUnsavedBlocker: next }),
  clearActiveUnsavedBlocker: () => set({ activeUnsavedBlocker: EMPTY_BLOCKER }),
  setPendingDraftMaterializePath: (path) => set({ pendingDraftMaterializePath: path }),
  consumePendingDraftMaterializePath: (nextPathname) => {
    const current = get().pendingDraftMaterializePath;
    if (current && nextPathname === current) {
      set({ pendingDraftMaterializePath: null });
      return true;
    }
    return false;
  },
  resetTransientNavigationState: () =>
    set({
      activeUnsavedBlocker: EMPTY_BLOCKER,
      pendingDraftMaterializePath: null,
    }),

  activeRightRail: null,
  inspectorTab: "properties",
  inspectorFocusSubTarget: null,
  inspectorFocusSeq: 0,

  realtimeState: "connecting",
  reconnectAttempt: 0,
  activeAgentTools: [],

  mobileNavOpen: false,
  peekOpen: false,
  commandOpen: false,
  shortcutsOpen: false,
  onboardingOpen: false,
  savedViewDialogOpen: false,
  settingsModalOpen: false,
  settingsModalSection: DEFAULT_SETTINGS_SECTION,
  quickCaptureOpen: false,
  quickCapturePrefill: null,
  askPrefill: null,
  spaceDialog: { open: false },
  gardenDialog: { open: false },
  dispatchDialogTarget: null,
  sidePeekDocId: null,
  dailySerendipitySeq: 0,

  reportedSaveState: { state: "saved", leaveLosesWork: false },
  reportedPlace: null,

  setActiveRightRail: (next) =>
    set((state) => ({
      activeRightRail: typeof next === "function" ? next(state.activeRightRail) : next,
    })),

  toggleRightRail: (kind) =>
    set((state) => ({
      activeRightRail: state.activeRightRail === kind ? null : kind,
    })),

  openInspectorTab: (target = "properties") =>
    set((state) => {
      const mapped = mapInspectorOpenTarget(target);
      return {
        inspectorTab: mapped.tab,
        inspectorFocusSubTarget: mapped.subTarget,
        inspectorFocusSeq: state.inspectorFocusSeq + 1,
        activeRightRail: "inspector",
      };
    }),

  setInspectorTab: (tab) => set({ inspectorTab: tab }),

  setInspectorOpen: (open) =>
    set((state) => ({
      activeRightRail: open
        ? "inspector"
        : state.activeRightRail === "inspector"
          ? null
          : state.activeRightRail,
    })),

  toggleInspector: () =>
    set((state) => ({
      activeRightRail: state.activeRightRail === "inspector" ? null : "inspector",
    })),

  setRealtimeSnapshot: ({ state: realtimeState, reconnectAttempt, activeTools }) =>
    set({
      realtimeState,
      reconnectAttempt,
      activeAgentTools: activeTools,
    }),

  setMobileNavOpen: (open) => set({ mobileNavOpen: open }),
  setPeekOpen: (open) => set({ peekOpen: open }),

  setCommandOpen: (next) =>
    set((state) => ({
      commandOpen: typeof next === "function" ? next(state.commandOpen) : next,
    })),

  setShortcutsOpen: (next) =>
    set((state) => ({
      shortcutsOpen: typeof next === "function" ? next(state.shortcutsOpen) : next,
    })),

  setOnboardingOpen: (open) => set({ onboardingOpen: open }),
  setSavedViewDialogOpen: (open) => set({ savedViewDialogOpen: open }),

  openSettingsModal: (section) =>
    set({
      settingsModalOpen: true,
      settingsModalSection: section ?? DEFAULT_SETTINGS_SECTION,
    }),

  setSettingsModalOpen: (next) =>
    set((state) => {
      const nextOpen = typeof next === "function" ? next(state.settingsModalOpen) : next;
      return {
        settingsModalOpen: nextOpen,
        ...(nextOpen ? {} : { settingsModalSection: DEFAULT_SETTINGS_SECTION }),
      };
    }),

  openQuickCapture: (prefill) => {
    set({
      mobileNavOpen: false,
      quickCapturePrefill: prefill ?? null,
      quickCaptureOpen: true,
    });
  },

  setQuickCaptureOpen: (open) =>
    set((state) => ({
      quickCaptureOpen: open,
      ...(open ? {} : { quickCapturePrefill: null }),
      ...(open
        ? {
            mobileNavOpen: false,
            activeRightRail: state.activeRightRail === "ask" ? null : state.activeRightRail,
          }
        : {}),
    })),

  openAskWithScope: (prefill) =>
    set({
      mobileNavOpen: false,
      askPrefill: prefill,
      activeRightRail: "ask",
    }),

  clearAskPrefill: () => set({ askPrefill: null }),

  openCreateSpaceDialog: (options) =>
    set({
      spaceDialog: {
        open: true,
        ...(options?.defaultParentId !== undefined
          ? { defaultParentId: options.defaultParentId }
          : {}),
      },
    }),

  openEditSpaceDialog: (editingSpace) =>
    set({
      spaceDialog: {
        open: true,
        editingSpace,
      },
    }),

  setSpaceDialogOpen: (open) =>
    set((state) => ({
      spaceDialog: { ...state.spaceDialog, open },
    })),

  openGardenDialog: (presetSource) =>
    set({
      gardenDialog: {
        open: true,
        presetSource: presetSource ?? null,
      },
    }),

  setGardenDialogOpen: (open) =>
    set((state) => ({
      gardenDialog: {
        open,
        ...(open ? { presetSource: state.gardenDialog.presetSource } : {}),
      },
    })),

  openDispatchAdeDialog: (target) => set({ dispatchDialogTarget: target }),
  openSidePeek: (sidePeekDocId) => set({ sidePeekDocId }),
  closeSidePeek: () => set({ sidePeekDocId: null }),

  openSplitDocument: (docId) => {
    set({ activeRightRail: null });
    useWorkspaceTabsStore.getState().openSplitDoc(docId);
  },

  triggerDailySerendipity: () =>
    set((state) => ({
      dailySerendipitySeq: state.dailySerendipitySeq + 1,
    })),

  setReportedSaveState: (reportedSaveState) => set({ reportedSaveState }),
  setReportedPlace: (reportedPlace) => set({ reportedPlace }),
}));
