import type { DocumentRevision } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, ScrollArea, Skeleton } from "@inkade/ui";
import { BotIcon, ClockIcon, UserIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatVersionSummaryLabel } from "../../shared/version-label.ts";
import { formatInspectorTimestamp } from "../inspector/helpers.ts";

export interface VersionTimelinePanelProps {
  readonly revisions: readonly DocumentRevision[];
  readonly currentVersion: number;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly pending: boolean;
  readonly hasMoreRevisions?: boolean | undefined;
  readonly loadingMoreRevisions?: boolean | undefined;
  readonly onLoadMoreRevisions?: (() => void) | undefined;
  readonly onSelectFrom: (version: number) => void;
  readonly onSelectTo: (version: number) => void;
  readonly onCompareCurrent: () => void;
  readonly className?: string | undefined;
}

function RevisionRow({
  rev,
  currentVersion,
  fromVersion,
  toVersion,
  onSelectFrom,
  onSelectTo,
}: {
  readonly rev: DocumentRevision;
  readonly currentVersion: number;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly onSelectFrom: (version: number) => void;
  readonly onSelectTo: (version: number) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isFrom = rev.version === fromVersion;
  const isTo = rev.version === toVersion;
  const isAiBatch = Boolean(rev.batchId);
  const localizedSummary = formatVersionSummaryLabel(rev.changeSummary, t);

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border px-2.5 py-2 transition-colors",
        isFrom && isTo
          ? "border-primary/60 bg-primary/10"
          : isFrom
            ? "border-info-border bg-info-subtle"
            : isTo
              ? "border-success-border bg-success-subtle"
              : "border-border/70 bg-card",
      )}
      data-review-version={rev.version}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <span className="font-mono text-xs font-semibold">{t("common.version", { version: rev.version })}</span>
          {rev.version === currentVersion && <Badge size="sm" variant="secondary">{t("common.current")}</Badge>}
          <Badge size="sm" variant={isAiBatch ? "info" : "secondary"}>
            {isAiBatch ? <BotIcon className="size-3" /> : <UserIcon className="size-3" />}
            {isAiBatch ? t("diff.aiBatch") : t("diff.humanSnapshot")}
          </Badge>
        </div>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
          {formatInspectorTimestamp(rev.createdAt, false)}
        </span>
      </div>

      {isAiBatch && rev.batchId && (
        <span className="truncate font-mono text-[11px] text-muted-foreground" title={rev.batchId}>
          {rev.batchId.slice(0, 14)}
        </span>
      )}
      {localizedSummary && (
        <p className="line-clamp-2 text-[11px] text-muted-foreground">{localizedSummary}</p>
      )}

      <div className="flex items-center gap-1">
        <Button
          aria-pressed={isFrom}
          onClick={() => onSelectFrom(rev.version)}
          size="xs"
          variant={isFrom ? "default" : "ghost"}
        >
          {t("diff.fromVersion")}
        </Button>
        <Button
          aria-pressed={isTo}
          onClick={() => onSelectTo(rev.version)}
          size="xs"
          variant={isTo ? "default" : "ghost"}
        >
          {t("diff.toVersion")}
        </Button>
      </div>
    </div>
  );
}

/** Left rail: full revision timeline with human-snapshot vs AI-batch labels and arbitrary A/B pick. */
export function VersionTimelinePanel({
  revisions,
  currentVersion,
  fromVersion,
  toVersion,
  pending,
  hasMoreRevisions = false,
  loadingMoreRevisions = false,
  onLoadMoreRevisions,
  onSelectFrom,
  onSelectTo,
  onCompareCurrent,
  className,
}: VersionTimelinePanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className={cn("flex h-full min-h-0 w-full flex-col border-r border-border/70 bg-muted/20", className)} data-slot="version-timeline-panel">
      <div className="flex flex-col gap-2 border-b border-border/70 px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <ClockIcon className="size-3.5 text-primary" />
          <span>{t("diff.versionTimeline")}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
          <Badge size="sm" variant="info">{t("diff.fromVersion")} v{fromVersion}</Badge>
          <span>→</span>
          <Badge size="sm" variant="success">{t("diff.toVersion")} v{toVersion}</Badge>
        </div>
        <Button onClick={onCompareCurrent} size="xs" variant="outline">
          {t("diff.compareCurrent")}
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1" contentClassName="flex flex-col gap-2 p-3" lockAxis="x">
        {pending ? (
          <div aria-busy="true" className="flex flex-col gap-2">
            {[0, 1, 2, 3].map((idx) => (
              <Skeleton className="h-16 w-full rounded-lg" key={idx} />
            ))}
          </div>
        ) : revisions.length === 0 ? (
          <p className="py-4 text-xs text-muted-foreground">{t("inspector.noRevisionsTitle")}</p>
        ) : (
          <>
            {revisions.map((rev) => (
              <RevisionRow
                currentVersion={currentVersion}
                fromVersion={fromVersion}
                key={rev.id}
                onSelectFrom={onSelectFrom}
                onSelectTo={onSelectTo}
                rev={rev}
                toVersion={toVersion}
              />
            ))}
            {hasMoreRevisions && onLoadMoreRevisions && (
              <Button
                disabled={loadingMoreRevisions}
                loading={loadingMoreRevisions}
                onClick={onLoadMoreRevisions}
                size="xs"
                variant="outline"
              >
                {t("diff.loadMoreRevisions")}
              </Button>
            )}
          </>
        )}
      </ScrollArea>
    </div>
  );
}
