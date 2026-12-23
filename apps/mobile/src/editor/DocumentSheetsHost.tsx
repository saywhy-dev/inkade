import type { DocumentRecord, EntityCommentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useState } from "react";
import { ConfirmActionSheet, useSerialSheetTransition } from "../components/native/index.ts";
import { DocumentAiAdeSheet } from "./DocumentAiAdeSheet.tsx";
import type { DocumentDetailController } from "./DocumentDetailChromeOverlay.tsx";
import {
  DocumentSelectionNoteSheet,
  type DocumentSelectionNoteSaveInput,
} from "./DocumentSelectionNoteSheet.tsx";
import {
  DocumentMoreSheet,
  DocumentRelationsSheet,
  DocumentRevisionsSheet,
  DocumentTriggerSheet,
  DocumentTypographySheet,
} from "./DocumentSheets.tsx";

export interface DocumentSheetsHostProps {
  readonly ctrl: DocumentDetailController;
  readonly document: DocumentRecord;
  readonly focusedCommentId?: string | undefined;
}

/**
 * Mounts all native document detail bottom sheets (Relations/Stats/TOC, Typography,
 * selection note, Slash/Link/Tag Trigger, More Actions, Revision History) and the Undo Trash
 * toast, serializing adjacent Modals so selection-note transitions never overlap.
 */
