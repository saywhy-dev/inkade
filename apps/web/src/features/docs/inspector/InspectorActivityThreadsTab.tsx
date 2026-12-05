import {
  isSafeExternalDeepLink,
  type ActorType,
  type AdeThreadBinding,
  type AuditLogRecord,
  type DocumentRevision,
  type ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeRevisionDiff } from "@inkade/sdk/react";
import { AdeThreadChip, DiffViewer } from "@inkade/editor/core";
import { InkadeInlineMarkdown, InkadeRichText } from "@inkade/editor/render";
import {
  Badge,
  Button,
  cn,
  CopyButton,
  Skeleton,
  TabsPanel,
  Timeline,
  TimelineContent,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
} from "@inkade/ui";
import { BotIcon } from "@solar-icons/react/linear/bot";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { useMemo } from "react";
import { TrackChangesSkeleton } from "../../shell/ViewSkeletons.tsx";
import { formatInspectorTimestamp } from "./helpers.ts";

export type InspectorActivityFilter = "all" | "revisions" | "audit";

export interface InspectorActivityThreadsTabProps {
  readonly docVersion: number;
  readonly isReadOnly?: boolean | undefined;
  readonly bindingsPending: boolean;
  readonly bindingsError: boolean;
  readonly bindings: readonly AdeThreadBinding[];
  readonly onRetryBindings: () => void;
  readonly onMarkRead: (bindingId: ThreadBindingId) => void;
  readonly onOpenInAde: (binding: AdeThreadBinding) => void;
  readonly onUnbind: (bindingId: ThreadBindingId) => void;
  readonly onDispatchAde?: (() => void) | undefined;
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

type MergedTimelineEntry =
  | {
      readonly kind: "revision";
      readonly id: string;
      readonly at: string;
      readonly revision: DocumentRevision;
    }
  | {
      readonly kind: "thread";
      readonly id: string;
      readonly at: string;
      readonly binding: AdeThreadBinding;
    }
  | {
      readonly kind: "audit";
      readonly id: string;
      readonly at: string;
      readonly audit: AuditLogRecord;
    };

/** Tab 3 of the Document Inspector: active ADE threads, revisions with inline diff, and audit timeline. */
export function InspectorActivityThreadsTab({
  docVersion,
  isReadOnly = false,
  bindingsPending,
  bindingsError,
  bindings,
  onRetryBindings,
  onMarkRead,
  onOpenInAde,
  onUnbind,
  onDispatchAde,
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
}: InspectorActivityThreadsTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const statusLabels: Readonly<Record<string, string>> = {
    queued: t("common.statusQueued"),
    running: t("common.statusRunning"),
    waiting_input: t("common.statusWaitingInput"),
    completed: t("common.statusCompleted"),
    failed: t("common.statusFailed"),
    archived: t("common.statusArchived"),
  };

  const timelineEntries = useMemo<readonly MergedTimelineEntry[]>(() => {
    const items: MergedTimelineEntry[] = [];
    if (activityFilter === "all" || activityFilter === "revisions") {
      for (const rev of revisions) {
        items.push({
          kind: "revision",
          id: `rev:${rev.id}`,
          at: rev.createdAt,
          revision: rev,
        });
      }
    }
    if (activityFilter === "all") {
      for (const binding of bindings) {
        items.push({
          kind: "thread",
          id: `thr:${binding.id}`,
          at: binding.lastSyncedAt || binding.createdAt,
          binding,
        });
      }
    }
    if (activityFilter === "all" || activityFilter === "audit") {
      for (const audit of auditLogs) {
        items.push({
          kind: "audit",
          id: `aud:${audit.id}`,
          at: audit.createdAt,
          audit,
        });
      }
    }
    return items.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 80);
  }, [activityFilter, auditLogs, bindings, revisions]);

  const filterButtons: ReadonlyArray<{
    readonly value: InspectorActivityFilter;
    readonly label: string;
  }> = [
    { value: "all", label: t("inspector.activityFilterAll") },
    { value: "revisions", label: t("inspector.activityFilterRevisions") },
    { value: "audit", label: t("inspector.activityFilterAudit") },
  ];

  const renderInlineDiff = (rev: DocumentRevision): React.ReactNode => {
    if (!selectedRevision || selectedRevision.id !== rev.id || rev.version === docVersion) {
      return null;
    }
    return (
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
    );
  };

