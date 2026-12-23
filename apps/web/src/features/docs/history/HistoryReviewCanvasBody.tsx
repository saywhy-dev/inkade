import type { DocumentRevision, RevisionDiffResult } from "@inkade/core";
import { DiffViewer, InlineTrackChangesViewer } from "@inkade/editor/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, InlineCallout, Skeleton } from "@inkade/ui";
import { RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatVersionSummaryLabel } from "../../shared/version-label.ts";

export interface HistoryReviewCanvasBodyProps {
  readonly isOutline: boolean;
  readonly isReadOnly: boolean;
  readonly currentVersion?: number | undefined;
  readonly isSyntheticCurrentTo?: boolean | undefined;
  readonly fromRevision: DocumentRevision | null;
  readonly toRevision: DocumentRevision | null;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly canCompare: boolean;
  readonly diff: RevisionDiffResult | undefined;
  readonly applying: boolean;
  readonly restoring: boolean;
  readonly pending?: boolean | undefined;
  readonly snapshotMarkdown?: string | undefined;
  readonly overlayOwnerId?: string | undefined;
  readonly onApplyResolved: (markdown: string) => void;
  readonly onRestore: (version: number) => void;
}

function RevisionSnapshotView({
  markdown,
  version,
  changeSummary,
}: {
  readonly markdown: string;
  readonly version: number;
  readonly changeSummary?: string | null | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const localizedSummary = formatVersionSummaryLabel(changeSummary, t);
  return (
    <div
      className="flex w-full flex-col gap-2 rounded-xl border bg-card text-card-foreground"
      data-slot="revision-snapshot"
      data-snapshot-version={version}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge size="sm" variant="secondary">{t("diff.snapshotView")}</Badge>
          <span className="font-mono font-medium text-foreground">
            {t("common.version", { version })}
          </span>
          {localizedSummary && (
            <span className="line-clamp-1 min-w-0 text-muted-foreground">{localizedSummary}</span>
          )}
        </div>
      </div>
      <p className="px-3 pt-2 text-[11px] text-muted-foreground">
        {t("diff.firstVersionSnapshotDesc")}
      </p>
      <div className="inkade-prose max-w-none px-4 pb-4">
        <InkadeRichText markdown={markdown} />
      </div>
    </div>
  );
}

function OutlineSnapshotBody({
  isReadOnly,
  isSyntheticCurrentTo,
  toRevision,
  canCompare,
  diff,
  fromVersion,
  toVersion,
  snapshotVersion,
  snapshotMarkdown,
  restoring,
  onRestore,
}: Pick<
  HistoryReviewCanvasBodyProps,
  "isReadOnly" | "isSyntheticCurrentTo" | "toRevision" | "canCompare" | "diff" | "fromVersion" | "toVersion" | "restoring" | "onRestore" | "snapshotMarkdown"
> & {
  readonly snapshotVersion: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedSnapshot = snapshotMarkdown ?? toRevision?.contentMarkdown ?? "";
  return (
    <div className="flex min-h-full flex-col gap-3">
      <InlineCallout className="shrink-0" tone="warning">
        {t("diff.outlineWriteGuard")}
      </InlineCallout>
      {canCompare && diff ? (
        <DiffViewer
          changeSummary={formatVersionSummaryLabel(toRevision?.changeSummary, t)}
          diff={diff}
          newLabel={t("common.version", { version: toVersion })}
          oldLabel={t("common.version", { version: fromVersion })}
        />
      ) : resolvedSnapshot ? (
        <RevisionSnapshotView
          changeSummary={toRevision?.changeSummary}
          markdown={resolvedSnapshot}
          version={snapshotVersion}
        />
      ) : (
        <p className="py-6 text-center text-xs text-muted-foreground">{t("diff.noChangesDesc")}</p>
      )}
      <Button
        className="shrink-0"
        disabled={isReadOnly || Boolean(isSyntheticCurrentTo)}
        loading={restoring}
        onClick={() => onRestore(toVersion)}
        size="sm"
        variant="outline"
      >
        <RotateCcwIcon />
        {restoring ? t("diff.restoringSnapshot") : t("diff.restoreNodeSnapshot")}
      </Button>
    </div>
  );
}

/** Centre canvas body: prose-first review for Article/Clip, read-only snapshot for Outline. */
export function HistoryReviewCanvasBody({
  isOutline,
  isReadOnly,
  currentVersion,
  isSyntheticCurrentTo = false,
  fromRevision,
  toRevision,
  fromVersion,
  toVersion,
  canCompare,
  diff,
  applying,
  restoring,
  pending = false,
  snapshotMarkdown,
  overlayOwnerId,
  onApplyResolved,
  onRestore,
}: HistoryReviewCanvasBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (pending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-3" data-slot="history-review-pending">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-4/5" />
      </div>
    );
  }

  const resolvedSnapshot = snapshotMarkdown ?? toRevision?.contentMarkdown ?? fromRevision?.contentMarkdown ?? "";
  const snapshotVersion = toRevision?.version ?? fromRevision?.version ?? toVersion;

  if (isOutline) {
    return (
      <OutlineSnapshotBody
        canCompare={canCompare}
        diff={diff}
        fromVersion={fromVersion}
        isReadOnly={isReadOnly}
        isSyntheticCurrentTo={isSyntheticCurrentTo}
        onRestore={onRestore}
        restoring={restoring}
        snapshotMarkdown={resolvedSnapshot}
        snapshotVersion={snapshotVersion}
        toRevision={toRevision}
        toVersion={toVersion}
      />
    );
  }

  if (!canCompare || !fromRevision || !toRevision) {
    if (resolvedSnapshot) {
      return (
        <RevisionSnapshotView
          changeSummary={toRevision?.changeSummary ?? fromRevision?.changeSummary}
          markdown={resolvedSnapshot}
          version={snapshotVersion}
        />
      );
    }
    return <p className="py-6 text-center text-xs text-muted-foreground">{t("diff.noChangesDesc")}</p>;
  }

  const resolvedCurrent = currentVersion ?? toVersion;
  const isHistoricalTarget = toVersion < resolvedCurrent;

  return (
    <div className="flex flex-col gap-3">
      {isHistoricalTarget && (
        <InlineCallout testId="historical-target-overwrite-warning" tone="warning">
          {t("diff.historicalTargetOverwriteWarning", {
            toVersion,
            currentVersion: resolvedCurrent,
          })}
        </InlineCallout>
      )}
      <InlineTrackChangesViewer
        applying={applying}
        applyLabel={applying ? t("diff.applyingChanges") : t("diff.applySelected")}
        changeSummary={formatVersionSummaryLabel(toRevision.changeSummary, t)}
        newLabel={t("common.version", { version: toVersion })}
        newMarkdown={toRevision.contentMarkdown}
        oldLabel={t("common.version", { version: fromVersion })}
        oldMarkdown={fromRevision.contentMarkdown}
        onApplyResolvedMarkdown={isReadOnly ? undefined : onApplyResolved}
        overlayOwnerId={overlayOwnerId}
      />
    </div>
  );
}
