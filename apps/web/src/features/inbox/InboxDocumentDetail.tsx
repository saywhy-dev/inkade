import type {
  ArtifactSandboxTicket,
  AuditBatchId,
  BatchRollbackConflict,
  DocumentArtifactId,
  DocumentId,
  DocumentRecord,
  DocumentRevision,
  DocumentSummary,
  HandoffDocumentInput,
  Space,
  SpaceId,
  SubmitArtifactCommentInput, EffectiveTheme
} from "@inkade/core";
import type { DispatchEntityCommentResponse } from "@inkade/sdk";
import { ArticleReader } from "@inkade/editor/reader";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { ArrowLeftIcon, DocumentTextIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { useKatexStylesheet } from "@inkade/editor/katex-css";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { DocumentHistoryReviewView } from "../docs/history/DocumentHistoryReviewView.tsx";
import { useDocumentReviewRequestHost } from "../docs/history/useDocumentReviewRequestHost.ts";
import { InboxClipDetailView } from "./InboxClipDetailView.tsx";
import { InboxDigestDetailView } from "./InboxDigestDetailView.tsx";
import { InboxMoveToSpaceMenu } from "./InboxDocumentActions.tsx";
import { InboxHandoffMenu } from "./InboxHandoffMenu.tsx";
import { InboxInlineQuickEditPanel } from "./InboxInlineQuickEditPanel.tsx";
import { InboxDetailSkeleton, InboxDiffSkeleton } from "./InboxSkeletons.tsx";
import { InboxTriageQuickNoteSection } from "./InboxTriageQuickNoteSection.tsx";
import { isInboxArchivedDoc } from "./inbox-engine.ts";
import type { UnifiedInboxItem } from "./types.ts";
import { DOCUMENT_KINDS, CORE_ENTITY_TYPES } from "@inkade/core";

export interface InboxDocumentDetailProps {
  readonly item: Extract<UnifiedInboxItem, { kind: "digest" | "clip" }>;
  readonly fullDoc: DocumentRecord | null;
  readonly detailPending: boolean;
  readonly detailError?: boolean | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly onRetryDetail?: (() => void) | undefined;
  readonly reviewRevisionsPending: boolean;
  readonly latestReviewRevision: DocumentRevision | null;
  readonly previousReviewRevision: DocumentRevision | null;
  readonly hasReviewDiff: boolean;
  readonly spaces: readonly Space[];
  readonly targetSpaces: readonly Space[];
  readonly allDocs: readonly DocumentSummary[];
  readonly inboxSpaceId: SpaceId;
  readonly effectiveTheme: EffectiveTheme;
  readonly metaControls: React.ReactNode;
  readonly moveMenuOpen: boolean;
  readonly onMoveMenuOpenChange: (open: boolean) => void;
  readonly shortcutsAllowed: boolean;
  readonly applyReviewPending: boolean;
  readonly markReadPending: boolean;
  readonly archiveOutPending: boolean;
  readonly convertPending: boolean;
  readonly handoffPending?: boolean | undefined;
  readonly trashPending: boolean;
  readonly quickUpdatePending?: boolean | undefined;
  readonly triageNotePending?: boolean | undefined;
  readonly undoBatchPending?: boolean | undefined;
  readonly rollbackConflictPrompt?:
    | { readonly batchId: AuditBatchId; readonly conflicts: readonly BatchRollbackConflict[] }
    | null
    | undefined;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenDocumentDiff?: ((docId: DocumentId) => void) | undefined;
  readonly onOpenWikilink: (target: string) => void;
  readonly onDispatchTarget: (target: DispatchAdeTarget) => void;
  readonly onApplyReview: (doc: DocumentRecord, resolvedMarkdown: string) => void;
  readonly onMarkRead: (docId: DocumentId) => void;
  readonly onUndoBatch?: ((batchId: AuditBatchId, force?: boolean) => void) | undefined;
  readonly onDismissRollbackConflict?: (() => void) | undefined;
  readonly onArchiveOut: (doc: DocumentSummary) => void;
  readonly onMoveToSpace: (doc: DocumentSummary, spaceId: SpaceId) => void;
  readonly onConvertToArticle: (doc: DocumentSummary) => void;
  readonly onHandoff?: ((doc: DocumentSummary, input: HandoffDocumentInput) => void) | undefined;
  readonly onSaveQuickEdit?:
    | ((doc: DocumentRecord, patch: { readonly title: string; readonly contentMarkdown: string }) => Promise<void>)
    | undefined;
  readonly onSaveTriageNote?:
    | ((doc: DocumentSummary, noteMarkdown: string | null) => Promise<void>)
    | undefined;
  readonly onTrash: (docId: DocumentId) => void;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?:
    | ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<DispatchEntityCommentResponse>)
    | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
}

