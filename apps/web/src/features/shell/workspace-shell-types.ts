import type {
  CORE_ENTITY_TYPES,
  DocumentId,
  DocumentKind,
  EntityCommentId,
  EntityRef,
  OutlineNodeId,
  ProjectId,
  PublicSiteSourceType,
  QuickCaptureDestination,
  QuickCaptureIntent,
  RenderAdhocContextPackInput,
  SavedViewDisplayMode,
  SavedViewFilterRule,
  SavedViewSortRule,
  SelectionAnchor,
  Space,
  SpaceId,
  TaskPriority,
  TaskScheduleSlot,
  WorkflowStateId,
} from "@inkade/core";
import type {
  InkadePlaceChangedPayload,
  InkadeSaveStateChangedPayload,
} from "@inkade/core/embed-bridge";

export interface SidePeekAnchor {
  readonly nodeId?: OutlineNodeId | undefined;
  readonly heading?: string | undefined;
  readonly comment?: EntityCommentId | undefined;
}

export interface SavedViewDialogDraft {
  readonly spaceId?: SpaceId | null | undefined;
  readonly kind?: DocumentKind | null | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly displayMode?: SavedViewDisplayMode | undefined;
  readonly groupByField?: string | undefined;
  /** Full canonical filter rules (multi-select / exclusion) captured from the live Library view. */
  readonly filterRules?: readonly SavedViewFilterRule[] | undefined;
  readonly searchText?: string | undefined;
  readonly sortRules?: readonly SavedViewSortRule[] | null | undefined;
  readonly visibleColumns?: readonly string[] | null | undefined;
  readonly columnWidths?: Readonly<Record<string, number>> | null | undefined;
}
import type { ActiveAgentToolCall, RecentAgentToolFailure } from "@inkade/client-runtime";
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
  /** 2D creation preselect: `intent` (`note` / `task`) × `destination` (`inbox` / `space` / `daily`). */
  readonly intent?: QuickCaptureIntent | undefined;
  readonly destination?: QuickCaptureDestination | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly linkedDocumentId?: DocumentId | undefined;
  readonly dailyTaskMode?: boolean | undefined;
  readonly unscheduled?: boolean | undefined;
  readonly scheduledDate?: string | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly sourceUrl?: string | undefined;
  readonly showUrlField?: boolean | undefined;
}

export type ContextPackExportSource =
  | "library_view"
  | "library_selection"
  | "highlights"
  | "document"
  | "command_palette"
  | "connect_ai";

/** Scope payload handed to `POST /api/v1/context-packs/render-adhoc` (never persisted). */
export type ContextPackExportInput = Omit<
  RenderAdhocContextPackInput,
  "maxTokens" | "promptPreset"
>;

export interface ContextPackExportRequest {
  readonly source: ContextPackExportSource;
  /** Scope title translated at request time (current space, saved view, document title…). */
  readonly title: string;
  readonly input: ContextPackExportInput;
  /** Honest caveat about what the selection could not express (e.g. only loaded pages). */
  readonly note?: string | undefined;
}

export interface ShellGardenPresetSource {
  readonly sourceType: PublicSiteSourceType;
  readonly sourceId: string;
  readonly suggestedTitle?: string | undefined;
}

export type UnsavedBlockerOwner = "main-doc" | "peek-doc" | "settings";

export interface NavigationBlockerOptions {
  readonly owner?: UnsavedBlockerOwner | undefined;
  readonly onSaveAndLeave?: (() => Promise<boolean> | boolean) | undefined;
  readonly onDiscardAndLeave?: (() => void) | undefined;
}

export interface UnsavedBlockerRegistration {
  readonly shouldBlock: boolean;
  readonly confirmMessage: string;
  readonly options?: NavigationBlockerOptions | undefined;
}

export interface ResolvedUnsavedBlocker extends UnsavedBlockerRegistration {
  readonly owner: UnsavedBlockerOwner | null;
}

export type SpaceSchemaDialogEntityType =
  | typeof CORE_ENTITY_TYPES.byKey.Document
  | typeof CORE_ENTITY_TYPES.byKey.Task
  | typeof CORE_ENTITY_TYPES.byKey.Project;

export interface SpaceSchemaDialogOptions {
  readonly defaultEntityType?: SpaceSchemaDialogEntityType | undefined;
  readonly lockEntityType?: boolean | undefined;
  readonly projectId?: ProjectId | undefined;
}

export interface SpaceSchemaDialogState extends SpaceSchemaDialogOptions {
  readonly open: boolean;
  readonly spaceId?: SpaceId | null | undefined;
}

export interface WorkspaceShellState {
  readonly unsavedBlockers: Readonly<Partial<Record<UnsavedBlockerOwner, UnsavedBlockerRegistration>>>;
  readonly pendingDraftMaterializePath: string | null;
  readonly setUnsavedBlockerForOwner: (
    owner: UnsavedBlockerOwner,
    next: UnsavedBlockerRegistration,
  ) => void;
  readonly clearUnsavedBlockerForOwner: (owner?: UnsavedBlockerOwner) => void;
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
  readonly recentAgentToolFailures: readonly RecentAgentToolFailure[];
  readonly dismissedAgentToolFailureIds: readonly string[];