export function DocumentSheetsHost({
  ctrl,
  document,
  focusedCommentId,
}: DocumentSheetsHostProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [pendingDeleteCommentId, setPendingDeleteCommentId] = useState<EntityCommentId | null>(null);
  const [deletingComment, setDeletingComment] = useState(false);
  const [deleteCommentError, setDeleteCommentError] = useState<string | null>(null);
  const desiredSheet =
    pendingDeleteCommentId !== null
      ? ("deleteCommentConfirm" as const)
      : (ctrl.activeSheet?.kind ?? null);
  const activeSheet = useSerialSheetTransition(desiredSheet);
  // The sheet owns the anchor snapshot taken when it opened, so a canvas blur clearing the live
  // DOM selection cannot dismiss the note mid-edit.
  const selectionNoteAnchor =
    ctrl.activeSheet?.kind === "selectionNote" ? ctrl.activeSheet.selection : null;
  const aiAdeSheet =
    ctrl.activeSheet?.kind === "aiAde" ? ctrl.activeSheet : null;

  const closeSheet = (): void => {
    if (deletingComment) return;
    setDeleteCommentError(null);
    setPendingDeleteCommentId(null);
    ctrl.setActiveSheet(null);
  };

  return (
    <>
      <DocumentRelationsSheet
        visible={activeSheet === "relations"}
        initialTab={ctrl.activeSheet?.kind === "relations" ? ctrl.activeSheet.tab : "annotations"}
        focusedCommentId={
          ctrl.activeSheet?.kind === "relations"
            ? (ctrl.activeSheet.commentId ?? focusedCommentId)
            : undefined
        }
        document={document}
        outlineNodes={ctrl.outlineNodes}
        tocHeadings={ctrl.tocHeadings}
        onSelectHeading={(headingId) => ctrl.canvasRef.current?.scrollToHeading(headingId)}
        spaces={ctrl.spaces}
        comments={ctrl.comments}
        backlinks={ctrl.backlinks}
        relatedDocs={ctrl.relatedDocs}
        workspaceDocs={ctrl.workspaceDocs}
        onNavigateDocument={(targetId) => {
          void ctrl.handleNavigateDocumentInStack(targetId);
        }}
        onTabChange={(nextTab) => {
          ctrl.setActiveSheet((prev) =>
            prev?.kind === "relations" ? { ...prev, tab: nextTab } : prev,
          );
        }}
        onLocateComment={(comment) => {
          const snippet = (comment.anchor?.quote ?? "").trim().slice(0, 48);
          if (!snippet) return;
          closeSheet();
          ctrl.handleOpenFind();
          ctrl.handleChangeFindQuery(snippet);
        }}
        onToggleResolveComment={ctrl.handleToggleResolveComment}
        onDeleteComment={(commentId) => {
          setDeleteCommentError(null);
          setPendingDeleteCommentId(commentId);
        }}
        onClose={closeSheet}
      />

      <ConfirmActionSheet
        visible={activeSheet === "deleteCommentConfirm"}
        policyId="comment.delete"
        title={t("mobile.doc.deleteCommentTitle")}
        description={t("mobile.doc.deleteCommentDesc")}
        confirmLabel={t("mobile.common.delete")}
        loading={deletingComment}
        errorMessage={deleteCommentError}
        testID="doc-delete-comment-confirm-sheet"
        confirmTestID="doc-delete-comment-confirm"
        cancelTestID="doc-delete-comment-cancel"
        onConfirm={async () => {
          if (!pendingDeleteCommentId || deletingComment) return;
          setDeletingComment(true);
          setDeleteCommentError(null);
          try {
            const ok = await ctrl.handleDeleteComment(pendingDeleteCommentId);
            if (ok) {
              setPendingDeleteCommentId(null);
            } else {
              setDeleteCommentError(t("document.highlightFailed"));
            }
          } finally {
            setDeletingComment(false);
          }
        }}
        onClose={() => {
          if (!deletingComment) {
            setDeleteCommentError(null);
            setPendingDeleteCommentId(null);
          }
        }}
      />

      <DocumentSelectionNoteSheet
        visible={activeSheet === "selectionNote" && selectionNoteAnchor !== null}
        quote={selectionNoteAnchor?.quote ?? ""}
        onSave={(input: DocumentSelectionNoteSaveInput) => {
          if (!selectionNoteAnchor) return Promise.resolve();
          return ctrl
            .handleSaveSelectionNote(
              {
                selection: selectionNoteAnchor,
                color: input.color,
                bodyMarkdown: input.bodyMarkdown,
              },
              ctrl.handleClearSelection,
            )
            .then((saved) => {
              if (saved) ctrl.setActiveSheet(null);
            });
        }}
        onClose={() => ctrl.setActiveSheet(null)}
      />

      <DocumentAiAdeSheet
        visible={activeSheet === "aiAde" && aiAdeSheet !== null}
        initialTab={aiAdeSheet?.initialTab ?? "rewrite"}
        document={document}
        displayTitle={ctrl.displayTitle}
        selection={aiAdeSheet?.selection ?? null}
        lastRewriteError={ctrl.lastRewriteError}
        onApplyRewrite={ctrl.handleApplyAiRewrite}
        onUndoRewrite={ctrl.handleUndoAiRewrite}
        onClearSelection={ctrl.handleClearSelection}
        onClose={() => ctrl.setActiveSheet(null)}
      />

      <DocumentTypographySheet
        visible={activeSheet === "typography"}
        onThemeChange={(nextTheme) => ctrl.canvasRef.current?.syncTheme(nextTheme)}
        onClose={closeSheet}
      />

      <DocumentTriggerSheet
        visible={activeSheet === "trigger"}
        kind={ctrl.activeSheet?.kind === "trigger" ? ctrl.activeSheet.triggerKind : "slash"}
        trigger={ctrl.activeSheet?.kind === "trigger" ? ctrl.activeSheet.trigger : null}
        currentDocumentId={document.id}
        workspaceDocs={ctrl.workspaceDocs}
        onInsertText={(text, replaceFrom, replaceTo) => {
          ctrl.canvasRef.current?.insertAtTrigger(text, replaceFrom, replaceTo);
        }}
        onExecCommand={(command) => ctrl.canvasRef.current?.execCommand(command)}
        onClose={closeSheet}
      />

      <DocumentMoreSheet
        visible={activeSheet === "more"}
        document={document}
        spaces={ctrl.spaces}
        onFindInDoc={ctrl.handleOpenFind}
        onOpenRevisions={() => ctrl.setActiveSheet({ kind: "revisions" })}
        onChangeSpace={(spaceId) => {
          void ctrl.handleChangeSpace(spaceId);
        }}
        onExcerptToDaily={() => {
          void ctrl.handleExcerptToDaily();
        }}
        onCreateShareLink={() => {
          void ctrl.handleCreateShareLink();
        }}
        onShareMarkdownText={() => {
          void ctrl.handleShareMarkdownText();
        }}
        onExportMarkdown={() => {
          void ctrl.handleExportMarkdown();
        }}
        onCopyMarkdown={() => ctrl.handleCopyText(document.contentMarkdown)}
        onTogglePin={() => {
          void ctrl.handleTogglePin();
        }}
        onTrashDocument={() => {
          void ctrl.handleTrashDocument();
        }}
        onClose={closeSheet}
      />

      <DocumentRevisionsSheet
        visible={activeSheet === "revisions"}
        document={document}
        onRestored={ctrl.handleRevisionRestored}
        onClose={closeSheet}
      />
    </>
  );
}
