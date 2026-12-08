import type { ActorType, AdeThreadBinding, AuditLogRecord, DocumentRevision } from "@inkade/core";
import { DiffViewer } from "@inkade/editor/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeRevisionDiff } from "@inkade/sdk/react";
import { Badge, cn, TimelineContent, TimelineIndicator, TimelineItem, TimelineSeparator } from "@inkade/ui";
import { BotIcon, ClockIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { getAdeStatusLabel } from "../../agents/ade-status-labels.ts";
import { TrackChangesSkeleton } from "../../shell/ViewSkeletons.tsx";
import { formatInspectorTimestamp } from "./helpers.ts";

export type MergedTimelineEntry =
  | { readonly kind: "revision"; readonly id: string; readonly at: string; readonly revision: DocumentRevision }
  | { readonly kind: "thread"; readonly id: string; readonly at: string; readonly binding: AdeThreadBinding }
  | { readonly kind: "audit"; readonly id: string; readonly at: string; readonly audit: AuditLogRecord };

function RevisionTimelineItem({
  rev,
  docVersion,
  isReadOnly,
  selectedRevision,
  actorLabels,
  diffPending,
  diffData,
  restoring,
  onSelectRevision,
  onRestoreRevision,
}: {
  readonly rev: DocumentRevision;
  readonly docVersion: number;
  readonly isReadOnly: boolean;
  readonly selectedRevision: DocumentRevision | null;
  readonly actorLabels: Readonly<Record<ActorType, string>>;
  readonly diffPending: boolean;
  readonly diffData: ReturnType<typeof useInkadeRevisionDiff>["data"];
  readonly restoring: boolean;
  readonly onSelectRevision: (rev: DocumentRevision | null) => void;
  readonly onRestoreRevision: (version: number) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isSelected = selectedRevision?.id === rev.id;
  const isCurrent = rev.version === docVersion;

  return (
    <TimelineItem state={isCurrent ? "success" : "neutral"}>
      <TimelineIndicator className="flex items-center justify-center border border-border/80 bg-card shadow-2xs">
        <ClockIcon className="size-2.5" />
      </TimelineIndicator>
      <TimelineSeparator />
      <TimelineContent className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-col">
          <button
            className={cn(
              "flex w-full min-w-0 cursor-pointer flex-col gap-1 overflow-hidden rounded-lg border px-2.5 py-2 text-left transition-colors",
              isSelected ? "border-ring/60 bg-accent" : "border-border/70 bg-card hover:bg-accent/50",
            )}
            data-revision-version={rev.version}
            onClick={() => onSelectRevision(isSelected ? null : rev)}
            type="button"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="font-mono text-xs font-semibold">{t("common.version", { version: rev.version })}</span>
                <Badge size="sm" variant={rev.actorType === "agent" ? "info" : "secondary"}>{actorLabels[rev.actorType]}</Badge>
                {isCurrent && <Badge size="sm" variant="secondary">{t("common.current")}</Badge>}
                {rev.batchId && <Badge size="sm" variant="success">{t("inspector.activityKindAudit")}</Badge>}
              </div>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{formatInspectorTimestamp(rev.createdAt, false)}</span>
            </div>
            {rev.changeSummary && (
              <p className="line-clamp-2 text-xs text-muted-foreground">
                <InkadeInlineMarkdown interactive={false} text={rev.changeSummary} />
              </p>
            )}
          </button>
          {isSelected && rev.version !== docVersion && (
            <div className="pt-1.5">
              {diffPending ? (
                <TrackChangesSkeleton compact />
              ) : diffData ? (
                <DiffViewer
                  diff={diffData.diff}
                  newLabel={t("common.version", { version: docVersion })}
                  oldLabel={t("common.version", { version: rev.version })}
                  onRestore={isReadOnly ? undefined : () => onRestoreRevision(rev.version)}
                  restoring={restoring}
                />
              ) : null}
            </div>
          )}
        </div>
      </TimelineContent>
    </TimelineItem>
  );
}

function ThreadTimelineItem({ binding: b, at }: { readonly binding: AdeThreadBinding; readonly at: string }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <TimelineItem state={b.status === "waiting_input" ? "waiting" : b.status === "running" ? "running" : "neutral"}>
      <TimelineIndicator className="flex items-center justify-center border border-border/80 bg-card shadow-2xs">
        <BotIcon className="size-2.5" />
      </TimelineIndicator>
      <TimelineSeparator />
      <TimelineContent className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-col gap-0.5 overflow-hidden rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center justify-between gap-1.5">
            <Badge size="sm" variant="secondary">{t("inspector.activityKindThread")}</Badge>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{formatInspectorTimestamp(at, false)}</span>
          </div>
          <p className="line-clamp-2 break-words text-xs font-medium text-foreground">{t("inspector.activityThread", { title: b.title })}</p>
          <p className="truncate text-[11px] text-muted-foreground">{[b.adeKind, getAdeStatusLabel(b.status, t, "full")].filter(Boolean).join(" · ")}</p>
        </div>
      </TimelineContent>
    </TimelineItem>
  );
}

function AuditTimelineItem({ audit }: { readonly audit: AuditLogRecord }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <TimelineItem state="neutral">
      <TimelineIndicator className="flex items-center justify-center border border-border/80 bg-card shadow-2xs">
        <ShieldCheckIcon className="size-2.5" />
      </TimelineIndicator>
      <TimelineSeparator />
      <TimelineContent className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-col gap-0.5 overflow-hidden rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1">
              <Badge size="sm" variant="secondary">{t("inspector.activityKindAudit")}</Badge>
              {audit.batchId && <span className="truncate font-mono text-[10px] text-muted-foreground">{audit.batchId.slice(0, 10)}</span>}
            </div>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{formatInspectorTimestamp(audit.createdAt, false)}</span>
          </div>
          <p className="break-words text-xs text-foreground"><InkadeInlineMarkdown text={audit.summary || audit.action} /></p>
          <p className="break-words text-[11px] text-muted-foreground">{[audit.principalKind, audit.decision, audit.resource].filter(Boolean).join(" · ")}</p>
        </div>
      </TimelineContent>
    </TimelineItem>
  );
}

export function InspectorTimelineItemView({
  entry,
  docVersion,
  isReadOnly,
  selectedRevision,
  actorLabels,
  diffPending,
  diffData,
  restoring,
  onSelectRevision,
  onRestoreRevision,
}: {
  readonly entry: MergedTimelineEntry;
  readonly docVersion: number;
  readonly isReadOnly: boolean;
  readonly selectedRevision: DocumentRevision | null;
  readonly actorLabels: Readonly<Record<ActorType, string>>;
  readonly diffPending: boolean;
  readonly diffData: ReturnType<typeof useInkadeRevisionDiff>["data"];
  readonly restoring: boolean;
  readonly onSelectRevision: (rev: DocumentRevision | null) => void;
  readonly onRestoreRevision: (version: number) => void;
}): React.ReactElement {
  if (entry.kind === "revision") {
    return (
      <RevisionTimelineItem
        actorLabels={actorLabels}
        diffData={diffData}
        diffPending={diffPending}
        docVersion={docVersion}
        isReadOnly={isReadOnly}
        onRestoreRevision={onRestoreRevision}
        onSelectRevision={onSelectRevision}
        restoring={restoring}
        rev={entry.revision}
        selectedRevision={selectedRevision}
      />
    );
  }
  if (entry.kind === "thread") return <ThreadTimelineItem at={entry.at} binding={entry.binding} />;
  return <AuditTimelineItem audit={entry.audit} />;
}