  readonly mobileNavOpen: boolean;
  readonly peekOpen: boolean;
  readonly commandOpen: boolean;
  readonly shortcutsOpen: boolean;
  readonly onboardingOpen: boolean;
  readonly savedViewDialogOpen: boolean;
  readonly savedViewDialogDraft: SavedViewDialogDraft | null;
  readonly briefingsDialogOpen: boolean;
  readonly settingsModalOpen: boolean;
  readonly settingsModalSection: SettingsSectionId;
  readonly quickCaptureOpen: boolean;
  readonly quickCapturePrefill: ShellQuickCapturePrefill | null;
  readonly contextPackExportDraft: ContextPackExportRequest | null;
  readonly spaceDialog: {
    readonly open: boolean;
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  };
  readonly spaceSchemaDialog: SpaceSchemaDialogState;
  readonly gardenDialog: {
    readonly open: boolean;
    readonly presetSource?: ShellGardenPresetSource | null | undefined;
  };
  readonly dispatchDialogTarget: DispatchThreadTarget | null;
  readonly peekStack: readonly DocumentId[];
  readonly peekStackPathname: string | null;
  readonly peekAnchorsByDocId: Readonly<Record<string, SidePeekAnchor>>;
  readonly pendingPeekOp: {
    readonly op: "push" | "replace" | "pop";
    readonly docId: DocumentId;
    readonly pathname: string;
    readonly anchor?: SidePeekAnchor | undefined;
  } | null;
  readonly pendingPeekSplitDocId: DocumentId | null;
  readonly dailySerendipitySeq: number;
  readonly dailyBodyMounted: boolean;
  readonly documentReviewRequest: {
    readonly documentId: DocumentId;
    readonly version: number;
    readonly seq: number;
  } | null;
  readonly documentReviewRequestSeq: number;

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
  readonly clearInspectorFocusSubTarget: () => void;
  readonly setInspectorTab: (tab: InspectorPrimaryTab) => void;
  readonly setInspectorOpen: (open: boolean) => void;
  readonly toggleInspector: () => void;

  readonly setRealtimeSnapshot: (snapshot: {
    readonly state: string;
    readonly reconnectAttempt: number;
    readonly activeTools: readonly ActiveAgentToolCall[];
    readonly recentToolFailures: readonly RecentAgentToolFailure[];
  }) => void;
  readonly dismissAgentToolFailures: () => void;
  readonly setMobileNavOpen: (open: boolean) => void;
  readonly setPeekOpen: (open: boolean) => void;
  readonly setCommandOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  readonly setShortcutsOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  readonly setOnboardingOpen: (open: boolean) => void;
  readonly setSavedViewDialogOpen: (open: boolean) => void;
  readonly openSavedViewDialog: (draft?: SavedViewDialogDraft) => void;
  readonly setBriefingsDialogOpen: (open: boolean) => void;
  readonly openSettingsModal: (section?: SettingsSectionId) => void;
  readonly setSettingsModalOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  readonly openQuickCapture: (prefill?: ShellQuickCapturePrefill) => void;
  readonly setQuickCaptureOpen: (open: boolean) => void;
  readonly openContextPackExport: (request: ContextPackExportRequest) => void;
  readonly closeContextPackExport: () => void;
  readonly openCreateSpaceDialog: (options?: {
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void;
  readonly openEditSpaceDialog: (space: Space | null) => void;
  readonly setSpaceDialogOpen: (open: boolean) => void;
  readonly openSpaceSchemaDialog: (
    spaceId: SpaceId,
    options?: SpaceSchemaDialogOptions,
  ) => void;
  readonly closeSpaceSchemaDialog: () => void;
  readonly openGardenDialog: (presetSource?: ShellGardenPresetSource | null) => void;
  readonly setGardenDialogOpen: (open: boolean) => void;
  readonly openDispatchAdeDialog: (target: DispatchThreadTarget | null) => void;
  readonly queuePeekStackSync: (
    op: "push" | "replace" | "pop",
    docId: DocumentId,
    pathname: string,
    anchor?: SidePeekAnchor,
  ) => void;
  readonly setPeekAnchor: (docId: DocumentId, anchor?: SidePeekAnchor) => void;
  readonly syncPeekStackWithUrl: (pathname: string, docId: DocumentId | null) => void;
  readonly clearPeekStack: () => void;
  readonly setPendingPeekSplitDocId: (docId: DocumentId | null) => void;
  readonly consumePendingPeekSplitDocId: () => DocumentId | null;
  readonly openSplitDocument: (docId: DocumentId) => void;
  readonly triggerDailySerendipity: () => void;
  readonly setDailyBodyMounted: (mounted: boolean) => void;
  readonly requestDocumentReview: (documentId: DocumentId, version: number) => void;
  readonly clearDocumentReviewRequest: () => void;
  readonly setReportedSaveState: (payload: InkadeSaveStateChangedPayload) => void;
  readonly setReportedPlace: (payload: InkadePlaceChangedPayload | null) => void;
}