function InboxDocumentBodySection({
  props,
  inlineEditing,
  canEditInline,
  isDigest,
  closeInlineEditing,
}: {
  readonly props: InboxDocumentDetailProps;
  readonly inlineEditing: boolean;
  readonly canEditInline: boolean;
  readonly isDigest: boolean;
  readonly closeInlineEditing: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const doc = props.item.doc;
  const fullDoc = props.fullDoc;
  const saveQuickEdit = props.onSaveQuickEdit;
  if (inlineEditing && fullDoc && canEditInline && saveQuickEdit) {
    return (
      <InboxInlineQuickEditPanel
        allDocs={props.allDocs}
        fullDoc={fullDoc}
        key={fullDoc.id}
        onCancel={closeInlineEditing}
        onSave={(patch) => {
          void saveQuickEdit(fullDoc, patch)
            .then(closeInlineEditing)
            .catch(() => undefined);
        }}
        pending={props.quickUpdatePending ?? false}
        spaces={props.spaces}
      />
    );
  }
  if (fullDoc) {
    return (
      <ArticleReader
        agentActions={
          props.isReadOnly
            ? {
                onViewDiff: () => (props.onOpenDocumentDiff ?? props.onOpenDocument)(doc.id),
              }
            : {
                onAskAgent: (anchor) =>
                  props.onDispatchTarget({
                    target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: fullDoc.id },
                    spaceId: fullDoc.spaceId,
                    title: fullDoc.title,
                    selectionAnchor: anchor,
                    excerpt: anchor.quote,
                    defaultTitle: t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }),
                  }),
                onMarkAgentUpdateRead: () => props.onMarkRead(fullDoc.id),
                onViewDiff: () => (props.onOpenDocumentDiff ?? props.onOpenDocument)(doc.id),
              }
        }
        artifactActions={{
          onIssueArtifactTicket: props.onIssueArtifactTicket,
          onSubmitArtifactComment: props.onSubmitArtifactComment,
        }}
        document={isDigest ? { ...fullDoc, unreadAgentUpdate: false } : fullDoc}
        enableKeyboardNav={false}
        navigationActions={{
          onOpenSecuritySettings: props.onOpenSecuritySettings,
          onOpenWikilink: props.onOpenWikilink,
        }}
        showMarginaliaRail={false}
        showToc={false}
        spaces={props.spaces}
        theme={props.effectiveTheme}
        workspaceDocs={props.allDocs}
      />
    );
  }
  if (props.detailError) {
    return (
      <ViewLoadErrorCard
        description={t("document.loadFailedDesc")}
        onRetry={props.onRetryDetail}
        testId="inbox-detail-error-state"
        title={t("document.loadFailedTitle")}
      />
    );
  }
  return <InboxDetailSkeleton includeHeader={false} />;
}

