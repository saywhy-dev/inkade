import type { DocumentId } from "@inkade/core";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { create } from "zustand";
import { DEFAULT_SETTINGS_SECTION } from "../../pages/settings/types.ts";
import { mapInspectorOpenTarget, type WorkspaceRightRailKind } from "./route-meta.ts";
import type {
  ResolvedUnsavedBlocker,
  SidePeekAnchor,
  UnsavedBlockerOwner,
  UnsavedBlockerRegistration,
  WorkspaceShellState,
} from "./workspace-shell-types.ts";
import { useWorkspaceTabsStore } from "./workspace-tabs-store.ts";
import { EMBED_SAVE_STATES } from "@inkade/core/pure";

export type * from "./workspace-shell-types.ts";

const EMPTY_BLOCKER: UnsavedBlockerRegistration = {
  shouldBlock: false,
  confirmMessage: "",
};

const BLOCKER_OWNER_PRIORITY: readonly UnsavedBlockerOwner[] = [
  "peek-doc",
  "main-doc",
  "settings",
];

const TRANSIENT_OVERLAY_SEARCH_KEYS = new Set(["peek", "doc", "item", "taskId"]);

function isPlainSearchRecord(
  val: unknown,
): val is Readonly<Record<string, unknown>> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function areComparableSearchValuesEqual(
  a: unknown,
  b: unknown,
  depth = 0,
): boolean {
  if (Object.is(a, b)) return true;
  if (a === undefined || b === undefined) return a === undefined && b === undefined;
  if (a === null || b === null || depth > 8) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length &&
      a.every((item, idx) => areComparableSearchValuesEqual(item, b[idx], depth + 1))
    );
  }
  if (isPlainSearchRecord(a) && isPlainSearchRecord(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        areComparableSearchValuesEqual(a[key], b[key], depth + 1),
    );
  }
  return false;
}

function searchEqualsExcludingKeys(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
  excludedKeys: ReadonlySet<string>,
): boolean {
  const keys = new Set<string>([
    ...Object.keys(a ?? {}),
    ...Object.keys(b ?? {}),
  ]);
  for (const key of keys) {
    if (excludedKeys.has(key)) continue;
    if (!areComparableSearchValuesEqual(a?.[key], b?.[key])) {
      return false;
    }
  }
  return true;
}

export function setUnsavedNavigationBlocker(
  next: UnsavedBlockerRegistration,
  owner: UnsavedBlockerOwner = "main-doc",
): void {
  useWorkspaceShellStore.getState().setUnsavedBlockerForOwner(owner, next);
}

export function clearUnsavedNavigationBlocker(owner?: UnsavedBlockerOwner): void {
  useWorkspaceShellStore.getState().clearUnsavedBlockerForOwner(owner);
}

export function getUnsavedNavigationBlocker(
  owner?: UnsavedBlockerOwner,
): ResolvedUnsavedBlocker {
  const blockers = useWorkspaceShellStore.getState().unsavedBlockers;
  if (owner) {
    const specific = blockers[owner];
    return { owner: specific ? owner : null, ...(specific ?? EMPTY_BLOCKER) };
  }
  for (const candidate of BLOCKER_OWNER_PRIORITY) {
    const entry = blockers[candidate];
    if (entry?.shouldBlock) {
      return { owner: candidate, ...entry };
    }
  }
  return { owner: null, ...EMPTY_BLOCKER };
}

export function resolveUnsavedBlockerForTransition(
  transition?: {
    readonly currentPathname?: string | undefined;
    readonly nextPathname?: string | undefined;
    readonly currentSearch?: Readonly<Record<string, unknown>> | undefined;
    readonly nextSearch?: Readonly<Record<string, unknown>> | undefined;
  },
): ResolvedUnsavedBlocker {
  const blockers = useWorkspaceShellStore.getState().unsavedBlockers;
  const peekBlocker = blockers["peek-doc"];
  const samePathname =
    Boolean(transition?.currentPathname) &&
    transition?.currentPathname === transition?.nextPathname;

  if (samePathname && transition) {
    const onlyTransientSearchChanged = searchEqualsExcludingKeys(
      transition.currentSearch,
      transition.nextSearch,
      TRANSIENT_OVERLAY_SEARCH_KEYS,
    );
    const peekChanged = !areComparableSearchValuesEqual(
      transition.currentSearch?.peek,
      transition.nextSearch?.peek,
    );

    if (onlyTransientSearchChanged) {
      if (peekChanged && peekBlocker?.shouldBlock) {
        return { owner: "peek-doc", ...peekBlocker };
      }
      return { owner: null, ...EMPTY_BLOCKER };
    }
  }

  for (const candidate of BLOCKER_OWNER_PRIORITY) {
    const entry = blockers[candidate];
    if (entry?.shouldBlock) {
      return { owner: candidate, ...entry };
    }
  }
  return { owner: null, ...EMPTY_BLOCKER };
}

