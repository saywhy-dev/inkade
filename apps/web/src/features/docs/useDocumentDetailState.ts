import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeWhoami } from "@inkade/client-runtime";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { useReadOnlyMode, useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { resolveActiveNewDocDraftKey } from "../shell/new-doc-draft-session.ts";
import { useReaderTypography, useResolvedColorScheme } from "../shell/preferences-store.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { useDocumentLocalDraftState } from "./document-draft-persistence.ts";
import type { DocumentDetailViewProps } from "./types.ts";
import {
  useDocumentDetailRefs,
  useDocumentDetailWorkflowHooks,
} from "./useDocumentDetailWorkflow.ts";
import { useDocumentPdfStudy } from "./useDocumentPdfStudy.ts";
import { useDocumentSecondaryQueries } from "./useDocumentSecondaryQueries.ts";
import { useDocumentSyncAndConflictActions } from "./useDocumentSyncAndConflictActions.ts";
import { useDocumentUiState } from "./useDocumentUiAndShortcuts.ts";

function computeDetailSecondaryFlags(params: {
  readonly isDraftRoute: boolean;
  readonly effectiveDocumentId: DocumentId | undefined;
  readonly isReadOnly: boolean;
  readonly hasUserInput: boolean;
  readonly documentReviewRequest: { readonly documentId: DocumentId } | null;
  readonly initialReviewDiff: boolean | undefined;
  readonly ui: ReturnType<typeof useDocumentUiState>;
}) {
  const { ui, effectiveDocumentId, documentReviewRequest } = params;
  const showStarterStrip =
    params.isDraftRoute &&
    !effectiveDocumentId &&
    !params.isReadOnly &&
    !params.hasUserInput &&
    ui.draftMarkdown.trim().length === 0;
  const hasReviewRequest =
    documentReviewRequest !== null && documentReviewRequest.documentId === effectiveDocumentId;
  return {
    showStarterStrip,
    revisionsEnabled:
      ui.showAgentDiff ||
      ui.historyReviewOpen ||
      Boolean(params.initialReviewDiff) ||
      Boolean(ui.undoBatchConflict) ||
      hasReviewRequest,
    templatesEnabled: showStarterStrip || ui.showFormatBar,
    bridgeSessionsEnabled:
      ui.activeCommentId !== null ||
      ui.showAgentDiff ||
      ui.historyReviewOpen ||
      ui.dispatchTarget !== null,
    docsListEnabled:
      ui.presentationOpen ||
      ui.backlinksExpanded ||
      showStarterStrip ||
      ui.draftMarkdown.includes("[["),
  };
}

export function useDocumentDetailState(props: DocumentDetailViewProps) {
  const {
    documentId: documentIdProp, isDraftRoute: isDraftRouteProp = false, draftSeed, editorSessionKey: editorSessionKeyProp,
    mode, focusNodeId, focusCommentId, focusPage, focusAnnotationId, readonly: readonlyProp,
    hideHeaderActions = false, embeddedInList = false, suppressEmbeddedDailyHeader = false,
    listPaneHidden = false, onToggleListPane, onBackToList, spaces: spacesProp, workspaceDocs: workspaceDocsProp,
  } = props;
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const whoamiQuery = useInkadeWhoami();
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const documentReviewRequest = useWorkspaceShellStore((s) => s.documentReviewRequest);
  const effectiveTheme = useResolvedColorScheme(environment.effectiveTheme);
  const queryClient = useQueryClient();
  const { typography: typographyPrefs, setTypography: handleTypographyChange } = useReaderTypography();
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const isXlUp = useMediaQuery(INKADE_MEDIA_QUERIES.xl);
  const isDraftRoute = Boolean(isDraftRouteProp && !documentIdProp);
  const workspaceScope = useMemo(() => resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl), [client]);
  const activeDraftKey = resolveActiveNewDocDraftKey(workspaceScope, draftSeed?.draftKey);
  const editorSessionKey = editorSessionKeyProp ?? (isDraftRoute ? activeDraftKey : (documentIdProp ?? "draft"));
  const scopeSpaceIds = whoamiQuery.data?.scope?.spaceIds;
  const principalSpaceIds = useMemo(() => (Array.isArray(scopeSpaceIds) ? scopeSpaceIds : null), [scopeSpaceIds]);
  const refs = useDocumentDetailRefs();
  const ui = useDocumentUiState({ mode, focusNodeId, focusCommentId, isDraftRoute, isReadOnly, activeDraftKey, workspaceScope });
  const draftStore = useDocumentLocalDraftState({
    documentIdProp, isDraftRoute, activeDraftKey, workspaceScope,
    initialSpacesProp: spacesProp, principalSpaceIds, seedSpaceId: draftSeed?.spaceId, seedKind: draftSeed?.kind,
  });
  const today = useMemo(() => getTodayDailyDate(), []);
  const pdfStudy = useDocumentPdfStudy({ documentId: draftStore.effectiveDocumentId, focusPage, focusAnnotationId });
  const { showStarterStrip, ...secondaryQueryFlags } = computeDetailSecondaryFlags({
    isDraftRoute,
    effectiveDocumentId: draftStore.effectiveDocumentId,
    isReadOnly,
    hasUserInput: draftStore.localDraft.hasUserInput,
    documentReviewRequest,
    initialReviewDiff: props.initialReviewDiff,
    ui,
  });
  const secondary = useDocumentSecondaryQueries({
    documentId: draftStore.effectiveDocumentId,
    draftDoc: draftStore.syntheticDraftDoc,
    today,
    isReadOnly,
    viewModeOverride: ui.viewModeOverride,
    shareOpen: ui.shareOpen,
    ...secondaryQueryFlags,
    spacesProp,
    workspaceDocsProp,
  });
  const syncActions = useDocumentSyncAndConflictActions({
    documentId: draftStore.effectiveDocumentId, isDirty: ui.isDirty, autosaveStatus: ui.autosaveStatus, hasConflict: Boolean(ui.conflict),
  });
  const { documentSync, hasSyncConflictRef, mutationAck } = syncActions;
  const wf = useDocumentDetailWorkflowHooks({
    props, isDraftRoute, activeDraftKey, editorSessionKey,
    workspaceScope, principalSpaceIds, isReadOnly, isLgUp, effectiveTheme, typographyPrefs, today, refs, ui, draftStore, secondary,
    documentSync, hasSyncConflictRef, mutationAck,
  });
  const isMaterializedDraft = Boolean(draftStore.effectiveDocumentId);
  return {
    t, client, navigation, environment, queryClient, documentId: draftStore.effectiveDocumentId,
    doc: secondary.doc, docQuery: secondary.docQuery, spaces: secondary.spaces, activeSpaces: secondary.activeSpaces,
    secondaryDocs: secondary.secondaryDocs, workspaceDocs: secondary.workspaceDocs, allDocsQuery: secondary.allDocsQuery, spaceObj: secondary.spaceObj,
    spaceName: secondary.spaceName, spaceSchemaFields: secondary.spaceSchemaFields, spaceSchemaLoading: secondary.spaceSchemaLoading, pendingCreate: secondary.pendingCreate, isReadOnly, hideHeaderActions,
    attachments: secondary.attachments,
    attachmentsBaseUrl: environment.documentBaseUrl ?? client.getConnectionConfig().baseUrl ?? "",
    embeddedInList: Boolean(embeddedInList), listPaneHidden: Boolean(listPaneHidden), suppressEmbeddedDailyHeader,
    overlayOwnerId: props.overlayOwnerId,
    onToggleListPane, onBackToList, isLgUp, isXlUp, anyRightRailOpen: activeRightRail !== null,
    inspectorOpen: activeRightRail === "inspector", isSplitOpen: isLgUp && wf.mirrorAndLinks.splitMode !== "closed",
    isViewingTodayDaily: secondary.isViewingTodayDaily, openInspectorTarget: ui.openInspectorTarget,
    handleOpenThreadsTab: ui.handleOpenThreadsTab, openDispatch: ui.openDispatch, openBindingTarget: ui.openBindingTarget,
    documentSync, openDocumentConflict: syncActions.openDocumentConflict,
    promoteOutlineNode: wf.promoteOutlineNode, extractArticleSelectionToDoc: wf.extractArticleSelectionToDoc,
    draft: {
      isDraftRoute, isMaterializedDraft, kind: draftStore.localDraft.kind, initialStarterAction: draftSeed?.starterAction,
      showStarterStrip,
      starterBusy: wf.starter.starterBusy, ensureMaterializedDoc: wf.localDraftLifecycle.ensureMaterializedDoc,
      handleDraftTitleChange: wf.localDraftLifecycle.handleDraftTitleChange, handleDraftMarkdownChange: wf.localDraftLifecycle.handleDraftMarkdownChange,
      handleStarterSelectOutline: wf.starter.handleStarterSelectOutline,
      handleStarterApplyTemplate: wf.starter.handleStarterApplyTemplate, handleStarterClipUrl: wf.starter.handleStarterClipUrl,
      handleStarterImportFile: wf.starter.handleStarterImportFile, markdown: ui.draftMarkdown, isDirty: ui.isDirty,
      autosaveStatus: ui.autosaveStatus, setIsDirty: ui.setIsDirty, setAutosaveStatus: ui.setAutosaveStatus,
      syncBacklinks: ui.syncBacklinks, setSyncBacklinks: ui.setSyncBacklinks,
    },
    stage: {
      editorSessionKey, editing: secondary.editing, editorMode: ui.editorMode, setEditorMode: ui.setEditorMode,
      setViewModeOverride: ui.setViewModeOverride, showFormatBar: ui.showFormatBar, setShowFormatBar: ui.setShowFormatBar,
      findOpen: ui.findOpen, setFindOpen: ui.setFindOpen, highlightedNodeId: ui.highlightedNodeId,
      activeCommentId: ui.activeCommentId, setActiveCommentId: ui.setActiveCommentId,
      commentStatusFilter: ui.commentStatusFilter, setCommentStatusFilter: ui.setCommentStatusFilter,
      shareViewerContext: ui.shareViewerContext, setShareViewerContext: ui.setShareViewerContext,
      setSelectedReaderQuote: ui.setSelectedReaderQuote, effectiveTheme, typographyPrefs, handleTypographyChange,
      readerMeasure: typographyPrefs.measure, toc: wf.tocAndScroll.toc, readingStats: wf.tocAndScroll.readingStats,
      revisionCount: secondary.revisionCount, primaryScrollRef: refs.primaryScrollRef, primaryContentRef: refs.primaryContentRef,
      editorRef: refs.editorRef, outlineEditorRef: refs.outlineEditorRef, titleRef: refs.titleRef, editorHostRef: refs.editorHostRef, setEditorHostEl: refs.setEditorHostEl,
      activeHeadingStore: refs.activeHeadingStore, handleImmediateSave: wf.draftAndAutosave.handleImmediateSave,
      editorAnchorPositions: wf.draftAndAutosave.editorAnchorPositions, scrollToHeading: wf.tocAndScroll.scrollToHeading,
      scrollToComment: wf.tocAndScroll.scrollToComment, primaryOutlineNodesQuery: secondary.primaryOutlineNodesQuery,
      onlineBridgeSessions: secondary.onlineBridgeSessions, ...pdfStudy, ...wf.mirrorAndLinks,
    },
    review: {
      conflict: ui.conflict, setConflict: ui.setConflict, hasConflict: Boolean(ui.conflict) || documentSync.status === "conflict",
      conflictServerDoc: ui.conflict?.serverDoc ?? null, conflictDiff: wf.draftAndAutosave.conflictDiff,
      acceptServerConflict: wf.reviewActions.acceptServerConflict, applyResolvedDiff: wf.reviewActions.applyResolvedDiff,
      keepMineConflict: wf.keepMineConflict,
      showAgentDiff: ui.showAgentDiff, setShowAgentDiff: ui.setShowAgentDiff, historyReviewOpen: ui.historyReviewOpen, setHistoryReviewOpen: ui.setHistoryReviewOpen,
      previousRevision: secondary.previousRevision,
      latestRevision: secondary.latestRevision, revisionsQuery: secondary.revisionsQuery, bindingsQuery: secondary.bindingsQuery,
      commentsQuery: secondary.commentsQuery, activeComments: secondary.activeComments,
      repliesByCommentId: secondary.repliesByCommentId, undoBatchConflict: ui.undoBatchConflict,
      setUndoBatchConflict: ui.setUndoBatchConflict, onBatchRevisionReady: wf.onBatchRevisionReady, ...wf.mutations,
    },
    dialogs: {
      mobileTocOpen: ui.mobileTocOpen, setMobileTocOpen: ui.setMobileTocOpen, shareOpen: ui.shareOpen, setShareOpen: ui.setShareOpen,
      shareExpiry: ui.shareExpiry, setShareExpiry: ui.setShareExpiry,
      presentationOpen: ui.presentationOpen, setPresentationOpen: ui.setPresentationOpen, typographyOpen: ui.typographyOpen,
      setTypographyOpen: ui.setTypographyOpen, backlinksExpanded: ui.backlinksExpanded,
      setBacklinksExpanded: ui.setBacklinksExpanded, dispatchTarget: ui.dispatchTarget, setDispatchTarget: ui.setDispatchTarget,
      shareLinksQuery: secondary.shareLinksQuery, activeShareLinks: secondary.activeShareLinks, shareLinks: secondary.shareLinks,
      buildPublicShareUrl: secondary.buildPublicShareUrl, allTemplatesQuery: secondary.allTemplatesQuery,
      templatesQuery: secondary.templatesQuery, quickShareMutation: wf.mutations.quickShareMutation, revokeShareLinkMutation: wf.mutations.revokeShareLinkMutation,
    },
  };
}

export type DocumentDetailState = ReturnType<typeof useDocumentDetailState>;