export function InboxDocumentDetail(props: InboxDocumentDetailProps): React.ReactElement {
  useKatexStylesheet();
  const { t } = useInkadeTranslation();
  const doc = props.item.doc;
  const reviewHost = useDocumentReviewRequestHost(doc.id);
  const [inlineEditState, setInlineEditState] = useState<{ readonly docId: DocumentId; readonly open: boolean }>({
    docId: doc.id,
    open: false,
  });
  if (reviewHost.open && props.fullDoc) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden" data-testid="inbox-history-review-container">
        <DocumentHistoryReviewView
          doc={props.fullDoc}
          isReadOnly={props.isReadOnly === true}
          onClearReviewRequest={reviewHost.clearRequest}
          onClose={reviewHost.close}
          reviewRequest={reviewHost.request}
        />
      </div>
    );
  }
  const inlineEditing = inlineEditState.docId === doc.id && inlineEditState.open;
  const closeInlineEditing = () => setInlineEditState({ docId: doc.id, open: false });

  const isDigest = props.item.kind === "digest";
  const isReadOnly = props.isReadOnly === true;
  const canEditInline = Boolean(!isReadOnly && props.fullDoc && props.fullDoc.kind !== DOCUMENT_KINDS.byKey.Outline && props.onSaveQuickEdit);
  const canArchiveClip = !isReadOnly && !isInboxArchivedDoc(doc) && (doc.spaceId === props.inboxSpaceId || doc.kind === DOCUMENT_KINDS.byKey.Clip);
  const activeBatchConflict =
    isDigest &&
    props.item.batchId &&
    props.rollbackConflictPrompt?.batchId === props.item.batchId &&
    props.rollbackConflictPrompt.conflicts.length > 0
      ? props.rollbackConflictPrompt
      : null;

  const backButton = (
    <Button className="md:hidden" onClick={props.onBackToQueue} size="xs" variant="ghost">
      <ArrowLeftIcon />
      {t("inbox.backToQueue")}
    </Button>
  );
  const openFullDocButton = (
    <Button className="shrink-0 whitespace-nowrap" data-testid="inbox-open-full-doc-btn" onClick={() => props.onOpenDocument(doc.id)} size="xs" variant="ghost">
      <span>{t("inbox.openFullDoc")}</span>
    </Button>
  );
  const quickEditButton = canEditInline ? (
    <Button
      aria-label={t("inbox.quickEdit")}
      aria-pressed={inlineEditing}
      onClick={() => setInlineEditState((prev) => ({ docId: doc.id, open: prev.docId === doc.id ? !prev.open : true }))}
      size="xs"
      title={t("inbox.quickEdit")}
      variant={inlineEditing ? "secondary" : "ghost"}
    >
      <DocumentTextIcon />
      <span className="hidden 2xl:inline">{t("inbox.quickEdit")}</span>
    </Button>
  ) : null;
  const moveToSpaceMenu = !isReadOnly ? (
    <InboxMoveToSpaceMenu doc={doc} moveMenuOpen={props.moveMenuOpen} onMoveMenuOpenChange={props.onMoveMenuOpenChange} onMoveToSpace={props.onMoveToSpace} targetSpaces={props.targetSpaces} />
  ) : null;
  const handoffMenu = !isReadOnly && props.onHandoff ? (
    <InboxHandoffMenu
      allDocs={props.allDocs}
      doc={doc}
      key={doc.id}
      onHandoff={props.onHandoff}
      pending={props.handoffPending ?? false}
      spaces={props.spaces}
      targetSpaces={props.targetSpaces}
    />
  ) : null;
  const quickNoteSection = !isReadOnly ? (
    <InboxTriageQuickNoteSection allDocs={props.allDocs} doc={doc} fullDoc={props.fullDoc} key={doc.id} onSaveTriageNote={props.onSaveTriageNote} pending={props.triageNotePending ?? false} spaces={props.spaces} />
  ) : null;
  const bodySection = (
    <InboxDocumentBodySection canEditInline={canEditInline} closeInlineEditing={closeInlineEditing} inlineEditing={inlineEditing} isDigest={isDigest} props={props} />
  );

  if (props.item.kind === "digest") {
    return (
      <InboxDigestDetailView
        activeBatchConflict={activeBatchConflict} applyReviewPending={props.applyReviewPending} archiveOutPending={props.archiveOutPending}
        backButton={backButton} bodySection={bodySection} canArchiveClip={canArchiveClip} detailPending={props.detailPending}
        diffSkeleton={<InboxDiffSkeleton />} fullDoc={props.fullDoc} hasReviewDiff={props.hasReviewDiff} isReadOnly={isReadOnly} item={props.item}
        latestReviewRevision={props.latestReviewRevision} markReadPending={props.markReadPending} metaControls={props.metaControls}
        moveToSpaceMenu={moveToSpaceMenu} onApplyReview={props.onApplyReview} onArchiveOut={props.onArchiveOut}
        onDismissRollbackConflict={props.onDismissRollbackConflict} onMarkRead={props.onMarkRead}
        onOpenDocumentDiff={props.onOpenDocumentDiff ?? props.onOpenDocument}
        onUndoBatch={isReadOnly ? undefined : props.onUndoBatch}
        openFullDocButton={openFullDocButton} previousReviewRevision={props.previousReviewRevision} quickEditButton={quickEditButton}
        quickNoteSection={quickNoteSection} reviewRevisionsPending={props.reviewRevisionsPending} shortcutsAllowed={props.shortcutsAllowed}
        undoBatchPending={Boolean(props.undoBatchPending)}
      />
    );
  }

  return (
    <InboxClipDetailView
      archiveOutPending={props.archiveOutPending} backButton={backButton} bodySection={bodySection} convertPending={props.convertPending} isReadOnly={isReadOnly}
      fullDoc={props.fullDoc} handoffMenu={handoffMenu} item={props.item} metaControls={props.metaControls} moveToSpaceMenu={moveToSpaceMenu}
      onArchiveOut={props.onArchiveOut} onConvertToArticle={props.onConvertToArticle} onDispatchTarget={props.onDispatchTarget}
      onTrash={props.onTrash} openFullDocButton={openFullDocButton} quickEditButton={quickEditButton}
      quickNoteSection={quickNoteSection} trashPending={props.trashPending}
    />
  );
}
