import type {
  AuditBatchId,
  BatchRollbackConflict,
  DocumentRecord,
  DocumentRevision,
  RevisionDiffResult,
} from "@inkade/core";
import { DiffViewer, InlineTrackChangesViewer } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { GitDiffIcon } from "@solar-icons/react/linear/git-diff";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { TrackChangesSkeleton } from "../shell/ViewSkeletons.tsx";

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
    readonly isPending: boolean;
    readonly reviewMode: "inline" | "diff";
    readonly previousRevision: DocumentRevision | null;
    readonly latestRevision: DocumentRevision | null;
    readonly diffData:
      | {
          readonly fromVersion: number;
          readonly toVersion: number;
          readonly diff: RevisionDiffResult;
        }
      | undefined;
    readonly savePending: boolean;
    readonly onClose: () => void;
    readonly onReviewModeChange: (mode: "inline" | "diff") => void;
    readonly onApplyResolved: (resolvedMarkdown: string) => void;
    readonly onCommentReworkInline: NonNullable<React.ComponentProps<typeof InlineTrackChangesViewer>["onCommentRework"]>;
    readonly onCommentReworkHunk: (snippet: string, comment: string) => void;
  };
  readonly quietNotice: {
    readonly visible: boolean;
    readonly showAutoAckHint: boolean;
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
    <div className="overflow-hidden rounded-lg border border-warning/45 bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/25 bg-warning/10 px-4 py-3">
        <div className="flex items-center gap-2 text-xs text-warning-foreground">
          <DangerTriangleIcon className="size-4 shrink-0" />
          <div>
            <p className="font-semibold">{t("editor.conflictTitle")}</p>
            <p>{t("editor.conflictDesc", { serverVersion: conflict.serverDoc.version })}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button loading={conflict.savePending} onClick={conflict.onKeepMine} size="xs" variant="default">
            {t("editor.conflictKeepMine")}
          </Button>
          <Button onClick={conflict.onAcceptServer} size="xs" variant="outline">
            {t("editor.conflictAcceptServer")}
          </Button>
        </div>
      </div>
      <DiffViewer
        className="rounded-none border-0"
        diff={conflict.diff}
        newLabel={t("editor.conflictServerLatest", { version: conflict.serverDoc.version })}
        oldLabel={t("editor.conflictYourDraft")}
      />
    </div>
  );
}

function DocumentAgentDiffSection({
  doc,
  agentDiff,
}: {
  readonly doc: DocumentRecord;
  readonly agentDiff: DocumentReviewPanelsProps["agentDiff"];
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!agentDiff.open || doc.version <= 1) return null;

  return (
    <div className="flex flex-col gap-2">
      {doc.kind === "outline" && (
        <p className="rounded-lg border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
          {t("diff.outlineSnapshotDiffNote")}
        </p>
      )}
      {agentDiff.isPending ? (
        <TrackChangesSkeleton />
      ) : doc.kind !== "outline" && agentDiff.reviewMode === "inline" && agentDiff.previousRevision ? (
        <InlineTrackChangesViewer
          applying={agentDiff.savePending}
          changeSummary={agentDiff.latestRevision?.changeSummary}
          newLabel={t("document.agentVersionLabel", { version: doc.version })}
          newMarkdown={doc.contentMarkdown}
          oldLabel={t("common.version", { version: agentDiff.previousRevision.version })}
          oldMarkdown={agentDiff.previousRevision.contentMarkdown}
          onApplyResolvedMarkdown={agentDiff.onApplyResolved}
          onClose={agentDiff.onClose}
          onCommentRework={agentDiff.onCommentReworkInline}
          onSwitchToCodeDiff={() => agentDiff.onReviewModeChange("diff")}
        />
      ) : agentDiff.diffData ? (
        <DiffViewer
          changeSummary={agentDiff.latestRevision?.changeSummary}
          diff={agentDiff.diffData.diff}
          newLabel={t("document.agentVersionLabel", { version: agentDiff.diffData.toVersion })}
          oldLabel={t("common.version", { version: agentDiff.diffData.fromVersion })}
          onClose={agentDiff.onClose}
          onCommentReworkHunk={(_idx, hunk, comment) =>
            agentDiff.onCommentReworkHunk(hunk.lines.slice(0, 8).join("\n"), comment)
          }
          onSwitchToInline={
            doc.kind !== "outline" && agentDiff.previousRevision
              ? () => agentDiff.onReviewModeChange("inline")
              : undefined
          }
        />
      ) : null}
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
            <span className="truncate text-muted-foreground">· {latestRevision.changeSummary}</span>
          ) : null}
          {quietNotice.showAutoAckHint && (
            <span className="text-[11px] text-muted-foreground/80">({t("reader.quietAutoAckHint")})</span>
          )}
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
              <RotateAnticlockwiseIcon />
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-warning-foreground">
          <span className="inline-flex items-center gap-1.5">
            <DangerTriangleIcon className="size-3.5 shrink-0" />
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
      <DocumentAgentDiffSection agentDiff={agentDiff} doc={doc} />
      <DocumentQuietUpdateBanner doc={doc} isReadOnly={isReadOnly} quietNotice={quietNotice} />
    </>
  );
}
