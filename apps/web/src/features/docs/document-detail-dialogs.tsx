import type { ViewQueryRequestInput } from "@inkade/core";
import { ConfirmActionDialog } from "@inkade/ui";
import type React from "react";
import { buildAbsoluteAppUrl } from "../../lib/public-urls.ts";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";
import { DocumentShareDialog, MobileTocDrawer } from "./DocumentShareAndTocDrawers.tsx";
import { filterBindingsForDocument } from "./document-marginalia-bridge.ts";
import { PresentationModal, type PresentationModalProps } from "./PresentationModal.tsx";
import { PUBLIC_SITE_SOURCE_TYPES } from "@inkade/core";

export interface DetailClientCallbacks {
  readonly onQueryInkadeView: (spec: ViewQueryRequestInput) => ReturnType<DocumentDetailState["client"]["views"]["query"]>;
  readonly onIssueArtifactTicket: (id: Parameters<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>[0]) => ReturnType<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>;
  readonly onSubmitArtifactComment: (id: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[0], input: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[1]) => ReturnType<DocumentDetailState["client"]["artifacts"]["submitComment"]>;
  readonly onOpenSecuritySettings: () => void;
}

export function renderDetailDialogs(params: DetailClientCallbacks & {
  readonly state: DocumentDetailState;
  readonly doc: NonNullable<DocumentDetailState["doc"]>;
  readonly supportsDirectMarkdown: boolean;
  readonly resolveTask?: PresentationModalProps["resolveTask"];
}): React.ReactElement {
  const { state, doc, supportsDirectMarkdown, resolveTask, onQueryInkadeView, onIssueArtifactTicket, onSubmitArtifactComment, onOpenSecuritySettings } = params;
  const { navigation, draft, stage, review, dialogs } = state;
  const internalUrl = buildAbsoluteAppUrl(`/docs/${encodeURIComponent(doc.id)}`);
  return (
    <>
      <MobileTocDrawer onOpenChange={dialogs.setMobileTocOpen} onScrollToHeading={stage.scrollToHeading} open={dialogs.mobileTocOpen} toc={stage.toc} visible={supportsDirectMarkdown} />
      <DocumentShareDialog
        activeShareLinks={dialogs.activeShareLinks}
        buildPublicShareUrl={dialogs.buildPublicShareUrl}
        creatingLink={dialogs.quickShareMutation.isPending}
        docTitle={doc.title}
        internalUrl={internalUrl}
        isPendingLinks={dialogs.shareLinksQuery.isPending}
        onCreateShareLink={() => dialogs.quickShareMutation.mutate()}
        onExportDocx={() => void review.handleExportDocx()}
        onExportHtml={() => void review.handleExportHtml()}
        onExportMd={() => void review.handleExportMd()}
        onOpenChange={dialogs.setShareOpen}
        onOpenDigitalGarden={() => {
          dialogs.setShareOpen(false);
          useWorkspaceShellStore.getState().openGardenDialog({
            sourceType: PUBLIC_SITE_SOURCE_TYPES.byKey.Space,
            sourceId: doc.spaceId,
            suggestedTitle: state.spaceName ? state.spaceName : doc.title,
          });
        }}
        onOpenInspector={() => { dialogs.setShareOpen(false); state.openInspectorTarget("share"); }}
        onOpenPresentation={supportsDirectMarkdown ? () => { dialogs.setShareOpen(false); dialogs.setPresentationOpen(true); } : undefined}
        onPrintPdf={review.handlePrintPdf}
        onRevokeShareLink={(shareLinkId) => dialogs.revokeShareLinkMutation.mutateAsync(shareLinkId)}
        onShareExpiryChange={dialogs.setShareExpiry}
        open={dialogs.shareOpen}
        revokingShareLinkId={dialogs.revokeShareLinkMutation.isPending ? (dialogs.revokeShareLinkMutation.variables ?? null) : null}
        shareExpiry={dialogs.shareExpiry}
        shareLinks={dialogs.shareLinks}
      />
      <DispatchAdeDialog onClose={() => dialogs.setDispatchTarget(null)} target={dialogs.dispatchTarget} />
      <ConfirmActionDialog
        confirmLabel={state.t("common.delete")}
        description={state.t("document.deleteHighlightConfirmDesc")}
        destructive
        onConfirm={() => void review.handleConfirmDeleteComment()}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !review.deletingComment) review.clearPendingDeleteComment();
        }}
        open={review.pendingDeleteCommentId !== null}
        pending={review.deletingComment}
        testId="highlight-delete-confirm"
        title={state.t("document.deleteHighlightConfirmTitle")}
      />
      {supportsDirectMarkdown && (
        <PresentationModal bindings={filterBindingsForDocument(review.bindingsQuery, doc.id)} markdown={stage.editing ? draft.markdown || doc.contentMarkdown : doc.contentMarkdown} onIssueArtifactTicket={onIssueArtifactTicket} onOpenChange={dialogs.setPresentationOpen} onOpenDocument={(targetId) => { dialogs.setPresentationOpen(false); navigation.openDocument(targetId); }} onOpenSecuritySettings={onOpenSecuritySettings} onOpenWikilink={(targetSlugOrTitle, event) => { dialogs.setPresentationOpen(false); stage.handleOpenWikilink(targetSlugOrTitle, event); }} onQueryInkadeView={onQueryInkadeView} onSubmitArtifactComment={onSubmitArtifactComment} open={dialogs.presentationOpen} resolveTask={resolveTask} spaces={state.spaces} theme={stage.effectiveTheme} title={doc.title} typographyPrefs={stage.typographyPrefs} workspaceDocs={state.workspaceDocs} />
      )}
    </>
  );
}
