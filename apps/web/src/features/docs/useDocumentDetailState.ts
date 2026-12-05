import {
  type AdeThreadBinding,
  type AuditBatchId,
  type BatchRollbackConflict,
  type DocumentRecord,
  type HighlightId,
  type OutlineNodeId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import type { ArticleEditorHandle, MarginaliaStatusFilter } from "@inkade/editor";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { tinykeys } from "tinykeys";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import type { InlineDocumentTitleHandle } from "../shell/InlineDocumentTitle.tsx";
import {
  dispatchOrOpenThreadDialog,
  openBindingInHostOrTab,
  useReadOnlyMode,
  useShellEnvironment,
} from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import type { InspectorOpenTarget } from "../shell/route-meta.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import {
  usePreferencesStore,
  useReaderTypography,
  useResolvedColorScheme,
  useUserPreferences,
} from "../shell/preferences-store.ts";
import { isEditableEventTarget, isImeEvent } from "../shell/shortcuts.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import { createActiveHeadingStore, type DocumentDetailViewProps } from "./types.ts";
import { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";
import { useDocumentDraftAndAutosave } from "./useDocumentDraftAndAutosave.ts";
import { useDocumentMirrorAndLinks } from "./useDocumentMirrorAndLinks.ts";
import { useDocumentPdfStudy } from "./useDocumentPdfStudy.ts";
import { useDocumentSecondaryQueries } from "./useDocumentSecondaryQueries.ts";
import { useDocumentTocAndScroll } from "./useDocumentTocAndScroll.ts";

export function useDocumentDetailState({
  documentId,
  mode,
  focusNodeId,
  focusHeading,
  focusHighlightId,
  focusPage,
  focusAnnotationId,
  readonly: readonlyProp,
  hideHeaderActions = false,
  embeddedInList = false,
  suppressEmbeddedDailyHeader = false,
  listPaneHidden = false,
  onToggleListPane,
  onBackToList,
  spaces: spacesProp,
  workspaceDocs: workspaceDocsProp,
}: DocumentDetailViewProps) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const inspectorOpen = useWorkspaceShellStore((s) => s.activeRightRail === "inspector");
  const effectiveTheme = useResolvedColorScheme(environment.effectiveTheme);
  const queryClient = useQueryClient();
  const { preferences: userPrefs, updatePreferences } = useUserPreferences();
  const { typography: typographyPrefs, setTypography: handleTypographyChange } =
    useReaderTypography();
  const readerFont = typographyPrefs.fontFamily;
  const readerMeasure = typographyPrefs.measure;
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const isXlUp = useMediaQuery(INKADE_MEDIA_QUERIES.xl);

  const [viewModeOverride, setViewModeOverride] = useState<"edit" | "read" | null>(mode ?? null);
  const [editorMode, setEditorMode] = useState<"rich" | "source">("rich");
  const showFormatBar = userPrefs.layout.showFormatBar;
  const setShowFormatBar = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const current = usePreferencesStore.getState().preferences.layout.showFormatBar;
      const resolved = typeof next === "function" ? next(current) : next;
      updatePreferences({ layout: { showFormatBar: resolved } });
    },
    [updatePreferences],
  );
  const [findOpen, setFindOpen] = useState(false);
  const [highlightedNodeId, setHighlightedNodeId] = useState<OutlineNodeId | null>(
    focusNodeId ?? null,
  );
  const [activeHighlightId, setActiveHighlightId] = useState<HighlightId | null>(
    focusHighlightId ?? null,
  );
  const [highlightStatusFilter, setHighlightStatusFilter] =
    useState<MarginaliaStatusFilter>("all");
  const [shareViewerContext, setShareViewerContext] = useState(false);
  const [selectedReaderQuote, setSelectedReaderQuote] = useState<string | null>(null);
  const [showAgentDiff, setShowAgentDiff] = useState(false);
  const [reviewMode, setReviewMode] = useState<"inline" | "diff">("inline");
  const [undoBatchConflict, setUndoBatchConflict] = useState<{
    readonly batchId: AuditBatchId;
    readonly conflicts: readonly BatchRollbackConflict[];
  } | null>(null);
  const [quietSessionDocKey, setQuietSessionDocKey] = useState<string | null>(null);
  const quietAutoAckKeyRef = useRef<string | null>(null);
  const [hasConflict, setHasConflict] = useState(false);
  const [conflictServerDoc, setConflictServerDoc] = useState<DocumentRecord | null>(null);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [mobileTocOpen, setMobileTocOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [presentationOpen, setPresentationOpen] = useState(false);
  const [typographyOpen, setTypographyOpen] = useState(false);
  const primaryScrollRef = useRef<HTMLDivElement>(null);
  const primaryContentRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ArticleEditorHandle>(null);
  const titleRef = useRef<InlineDocumentTitleHandle>(null);
  const tocJumpLockUntilRef = useRef<number>(0);
  const activeHeadingStore = useMemo(() => createActiveHeadingStore(), []);

  const [draftMarkdown, setDraftMarkdown] = useState("");
  const latestDraftRef = useRef("");
  const [isDirty, setIsDirty] = useState(false);
  const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">(
    "idle",
  );
  const editorHostRef = useRef<HTMLDivElement>(null);
  const [syncBacklinks, setSyncBacklinks] = useState(true);

  const today = useMemo(() => getTodayDailyDate(), []);
  const pdfStudy = useDocumentPdfStudy({ documentId, focusPage, focusAnnotationId });
  const secondary = useDocumentSecondaryQueries({
    documentId,
    today,
    isReadOnly,
    viewModeOverride,
    showAgentDiff,
    shareOpen,
    spacesProp,
    workspaceDocsProp,
  });
  const {
    spaces,
    workspaceDocs,
    doc,
    editing,
    activeHighlights,
  } = secondary;

  const mirrorAndLinks = useDocumentMirrorAndLinks({
    documentId,
    workspaceDocs,
    isLgUp,
    setHighlightedNodeId,
  });
  const { splitMode, splitDocId } = mirrorAndLinks;

  const openDispatch = useCallback(
    (target: DispatchAdeTarget) => {
      if (isReadOnly) return;
      dispatchOrOpenThreadDialog(target, setDispatchTarget);
    },
    [isReadOnly],
  );

  const openBindingTarget = useCallback((binding: AdeThreadBinding) => {
    openBindingInHostOrTab(binding);
  }, []);

  const onSaveSuccessRef = useRef<((updated: DocumentRecord) => void) | null>(null);

  const mutations = useDocumentDetailMutations({
    t,
    documentId,
    doc,
    today,
    spaces,
    splitDocId,
    effectiveTheme,
    typographyPrefs,
    latestDraftRef,
    primaryContentRef,
    setHasConflict,
    setConflictServerDoc,
    setIsDirty,
    setAutosaveStatus,
    setShowAgentDiff,
    onSaveSuccess: (updated) => onSaveSuccessRef.current?.(updated),
    setUndoBatchConflict,
  });

  const silentAckMutate = mutations.acknowledgeSilentMutation.mutate;
  useEffect(() => {
    if (!doc || !doc.unreadAgentUpdate) return;
    const versionKey = `${doc.id}:${doc.version}`;
    setQuietSessionDocKey((prev) => (prev === versionKey ? prev : versionKey));
    if (isReadOnly || showAgentDiff || isDirty || hasConflict) return;
    if (quietAutoAckKeyRef.current === versionKey) return;
    const timer = window.setTimeout(() => {
      quietAutoAckKeyRef.current = versionKey;
      silentAckMutate();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [doc, hasConflict, isDirty, isReadOnly, showAgentDiff, silentAckMutate]);

  useScopedFindShortcut({
    scope: "primary",
    enabled: Boolean(doc && !(doc.kind === "outline" && doc.dailyDate)),
    onOpen: () => setFindOpen(true),
  });

  useEffect(() => {
    if (!doc || doc.kind === "outline" || isReadOnly) return;
    const unsubscribe = tinykeys(window, {
      e: (event) => {
        if (
          isImeEvent(event) ||
          isEditableEventTarget(event.target) ||
          (event.target instanceof Element && event.target.closest('[role="dialog"]'))
        ) {
          return;
        }
        event.preventDefault();
        setViewModeOverride((prev) => {
          const currentlyEditing = prev !== null ? prev === "edit" : doc.kind === "article";
          return currentlyEditing ? "read" : "edit";
        });
      },
    });
    return unsubscribe;
  }, [doc, isReadOnly]);

  const draftAndAutosave = useDocumentDraftAndAutosave({
    documentId,
    mode,
    doc,
    editing,
    isReadOnly,
    draftMarkdown,
    setDraftMarkdown,
    latestDraftRef,
    isDirty,
    setIsDirty,
    setAutosaveStatus,
    hasConflict,
    setHasConflict,
    conflictServerDoc,
    setConflictServerDoc,
    setViewModeOverride,
    setEditorMode,
    setFindOpen,
    setSelectedReaderQuote,
    setShowAgentDiff,
    primaryScrollRef,
    editorRef,
    editorHostRef,
    activeHighlights,
    readerFont,
    readerMeasure,
    tocJumpLockUntilRef,
    activeHeadingStore,
    saveMutation: mutations.saveMutation,
    onSaveAckRef: onSaveSuccessRef,
  });

  const tocAndScroll = useDocumentTocAndScroll({
    documentId,
    doc,
    editing,
    isReadOnly,
    isDirty,
    autosaveStatus,
    draftMarkdown,
    focusNodeId,
    focusHeading,
    focusHighlightId,
    activeHighlights,
    highlightedNodeId,
    setHighlightedNodeId,
    activeHighlightId,
    setActiveHighlightId,
    shareViewerContext,
    selectedReaderQuote,
    showAgentDiff,
    primaryScrollRef,
    tocJumpLockUntilRef,
    activeHeadingStore,
  });

  const openInspectorTarget = useCallback((target: InspectorOpenTarget = "properties") => {
    useWorkspaceShellStore.getState().openInspectorTab(target);
  }, []);

  const handleOpenThreadsTab = useCallback(() => {
    openInspectorTarget("threads");
  }, [openInspectorTarget]);

  const isSplitOpen = isLgUp && splitMode !== "closed";

  return {
    t,
    client,
    navigation,
    environment,
    queryClient,
    documentId,
    isReadOnly,
    hideHeaderActions,
    embeddedInList: Boolean(embeddedInList),
    listPaneHidden: Boolean(listPaneHidden),
    onToggleListPane,
    inspectorOpen,
    effectiveTheme,
    typographyPrefs,
    handleTypographyChange,
    readerFont,
    readerMeasure,
    isLgUp,
    isXlUp,
    viewModeOverride,
    setViewModeOverride,
    editorMode,
    setEditorMode,
    showFormatBar,
    setShowFormatBar,
    findOpen,
    setFindOpen,
    activeHighlightId,
    setActiveHighlightId,
    highlightStatusFilter,
    setHighlightStatusFilter,
    shareViewerContext,
    setShareViewerContext,
    selectedReaderQuote,
    setSelectedReaderQuote,
    showAgentDiff,
    setShowAgentDiff,
    reviewMode,
    setReviewMode,
    undoBatchConflict,
    setUndoBatchConflict,
    quietSessionDocKey,
    hasConflict,
    setHasConflict,
    conflictServerDoc,
    setConflictServerDoc,
    dispatchTarget,
    setDispatchTarget,
    mobileTocOpen,
    setMobileTocOpen,
    shareOpen,
    setShareOpen,
    presentationOpen,
    setPresentationOpen,
    typographyOpen,
    setTypographyOpen,
    primaryScrollRef,
    primaryContentRef,
    editorRef,
    titleRef,
    activeHeadingStore,
    draftMarkdown,
    setDraftMarkdown,
    latestDraftRef,
    isDirty,
    setIsDirty,
    autosaveStatus,
    setAutosaveStatus,
    editorHostRef,
    syncBacklinks,
    setSyncBacklinks,
    openInspectorTarget,
    today,
    ...secondary,
    ...pdfStudy,
    ...mirrorAndLinks,
    ...tocAndScroll,
    ...draftAndAutosave,
    isSplitOpen,
    suppressEmbeddedDailyHeader,
    onBackToList,
    openDispatch,
    openBindingTarget,
    highlightedNodeId,
    handleOpenThreadsTab,
    ...mutations,
  };
}

export type DocumentDetailState = ReturnType<typeof useDocumentDetailState>;
