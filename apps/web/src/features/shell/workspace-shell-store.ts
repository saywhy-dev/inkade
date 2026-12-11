import type {
  AskContextMode,
  AskSynthesisDepth,
  DocumentId,
  EntityCommentId,
  EntityRef,
  InkadePlaceChangedPayload,
  InkadeSaveStateChangedPayload,
  OutlineNodeId,
  ProjectId,
  PublicSiteSourceType,
  SavedViewId,
  SelectionAnchor,
  Space,
  SpaceId,
  TaskId,
} from "@inkade/core";
import type { ActiveAgentToolCall } from "@inkade/sdk/react";
import { create } from "zustand";
import { DEFAULT_SETTINGS_SECTION, type SettingsSectionId } from "../../pages/settings/types.ts";
import {
  type InspectorFocusSubTarget,
  type InspectorOpenTarget,
  type InspectorPrimaryTab,
  mapInspectorOpenTarget,
  type WorkspaceRightRailKind,
} from "./route-meta.ts";
import { useWorkspaceTabsStore } from "./workspace-tabs-store.ts";

export interface DispatchThreadTarget {
  readonly target: EntityRef;
  readonly spaceId?: SpaceId | undefined;
  readonly title: string;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly selectionAnchor?: SelectionAnchor | null | undefined;
  readonly excerpt: string;
  readonly defaultTitle?: string | undefined;
}

export interface ShellQuickCapturePrefill {
  /** Unified creation mode preselect: note / task / daily / inbox, or `space` for a space-scoped note. */
  readonly target?: "note" | "task" | "daily" | "inbox" | "space" | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly sourceUrl?: string | undefined;
}

export interface ShellAskPrefill {
  readonly contextMode: AskContextMode;
  readonly spaceId?: SpaceId | undefined;
  readonly savedViewId?: SavedViewId | undefined;
  readonly tag?: string | undefined;
  readonly selectedDocIds?: readonly DocumentId[] | undefined;
  readonly selectedTaskIds?: readonly TaskId[] | undefined;
  readonly selectedProjectIds?: readonly ProjectId[] | undefined;
  readonly commentIds?: readonly EntityCommentId[] | undefined;
  readonly strictGrounded?: boolean | undefined;
  readonly depth?: AskSynthesisDepth | undefined;
  readonly question?: string | undefined;
}

export interface ShellGardenPresetSource {
  readonly sourceType: PublicSiteSourceType;
  readonly sourceId: string;
  readonly suggestedTitle?: string | undefined;
}

export interface NavigationBlockerOptions {
  readonly onSaveAndLeave?: (() => Promise<boolean> | boolean) | undefined;
  readonly onDiscardAndLeave?: (() => void) | undefined;
}

export interface UnsavedBlockerRegistration {
  readonly shouldBlock: boolean;
  readonly confirmMessage: string;
  readonly options?: NavigationBlockerOptions | undefined;
}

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

export interface WorkspaceShellState {
  readonly activeUnsavedBlocker: UnsavedBlockerRegistration;
  readonly pendingDraftMaterializePath: string | null;
  readonly setActiveUnsavedBlocker: (next: UnsavedBlockerRegistration) => void;
  readonly clearActiveUnsavedBlocker: () => void;
  readonly setPendingDraftMaterializePath: (path: string | null) => void;
  readonly consumePendingDraftMaterializePath: (nextPathname: string) => boolean;
  readonly resetTransientNavigationState: () => void;

  readonly activeRightRail: WorkspaceRightRailKind | null;
  readonly inspectorTab: InspectorPrimaryTab;
  readonly inspectorFocusSubTarget: InspectorFocusSubTarget | null;
  readonly inspectorFocusSeq: number;

  readonly realtimeState: string;
  readonly reconnectAttempt: number;
  readonly activeAgentTools: readonly ActiveAgentToolCall[];

  readonly mobileNavOpen: boolean;
  readonly peekOpen: boolean;
  readonly commandOpen: boolean;
  readonly shortcutsOpen: boolean;
  readonly onboardingOpen: boolean;
  readonly savedViewDialogOpen: boolean;
  readonly settingsModalOpen: boolean;
  readonly settingsModalSection: SettingsSectionId;
  readonly quickCaptureOpen: boolean;
  readonly quickCapturePrefill: ShellQuickCapturePrefill | null;
  readonly askPrefill: ShellAskPrefill | null;
  readonly spaceDialog: {
    readonly open: boolean;
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  };
  readonly gardenDialog: {
    readonly open: boolean;
    readonly presetSource?: ShellGardenPresetSource | null | undefined;
  };
  readonly dispatchDialogTarget: DispatchThreadTarget | null;
  readonly sidePeekDocId: DocumentId | null;
  readonly dailySerendipitySeq: number;

  readonly reportedSaveState: InkadeSaveStateChangedPayload;
  readonly reportedPlace: InkadePlaceChangedPayload | null;

  readonly setActiveRightRail: (
    next:
      | WorkspaceRightRailKind
      | null
      | ((prev: WorkspaceRightRailKind | null) => WorkspaceRightRailKind | null),
  ) => void;
  readonly toggleRightRail: (kind: WorkspaceRightRailKind) => void;
  readonly openInspectorTab: (target?: InspectorOpenTarget) => void;
  readonly setInspectorTab: (tab: InspectorPrimaryTab) => void;
  readonly setInspectorOpen: (open: boolean) => void;
  readonly toggleInspector: () => void;

  readonly setRealtimeSnapshot: (snapshot: {
    readonly state: string;
    readonly reconnectAttempt: number;
    readonly activeTools: readonly ActiveAgentToolCall[];
  }) => void;
  readonly setMobileNavOpen: (open: boolean) => void;
  readonly setPeekOpen: (open: boolean) => void;
  readonly setCommandOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  readonly setShortcutsOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  readonly setOnboardingOpen: (open: boolean) => void;
  readonly setSavedViewDialogOpen: (open: boolean) => void;
  readonly openSettingsModal: (section?: SettingsSectionId) => void;
  readonly setSettingsModalOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  readonly openQuickCapture: (prefill?: ShellQuickCapturePrefill) => void;
  readonly setQuickCaptureOpen: (open: boolean) => void;
  readonly openAskWithScope: (prefill: ShellAskPrefill) => void;
  readonly clearAskPrefill: () => void;
  readonly openCreateSpaceDialog: (options?: {
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void;
  readonly openEditSpaceDialog: (space: Space | null) => void;
  readonly setSpaceDialogOpen: (open: boolean) => void;
  readonly openGardenDialog: (presetSource?: ShellGardenPresetSource | null) => void;
  readonly setGardenDialogOpen: (open: boolean) => void;
  readonly openDispatchAdeDialog: (target: DispatchThreadTarget | null) => void;
  readonly openSidePeek: (docId: DocumentId) => void;
  readonly closeSidePeek: () => void;
  readonly openSplitDocument: (docId: DocumentId) => void;
  readonly triggerDailySerendipity: () => void;
  readonly setReportedSaveState: (payload: InkadeSaveStateChangedPayload) => void;
  readonly setReportedPlace: (payload: InkadePlaceChangedPayload | null) => void;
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
