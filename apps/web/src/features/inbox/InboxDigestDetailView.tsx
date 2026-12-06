import {
  resolveDocumentDisplayTitle,
  type AuditBatchId,
  type BatchRollbackConflict,
  type DocumentId,
  type DocumentRecord,
  type DocumentRevision,
  type DocumentSummary,
} from "@inkade/core";
import { InlineTrackChangesViewer } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, DocumentKindIcon, Kbd } from "@inkade/ui";
import { ArchiveIcon } from "@solar-icons/react/linear/archive";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import type React from "react";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import { InboxUndoBatchConflictBanner } from "./InboxDocumentActions.tsx";
import { formatLocalizedBriefingSummary } from "./briefings-i18n.ts";
import type { UnifiedInboxItem } from "./types.ts";

export function InboxDigestDetailView({
  item,
  fullDoc,
  detailPending,
  reviewRevisionsPending,
  latestReviewRevision,
  previousReviewRevision,
  hasReviewDiff,
  shortcutsAllowed,
  applyReviewPending,
  markReadPending,
  archiveOutPending,
  undoBatchPending,
  canArchiveClip,
  activeBatchConflict,
  backButton,
  metaControls,
  moveToSpaceMenu,
  quickEditButton,
  openFullDocButton,
  quickNoteSection,
  bodySection,
  diffSkeleton,
  onApplyReview,
  onMarkRead,
  onArchiveOut,
  onUndoBatch,
  onDismissRollbackConflict,
}: {
  readonly item: Extract<UnifiedInboxItem, { kind: "digest" }>;
  readonly fullDoc: DocumentRecord | null;
  readonly detailPending: boolean;
  readonly reviewRevisionsPending: boolean;
  readonly latestReviewRevision: DocumentRevision | null;
  readonly previousReviewRevision: DocumentRevision | null;
  readonly hasReviewDiff: boolean;
  readonly shortcutsAllowed: boolean;
  readonly applyReviewPending: boolean;
  readonly markReadPending: boolean;
  readonly archiveOutPending: boolean;
  readonly undoBatchPending: boolean;
  readonly canArchiveClip: boolean;
  readonly activeBatchConflict: {
    readonly batchId: AuditBatchId;
    readonly conflicts: readonly BatchRollbackConflict[];
  } | null;
  readonly backButton: React.ReactNode;
  readonly metaControls: React.ReactNode;
  readonly moveToSpaceMenu: React.ReactNode;
  readonly quickEditButton: React.ReactNode;
  readonly openFullDocButton: React.ReactNode;
  readonly quickNoteSection: React.ReactNode;
  readonly bodySection: React.ReactNode;
  readonly diffSkeleton: React.ReactNode;
  readonly onApplyReview: (doc: DocumentRecord, resolvedMarkdown: string) => void;
  readonly onMarkRead: (docId: DocumentId) => void;
  readonly onArchiveOut: (doc: DocumentSummary) => void;
  readonly onUndoBatch?: ((batchId: AuditBatchId, force?: boolean) => void) | undefined;
  readonly onDismissRollbackConflict?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const doc = item.doc;

  return (
    <InboxDetailShell
      bodyClassName="gap-6"
      contentWidthClassName={hasReviewDiff ? "max-w-4xl" : "max-w-[72ch]"}
      headerLeft={
        <>
          {backButton}
          <DocumentKindIcon kind={doc.kind} size="xs" />
          <span className="truncate text-sm font-medium text-foreground">
            {resolveDocumentDisplayTitle(doc, t("common.untitled"))}
          </span>
          <Badge className="font-mono" size="sm" variant="outline">
            {t("common.version", { version: doc.version })}
          </Badge>
          <Badge size="sm" variant="info">
            {t("inbox.kindDigest")}
          </Badge>
        </>
      }
      headerRight={
        <>
          {metaControls}
          {moveToSpaceMenu}
          {quickEditButton}
          {item.batchId && onUndoBatch && (
            <Button
              aria-label={t("inbox.undoBatch")}
              loading={undoBatchPending}
              onClick={() => item.batchId && onUndoBatch(item.batchId)}
              size="xs"
              title={t("inbox.undoBatch")}
              variant="ghost"
            >
              <RotateAnticlockwiseIcon />
              <span className="hidden 2xl:inline">{t("inbox.undoBatch")}</span>
            </Button>
          )}
          {canArchiveClip && (
            <Button
              aria-label={t("inbox.archiveOut")}
              loading={archiveOutPending}
              onClick={() => onArchiveOut(doc)}
              size="xs"
              title={t("inbox.archiveOut")}
              variant="ghost"
            >
              <ArchiveIcon />
              <span className="hidden 2xl:inline">{t("inbox.archiveOut")}</span>
              <Kbd className="hidden 2xl:inline-flex">E</Kbd>
            </Button>
          )}
          <Button
            aria-label={t("reviewCenter.markReadAndNext")}
            loading={markReadPending}
            onClick={() => onMarkRead(doc.id)}
            size="xs"
            title={t("reviewCenter.markReadAndNext")}
            variant="secondary"
          >
            <CheckIcon />
            <span className="hidden lg:inline">{t("reviewCenter.markReadAndNext")}</span>
          </Button>
          {openFullDocButton}
        </>
      }
    >
      {activeBatchConflict && onUndoBatch && (
        <InboxUndoBatchConflictBanner
          conflictPrompt={activeBatchConflict}
          onDismiss={onDismissRollbackConflict}
          onUndoBatch={onUndoBatch}
          undoBatchPending={undoBatchPending}
        />
      )}
      {reviewRevisionsPending || (doc.kind !== "outline" && detailPending) ? (
        diffSkeleton
      ) : hasReviewDiff && previousReviewRevision && fullDoc ? (
        <InlineTrackChangesViewer
          applying={applyReviewPending}
          changeSummary={
            latestReviewRevision?.changeSummary === "Initial version"
              ? t("inbox.initialVersion")
              : latestReviewRevision?.changeSummary
          }
          enableKeyboardShortcuts={hasReviewDiff && shortcutsAllowed}
          navigationKeys="brackets"
          newLabel={t("document.agentVersionLabel", { version: fullDoc.version })}
          newMarkdown={fullDoc.contentMarkdown}
          oldLabel={t("common.version", { version: previousReviewRevision.version })}
          oldMarkdown={previousReviewRevision.contentMarkdown}
          onApplyResolvedMarkdown={(resolved) => onApplyReview(fullDoc, resolved)}
        />
      ) : (
        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card p-4 text-xs text-muted-foreground">
          {(latestReviewRevision?.changeSummary || item.batchSummary) && (
            <p className="font-medium text-foreground">
              {latestReviewRevision?.changeSummary === "Initial version"
                ? t("inbox.initialVersion")
                : (latestReviewRevision?.changeSummary ??
                  formatLocalizedBriefingSummary(item.batchSummary, item.batchSummary ?? "", t))}
            </p>
          )}
          <p>{t("reviewCenter.noDiffPreviewHint")}</p>
        </div>
      )}
      {quickNoteSection}
      {bodySection}
    </InboxDetailShell>
  );
}
