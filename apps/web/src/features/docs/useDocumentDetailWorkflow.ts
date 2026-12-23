import type { DocumentRecord, EffectiveTheme, EntityCommentId } from "@inkade/core";
import type { ArticleEditorHandle, ProseMirrorOutlineEditorHandle } from "@inkade/editor";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useInkadeWhoami,
  type DocumentMutationAckTracker,
  type DocumentSyncStatusSnapshot,
} from "@inkade/client-runtime";
import { useSaveFlushHandler } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import type { InlineDocumentTitleHandle } from "../shell/InlineDocumentTitle.tsx";
import { useAppNavigation } from "../shell/navigation.ts";
import type { useReaderTypography } from "../shell/preferences-store.ts";
import { useDocumentSplitAndPromote } from "../shell/useDocumentSplitAndPromote.tsx";
import { createActiveHeadingStore } from "./active-heading-store.ts";
import type { useDocumentLocalDraftState } from "./document-draft-persistence.ts";
import type { DocumentDetailViewProps } from "./types.ts";
import { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";
import { useDocumentDraftAndAutosave } from "./useDocumentDraftAndAutosave.ts";
import { useDocumentLocalDraftLifecycle } from "./useDocumentLocalDraftLifecycle.ts";
import { useDocumentMirrorAndLinks } from "./useDocumentMirrorAndLinks.ts";
import type { useDocumentSecondaryQueries } from "./useDocumentSecondaryQueries.ts";
import { useDocumentStarterActions } from "./useDocumentStarterActions.ts";
import { useDocumentTocAndScroll } from "./useDocumentTocAndScroll.ts";
import {
  useDocumentReviewActions,
  useDocumentUiAndShortcuts,
  type useDocumentUiState,
} from "./useDocumentUiAndShortcuts.ts";

export function useDocumentDetailRefs() {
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

function applyBatchRevisionReady(
  refsAndSetters: {
    readonly latestDraftRef: React.MutableRefObject<string>;
    readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
    readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
    readonly setAutosaveStatus: ReturnType<typeof useDocumentUiState>["setAutosaveStatus"];
    readonly setPendingReviewCommentIds: ReturnType<typeof useDocumentUiState>["setPendingReviewCommentIds"];
  },
  input: {
    readonly updatedDocument: DocumentRecord;
    readonly matchedCommentIds: readonly EntityCommentId[];
  },
): void {
  const { updatedDocument, matchedCommentIds } = input;
  const nextBody = updatedDocument.title && updatedDocument.contentMarkdown.startsWith(`# ${updatedDocument.title}`)
    ? updatedDocument.contentMarkdown.slice(updatedDocument.title.length + 2).replace(/^\n+/, "")
    : updatedDocument.contentMarkdown;
  refsAndSetters.latestDraftRef.current = nextBody;
  refsAndSetters.setDraftMarkdown(nextBody);
  refsAndSetters.setIsDirty(false);
  refsAndSetters.setAutosaveStatus("saved");
  refsAndSetters.setPendingReviewCommentIds(matchedCommentIds);
}

export interface UseDocumentDetailWorkflowHooksArgs {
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
}

export function useDocumentDetailWorkflowHooks({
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
}: UseDocumentDetailWorkflowHooksArgs) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();
  const whoamiQuery = useInkadeWhoami();
  const { doc, spaces, workspaceDocs } = secondary;
  const syncConflict = documentSync.status === "conflict";
  const onSaveSuccessRef = useRef<((updated: DocumentRecord) => void) | null>(null);
  const saveFlushRef = useRef<(() => void) | null>(null);

  const {
    latestDraftRef,
    conflictRef,
    setDraftMarkdown,
    setIsDirty,
    setAutosaveStatus,
    setPendingReviewCommentIds,
  } = ui;

  const localDraftLifecycle = useDocumentLocalDraftLifecycle({
    t, client, navigation, queryClient, isDraftRoute, isReadOnly, documentIdProp: props.documentId, activeDraftKey, workspaceScope,
    currentWorkspaceId: whoamiQuery.data?.workspaceId, principalSpaceIds, seedSpaceId: props.draftSeed?.spaceId, seedKind: props.draftSeed?.kind,
    initialSpacesProp: props.spaces, materializedDoc: draftStore.materializedDoc, setMaterializedDoc: draftStore.setMaterializedDoc,
    localDraft: draftStore.localDraft, setLocalDraft: draftStore.setLocalDraft, spaces, doc, onDraftMaterialized: props.onDraftMaterialized,
    editorRef: refs.editorRef, latestDraftRef, onSaveSuccessRef,
    setDraftMarkdown, setIsDirty, setAutosaveStatus,
  });
  const starter = useDocumentStarterActions({
    t, client, queryClient, isDraftRoute, isReadOnly, activeDraftKey, seedTemplateId: props.draftSeed?.templateId,
    principalSpaceIds, spacesRef: localDraftLifecycle.spacesRef, localDraftRef: localDraftLifecycle.localDraftRef,
    materializedDocRef: localDraftLifecycle.materializedDocRef, materializePromiseRef: localDraftLifecycle.materializePromiseRef,
    editorRef: refs.editorRef, outlineEditorRef: refs.outlineEditorRef, setLocalDraft: draftStore.setLocalDraft,
    finalizeCreatedDocument: localDraftLifecycle.finalizeCreatedDocument,
  });
  const mirrorAndLinks = useDocumentMirrorAndLinks({
    documentId: draftStore.effectiveDocumentId,
    workspaceDocs,
    isLgUp,
    setHighlightedNodeId: ui.setHighlightedNodeId,
  });
  const { promoteOutlineNode, extractArticleSelectionToDoc } = useDocumentSplitAndPromote(spaces);

  // Depend on individual stable refs/setters rather than `ui` (which is a fresh object each render).
  const onBatchRevisionReady = useCallback(
    (input: Parameters<typeof applyBatchRevisionReady>[1]) =>
      applyBatchRevisionReady(
        { latestDraftRef, setDraftMarkdown, setIsDirty, setAutosaveStatus, setPendingReviewCommentIds },
        input,
      ),
    [latestDraftRef, setAutosaveStatus, setDraftMarkdown, setIsDirty, setPendingReviewCommentIds],
  );
  const handleSaveSuccess = useCallback((updated: DocumentRecord) => {
    onSaveSuccessRef.current?.(updated);
  }, []);
  const handleBeforeSwitchToRead = useCallback(() => {
    saveFlushRef.current?.();
  }, []);

  const mutations = useDocumentDetailMutations({
    t, documentId: draftStore.effectiveDocumentId, doc,
    ensureMaterializedDoc: localDraftLifecycle.ensureMaterializedDoc, onUpdateDraftMeta: localDraftLifecycle.handleUpdateDraftMeta,
    onOutlineDraftSnapshot: localDraftLifecycle.handleOutlineDraftSnapshot, onKeepaliveCreateDraft: localDraftLifecycle.handleKeepaliveCreateDraft,
    today, spaces, splitDocId: mirrorAndLinks.splitDocId, effectiveTheme, typographyPrefs, latestDraftRef,
    primaryContentRef: refs.primaryContentRef, setConflict: ui.setConflict, setIsDirty, setAutosaveStatus,
    setShowAgentDiff: ui.setShowAgentDiff,
    shareExpiry: ui.shareExpiry,
    onBatchRevisionReady,
    onSaveSuccess: handleSaveSuccess,
    conflictRef, hasSyncConflictRef, mutationAck, setUndoBatchConflict: ui.setUndoBatchConflict,
  });
  useDocumentUiAndShortcuts({
    doc, effectiveDocumentId: draftStore.effectiveDocumentId, isDraftRoute, isReadOnly,
    overlayOwnerId: props.overlayOwnerId,
    viewModeOverride: ui.viewModeOverride,
    onBeforeSwitchToRead: handleBeforeSwitchToRead,
    setFindOpen: ui.setFindOpen, setViewModeOverride: ui.setViewModeOverride,
  });
  const draftAndAutosave = useDocumentDraftAndAutosave({
    documentId: draftStore.effectiveDocumentId, editorSessionKey, mode: props.mode, doc, editing: secondary.editing, isReadOnly,
    draftMarkdown: ui.draftMarkdown, setDraftMarkdown, latestDraftRef,
    isDirty: ui.isDirty, setIsDirty, setAutosaveStatus,
    conflict: ui.conflict, syncConflict, setConflict: ui.setConflict, setViewModeOverride: ui.setViewModeOverride,
    setEditorMode: ui.setEditorMode, setFindOpen: ui.setFindOpen, setSelectedReaderQuote: ui.setSelectedReaderQuote,
    setShowAgentDiff: ui.setShowAgentDiff, primaryScrollRef: refs.primaryScrollRef, editorRef: refs.editorRef,
    editorHostRef: refs.editorHostRef, editorHostEl: refs.editorHostEl, activeComments: secondary.activeComments,
    readerFont: typographyPrefs.fontFamily, readerMeasure: typographyPrefs.measure,
    tocJumpLockUntilRef: refs.tocJumpLockUntilRef, activeHeadingStore: refs.activeHeadingStore,
    saveMutation: mutations.saveMutation, onSaveAckRef: onSaveSuccessRef,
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
    doc, conflict: ui.conflict, workspaceScope, queryClient, t, latestDraftRef,
    pendingReviewCommentIds: ui.pendingReviewCommentIds, saveMutate: mutations.saveMutation.mutate,
    resolveCommentMutate: mutations.resolveCommentMutation.mutate, setDraftMarkdown,
    setIsDirty, setConflict: ui.setConflict, setAutosaveStatus,
    setShowAgentDiff: ui.setShowAgentDiff, setPendingReviewCommentIds,
  });

  const handleImmediateSave = draftAndAutosave.handleImmediateSave;
  const keepMineConflict = useCallback((): void => {
    const activeConflict = conflictRef.current;
    const serverDoc = activeConflict?.serverDoc;
    if (!serverDoc) return;
    handleImmediateSave(
      resolveKeepMineMarkdown(refs.editorRef, latestDraftRef.current),
      serverDoc.version,
      { resolveConflictToken: activeConflict.conflictToken },
    );
  }, [conflictRef, handleImmediateSave, latestDraftRef, refs.editorRef]);

  const handleSaveFlush = useCallback((): void => {
    if (isReadOnly || !doc) return;
    if (DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsOutlineNodes) {
      refs.outlineEditorRef.current?.flushPendingChanges();
      return;
    }
    if (secondary.editing) {
      const nextMarkdown = refs.editorRef.current?.flushMarkdown() ?? latestDraftRef.current;
      if (ui.isDirty || nextMarkdown !== latestDraftRef.current) {
        handleImmediateSave(nextMarkdown, doc.version);
      }
    }
  }, [doc, handleImmediateSave, isReadOnly, latestDraftRef, refs.editorRef, refs.outlineEditorRef, secondary.editing, ui.isDirty]);

  useLayoutEffect(() => {
    saveFlushRef.current = handleSaveFlush;
  }, [handleSaveFlush]);
  useSaveFlushHandler(handleSaveFlush, !isReadOnly && Boolean(doc));

  return {
    localDraftLifecycle,
    starter,
    mirrorAndLinks,
    promoteOutlineNode,
    extractArticleSelectionToDoc,
    onBatchRevisionReady,
    keepMineConflict,
    mutations,
    draftAndAutosave,
    tocAndScroll,
    reviewActions,
  };
}
