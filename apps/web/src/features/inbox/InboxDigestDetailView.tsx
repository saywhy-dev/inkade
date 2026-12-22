import {
  DOCUMENT_KINDS,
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
import { ArchiveIcon, CheckIcon, GitDiffIcon, RotateCcwIcon } from "@inkade/ui/icons";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import type React from "react";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import { InboxUndoBatchConflictBanner } from "./InboxDocumentActions.tsx";
import { formatLocalizedBriefingSummary } from "./briefings-i18n.ts";
import type { UnifiedInboxItem } from "./types.ts";

interface InboxDigestDetailViewProps {
  readonly item: Extract<UnifiedInboxItem, { kind: "digest" }>;
  readonly fullDoc: DocumentRecord | null;
  readonly detailPending: boolean;
  readonly isReadOnly?: boolean | undefined;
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
  readonly onOpenDocumentDiff?: ((docId: DocumentId) => void) | undefined;
  readonly onUndoBatch?: ((batchId: AuditBatchId, force?: boolean) => void) | undefined;
  readonly onDismissRollbackConflict?: (() => void) | undefined;
}

function InboxDigestHeaderActions(props: InboxDigestDetailViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const appHotkeys = useAppHotkeys();
  const formatShortcut = useShortcutDisplayFormatter();
  const dismissShortcut = formatShortcut(appHotkeys["inbox-dismiss"].hotkey);
  const doc = props.item.doc;
  const isReadOnly = props.isReadOnly === true;
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {props.metaControls}
      {!isReadOnly ? props.moveToSpaceMenu : null}
      {!isReadOnly ? props.quickEditButton : null}
      {!isReadOnly && props.canArchiveClip ? (
        <Button
          aria-label={t("inbox.archiveOut")}
          loading={props.archiveOutPending}
          onClick={() => props.onArchiveOut(doc)}
          size="xs"
          title={t("inbox.archiveOut")}
          variant="ghost"
        >
          <ArchiveIcon />
          <span className="hidden 2xl:inline">{t("inbox.archiveOut")}</span>
          {dismissShortcut ? <Kbd className="hidden 2xl:inline-flex">{dismissShortcut}</Kbd> : null}
        </Button>
      ) : null}
      {!isReadOnly ? (
        <Button
          aria-label={t("reviewCenter.markReadAndNext")}
          loading={props.markReadPending}
          onClick={() => props.onMarkRead(doc.id)}
          size="xs"
          title={t("reviewCenter.markReadAndNext")}
          variant="secondary"
        >
          <CheckIcon />
          <span className="hidden lg:inline">{t("reviewCenter.markReadAndNext")}</span>
        </Button>
      ) : null}
      {props.openFullDocButton}
    </div>
  );
}

