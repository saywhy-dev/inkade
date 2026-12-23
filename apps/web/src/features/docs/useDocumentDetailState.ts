import type { DocumentId, EntityCommentId, EffectiveTheme } from "@inkade/core";
import type { ArticleEditorHandle, ProseMirrorOutlineEditorHandle } from "@inkade/editor";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useInkadeWhoami,
  type DocumentMutationAckTracker,
  type DocumentSyncStatusSnapshot,
} from "@inkade/client-runtime";
import { INKADE_MEDIA_QUERIES, useSaveFlushHandler } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { useReadOnlyMode, useShellEnvironment } from "../shell/embed-host-bridge.ts";
import type { InlineDocumentTitleHandle } from "../shell/InlineDocumentTitle.tsx";
import { useAppNavigation } from "../shell/navigation.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { resolveActiveNewDocDraftKey } from "../shell/new-doc-draft-session.ts";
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
import { useDocumentSyncAndConflictActions } from "./useDocumentSyncAndConflictActions.ts";
import { useDocumentTocAndScroll } from "./useDocumentTocAndScroll.ts";
import { useDocumentReviewActions, useDocumentUiAndShortcuts, useDocumentUiState } from "./useDocumentUiAndShortcuts.ts";

function useDocumentDetailRefs() {
  const primaryScrollRef = useRef<HTMLDivElement>(null);
  const primaryContentRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ArticleEditorHandle>(null);
  const outlineEditorRef = useRef<ProseMirrorOutlineEditorHandle>(null);
  const titleRef = useRef<InlineDocumentTitleHandle>(null);
  const editorHostRef = useRef<HTMLDivElement>(null);
  const [editorHostEl, setEditorHostEl] = useState<HTMLDivElement | null>(null);
  const tocJumpLockUntilRef = useRef<number>(0);
  const activeHeadingStore = useMemo(() => createActiveHeadingStore(), []);
  return {
    primaryScrollRef, primaryContentRef, editorRef, outlineEditorRef,
    titleRef, editorHostRef, editorHostEl, setEditorHostEl, tocJumpLockUntilRef, activeHeadingStore,
  };
}

function applyBatchRevisionReady(
  ui: ReturnType<typeof useDocumentUiState>,
  input: { readonly updatedDocument: NonNullable<ReturnType<typeof useDocumentSecondaryQueries>["doc"]>; readonly matchedCommentIds: readonly EntityCommentId[] },
): void {
  const { updatedDocument, matchedCommentIds } = input;
  const nextBody = updatedDocument.title && updatedDocument.contentMarkdown.startsWith(`# ${updatedDocument.title}`)
    ? updatedDocument.contentMarkdown.slice(updatedDocument.title.length + 2).replace(/^\n+/, "")
    : updatedDocument.contentMarkdown;
  ui.latestDraftRef.current = nextBody;
  ui.setDraftMarkdown(nextBody);
  ui.setIsDirty(false);
  ui.setAutosaveStatus("saved");
  ui.setPendingReviewCommentIds(matchedCommentIds);
}

