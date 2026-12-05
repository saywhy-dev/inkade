import { asDocumentId, stripLeadingDuplicateTitle } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { DocumentHeaderBarProps } from "./DocumentHeaderBar.tsx";
import type { DocumentReviewPanelsProps } from "./DocumentReviewPanels.tsx";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export function selectDocumentHeaderBarProps(
  state: DocumentDetailState,
  part: "all" | "bar" | "hero",
): DocumentHeaderBarProps {
  const doc = state.doc ?? null;
  return {
    part,
    doc,
    spaceObj: state.spaceObj ?? null,
    spaceName: state.spaceName,
    activeSpaces: state.activeSpaces,
    spaceSchemaFields: state.spaceSchemaFields,
    workspaceDocs: state.workspaceDocs,
    editorSessionKey: state.editorSessionKey,
    isDraftUnmaterialized: Boolean(state.isDraftRoute && !state.isMaterializedDraft),
    isReadOnly: state.isReadOnly,
    embeddedInList: state.embeddedInList,
    listPaneHidden: state.listPaneHidden,
    hideHeaderActions: state.hideHeaderActions,
    editing: state.editing,
    editorMode: state.editorMode,
    showFormatBar: state.showFormatBar,
    showAgentDiff: state.showAgentDiff,
    isDirty: state.isDirty,
    autosaveStatus: state.autosaveStatus,
    hasConflict: state.hasConflict,
    savePending: state.saveMutation.isPending,
    isLgUp: state.isLgUp,
    splitMode: state.splitMode,
    syncBacklinks: state.syncBacklinks,
    shareViewerContext: state.shareViewerContext,
    tocCount: state.toc.length,
    typographyPrefs: state.typographyPrefs,
    typographyOpen: state.typographyOpen,
    titleRef: state.titleRef,
    onNavigateLibrary: () => state.navigation.openLibrary(),
    onBackToList: state.onBackToList,
    onNavigateSpace: (spaceId) => state.navigation.openSpace(spaceId),
    onToggleListPane: state.onToggleListPane,
    onToggleAgentDiff: () => state.setShowAgentDiff((prev) => !prev),
    onOpenMobileToc: () => state.setMobileTocOpen(true),
    onSetEditorMode: (next) => state.editorRef.current?.setMode(next),
    onToggleFormatBar: () => state.setShowFormatBar((prev) => !prev),
    onImmediateSave: () => {
      if (!doc) return;
      state.handleImmediateSave(
        state.editorRef.current?.flushMarkdown() ?? state.draftMarkdown,
        doc.version,
      );
    },
    onLockReadMode: () => {
      if (doc && state.isDirty) {
        state.handleImmediateSave(
          state.editorRef.current?.flushMarkdown() ?? state.draftMarkdown,
          doc.version,
        );
      }
      state.setViewModeOverride("read");
    },
    onEnterEditMode: () => state.setViewModeOverride("edit"),
    onTogglePin: () => {
      if (doc) state.pinMutation.mutate(!doc.pinned);
    },
    onOpenDispatch: () => {
      if (!doc) return;
      state.openDispatch({
        documentId: doc.id,
        documentTitle: doc.title,
        excerpt: doc.excerpt || doc.contentText.slice(0, 240),
      });
    },
    onTypographyOpenChange: state.setTypographyOpen,
    onChangeTypography: state.handleTypographyChange,
    onToggleFind: () => state.setFindOpen((prev) => !prev),
    onOpenPresentation: () => state.setPresentationOpen(true),
    onToggleShareViewerContext: () => state.setShareViewerContext((prev) => !prev),
    onToggleSyncBacklinks: () => state.setSyncBacklinks((prev) => !prev),
    onToggleSplitPane: () => {
      if (state.splitMode === "closed") {
        state.setSplitMode(state.splitDocId ? "doc" : "daily");
        useWorkspaceShellStore.getState().setInspectorOpen(false);
      } else {
        state.setSplitMode("closed");
      }
    },
    onOpenShare: () => state.setShareOpen(true),
    onMoveSpace: (spaceId) => state.moveSpaceMutation.mutate(spaceId),
    onUpdateTags: (tags) => state.updateTagsMutation.mutate(tags),
    onUpdateProps: (nextProps) => state.updatePropsMutation.mutate(nextProps),
    onNavigateDocument: (targetDocId) => state.navigation.openDocument(targetDocId),
    onExportMd: () => void state.handleExportMd(),
    onExportHtml: () => void state.handleExportHtml(),
    onExportDocx: () => void state.handleExportDocx(),
    onPrintPdf: state.handlePrintPdf,
    onTrash: () => state.trashMutation.mutate(),
    onDraftTitleChange: state.handleDraftTitleChange,
    onCommitTitle: (nextTitle, targetDocumentId, options) =>
      state.commitTitle({
        targetDocId: targetDocumentId ? asDocumentId(targetDocumentId) : doc?.id,
        title: nextTitle,
        syncBacklinks: state.syncBacklinks,
        keepalive: options?.keepalive,
      }),
    onFocusEditorStart: () => {
      if (doc?.kind === "outline") {
        state.outlineEditorRef.current?.focusStart();
      } else {
        state.editorRef.current?.focusStart();
      }
    },
    onOpenInspectorProperties: () => state.openInspectorTarget("properties"),
  };
}

