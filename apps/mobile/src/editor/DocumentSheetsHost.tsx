import type { DocumentRecord } from "@inkade/core";
import { router } from "expo-router";
import React from "react";
import { MobileUndoToast } from "../components/native/index.ts";
import type { DocumentDetailController } from "./DocumentDetailChromeOverlay.tsx";
import {
  DocumentMoreSheet,
  DocumentRelationsSheet,
  DocumentRevisionsSheet,
  DocumentTocSheet,
  DocumentTriggerSheet,
  DocumentTypographySheet,
} from "./DocumentSheets.tsx";

export interface DocumentSheetsHostProps {
  readonly ctrl: DocumentDetailController;
  readonly document: DocumentRecord;
}

/**
 * Mounts all native document detail bottom sheets (TOC, Relations/Stats, Typography,
 * Slash/Link/Tag Trigger, More Actions, Revision History) and the Undo Trash toast.
 */
export function DocumentSheetsHost({
  ctrl,
  document,
}: DocumentSheetsHostProps): React.ReactElement {
  const closeSheet = (): void => ctrl.setActiveSheet(null);

  return (
    <>
      <DocumentTocSheet
        visible={ctrl.activeSheet?.kind === "toc"}
        headings={ctrl.tocHeadings}
        onSelectHeading={(headingId) => ctrl.canvasRef.current?.scrollToHeading(headingId)}
        onClose={closeSheet}
      />

      <DocumentRelationsSheet
        visible={ctrl.activeSheet?.kind === "relations"}
        initialTab={ctrl.activeSheet?.kind === "relations" ? ctrl.activeSheet.tab : "annotations"}
        focusedCommentId={
          ctrl.activeSheet?.kind === "relations" ? ctrl.activeSheet.commentId : undefined
        }
        document={document}
        outlineNodes={ctrl.outlineNodes}
        spaces={ctrl.spaces}
        comments={ctrl.comments}
        backlinks={ctrl.backlinks}
        relatedDocs={ctrl.relatedDocs}
        workspaceDocs={ctrl.workspaceDocs}
        onNavigateDocument={(targetId) => {
          router.push(`/doc/${encodeURIComponent(targetId)}`);
        }}
        onToggleResolveComment={ctrl.handleToggleResolveComment}
        onDeleteComment={ctrl.handleDeleteComment}
        onClose={closeSheet}
      />

      <DocumentTypographySheet
        visible={ctrl.activeSheet?.kind === "typography"}
        onThemeChange={(nextTheme) => ctrl.canvasRef.current?.syncTheme(nextTheme)}
        onClose={closeSheet}
      />

      <DocumentTriggerSheet
        visible={ctrl.activeSheet?.kind === "trigger"}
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
        visible={ctrl.activeSheet?.kind === "more"}
        document={document}
        spaces={ctrl.spaces}
        onFindInDoc={ctrl.handleOpenFind}
        onOpenRevisions={() => ctrl.setActiveSheet({ kind: "revisions" })}
        onChangeSpace={(spaceId) => {
          void ctrl.handleChangeSpace(spaceId);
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
        visible={ctrl.activeSheet?.kind === "revisions"}
        document={document}
        onRestored={ctrl.handleRevisionRestored}
        onClose={closeSheet}
      />

      <MobileUndoToast
        visible={ctrl.trashToastMessage !== null}
        message={ctrl.trashToastMessage ?? ""}
        durationMs={5000}
        tone="warning"
        onUndo={ctrl.handleUndoTrash}
        onDismiss={ctrl.handleDismissTrashToast}
      />
    </>
  );
}