  return (
    <TabsPanel className="flex flex-col gap-3.5" value="activity">
      {/* Section 1: Active / Bound ADE Threads */}
      <section className="flex flex-col gap-2" data-inspector-section="threads">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <BotIcon className="size-3.5" />
            <span>{t("inspector.tabThreads")}</span>
            {bindings.length > 0 && (
              <span className="font-mono text-[11px] tabular-nums">{bindings.length}</span>
            )}
          </span>
          {!isReadOnly && onDispatchAde && (
            <Button onClick={onDispatchAde} size="xs" type="button" variant="ghost">
              <PlaneIcon className="size-3" />
              {t("inspector.dispatchAgentQuick")}
            </Button>
          )}
        </div>

        {bindingsPending ? (
          <div aria-busy="true" className="flex flex-col gap-2">
            {[0, 1].map((idx) => (
              <div
                className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background p-2.5"
                key={idx}
              >
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3.5 w-3/4" />
              </div>
            ))}
          </div>
        ) : bindingsError ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
            <span className="text-destructive-text">{t("inspector.loadFailed")}</span>
            <Button onClick={onRetryBindings} size="xs" variant="outline">
              {t("common.retry")}
            </Button>
          </div>
        ) : bindings.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("inspector.noThreadsTitle")}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {bindings.map((b) => (
              <div
                className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background p-2.5 transition-colors hover:border-ring/40"
                key={b.id}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <AdeThreadChip
                    binding={b}
                    onMarkRead={(item) => onMarkRead(item.id)}
                    onOpenInAde={onOpenInAde}
                    onUnbind={(item) => onUnbind(item.id)}
                  />
                  <div className="flex shrink-0 items-center gap-0.5">
                    <CopyButton
                      copiedLabel={t("inspector.copiedThreadId")}
                      label={t("inspector.copyThreadId")}
                      value={b.externalThreadId}
                    />
                    {b.deepLink && isSafeExternalDeepLink(b.deepLink) && (
                      <Button
                        render={<a href={b.deepLink} rel="noreferrer noopener" target="_blank" />}
                        size="icon-xs"
                        variant="ghost"
                      >
                        <SquareTopDownIcon />
                      </Button>
                    )}
                  </div>
                </div>
                <p className="text-xs font-medium text-foreground">{b.title}</p>
                {b.selectionAnchor?.quote && (
                  <div className="flex items-start justify-between gap-1.5">
                    <blockquote className="line-clamp-2 flex-1 border-l-2 border-primary/40 pl-2 text-xs text-muted-foreground">
                      {b.selectionAnchor.quote}
                    </blockquote>
                    <CopyButton
                      label={t("inspector.copyQuote")}
                      value={b.selectionAnchor.quote}
                    />
                  </div>
                )}
                {b.lastSummary && (
                  <div className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                    <InkadeRichText compact markdown={b.lastSummary} />
                  </div>
                )}
                {b.unreadResult && (
                  <Button
                    className="w-fit"
                    onClick={() => onMarkRead(b.id)}
                    size="xs"
                    variant="outline"
                  >
                    <CheckIcon />
                    {t("inspector.markResultRead")}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 2: Merged Revisions + Audit Timeline */}
      <section
        className="flex flex-col gap-2.5 border-t border-border/60 pt-3"
        data-inspector-section="revisions"
      >
        <div
          className="flex items-center justify-between gap-2"
          data-inspector-section="activity"
        >
          <div className="flex items-center gap-1" role="group">
            {filterButtons.map((btn) => {
              const active = activityFilter === btn.value;
              return (
                <button
                  aria-pressed={active}
                  className={cn(
                    "cursor-pointer rounded-sm px-2 py-0.5 text-xs font-medium transition-colors",
                    active
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/55 hover:text-foreground",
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
          <Button onClick={onRetryTimeline} size="xs" type="button" variant="ghost">
            {t("common.refresh")}
          </Button>
        </div>

        {(revisionsPending && activityFilter === "revisions") ||
        (auditPending && activityFilter === "audit") ? (
          <div aria-busy="true" className="flex flex-col gap-1.5">
            {[0, 1, 2].map((idx) => (
              <div
                className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card px-3 py-2"
                key={idx}
              >
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-3 w-4/5" />
              </div>
            ))}
          </div>
        ) : revisionsError && activityFilter === "revisions" ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
            <span className="text-destructive-text">{t("inspector.loadFailed")}</span>
            <Button onClick={onRetryTimeline} size="xs" variant="outline">
              {t("common.retry")}
            </Button>
          </div>
        ) : timelineEntries.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            {activityFilter === "revisions"
              ? t("inspector.noRevisionsTitle")
              : t("inspector.noRevisionsOrActivity")}
          </p>
        ) : (
          <Timeline
            className="[--cui-timeline-item-padding-block:0.5rem] [--cui-timeline-separator-background:var(--input)]"
            data-inspector-section="activity-timeline"
          >
            {timelineEntries.map((entry) => {
              if (entry.kind === "revision") {
                const rev = entry.revision;
                const isSelected = selectedRevision?.id === rev.id;
                const isCurrent = rev.version === docVersion;
                return (
                  <TimelineItem key={entry.id} state={isCurrent ? "success" : "neutral"}>
                    <TimelineIndicator className="flex items-center justify-center border border-border/80 bg-card shadow-2xs">
                      <ClockCircleIcon className="size-2.5" />
                    </TimelineIndicator>
                    <TimelineSeparator />
                    <TimelineContent className="min-w-0 flex-1">
                  <div className="flex flex-col">
                    <button
                      className={cn(
                        "flex w-full cursor-pointer flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors",
                        isSelected
                          ? "border-ring/60 bg-accent"
                          : "border-border/70 bg-card hover:bg-accent/50",
                      )}
                      data-revision-version={rev.version}
                      onClick={() => onSelectRevision(isSelected ? null : rev)}
                      type="button"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold">
                            {t("common.version", { version: rev.version })}
                          </span>
                          <Badge size="sm" variant={rev.actorType === "agent" ? "info" : "secondary"}>
                            {actorLabels[rev.actorType]}
                          </Badge>
                          {isCurrent && (
                            <Badge size="sm" variant="secondary">
                              {t("common.current")}
                            </Badge>
                          )}
                          {rev.batchId && (
                            <Badge size="sm" variant="success">
                              {t("inspector.activityKindAudit")}
                            </Badge>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                          {formatInspectorTimestamp(rev.createdAt, false)}
                        </span>
                      </div>
                      {rev.changeSummary && (
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          <InkadeInlineMarkdown interactive={false} text={rev.changeSummary} />
                        </p>
                      )}
                    </button>
                    {renderInlineDiff(rev)}
                  </div>
                    </TimelineContent>
                  </TimelineItem>
                );
              }

              if (entry.kind === "thread") {
                const b = entry.binding;
                return (
                  <TimelineItem
                    key={entry.id}
                    state={
                      b.status === "waiting_input"
                        ? "waiting"
                        : b.status === "running"
                          ? "running"
                          : "neutral"
                    }
                  >
                    <TimelineIndicator className="flex items-center justify-center border border-border/80 bg-card shadow-2xs">
                      <BotIcon className="size-2.5" />
                    </TimelineIndicator>
                    <TimelineSeparator />
                    <TimelineContent className="min-w-0 flex-1">
                  <div className="flex flex-col gap-0.5 rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5">
                    <div className="flex items-center justify-between gap-1.5">
                      <Badge size="sm" variant="secondary">
                        {t("inspector.activityKindThread")}
                      </Badge>
                      <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                        {formatInspectorTimestamp(entry.at, false)}
                      </span>
                    </div>
                    <p className="truncate text-xs font-medium text-foreground">
                      {t("inspector.activityThread", { title: b.title })}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {[b.adeKind, statusLabels[b.status] ?? b.status].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                    </TimelineContent>
                  </TimelineItem>
                );
              }

              const audit = entry.audit;
              return (
                <TimelineItem key={entry.id} state="neutral">
                  <TimelineIndicator className="flex items-center justify-center border border-border/80 bg-card shadow-2xs">
                    <ShieldCheckIcon className="size-2.5" />
                  </TimelineIndicator>
                  <TimelineSeparator />
                  <TimelineContent className="min-w-0 flex-1">
                <div className="flex flex-col gap-0.5 rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1">
                      <Badge size="sm" variant="secondary">
                        {t("inspector.activityKindAudit")}
                      </Badge>
                      {audit.batchId && (
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {audit.batchId.slice(0, 10)}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                      {formatInspectorTimestamp(audit.createdAt, false)}
                    </span>
                  </div>
                  <p className="break-words text-xs text-foreground">
                    <InkadeInlineMarkdown text={audit.summary || audit.action} />
                  </p>
                  <p className="break-words text-[11px] text-muted-foreground">
                    {[audit.principalKind, audit.decision, audit.resource]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                  </TimelineContent>
                </TimelineItem>
              );
            })}
          </Timeline>
        )}
      </section>
    </TabsPanel>
  );
}