export function allowNextDraftMaterializationNavigation(docId: DocumentId): void {
  useWorkspaceShellStore.getState().setPendingDraftMaterializePath(`/docs/${docId}`);
}

export function consumeDraftMaterializationBypass(nextPathname: string): boolean {
  return useWorkspaceShellStore.getState().consumePendingDraftMaterializePath(nextPathname);
}

/**
 * Opens a right rail while enforcing `<1440px` split-pane mutual exclusion across layout,
 * Daily Focus rail toggles, and command palette shortcuts.
 */
export function openRightRailWithMutualExclusion(
  kind: WorkspaceRightRailKind,
  options?: { readonly isAtLeast1440?: boolean | undefined },
): void {
  const tabs = useWorkspaceTabsStore.getState();
  const isBelow1440 =
    options?.isAtLeast1440 !== undefined
      ? !options.isAtLeast1440
      : typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia(INKADE_MEDIA_QUERIES.min1440).matches === false;
  if (tabs.splitOpen && isBelow1440) {
    tabs.closeSplit();
  }
  useWorkspaceShellStore.getState().setActiveRightRail(kind);
}

export const useWorkspaceShellStore = create<WorkspaceShellState>()((set, get) => ({
  unsavedBlockers: {},
  pendingDraftMaterializePath: null,
  setUnsavedBlockerForOwner: (owner, next) =>
    set((state) => ({
      unsavedBlockers: {
        ...state.unsavedBlockers,
        [owner]: next,
      },
    })),
  clearUnsavedBlockerForOwner: (owner) =>
    set((state) => {
      if (!owner) {
        return { unsavedBlockers: {} };
      }
      if (!(owner in state.unsavedBlockers)) {
        return state;
      }
      const next = { ...state.unsavedBlockers };
      delete next[owner];
      return { unsavedBlockers: next };
    }),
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
      unsavedBlockers: {},
      pendingDraftMaterializePath: null,
      peekStack: [],
      peekStackPathname: null,
      peekAnchorsByDocId: {},
      pendingPeekOp: null,
      pendingPeekSplitDocId: null,
    }),

  activeRightRail: null,
  inspectorTab: "outline",
  inspectorFocusSubTarget: null,
  inspectorFocusSeq: 0,

  realtimeState: "connecting",
  reconnectAttempt: 0,
  activeAgentTools: [],
  recentAgentToolFailures: [],
  dismissedAgentToolFailureIds: [],

  mobileNavOpen: false,
  peekOpen: false,
  commandOpen: false,
  shortcutsOpen: false,
  onboardingOpen: false,
  savedViewDialogOpen: false,
  savedViewDialogDraft: null,
  briefingsDialogOpen: false,
  settingsModalOpen: false,
  settingsModalSection: DEFAULT_SETTINGS_SECTION,
  quickCaptureOpen: false,
  quickCapturePrefill: null,
  contextPackExportDraft: null,
  spaceDialog: { open: false },
  spaceSchemaDialog: { open: false },
  gardenDialog: { open: false },
  dispatchDialogTarget: null,
  peekStack: [],
  peekStackPathname: null,
  peekAnchorsByDocId: {},
  pendingPeekOp: null,
  pendingPeekSplitDocId: null,
  dailySerendipitySeq: 0,
  dailyBodyMounted: false,
  documentReviewRequest: null,
  documentReviewRequestSeq: 0,

  reportedSaveState: { state: EMBED_SAVE_STATES.byKey.Saved, leaveLosesWork: false },
  reportedPlace: null,

  setActiveRightRail: (next) =>
    set((state) => {
      const activeRightRail = typeof next === "function" ? next(state.activeRightRail) : next;
      return {
        activeRightRail,
        inspectorFocusSubTarget: activeRightRail === "inspector" ? state.inspectorFocusSubTarget : null,
      };
    }),

  toggleRightRail: (kind) =>
    set((state) => ({
      activeRightRail: state.activeRightRail === kind ? null : kind,
    })),

  openInspectorTab: (target = "outline") =>
    set((state) => {
      const mapped = mapInspectorOpenTarget(target);
      return {
        inspectorTab: mapped.tab,
        inspectorFocusSubTarget: mapped.subTarget,
        inspectorFocusSeq: state.inspectorFocusSeq + 1,
        activeRightRail: "inspector",
      };
    }),

  clearInspectorFocusSubTarget: () => set({ inspectorFocusSubTarget: null }),

  setInspectorTab: (tab) => set({ inspectorTab: tab }),

  setInspectorOpen: (open) =>
    set((state) => {
      const activeRightRail = open
        ? "inspector"
        : state.activeRightRail === "inspector"
          ? null
          : state.activeRightRail;
      return {
        activeRightRail,
        inspectorFocusSubTarget: open ? state.inspectorFocusSubTarget : null,
      };
    }),

  toggleInspector: () =>
    set((state) => {
      const next = state.activeRightRail === "inspector" ? null : "inspector";
      return {
        activeRightRail: next,
        inspectorFocusSubTarget: next === "inspector" ? state.inspectorFocusSubTarget : null,
      };
    }),

  setRealtimeSnapshot: ({
    state: realtimeState,
    reconnectAttempt,
    activeTools,
    recentToolFailures,
  }) =>
    set((state) => {
      const incomingIds = new Set(recentToolFailures.map((item) => item.invocationId));
      const prunedDismissed = state.dismissedAgentToolFailureIds.filter((id) =>
        incomingIds.has(id),
      );
      const dismissedSet = new Set(prunedDismissed);
      return {
        realtimeState,
        reconnectAttempt,
        activeAgentTools: activeTools,
        dismissedAgentToolFailureIds: prunedDismissed,
        recentAgentToolFailures: recentToolFailures.filter(
          (item) => !dismissedSet.has(item.invocationId),
        ),
      };
    }),

  dismissAgentToolFailures: () =>
    set((state) => {
      if (state.recentAgentToolFailures.length === 0) return state;
      const mergedDismissed = Array.from(
        new Set([
          ...state.dismissedAgentToolFailureIds,
          ...state.recentAgentToolFailures.map((item) => item.invocationId),
        ]),
      );
      return {
        dismissedAgentToolFailureIds: mergedDismissed,
        recentAgentToolFailures: [],
      };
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
  setSavedViewDialogOpen: (open) =>
    set((state) => ({
      savedViewDialogOpen: open,
      savedViewDialogDraft: open ? state.savedViewDialogDraft : null,
    })),
  openSavedViewDialog: (draft) =>
    set({
      savedViewDialogOpen: true,
      savedViewDialogDraft: draft ?? null,
    }),

  setBriefingsDialogOpen: (open) => set({ briefingsDialogOpen: open }),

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
    set(
      open
        ? { mobileNavOpen: false, quickCaptureOpen: true }
        : { quickCaptureOpen: false, quickCapturePrefill: null },
    ),

  openContextPackExport: (contextPackExportDraft) =>
    set({ contextPackExportDraft, mobileNavOpen: false }),

  closeContextPackExport: () => set({ contextPackExportDraft: null }),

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

  openSpaceSchemaDialog: (spaceId, options) =>
    set({
      spaceSchemaDialog: {
        open: true,
        spaceId,
        ...(options?.defaultEntityType !== undefined
          ? { defaultEntityType: options.defaultEntityType }
          : {}),
        ...(options?.lockEntityType !== undefined
          ? { lockEntityType: options.lockEntityType }
          : {}),
        ...(options?.projectId !== undefined ? { projectId: options.projectId } : {}),
      },
    }),

  closeSpaceSchemaDialog: () => set({ spaceSchemaDialog: { open: false } }),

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
  queuePeekStackSync: (op, docId, pathname, anchor) =>
    set({
      pendingPeekOp: {
        op,
        docId,
        pathname,
        ...(anchor ? { anchor } : {}),
      },
    }),
  setPeekAnchor: (docId, anchor) =>
    set((state) => {
      const next = { ...state.peekAnchorsByDocId };
      if (anchor && (anchor.nodeId || anchor.heading || anchor.comment)) {
        next[docId] = anchor;
      } else {
        delete next[docId];
      }
      return { peekAnchorsByDocId: next };
    }),
  syncPeekStackWithUrl: (pathname, docId) =>
    set((state) => {
      if (!docId) {
        if (
          state.peekStack.length === 0 &&
          state.peekStackPathname === null &&
          state.pendingPeekOp === null &&
          Object.keys(state.peekAnchorsByDocId).length === 0
        ) {
          return state;
        }
        return {
          peekStack: [],
          peekStackPathname: null,
          peekAnchorsByDocId: {},
          pendingPeekOp: null,
        };
      }

      const samePath = state.peekStackPathname === pathname;
      const baseStack = samePath ? state.peekStack : [];
      const baseAnchors: Record<string, SidePeekAnchor> = samePath
        ? { ...state.peekAnchorsByDocId }
        : {};
      const pruneAnchors = (stack: readonly DocumentId[]): Record<string, SidePeekAnchor> => {
        const keep = new Set<string>(stack);
        const pruned: Record<string, SidePeekAnchor> = {};
        for (const [k, v] of Object.entries(baseAnchors)) {
          if (keep.has(k)) pruned[k] = v;
        }
        return pruned;
      };
      const pending = state.pendingPeekOp;

      if (pending && pending.pathname === pathname && pending.docId === docId) {
        if (pending.op === "replace") {
          const nextStack = baseStack.length > 0 ? [...baseStack.slice(0, -1), docId] : [docId];
          const nextAnchors = pruneAnchors(nextStack);
          if (pending.anchor && (pending.anchor.nodeId || pending.anchor.heading || pending.anchor.comment)) {
            nextAnchors[docId] = pending.anchor;
          } else {
            delete nextAnchors[docId];
          }
          return {
            peekStack: nextStack,
            peekStackPathname: pathname,
            peekAnchorsByDocId: nextAnchors,
            pendingPeekOp: null,
          };
        }
        if (pending.op === "pop") {
          const existingIdx = baseStack.lastIndexOf(docId);
          const nextStack = existingIdx >= 0 ? baseStack.slice(0, existingIdx + 1) : [docId];
          return {
            peekStack: nextStack,
            peekStackPathname: pathname,
            peekAnchorsByDocId: pruneAnchors(nextStack),
            pendingPeekOp: null,
          };
        }
        const top = baseStack[baseStack.length - 1];
        const nextStack = top === docId ? baseStack : [...baseStack, docId];
        const nextAnchors = pruneAnchors(nextStack);
        if (pending.anchor && (pending.anchor.nodeId || pending.anchor.heading || pending.anchor.comment)) {
          nextAnchors[docId] = pending.anchor;
        } else {
          delete nextAnchors[docId];
        }
        return {
          peekStack: nextStack,
          peekStackPathname: pathname,
          peekAnchorsByDocId: nextAnchors,
          pendingPeekOp: null,
        };
      }

      if (!samePath) {
        return {
          peekStack: [docId],
          peekStackPathname: pathname,
          peekAnchorsByDocId: {},
          pendingPeekOp: null,
        };
      }
      const existingIdx = baseStack.lastIndexOf(docId);
      if (existingIdx >= 0) {
        const sliced = baseStack.slice(0, existingIdx + 1);
        return sliced.length === baseStack.length && state.pendingPeekOp === null
          ? state
          : {
              peekStack: sliced,
              peekStackPathname: pathname,
              peekAnchorsByDocId: pruneAnchors(sliced),
              pendingPeekOp: null,
            };
      }
      const nextStack = [...baseStack, docId];
      return {
        peekStack: nextStack,
        peekStackPathname: pathname,
        peekAnchorsByDocId: pruneAnchors(nextStack),
        pendingPeekOp: null,
      };
    }),
  clearPeekStack: () =>
    set((state) =>
      state.peekStack.length === 0 &&
      state.peekStackPathname === null &&
      state.pendingPeekOp === null &&
      Object.keys(state.peekAnchorsByDocId).length === 0
        ? state
        : {
            peekStack: [],
            peekStackPathname: null,
            peekAnchorsByDocId: {},
            pendingPeekOp: null,
          },
    ),

  setPendingPeekSplitDocId: (pendingPeekSplitDocId) => set({ pendingPeekSplitDocId }),
  consumePendingPeekSplitDocId: () => {
    const docId = get().pendingPeekSplitDocId;
    if (docId !== null) set({ pendingPeekSplitDocId: null });
    return docId;
  },

  openSplitDocument: (docId) => {
    set({ activeRightRail: null });
    useWorkspaceTabsStore.getState().openSplitDoc(docId);
  },

  triggerDailySerendipity: () =>
    set((state) => ({
      dailySerendipitySeq: state.dailySerendipitySeq + 1,
    })),

  setDailyBodyMounted: (mounted) => set({ dailyBodyMounted: mounted }),

  requestDocumentReview: (documentId, version) =>
    set((state) => {
      const seq = state.documentReviewRequestSeq + 1;
      return {
        documentReviewRequest: {
          documentId,
          version,
          seq,
        },
        documentReviewRequestSeq: seq,
        activeRightRail: null,
      };
    }),
  clearDocumentReviewRequest: () => set({ documentReviewRequest: null }),

  setReportedSaveState: (reportedSaveState) => set({ reportedSaveState }),
  setReportedPlace: (reportedPlace) => set({ reportedPlace }),
}));
