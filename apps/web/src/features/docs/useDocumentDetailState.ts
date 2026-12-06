import type { ArticleEditorHandle, ProseMirrorOutlineEditorHandle } from "@inkade/editor";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient, useInkadeWhoami } from "@inkade/sdk/react";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { useReadOnlyMode, useShellEnvironment } from "../shell/embed-host-bridge.ts";
import type { InlineDocumentTitleHandle } from "../shell/InlineDocumentTitle.tsx";
import { useAppNavigation } from "../shell/navigation.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { useReaderTypography, useResolvedColorScheme } from "../shell/preferences-store.ts";
import { useDocumentSplitAndPromote } from "../shell/useDocumentSplitAndPromote.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { createActiveHeadingStore } from "./active-heading-store.ts";
import { useDocumentLocalDraftState } from "./document-draft-persistence.ts";
import type { DocumentDetailViewProps } from "./types.ts";
import { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";
import { useDocumentDraftAndAutosave } from "./useDocumentDraftAndAutosave.ts";
import { useDocumentLocalDraftLifecycle } from "./useDocumentLocalDraftLifecycle.ts";
import { useDocumentMirrorAndLinks } from "./useDocumentMirrorAndLinks.ts";
import { useDocumentPdfStudy } from "./useDocumentPdfStudy.ts";
import { useDocumentSecondaryQueries } from "./useDocumentSecondaryQueries.ts";
import { useDocumentStarterActions } from "./useDocumentStarterActions.ts";
import { useDocumentTocAndScroll } from "./useDocumentTocAndScroll.ts";
import { useDocumentReviewActions, useDocumentUiAndShortcuts, useDocumentUiState } from "./useDocumentUiAndShortcuts.ts";

export function useDocumentDetailState(
  props: DocumentDetailViewProps,
  hookOptions?: { readonly silentAckDelayMs?: number | undefined },
) {
  const {
    documentId: documentIdProp, isDraftRoute: isDraftRouteProp = false, draftSeed, editorSessionKey: editorSessionKeyProp,
    onDraftMaterialized, mode, focusNodeId, focusHeading, focusHighlightId, focusPage, focusAnnotationId,
    readonly: readonlyProp, hideHeaderActions = false, embeddedInList = false, suppressEmbeddedDailyHeader = false,
    listPaneHidden = false, onToggleListPane, onBackToList, spaces: spacesProp, workspaceDocs: workspaceDocsProp,
  } = props;
  const silentAckDelayMs = hookOptions?.silentAckDelayMs ?? 1500;
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const whoamiQuery = useInkadeWhoami();
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const effectiveTheme = useResolvedColorScheme(environment.effectiveTheme);
  const queryClient = useQueryClient();
  const { typography: typographyPrefs, setTypography: handleTypographyChange } = useReaderTypography();
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const isXlUp = useMediaQuery(INKADE_MEDIA_QUERIES.xl);

  const isDraftRoute = Boolean(isDraftRouteProp && !documentIdProp);
  const activeDraftKey = draftSeed?.draftKey?.trim() || "default";
  const editorSessionKey = editorSessionKeyProp ?? (isDraftRoute ? activeDraftKey : (documentIdProp ?? "draft"));
  const workspaceScope = useMemo(() => resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl), [client]);
  const scopeSpaceIds = whoamiQuery.data?.scope?.spaceIds;
  const principalSpaceIds = useMemo(() => (Array.isArray(scopeSpaceIds) ? scopeSpaceIds : null), [scopeSpaceIds]);

  const primaryScrollRef = useRef<HTMLDivElement>(null);
  const primaryContentRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ArticleEditorHandle>(null);
  const outlineEditorRef = useRef<ProseMirrorOutlineEditorHandle>(null);
  const titleRef = useRef<InlineDocumentTitleHandle>(null);
  const editorHostRef = useRef<HTMLDivElement>(null);
  const tocJumpLockUntilRef = useRef<number>(0);
  const onSaveSuccessRef = useRef<((updated: NonNullable<typeof secondary.doc>) => void) | null>(null);
  const activeHeadingStore = useMemo(() => createActiveHeadingStore(), []);

  const ui = useDocumentUiState({ mode, focusNodeId, focusHighlightId, isDraftRoute, isReadOnly, activeDraftKey, workspaceScope });
  const draftStore = useDocumentLocalDraftState({
    documentIdProp, isDraftRoute, activeDraftKey, workspaceScope,
    initialSpacesProp: spacesProp, principalSpaceIds, seedSpaceId: draftSeed?.spaceId, seedKind: draftSeed?.kind,
  });

  const today = useMemo(() => getTodayDailyDate(), []);
  const pdfStudy = useDocumentPdfStudy({ documentId: draftStore.effectiveDocumentId, focusPage, focusAnnotationId });
  const secondary = useDocumentSecondaryQueries({
    documentId: draftStore.effectiveDocumentId, draftDoc: draftStore.syntheticDraftDoc, today, isReadOnly,
    viewModeOverride: ui.viewModeOverride, showAgentDiff: ui.showAgentDiff, shareOpen: ui.shareOpen, spacesProp, workspaceDocsProp,
  });
  const { doc, spaces, workspaceDocs } = secondary;

  const localDraftLifecycle = useDocumentLocalDraftLifecycle({
    t, client, navigation, queryClient, isDraftRoute, isReadOnly, documentIdProp, activeDraftKey, workspaceScope,
    currentWorkspaceId: whoamiQuery.data?.workspaceId, principalSpaceIds, seedSpaceId: draftSeed?.spaceId, seedKind: draftSeed?.kind,
    initialSpacesProp: spacesProp, materializedDoc: draftStore.materializedDoc, setMaterializedDoc: draftStore.setMaterializedDoc,
    localDraft: draftStore.localDraft, setLocalDraft: draftStore.setLocalDraft, spaces, doc, onDraftMaterialized,
    editorRef, latestDraftRef: ui.latestDraftRef, onSaveSuccessRef, setDraftMarkdown: ui.setDraftMarkdown, setIsDirty: ui.setIsDirty, setAutosaveStatus: ui.setAutosaveStatus,
  });

  const starter = useDocumentStarterActions({
    t, client, queryClient, isDraftRoute, isReadOnly, activeDraftKey, seedTemplateId: draftSeed?.templateId,
    principalSpaceIds, spacesRef: localDraftLifecycle.spacesRef, localDraftRef: localDraftLifecycle.localDraftRef,
    materializedDocRef: localDraftLifecycle.materializedDocRef, materializePromiseRef: localDraftLifecycle.materializePromiseRef,
    editorRef, outlineEditorRef, setLocalDraft: draftStore.setLocalDraft, finalizeCreatedDocument: localDraftLifecycle.finalizeCreatedDocument,
  });

  const mirrorAndLinks = useDocumentMirrorAndLinks({ documentId: draftStore.effectiveDocumentId, workspaceDocs, isLgUp, setHighlightedNodeId: ui.setHighlightedNodeId });
  const { promoteOutlineNode, extractArticleSelectionToDoc } = useDocumentSplitAndPromote(spaces);

  const mutations = useDocumentDetailMutations({
    t, documentId: draftStore.effectiveDocumentId, doc,
    ensureMaterializedDoc: localDraftLifecycle.ensureMaterializedDoc, onUpdateDraftMeta: localDraftLifecycle.handleUpdateDraftMeta,
    onOutlineDraftSnapshot: localDraftLifecycle.handleOutlineDraftSnapshot, onKeepaliveCreateDraft: localDraftLifecycle.handleKeepaliveCreateDraft,
    today, spaces, splitDocId: mirrorAndLinks.splitDocId, effectiveTheme, typographyPrefs, latestDraftRef: ui.latestDraftRef,
    primaryContentRef, setConflict: ui.setConflict, setIsDirty: ui.setIsDirty, setAutosaveStatus: ui.setAutosaveStatus,
    setShowAgentDiff: ui.setShowAgentDiff, setReviewMode: ui.setReviewMode,
    onBatchRevisionReady: ({ updatedDocument, matchedHighlightIds }) => {
      const nextBody = updatedDocument.title && updatedDocument.contentMarkdown.startsWith(`# ${updatedDocument.title}`)
        ? updatedDocument.contentMarkdown.slice(updatedDocument.title.length + 2).replace(/^\n+/, "")
        : updatedDocument.contentMarkdown;
      ui.latestDraftRef.current = nextBody;
      ui.setDraftMarkdown(nextBody);
      ui.setIsDirty(false);
      ui.setAutosaveStatus("saved");
      ui.setPendingReviewHighlightIds(matchedHighlightIds);
    },
    onSaveSuccess: (updated) => onSaveSuccessRef.current?.(updated),
    setUndoBatchConflict: ui.setUndoBatchConflict,
  });

  useDocumentUiAndShortcuts({
    doc, effectiveDocumentId: draftStore.effectiveDocumentId, isDraftRoute, isReadOnly,
    isDirty: ui.isDirty, hasConflict: Boolean(ui.conflict), showAgentDiff: ui.showAgentDiff,
    silentAckDelayMs, silentMarkReadMutate: mutations.silentMarkReadMutation.mutate,
    setQuietSessionDocKey: ui.setQuietSessionDocKey, setFindOpen: ui.setFindOpen, setViewModeOverride: ui.setViewModeOverride,
  });

  const draftAndAutosave = useDocumentDraftAndAutosave({
    documentId: draftStore.effectiveDocumentId, editorSessionKey, mode, doc, editing: secondary.editing, isReadOnly,
    draftMarkdown: ui.draftMarkdown, setDraftMarkdown: ui.setDraftMarkdown, latestDraftRef: ui.latestDraftRef,
    isDirty: ui.isDirty, setIsDirty: ui.setIsDirty, setAutosaveStatus: ui.setAutosaveStatus,
    conflict: ui.conflict, setConflict: ui.setConflict, setViewModeOverride: ui.setViewModeOverride,
    setEditorMode: ui.setEditorMode, setFindOpen: ui.setFindOpen, setSelectedReaderQuote: ui.setSelectedReaderQuote,
    setShowAgentDiff: ui.setShowAgentDiff, primaryScrollRef, editorRef, editorHostRef,
    activeHighlights: secondary.activeHighlights, readerFont: typographyPrefs.fontFamily, readerMeasure: typographyPrefs.measure,
    tocJumpLockUntilRef, activeHeadingStore, saveMutation: mutations.saveMutation, onSaveAckRef: onSaveSuccessRef,
  });

  const tocAndScroll = useDocumentTocAndScroll({
    documentId: draftStore.effectiveDocumentId, doc, editing: secondary.editing, isReadOnly,
    isDirty: ui.isDirty, autosaveStatus: ui.autosaveStatus, draftMarkdown: ui.draftMarkdown,
    focusNodeId, focusHeading, focusHighlightId, activeHighlights: secondary.activeHighlights,
    highlightedNodeId: ui.highlightedNodeId, setHighlightedNodeId: ui.setHighlightedNodeId,
    activeHighlightId: ui.activeHighlightId, setActiveHighlightId: ui.setActiveHighlightId,
    shareViewerContext: ui.shareViewerContext, selectedReaderQuote: ui.selectedReaderQuote,
    showAgentDiff: ui.showAgentDiff, primaryScrollRef, tocJumpLockUntilRef, activeHeadingStore,
  });

  const { acceptServerConflict, applyResolvedDiff } = useDocumentReviewActions({
    doc, conflict: ui.conflict, queryClient, t, latestDraftRef: ui.latestDraftRef,
    pendingReviewHighlightIds: ui.pendingReviewHighlightIds, saveMutate: mutations.saveMutation.mutate,
    resolveHighlightMutate: mutations.resolveHighlightMutation.mutate,
    setDraftMarkdown: ui.setDraftMarkdown, setIsDirty: ui.setIsDirty, setConflict: ui.setConflict,
    setAutosaveStatus: ui.setAutosaveStatus, setShowAgentDiff: ui.setShowAgentDiff, setPendingReviewHighlightIds: ui.setPendingReviewHighlightIds,
  });

  const isMaterializedDraft = Boolean(draftStore.effectiveDocumentId);
  return {
    t, client, navigation, environment, queryClient, documentId: draftStore.effectiveDocumentId,
    doc, docQuery: secondary.docQuery, spaces, activeSpaces: secondary.activeSpaces, secondaryDocs: secondary.secondaryDocs,
    workspaceDocs, spaceObj: secondary.spaceObj, spaceName: secondary.spaceName, spaceSchemaFields: secondary.spaceSchemaFields,
    isReadOnly, hideHeaderActions, embeddedInList: Boolean(embeddedInList), listPaneHidden: Boolean(listPaneHidden),
    suppressEmbeddedDailyHeader, onToggleListPane, onBackToList, isLgUp, isXlUp,
    anyRightRailOpen: activeRightRail !== null, inspectorOpen: activeRightRail === "inspector",
    isSplitOpen: isLgUp && mirrorAndLinks.splitMode !== "closed", isViewingTodayDaily: secondary.isViewingTodayDaily,
    openInspectorTarget: ui.openInspectorTarget, handleOpenThreadsTab: ui.handleOpenThreadsTab,
    openDispatch: ui.openDispatch, openBindingTarget: ui.openBindingTarget, promoteOutlineNode, extractArticleSelectionToDoc,
    draft: {
      isDraftRoute, isMaterializedDraft, kind: draftStore.localDraft.kind, initialStarterAction: draftSeed?.starterAction,
      showStarterStrip: isDraftRoute && !isMaterializedDraft && !isReadOnly && !draftStore.localDraft.hasUserInput,
      starterBusy: starter.starterBusy, ensureMaterializedDoc: localDraftLifecycle.ensureMaterializedDoc,
      handleDraftTitleChange: localDraftLifecycle.handleDraftTitleChange, handleDraftMarkdownChange: localDraftLifecycle.handleDraftMarkdownChange,
      handleStarterSelectBlankArticle: starter.handleStarterSelectBlankArticle, handleStarterSelectOutline: starter.handleStarterSelectOutline,
      handleStarterApplyTemplate: starter.handleStarterApplyTemplate, handleStarterClipUrl: starter.handleStarterClipUrl,
      handleStarterImportFile: starter.handleStarterImportFile, markdown: ui.draftMarkdown, isDirty: ui.isDirty,
      autosaveStatus: ui.autosaveStatus, setIsDirty: ui.setIsDirty, setAutosaveStatus: ui.setAutosaveStatus,
      syncBacklinks: ui.syncBacklinks, setSyncBacklinks: ui.setSyncBacklinks,
    },
    stage: {
      editorSessionKey, editing: secondary.editing, editorMode: ui.editorMode, setEditorMode: ui.setEditorMode,
      setViewModeOverride: ui.setViewModeOverride, showFormatBar: ui.showFormatBar, setShowFormatBar: ui.setShowFormatBar,
      findOpen: ui.findOpen, setFindOpen: ui.setFindOpen, highlightedNodeId: ui.highlightedNodeId,
      activeHighlightId: ui.activeHighlightId, setActiveHighlightId: ui.setActiveHighlightId,
      highlightStatusFilter: ui.highlightStatusFilter, setHighlightStatusFilter: ui.setHighlightStatusFilter,
      shareViewerContext: ui.shareViewerContext, setShareViewerContext: ui.setShareViewerContext,
      setSelectedReaderQuote: ui.setSelectedReaderQuote, effectiveTheme, typographyPrefs, handleTypographyChange,
      readerMeasure: typographyPrefs.measure, toc: tocAndScroll.toc, readingStats: tocAndScroll.readingStats,
      revisionCount: secondary.revisionCount, primaryScrollRef, primaryContentRef, editorRef, outlineEditorRef,
      titleRef, editorHostRef, activeHeadingStore, handleImmediateSave: draftAndAutosave.handleImmediateSave,
      editorAnchorPositions: draftAndAutosave.editorAnchorPositions, scrollToHeading: tocAndScroll.scrollToHeading,
      scrollToHighlight: tocAndScroll.scrollToHighlight, primaryOutlineNodesQuery: secondary.primaryOutlineNodesQuery,
      onlineBridgeSessions: secondary.onlineBridgeSessions, ...pdfStudy, ...mirrorAndLinks,
    },
    review: {
      conflict: ui.conflict, setConflict: ui.setConflict, hasConflict: Boolean(ui.conflict),
      conflictServerDoc: ui.conflict?.serverDoc ?? null, conflictDiff: draftAndAutosave.conflictDiff,
      acceptServerConflict, applyResolvedDiff,
      keepMineConflict: () => ui.conflict?.serverDoc && draftAndAutosave.handleImmediateSave(ui.draftMarkdown, ui.conflict.serverDoc.version),
      showAgentDiff: ui.showAgentDiff, setShowAgentDiff: ui.setShowAgentDiff, reviewMode: ui.reviewMode,
      setReviewMode: ui.setReviewMode, agentDiffQuery: secondary.agentDiffQuery, previousRevision: secondary.previousRevision,
      latestRevision: secondary.latestRevision, revisionsQuery: secondary.revisionsQuery, bindingsQuery: secondary.bindingsQuery,
      highlightsQuery: secondary.highlightsQuery, activeHighlights: secondary.activeHighlights,
      commentsByHighlightId: secondary.commentsByHighlightId, undoBatchConflict: ui.undoBatchConflict,
      setUndoBatchConflict: ui.setUndoBatchConflict, quietSessionDocKey: ui.quietSessionDocKey, ...mutations,
    },
    dialogs: {
      mobileTocOpen: ui.mobileTocOpen, setMobileTocOpen: ui.setMobileTocOpen, shareOpen: ui.shareOpen, setShareOpen: ui.setShareOpen,
      presentationOpen: ui.presentationOpen, setPresentationOpen: ui.setPresentationOpen, typographyOpen: ui.typographyOpen,
      setTypographyOpen: ui.setTypographyOpen, dispatchTarget: ui.dispatchTarget, setDispatchTarget: ui.setDispatchTarget,
      shareLinksQuery: secondary.shareLinksQuery, activeShareLinks: secondary.activeShareLinks,
      buildPublicShareUrl: secondary.buildPublicShareUrl, allTemplatesQuery: secondary.allTemplatesQuery,
      templatesQuery: secondary.templatesQuery, quickShareMutation: mutations.quickShareMutation, revokeShareLinkMutation: mutations.revokeShareLinkMutation,
    },
  };
}

export type DocumentDetailState = ReturnType<typeof useDocumentDetailState>;