function InboxDigestProminentActionsBar(
  props: InboxDigestDetailViewProps,
): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const doc = props.item.doc;
  const isReadOnly = props.isReadOnly === true;
  const canUndoBatch = Boolean(!isReadOnly && props.item.batchId && props.onUndoBatch);
  const canOpenDiff = Boolean(props.onOpenDocumentDiff);
  if (!canUndoBatch && !canOpenDiff) return null;
  const summaryText =
    props.latestReviewRevision?.changeSummary === "Initial version"
      ? t("inbox.initialVersion")
      : (props.latestReviewRevision?.changeSummary ??
        formatLocalizedBriefingSummary(props.item.batchSummary, "", t));

  return (
    <div
      className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-[var(--inkade-divider)] pb-3"
      data-slot="inbox-digest-actions-bar"
      data-testid="inbox-digest-actions-bar"
    >
      <div className="min-w-0 flex-1 text-xs text-muted-foreground">
        {summaryText ? (
          <span className="block truncate font-medium text-foreground">{summaryText}</span>
        ) : (
          <span>{t("inbox.kindDigest")}</span>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {canOpenDiff ? (
          <Button
            data-testid="inbox-digest-view-diff-btn"
            onClick={() => props.onOpenDocumentDiff?.(doc.id)}
            size="xs"
            title={t("reader.viewDiff")}
            variant="secondary"
          >
            <GitDiffIcon />
            <span>{t("reader.viewDiff")}</span>
          </Button>
        ) : null}
        {canUndoBatch ? (
          <Button
            data-batch-id={props.item.batchId}
            data-testid="inbox-digest-undo-batch-btn"
            loading={props.undoBatchPending}
            onClick={() => {
              if (!isReadOnly && props.item.batchId) {
                props.onUndoBatch?.(props.item.batchId);
              }
            }}
            size="xs"
            title={t("reader.quietUndoBatch")}
            variant="outline"
          >
            <RotateCcwIcon />
            <span>{t("reader.quietUndoBatch")}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function InboxDigestDiffBody(props: InboxDigestDetailViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const doc = props.item.doc;
  if (props.reviewRevisionsPending || (doc.kind !== DOCUMENT_KINDS.byKey.Outline && props.detailPending)) {
    return <>{props.diffSkeleton}</>;
  }
  if (props.hasReviewDiff && props.previousReviewRevision && props.fullDoc) {
    const fullDoc = props.fullDoc;
    return (
      <InlineTrackChangesViewer
        applying={props.applyReviewPending}
        changeSummary={
          props.latestReviewRevision?.changeSummary === "Initial version"
            ? t("inbox.initialVersion")
            : props.latestReviewRevision?.changeSummary
        }
        enableKeyboardShortcuts={props.hasReviewDiff && props.shortcutsAllowed}
        navigationKeys="brackets"
        newLabel={t("document.agentVersionLabel", { version: fullDoc.version })}
        newMarkdown={fullDoc.contentMarkdown}
        oldLabel={t("common.version", { version: props.previousReviewRevision.version })}
        oldMarkdown={props.previousReviewRevision.contentMarkdown}
        onApplyResolvedMarkdown={(resolved) => props.onApplyReview(fullDoc, resolved)}
      />
    );
  }
  return (
    <div className="flex flex-col gap-2 border-b border-[var(--inkade-divider)] pb-3 text-xs text-muted-foreground">
      {(props.latestReviewRevision?.changeSummary || props.item.batchSummary) && (
        <p className="font-medium text-foreground">
          {props.latestReviewRevision?.changeSummary === "Initial version"
            ? t("inbox.initialVersion")
            : (props.latestReviewRevision?.changeSummary ??
              formatLocalizedBriefingSummary(props.item.batchSummary, props.item.batchSummary ?? "", t))}
        </p>
      )}
      <p>{t("reviewCenter.noDiffPreviewHint")}</p>
    </div>
  );
}

export function InboxDigestDetailView(props: InboxDigestDetailViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const doc = props.item.doc;

  return (
    <InboxDetailShell
      bodyClassName="gap-6"
      contentWidthClassName={props.hasReviewDiff ? "max-w-4xl" : "max-w-[72ch]"}
      headerLeft={
        <>
          {props.backButton}
          <DocumentKindIcon kind={doc.kind} size="xs" />
          <span className="truncate text-sm font-medium text-foreground">
            {resolveDocumentDisplayTitle(doc, t("common.untitled"))}
          </span>
          <Badge className="tabular-nums" size="sm" variant="outline">
            {t("common.version", { version: doc.version })}
          </Badge>
          <Badge size="sm" variant="info">
            {t("inbox.kindDigest")}
          </Badge>
        </>
      }
      headerRight={<InboxDigestHeaderActions {...props} />}
    >
      <InboxDigestProminentActionsBar {...props} />
      {!props.isReadOnly && props.activeBatchConflict && props.onUndoBatch && (
        <InboxUndoBatchConflictBanner
          conflictPrompt={props.activeBatchConflict}
          onDismiss={props.onDismissRollbackConflict}
          onUndoBatch={props.onUndoBatch}
          undoBatchPending={props.undoBatchPending}
        />
      )}
      <InboxDigestDiffBody {...props} />
      {props.quickNoteSection}
      {props.bodySection}
    </InboxDetailShell>
  );
}
