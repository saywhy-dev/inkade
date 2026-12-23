import { asDocumentId, DOCUMENT_KINDS, CORE_ENTITY_TYPES } from "@inkade/core";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { DocumentHeaderBarProps } from "./DocumentHeaderBar.tsx";
import type { DocumentReviewPanelsProps } from "./DocumentReviewPanels.tsx";
import { EMPTY_COMMENTS } from "./types.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export function buildDocumentHeaderProps(
  state: DocumentDetailState,
  part: "bar" | "hero",
  overrides?: {
    readonly hideHeaderActions?: boolean | undefined;
    readonly onNavigateBack?: (() => void) | undefined;
    readonly backLabel?: string | undefined;
  },
): DocumentHeaderBarProps {
  const { draft, stage, review, dialogs } = state;
  const doc = state.doc ?? null;
  const capabilities = doc ? DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities : null;
  const annotationsCount = (review.commentsQuery.data ?? EMPTY_COMMENTS).filter(
    (c) => c.deletedAt === null && c.parentId === null,
  ).length;

  return {
    part,
    doc,
    space: { current: state.spaceObj ?? null, name: state.spaceName, activeSpaces: state.activeSpaces, schemaFields: state.spaceSchemaFields, schemaLoading: state.spaceSchemaLoading, workspaceDocs: state.workspaceDocs },
    attachments: { items: state.attachments, baseUrl: state.attachmentsBaseUrl },
    draft: {
      sessionKey: stage.editorSessionKey, isUnmaterialized: Boolean(draft.isDraftRoute && !draft.isMaterializedDraft), titleRef: stage.titleRef,
      onDraftTitleChange: draft.handleDraftTitleChange,
      onCommitTitle: (nextTitle, targetDocumentId, options) =>
        review.commitTitle({ targetDocId: targetDocumentId ? asDocumentId(targetDocumentId) : doc?.id, title: nextTitle, syncBacklinks: draft.syncBacklinks, keepalive: options?.keepalive }),
    },
    view: {
      isReadOnly: state.isReadOnly, embeddedInList: state.embeddedInList, listPaneHidden: state.listPaneHidden, hideHeaderActions: Boolean(state.hideHeaderActions || overrides?.hideHeaderActions),
      editing: stage.editing, editorMode: stage.editorMode, showFormatBar: stage.showFormatBar, showAgentDiff: review.showAgentDiff,
      isLgUp: state.isLgUp, splitMode: stage.splitMode, tocCount: stage.toc.length, shareViewerContext: stage.shareViewerContext,
      annotationsCount,
    },
    save: {
      isDirty: draft.isDirty, autosaveStatus: draft.autosaveStatus, hasConflict: review.hasConflict,
      pending: review.saveMutation.isPending, syncBacklinks: draft.syncBacklinks,
      syncStatus: state.documentSync.status, syncConflictMutationId: state.documentSync.conflictMutationId,
      onOpenConflict: state.openDocumentConflict,
    },
    typography: { prefs: stage.typographyPrefs, open: dialogs.typographyOpen, onOpenChange: dialogs.setTypographyOpen, onChange: stage.handleTypographyChange },
    navActions: {
      onNavigateBack:
        overrides?.onNavigateBack ??
        (() => {
          if (doc?.spaceId) {
            state.navigation.openSpace(doc.spaceId);
          } else {
            state.navigation.openLibrary();
          }
        }),
      backLabel: overrides?.backLabel,
      onNavigateTag: (tag) => state.navigation.openLibrary({ tag }),
      onBackToList: state.onBackToList,
      onNavigateSpace: (spaceId) => state.navigation.openSpace(spaceId),
      onNavigateDocument: (docId) => state.navigation.openDocument(docId),
      onToggleListPane: state.onToggleListPane,
      onOpenMobileToc: () => dialogs.setMobileTocOpen(true),
      onOpenAnnotations: () => state.openInspectorTarget("annotations"),
      onFocusEditorStart: () => (capabilities?.supportsOutlineNodes ? stage.outlineEditorRef.current?.focusStart() : stage.editorRef.current?.focusStart()),
    },
    docActions: {
      onToggleAgentDiff: () => review.setShowAgentDiff((prev) => !prev),
      onOpenHistoryReview: () => review.setHistoryReviewOpen(true),
      onSetEditorMode: (next) => stage.editorRef.current?.setMode(next),
      onToggleFormatBar: () => stage.setShowFormatBar((prev) => !prev),
      onImmediateSave: () => doc && stage.handleImmediateSave(stage.editorRef.current?.flushMarkdown() ?? draft.markdown, doc.version),
      onLockReadMode: () => {
        if (doc && draft.isDirty) stage.handleImmediateSave(stage.editorRef.current?.flushMarkdown() ?? draft.markdown, doc.version);
        stage.setViewModeOverride("read");
      },
      onEnterEditMode: () => stage.setViewModeOverride("edit"),
      onTogglePin: () => doc && review.pinMutation.mutate(!doc.pinned),
      onOpenDispatch: () => {
        if (!doc) return;
        void (async () => {
          const resolvedDoc = state.documentId
            ? doc
            : await draft.ensureMaterializedDoc({ kind: doc.kind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article" });
          if (!resolvedDoc) return;
          state.openDispatch({
            target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: resolvedDoc.id },
            spaceId: resolvedDoc.spaceId,
            title: resolvedDoc.title,
            excerpt: resolvedDoc.excerpt || resolvedDoc.contentText.slice(0, 240),
          });
        })();
      },
      onToggleFind: () => stage.setFindOpen((prev) => !prev),
      onOpenPresentation: () => dialogs.setPresentationOpen(true),
      onToggleShareViewerContext: () => stage.setShareViewerContext((prev) => !prev),
      onToggleSyncBacklinks: () => draft.setSyncBacklinks((prev) => !prev),
      onToggleSplitPane: () => {
        if (stage.splitMode === "closed") {
          stage.setSplitMode(stage.splitDocId ? "doc" : "daily");
          useWorkspaceShellStore.getState().setInspectorOpen(false);
        } else {
          stage.setSplitMode("closed");
        }
      },
      onOpenShare: () => dialogs.setShareOpen(true),
      onMoveSpace: (spaceId) => review.moveSpaceMutation.mutate(spaceId),
      onUpdateTags: (tags) => review.updateTagsMutation.mutate(tags),
      onUpdateProps: (nextProps) => review.updatePropsMutation.mutate(nextProps),
      onUpdateIdentity: (patch) => review.updateIdentityMutation.mutate(patch),
      onExportMd: () => void review.handleExportMd(), onExportHtml: () => void review.handleExportHtml(),
      onExportDocx: () => void review.handleExportDocx(), onPrintPdf: review.handlePrintPdf,
      onTrash: () => review.trashMutation.mutate(),
    },
  };
}

export function buildDocumentReviewProps(state: DocumentDetailState): DocumentReviewPanelsProps {
  const { review } = state;
  const doc = state.doc ?? null;
  return {
    doc, isReadOnly: state.isReadOnly,
    conflict: { active: review.hasConflict, serverDoc: review.conflictServerDoc, diff: review.conflictDiff, savePending: review.saveMutation.isPending, onKeepMine: review.keepMineConflict, onAcceptServer: review.acceptServerConflict },
    agentDiff: {
      open: review.showAgentDiff,
      latestRevision: review.latestRevision ?? null,
      onOpenHistoryReview: () => review.setHistoryReviewOpen(true),
    },
    quietNotice: {
      visible: Boolean(doc && (doc.unreadAgentUpdate || (review.undoBatchConflict && review.undoBatchConflict.batchId === review.latestRevision?.batchId))),
      latestRevision: review.latestRevision ?? null, undoPending: review.undoBatchMutation.isPending, undoConflict: review.undoBatchConflict,
      onToggleDiff: () => review.setHistoryReviewOpen(true),
      onUndoBatch: (batchId) => review.undoBatchMutation.mutate({ batchId }),
      onForceUndoBatch: (batchId) => review.undoBatchMutation.mutate({ batchId, force: true }),
      onDismissUndoConflict: () => review.setUndoBatchConflict(null),
      onMarkRead: () => review.markAgentReadMutation.mutate(),
    },
  };
}
