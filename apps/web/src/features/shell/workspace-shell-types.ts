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
import type { SettingsSectionId } from "../../pages/settings/types.ts";
import type {
  InspectorFocusSubTarget,
  InspectorOpenTarget,
  InspectorPrimaryTab,
  WorkspaceRightRailKind,
} from "./route-meta.ts";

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
