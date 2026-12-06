import type {
  ActorType,
  AdeThreadBinding,
  AuditLogRecord,
  DocumentRevision,
  ThreadBindingId,
} from "@inkade/core";
import { isSafeExternalDeepLink } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeRevisionDiff } from "@inkade/sdk/react";
import { AdeThreadChip } from "@inkade/editor/core";
import { InkadeRichText } from "@inkade/editor/render";
import { Button, CopyButton, Skeleton, TabsPanel } from "@inkade/ui";
import { BotIcon } from "@solar-icons/react/linear/bot";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import {
  InspectorActivityTimelineSection,
  type InspectorActivityFilter,
} from "./InspectorActivityTimelineSection.tsx";

export type { InspectorActivityFilter };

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
                    <blockquote className="line-clamp-2 flex-1 border-l-2 border-border pl-2 text-xs text-muted-foreground">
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

      <InspectorActivityTimelineSection
        activityFilter={activityFilter}
        actorLabels={actorLabels}
        auditLogs={auditLogs}
        auditPending={auditPending}
        bindings={bindings}
        diffData={diffData}
        diffPending={diffPending}
        docVersion={docVersion}
        isReadOnly={isReadOnly}
        onChangeActivityFilter={onChangeActivityFilter}
        onRestoreRevision={onRestoreRevision}
        onRetryTimeline={onRetryTimeline}
        onSelectRevision={onSelectRevision}
        restoring={restoring}
        revisions={revisions}
        revisionsError={revisionsError}
        revisionsPending={revisionsPending}
        selectedRevision={selectedRevision}
      />
    </TabsPanel>
  );
}
