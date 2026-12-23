import type {
  AuditBatchId,
  BatchRollbackConflict,
  DocumentRecord,
  DocumentRevision,
  RevisionDiffResult,
} from "@inkade/core";
import { DiffViewer } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout } from "@inkade/ui";
import {
  AlertTriangleIcon,
  CheckIcon,
  GitDiffIcon,
  RotateCcwIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { formatVersionSummaryLabel } from "../shared/version-label.ts";

export interface DocumentReviewPanelsProps {
  readonly doc: DocumentRecord | null;
  readonly isReadOnly: boolean;
  readonly conflict: {
    readonly active: boolean;
    readonly serverDoc: DocumentRecord | null;
    readonly diff: RevisionDiffResult | null;
    readonly savePending: boolean;
    readonly onKeepMine: () => void;
    readonly onAcceptServer: () => void;
  };
  readonly agentDiff: {
    readonly open: boolean;
    readonly latestRevision: DocumentRevision | null;
    readonly onOpenHistoryReview: () => void;
  };
  readonly quietNotice: {
    readonly visible: boolean;
    readonly latestRevision: DocumentRevision | null;
    readonly undoPending: boolean;
    readonly undoConflict: {
      readonly batchId: AuditBatchId;
      readonly conflicts: readonly BatchRollbackConflict[];
    } | null;
    readonly onToggleDiff: () => void;
    readonly onUndoBatch: (batchId: AuditBatchId) => void;
    readonly onForceUndoBatch: (batchId: AuditBatchId) => void;
    readonly onDismissUndoConflict: () => void;
    readonly onMarkRead: () => void;
  };
}

function DocumentConflictBanner({
  conflict,
}: {
  readonly conflict: DocumentReviewPanelsProps["conflict"];
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!conflict.active || !conflict.serverDoc || !conflict.diff) return null;

  return (
    <div className="overflow-hidden rounded-lg border border-warning-border bg-card" data-testid="document-conflict-banner">
      <InlineCallout
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Button loading={conflict.savePending} onClick={conflict.onKeepMine} size="xs" variant="default">
              {t("editor.conflictKeepMine")}
            </Button>
            <Button onClick={conflict.onAcceptServer} size="xs" variant="outline">
              {t("editor.conflictAcceptServer")}
            </Button>
          </div>
        }
        className="flex-wrap justify-between rounded-none border-x-0 border-t-0 px-4 py-3"
        icon={<AlertTriangleIcon />}
        role="alert"
        title={t("editor.conflictTitle")}
        tone="warning"
      >
        {t("editor.conflictDesc", { serverVersion: conflict.serverDoc.version })}
      </InlineCallout>
      <DiffViewer
        className="rounded-none border-0"
        diff={conflict.diff}
        newLabel={t("editor.conflictServerLatest", { version: conflict.serverDoc.version })}
        oldLabel={t("editor.conflictYourDraft")}
      />
    </div>
  );
}

/**
 * Lightweight entry into the unified main-canvas review. There is no separate inline/diff shell
 * here anymore — all version history, semantic diff, and cherry-pick write-back live in one place.
 */
function DocumentAgentDiffEntry({
  agentDiff,
}: {
  readonly agentDiff: DocumentReviewPanelsProps["agentDiff"];
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!agentDiff.open) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/35 bg-brand-subtle/40 px-3.5 py-2.5" data-slot="document-agent-diff-entry">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-foreground">
        <SparklesIcon className="size-3.5 shrink-0 text-primary" />
        <span className="font-semibold">{t("reader.inlineSuggestions")}</span>
        {agentDiff.latestRevision?.changeSummary ? (
          <span className="min-w-0 truncate text-muted-foreground">
            {formatVersionSummaryLabel(agentDiff.latestRevision.changeSummary, t)}
          </span>
        ) : null}
      </div>
      <Button onClick={agentDiff.onOpenHistoryReview} size="xs" variant="outline">
        <GitDiffIcon />
        {t("reader.openHistoryReview")}
      </Button>
    </div>
  );
}

function DocumentQuietUpdateBanner({
  doc,
  isReadOnly,
  quietNotice,
}: {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly quietNotice: DocumentReviewPanelsProps["quietNotice"];
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!quietNotice.visible) return null;
  const { latestRevision, undoConflict } = quietNotice;

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border/75 bg-muted/25 px-3.5 py-2 text-xs text-muted-foreground"
      data-slot="document-quiet-update-banner"
      role="status"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-foreground/90">
          <SparklesIcon className="size-3.5 shrink-0 text-primary/75" />
          <span className="font-medium">{t("reader.quietUpdateNotice", { version: doc.version })}</span>
          {latestRevision?.changeSummary ? (
            <span className="truncate text-muted-foreground">
              · {formatVersionSummaryLabel(latestRevision.changeSummary, t)}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {doc.version > 1 && (
            <Button onClick={quietNotice.onToggleDiff} size="xs" type="button" variant="ghost">
              <GitDiffIcon />
              {t("reader.quietToggleChanges")}
            </Button>
          )}
          {latestRevision?.batchId && !isReadOnly && (
            <Button
              loading={quietNotice.undoPending}
              onClick={() => latestRevision.batchId && quietNotice.onUndoBatch(latestRevision.batchId)}
              size="xs"
              type="button"
              variant="outline"
            >
              <RotateCcwIcon />
              {t("reader.quietUndoBatch")}
            </Button>
          )}
          {doc.unreadAgentUpdate && (
            <Button onClick={quietNotice.onMarkRead} size="xs" type="button" variant="ghost">
              <CheckIcon />
              {t("reader.markRead")}
            </Button>
          )}
        </div>
      </div>

      {undoConflict && undoConflict.batchId === latestRevision?.batchId && undoConflict.conflicts.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-warning-text">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangleIcon className="size-3.5 shrink-0" />
            <span>{t("inbox.undoBatchConflictDesc")}</span>
          </span>
          <div className="flex items-center gap-1.5">
            <Button onClick={quietNotice.onDismissUndoConflict} size="xs" type="button" variant="outline">
              {t("common.cancel")}
            </Button>
            <Button loading={quietNotice.undoPending} onClick={() => quietNotice.onForceUndoBatch(undoConflict.batchId)} size="xs" type="button" variant="default">
              {t("inbox.undoBatchForceConfirm")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function DocumentReviewPanels({
  doc,
  isReadOnly,
  conflict,
  agentDiff,
  quietNotice,
}: DocumentReviewPanelsProps): React.ReactElement | null {
  if (!doc) return null;

  return (
    <>
      <DocumentConflictBanner conflict={conflict} />
      <DocumentAgentDiffEntry agentDiff={agentDiff} />
      <DocumentQuietUpdateBanner doc={doc} isReadOnly={isReadOnly} quietNotice={quietNotice} />
    </>
  );
}
