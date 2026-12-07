import type { ActorType, AdeThreadBinding, AuditLogRecord, DocumentRevision } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeRevisionDiff } from "@inkade/sdk/react";
import { Button, cn, Skeleton, Timeline } from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import { InspectorTimelineItemView, type MergedTimelineEntry } from "./InspectorTimelineItemView.tsx";

export type InspectorActivityFilter = "all" | "revisions" | "audit";

export interface InspectorActivityTimelineSectionProps {
  readonly docVersion: number;
  readonly isReadOnly: boolean;
  readonly bindings: readonly AdeThreadBinding[];
  readonly activityFilter: InspectorActivityFilter;
  readonly onChangeActivityFilter: (next: InspectorActivityFilter) => void;
  readonly revisionsPending: boolean;
  readonly revisionsError: boolean;
  readonly revisions: readonly DocumentRevision[];
  readonly selectedRevision: DocumentRevision | null;
  readonly actorLabels: Readonly<Record<ActorType, string>>;
  readonly diffPending: boolean;
  readonly diffData: ReturnType<typeof useInkadeRevisionDiff>["data"];
  readonly restoring: boolean;
  readonly onSelectRevision: (rev: DocumentRevision | null) => void;
  readonly onRestoreRevision: (version: number) => void;
  readonly auditLogs: readonly AuditLogRecord[];
  readonly auditPending: boolean;
  readonly onRetryTimeline: () => void;
}

export function InspectorActivityTimelineSection({
  docVersion,
  isReadOnly,
  bindings,
  activityFilter,
  onChangeActivityFilter,
  revisionsPending,
  revisionsError,
  revisions,
  selectedRevision,
  actorLabels,
  diffPending,
  diffData,
  restoring,
  onSelectRevision,
  onRestoreRevision,
  auditLogs,
  auditPending,
  onRetryTimeline,
}: InspectorActivityTimelineSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const timelineEntries = useMemo<readonly MergedTimelineEntry[]>(() => {
    const items: MergedTimelineEntry[] = [];
    if (activityFilter === "all" || activityFilter === "revisions") {
      for (const rev of revisions) items.push({ kind: "revision", id: `rev:${rev.id}`, at: rev.createdAt, revision: rev });
    }
    if (activityFilter === "all") {
      for (const binding of bindings) items.push({ kind: "thread", id: `thr:${binding.id}`, at: binding.lastSyncedAt || binding.createdAt, binding });
    }
    if (activityFilter === "all" || activityFilter === "audit") {
      for (const audit of auditLogs) items.push({ kind: "audit", id: `aud:${audit.id}`, at: audit.createdAt, audit });
    }
    return items.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 80);
  }, [activityFilter, auditLogs, bindings, revisions]);

  const filterButtons: ReadonlyArray<{ readonly value: InspectorActivityFilter; readonly label: string }> = [
    { value: "all", label: t("inspector.activityFilterAll") },
    { value: "revisions", label: t("inspector.activityFilterRevisions") },
    { value: "audit", label: t("inspector.activityFilterAudit") },
  ];

  return (
    <section className="flex flex-col gap-2.5 border-t border-border/60 pt-3" data-inspector-section="revisions">
      <div className="flex items-center justify-between gap-2" data-inspector-section="activity">
        <div className="flex items-center gap-1" role="group">
          {filterButtons.map((btn) => {
            const active = activityFilter === btn.value;
            return (
              <button
                aria-pressed={active}
                className={cn(
                  "cursor-pointer rounded-sm px-2 py-0.5 text-xs font-medium transition-colors",
                  active ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                )}
                data-activity-filter={btn.value}
                key={btn.value}
                onClick={() => onChangeActivityFilter(btn.value)}
                type="button"
              >
                {btn.label}
              </button>
            );
          })}
        </div>
        <Button onClick={onRetryTimeline} size="xs" type="button" variant="ghost">{t("common.refresh")}</Button>
      </div>

      {(revisionsPending && activityFilter === "revisions") || (auditPending && activityFilter === "audit") ? (
        <div aria-busy="true" className="flex flex-col gap-1.5">
          {[0, 1, 2].map((idx) => (
            <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card px-3 py-2" key={idx}>
              <Skeleton className="h-3.5 w-24" /><Skeleton className="h-3 w-4/5" />
            </div>
          ))}
        </div>
      ) : revisionsError && activityFilter === "revisions" ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
          <span className="text-destructive-text">{t("inspector.loadFailed")}</span>
          <Button onClick={onRetryTimeline} size="xs" variant="outline">{t("common.retry")}</Button>
        </div>
      ) : timelineEntries.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">
          {activityFilter === "revisions" ? t("inspector.noRevisionsTitle") : t("inspector.noRevisionsOrActivity")}
        </p>
      ) : (
        <Timeline
          className="[--cui-timeline-item-padding-block:0.5rem] [--cui-timeline-separator-background:var(--input)]"
          data-inspector-section="activity-timeline"
        >
          {timelineEntries.map((entry) => (
            <InspectorTimelineItemView
              actorLabels={actorLabels}
              diffData={diffData}
              diffPending={diffPending}
              docVersion={docVersion}
              entry={entry}
              isReadOnly={isReadOnly}
              key={entry.id}
              onRestoreRevision={onRestoreRevision}
              onSelectRevision={onSelectRevision}
              restoring={restoring}
              selectedRevision={selectedRevision}
            />
          ))}
        </Timeline>
      )}
    </section>
  );
}
