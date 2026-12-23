import type { ActorType, AdeThreadBinding, AuditLogRecord, DocumentRevision } from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, TimelineContent, TimelineIndicator, TimelineItem, TimelineSeparator } from "@inkade/ui";
import { BotIcon, ClockIcon, GitDiffIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { getAdeStatusLabel } from "../../agents/ade-status-labels.ts";
import { formatVersionSummaryLabel } from "../../shared/version-label.ts";
import { formatInspectorTimestamp } from "./helpers.ts";
import { ACTOR_TYPES, ADE_THREAD_STATUSES } from "@inkade/core";

export type MergedTimelineEntry =
  | { readonly kind: "revision"; readonly id: string; readonly at: string; readonly revision: DocumentRevision }
  | { readonly kind: "thread"; readonly id: string; readonly at: string; readonly binding: AdeThreadBinding }
  | { readonly kind: "audit"; readonly id: string; readonly at: string; readonly audit: AuditLogRecord };

function RevisionTimelineItem({
  rev,
  docVersion,
  isReadOnly,
  actorLabels,
  onOpenInCanvas,
}: {
  readonly rev: DocumentRevision;
  readonly docVersion: number;
  readonly isReadOnly: boolean;
  readonly actorLabels: Readonly<Record<ActorType, string>>;
  readonly onOpenInCanvas: (version: number) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isCurrent = rev.version === docVersion;
  const isAiBatch = Boolean(rev.batchId);
  const localizedSummary = formatVersionSummaryLabel(rev.changeSummary, t);

  return (
    <TimelineItem state={isCurrent ? "success" : "neutral"}>
      <TimelineIndicator className="flex items-center justify-center border border-border/80 bg-card shadow-2xs">
        <ClockIcon className="size-2.5" />
      </TimelineIndicator>
      <TimelineSeparator />
      <TimelineContent className="min-w-0 flex-1">
        <button
          className="flex w-full min-w-0 cursor-pointer flex-col gap-1 overflow-hidden rounded-lg border border-border/70 bg-card px-2.5 py-2 text-left transition-colors hover:border-ring/60 hover:bg-accent/50"
          data-revision-version={rev.version}
          onClick={() => onOpenInCanvas(rev.version)}
          title={isCurrent ? undefined : t("reader.openHistoryReview")}
          type="button"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="font-mono text-xs font-semibold">{t("common.version", { version: rev.version })}</span>
              <Badge size="sm" variant={isAiBatch ? "info" : rev.actorType === ACTOR_TYPES.byKey.Agent ? "info" : "secondary"}>
                {isAiBatch ? t("diff.aiBatch") : actorLabels[rev.actorType]}
              </Badge>
              {isCurrent && <Badge size="sm" variant="secondary">{t("common.current")}</Badge>}
            </div>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{formatInspectorTimestamp(rev.createdAt, false)}</span>
          </div>
          {isAiBatch && rev.batchId && (
            <span className="truncate font-mono text-[11px] text-muted-foreground">{rev.batchId.slice(0, 12)}</span>
          )}
          {localizedSummary && (
            <p className="line-clamp-2 text-xs text-muted-foreground">
              <InkadeInlineMarkdown interactive={false} text={localizedSummary} />
            </p>
          )}
          {!isCurrent && !isReadOnly && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
              <GitDiffIcon className="size-3" />
              {t("reader.openHistoryReview")}
            </span>
          )}
        </button>
      </TimelineContent>
    </TimelineItem>
  );
}

function ThreadTimelineItem({ binding: b, at }: { readonly binding: AdeThreadBinding; readonly at: string }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <TimelineItem state={b.status === ADE_THREAD_STATUSES.byKey.WaitingInput ? "waiting" : b.status === ADE_THREAD_STATUSES.byKey.Running ? "running" : "neutral"}>
      <TimelineIndicator className="flex items-center justify-center border border-border/80 bg-card shadow-2xs">
        <BotIcon className="size-2.5" />
      </TimelineIndicator>
      <TimelineSeparator />
      <TimelineContent className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-col gap-0.5 overflow-hidden rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center justify-between gap-1.5">
            <Badge size="sm" variant="secondary">{t("inspector.activityKindThread")}</Badge>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{formatInspectorTimestamp(at, false)}</span>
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
              {audit.batchId && <span className="truncate font-mono text-[11px] text-muted-foreground">{audit.batchId.slice(0, 10)}</span>}
            </div>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{formatInspectorTimestamp(audit.createdAt, false)}</span>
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
  actorLabels,
  onOpenInCanvas,
}: {
  readonly entry: MergedTimelineEntry;
  readonly docVersion: number;
  readonly isReadOnly: boolean;
  readonly actorLabels: Readonly<Record<ActorType, string>>;
  readonly onOpenInCanvas: (version: number) => void;
}): React.ReactElement {
  if (entry.kind === "revision") {
    return (
      <RevisionTimelineItem
        actorLabels={actorLabels}
        docVersion={docVersion}
        isReadOnly={isReadOnly}
        onOpenInCanvas={onOpenInCanvas}
        rev={entry.revision}
      />
    );
  }
  if (entry.kind === "thread") return <ThreadTimelineItem at={entry.at} binding={entry.binding} />;
  return <AuditTimelineItem audit={entry.audit} />;
}