function useDocumentDetailWorkflowHooks({
  props,
  isDraftRoute,
  activeDraftKey,
  editorSessionKey,
  workspaceScope,
  principalSpaceIds,
  isReadOnly,
  isLgUp,
  effectiveTheme,
  typographyPrefs,
  today,
  refs,
  ui,
  draftStore,
  secondary,
  documentSync,
  hasSyncConflictRef,
  mutationAck,
}: {
  readonly props: DocumentDetailViewProps;
  readonly isDraftRoute: boolean;
  readonly activeDraftKey: string;
  readonly editorSessionKey: string;
  readonly workspaceScope: string;
  readonly principalSpaceIds: readonly string[] | null;
  readonly isReadOnly: boolean;
  readonly isLgUp: boolean;
  readonly effectiveTheme: EffectiveTheme;
  readonly typographyPrefs: ReturnType<typeof useReaderTypography>["typography"];
  readonly today: string;
  readonly refs: ReturnType<typeof useDocumentDetailRefs>;
  readonly ui: ReturnType<typeof useDocumentUiState>;
  readonly draftStore: ReturnType<typeof useDocumentLocalDraftState>;
  readonly secondary: ReturnType<typeof useDocumentSecondaryQueries>;
  readonly documentSync: DocumentSyncStatusSnapshot;
  readonly hasSyncConflictRef: React.MutableRefObject<boolean>;
  readonly mutationAck: DocumentMutationAckTracker;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();
  const whoamiQuery = useInkadeWhoami();
  const { doc, spaces, workspaceDocs } = secondary;
  const syncConflict = documentSync.status === "conflict";
  const onSaveSuccessRef = useRef<((updated: NonNullable<typeof secondary.doc>) => void) | null>(null);

  const localDraftLifecycle = useDocumentLocalDraftLifecycle({
    t, client, navigation, queryClient, isDraftRoute, isReadOnly, documentIdProp: props.documentId, activeDraftKey, workspaceScope,
    currentWorkspaceId: whoamiQuery.data?.workspaceId, principalSpaceIds, seedSpaceId: props.draftSeed?.spaceId, seedKind: props.draftSeed?.kind,
    initialSpacesProp: props.spaces, materializedDoc: draftStore.materializedDoc, setMaterializedDoc: draftStore.setMaterializedDoc,
    localDraft: draftStore.localDraft, setLocalDraft: draftStore.setLocalDraft, spaces, doc, onDraftMaterialized: props.onDraftMaterialized,
    editorRef: refs.editorRef, latestDraftRef: ui.latestDraftRef, onSaveSuccessRef,
    setDraftMarkdown: ui.setDraftMarkdown, setIsDirty: ui.setIsDirty, setAutosaveStatus: ui.setAutosaveStatus,
  });
  const starter = useDocumentStarterActions({
    t, client, queryClient, isDraftRoute, isReadOnly, activeDraftKey, seedTemplateId: props.draftSeed?.templateId,
    principalSpaceIds, spacesRef: localDraftLifecycle.spacesRef, localDraftRef: localDraftLifecycle.localDraftRef,
    materializedDocRef: localDraftLifecycle.materializedDocRef, materializePromiseRef: localDraftLifecycle.materializePromiseRef,
    editorRef: refs.editorRef, outlineEditorRef: refs.outlineEditorRef, setLocalDraft: draftStore.setLocalDraft,
    finalizeCreatedDocument: localDraftLifecycle.finalizeCreatedDocument,
  });
  const mirrorAndLinks = useDocumentMirrorAndLinks({ documentId: draftStore.effectiveDocumentId, workspaceDocs, isLgUp, setHighlightedNodeId: ui.setHighlightedNodeId });
  const { promoteOutlineNode, extractArticleSelectionToDoc } = useDocumentSplitAndPromote(spaces);
  const onBatchRevisionReady = useCallback(
    (input: Parameters<typeof applyBatchRevisionReady>[1]) => applyBatchRevisionReady(ui, input),
    [ui],
  );

  const saveFlushRef = useRef<(() => void) | null>(null);
  const mutations = useDocumentDetailMutations({
    t, documentId: draftStore.effectiveDocumentId, doc,
    ensureMaterializedDoc: localDraftLifecycle.ensureMaterializedDoc, onUpdateDraftMeta: localDraftLifecycle.handleUpdateDraftMeta,
    onOutlineDraftSnapshot: localDraftLifecycle.handleOutlineDraftSnapshot, onKeepaliveCreateDraft: localDraftLifecycle.handleKeepaliveCreateDraft,
    today, spaces, splitDocId: mirrorAndLinks.splitDocId, effectiveTheme, typographyPrefs, latestDraftRef: ui.latestDraftRef,
    primaryContentRef: refs.primaryContentRef, setConflict: ui.setConflict, setIsDirty: ui.setIsDirty, setAutosaveStatus: ui.setAutosaveStatus,
    setShowAgentDiff: ui.setShowAgentDiff,
    shareExpiry: ui.shareExpiry,
    onBatchRevisionReady,
    onSaveSuccess: (updated) => onSaveSuccessRef.current?.(updated),
    conflictRef: ui.conflictRef, hasSyncConflictRef, mutationAck, setUndoBatchConflict: ui.setUndoBatchConflict,
  });
  useDocumentUiAndShortcuts({
    doc, effectiveDocumentId: draftStore.effectiveDocumentId, isDraftRoute, isReadOnly,
    overlayOwnerId: props.overlayOwnerId,
    viewModeOverride: ui.viewModeOverride,
    onBeforeSwitchToRead: () => saveFlushRef.current?.(),
    setFindOpen: ui.setFindOpen, setViewModeOverride: ui.setViewModeOverride,
  });
  const draftAndAutosave = useDocumentDraftAndAutosave({
    documentId: draftStore.effectiveDocumentId, editorSessionKey, mode: props.mode, doc, editing: secondary.editing, isReadOnly,
    draftMarkdown: ui.draftMarkdown, setDraftMarkdown: ui.setDraftMarkdown, latestDraftRef: ui.latestDraftRef,
    isDirty: ui.isDirty, setIsDirty: ui.setIsDirty, setAutosaveStatus: ui.setAutosaveStatus,
    conflict: ui.conflict, syncConflict, setConflict: ui.setConflict, setViewModeOverride: ui.setViewModeOverride,
    setEditorMode: ui.setEditorMode, setFindOpen: ui.setFindOpen, setSelectedReaderQuote: ui.setSelectedReaderQuote,
    setShowAgentDiff: ui.setShowAgentDiff, primaryScrollRef: refs.primaryScrollRef, editorRef: refs.editorRef,
    editorHostRef: refs.editorHostRef, editorHostEl: refs.editorHostEl, activeComments: secondary.activeComments, readerFont: typographyPrefs.fontFamily,
    readerMeasure: typographyPrefs.measure, tocJumpLockUntilRef: refs.tocJumpLockUntilRef,
    activeHeadingStore: refs.activeHeadingStore, saveMutation: mutations.saveMutation, onSaveAckRef: onSaveSuccessRef,
  });
  const tocAndScroll = useDocumentTocAndScroll({
    documentId: draftStore.effectiveDocumentId, doc, editing: secondary.editing, isReadOnly,
    isDirty: ui.isDirty, autosaveStatus: ui.autosaveStatus, draftMarkdown: ui.draftMarkdown,
    focusNodeId: props.focusNodeId, focusHeading: props.focusHeading, focusCommentId: props.focusCommentId,
    activeComments: secondary.activeComments, highlightedNodeId: ui.highlightedNodeId,
    setHighlightedNodeId: ui.setHighlightedNodeId, activeCommentId: ui.activeCommentId, setActiveCommentId: ui.setActiveCommentId,
    shareViewerContext: ui.shareViewerContext, selectedReaderQuote: ui.selectedReaderQuote,
    showAgentDiff: ui.showAgentDiff, primaryScrollRef: refs.primaryScrollRef, tocJumpLockUntilRef: refs.tocJumpLockUntilRef,
    activeHeadingStore: refs.activeHeadingStore,
  });
  const reviewActions = useDocumentReviewActions({
    doc, conflict: ui.conflict, workspaceScope, queryClient, t, latestDraftRef: ui.latestDraftRef,
    pendingReviewCommentIds: ui.pendingReviewCommentIds, saveMutate: mutations.saveMutation.mutate,
    resolveCommentMutate: mutations.resolveCommentMutation.mutate, setDraftMarkdown: ui.setDraftMarkdown,
    setIsDirty: ui.setIsDirty, setConflict: ui.setConflict, setAutosaveStatus: ui.setAutosaveStatus,
    setShowAgentDiff: ui.setShowAgentDiff, setPendingReviewCommentIds: ui.setPendingReviewCommentIds,
  });
  const handleSaveFlush = useCallback((): void => {
    if (isReadOnly || !doc) return;
    if (DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsOutlineNodes) {
      refs.outlineEditorRef.current?.flushPendingChanges();
      return;
    }
    if (secondary.editing) {
      const nextMarkdown = refs.editorRef.current?.flushMarkdown() ?? ui.latestDraftRef.current;
      if (ui.isDirty || nextMarkdown !== ui.latestDraftRef.current) {
        draftAndAutosave.handleImmediateSave(nextMarkdown, doc.version);
      }
    }
  }, [
    doc,
    draftAndAutosave,
    isReadOnly,
    refs.editorRef,
    refs.outlineEditorRef,
    secondary.editing,
    ui.isDirty,
    ui.latestDraftRef,
  ]);

  useLayoutEffect(() => {
    saveFlushRef.current = handleSaveFlush;
  }, [handleSaveFlush]);
  useSaveFlushHandler(handleSaveFlush, !isReadOnly && Boolean(doc));

  return { localDraftLifecycle, starter, mirrorAndLinks, promoteOutlineNode, extractArticleSelectionToDoc, onBatchRevisionReady, mutations, draftAndAutosave, tocAndScroll, reviewActions };
}

/**
 * "Keep mine" must submit exactly what the editor holds. `draftMarkdown` is fed by a 260 ms-debounced
 * editor emit, so resolving a conflict right after typing used to persist a version missing its tail.
 */
function resolveKeepMineMarkdown(
  editorRef: React.RefObject<{ flushMarkdown(): string } | null>,
  draftMarkdown: string,
): string {
  return editorRef.current?.flushMarkdown() ?? draftMarkdown;
}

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
      keepMineConflict: () => {
        const serverDoc = ui.conflict?.serverDoc;
        if (!serverDoc) return;
        wf.draftAndAutosave.handleImmediateSave(
          resolveKeepMineMarkdown(refs.editorRef, ui.draftMarkdown),
          serverDoc.version,
          { resolveConflictToken: ui.conflict?.conflictToken },
        );
      },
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