export function selectDocumentReviewPanelsProps(
  state: DocumentDetailState,
): DocumentReviewPanelsProps {
  const doc = state.doc ?? null;
  const { t } = state;

  return {
    doc,
    isReadOnly: state.isReadOnly,
    conflict: {
      active: state.hasConflict,
      serverDoc: state.conflictServerDoc,
      diff: state.conflictDiff,
      savePending: state.saveMutation.isPending,
      onKeepMine: () => {
        if (!state.conflictServerDoc) return;
        state.handleImmediateSave(state.draftMarkdown, state.conflictServerDoc.version);
      },
      onAcceptServer: () => {
        if (!state.conflictServerDoc) return;
        const nextBody = stripLeadingDuplicateTitle(
          state.conflictServerDoc.contentMarkdown,
          state.conflictServerDoc.title,
        );
        state.queryClient.setQueryData(
          inkadeQueryKeys.document(state.conflictServerDoc.id),
          state.conflictServerDoc,
        );
        state.latestDraftRef.current = nextBody;
        state.setDraftMarkdown(nextBody);
        state.setIsDirty(false);
        state.setHasConflict(false);
        state.setConflictServerDoc(null);
        state.setAutosaveStatus("saved");
      },
    },
    agentDiff: {
      open: state.showAgentDiff,
      isPending: state.agentDiffQuery.isPending || state.revisionsQuery.isPending,
      reviewMode: state.reviewMode,
      previousRevision: state.previousRevision ?? null,
      latestRevision: state.latestRevision ?? null,
      diffData: state.agentDiffQuery.data,
      savePending: state.saveMutation.isPending,
      onClose: () => state.setShowAgentDiff(false),
      onReviewModeChange: state.setReviewMode,
      onApplyResolved: (resolved) => {
        if (!doc) return;
        const toResolve = state.pendingReviewHighlightIds;
        state.saveMutation.mutate(
          { targetDocId: doc.id, markdown: resolved, expectedVersion: doc.version },
          {
            onSuccess: () => {
              state.setShowAgentDiff(false);
              if (toResolve.length > 0) {
                state.setPendingReviewHighlightIds([]);
                for (const hlId of toResolve) {
                  state.resolveHighlightMutation.mutate({ highlightId: hlId, documentId: doc.id });
                }
              }
              inkadeNotifier.success(t("document.reviewApplySuccess"));
            },
          },
        );
      },
      onCommentReworkInline: (hunk, comment) => {
        if (!doc) return;
        const snippet = (hunk.newText || hunk.oldText).slice(0, 220);
        state.openDispatch({
          documentId: doc.id,
          documentTitle: doc.title,
          selectionAnchor: { quote: snippet || doc.title },
          excerpt: `${snippet}\n\n[${t("diff.commentRework")}]: ${comment}`,
          defaultTitle: `${t("diff.commentRework")}: ${comment.slice(0, 60)}`,
        });
      },
      onCommentReworkHunk: (snippet, comment) => {
        if (!doc) return;
        state.openDispatch({
          documentId: doc.id,
          documentTitle: doc.title,
          selectionAnchor: { quote: snippet.slice(0, 200) || doc.title },
          excerpt: `${snippet}\n\n[${t("diff.commentRework")}]: ${comment}`,
          defaultTitle: `${t("diff.commentRework")}: ${comment.slice(0, 60)}`,
        });
      },
    },
    quietNotice: {
      visible: Boolean(
        doc &&
          (doc.unreadAgentUpdate ||
            state.quietSessionDocKey === `${doc.id}:${doc.version}` ||
            (state.undoBatchConflict &&
              state.undoBatchConflict.batchId === state.latestRevision?.batchId)),
      ),
      showAutoAckHint: Boolean(!state.showAgentDiff && doc?.unreadAgentUpdate),
      latestRevision: state.latestRevision ?? null,
      undoPending: state.undoBatchMutation.isPending,
      undoConflict: state.undoBatchConflict,
      onToggleDiff: () => {
        state.setReviewMode("inline");
        state.setShowAgentDiff((prev) => !prev);
      },
      onUndoBatch: (batchId) => state.undoBatchMutation.mutate({ batchId }),
      onForceUndoBatch: (batchId) => state.undoBatchMutation.mutate({ batchId, force: true }),
      onDismissUndoConflict: () => state.setUndoBatchConflict(null),
      onMarkRead: () => state.markAgentReadMutation.mutate(),
    },
  };
}
