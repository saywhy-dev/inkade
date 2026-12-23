import type {
  ActorType,
  AdeThreadBinding,
  AuditLogRecord,
  DocumentRevision,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useSessionCapabilities } from "@inkade/client-runtime";
import { Button, InlineCallout, Skeleton, TabsPanel } from "@inkade/ui";
import { BotIcon, SendIcon } from "@inkade/ui/icons";
import type React from "react";
import {
  InspectorActivityTimelineSection,
  type InspectorActivityFilter,
} from "./InspectorActivityTimelineSection.tsx";
import { InspectorLiveThreadCapsule } from "./InspectorLiveThreadCapsule.tsx";

export type { InspectorActivityFilter };

export interface InspectorActivityThreadsTabProps {
  readonly docVersion: number;
  readonly isReadOnly?: boolean | undefined;
  readonly bindingsPending: boolean;
  readonly bindingsError: boolean;
  readonly bindings: readonly AdeThreadBinding[];
  readonly onRetryBindings: () => void;
  readonly onMarkRead: (bindingId: ThreadBindingId) => void;
  readonly onOpenInAde?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUnbind: (bindingId: ThreadBindingId) => void;
  readonly onDispatchAde?: (() => void) | undefined;
  readonly activityFilter: InspectorActivityFilter;
  readonly onChangeActivityFilter: (next: InspectorActivityFilter) => void;
  readonly revisionsPending: boolean;
  readonly revisionsError: boolean;
  readonly revisions: readonly DocumentRevision[];
  readonly actorLabels: Readonly<Record<ActorType, string>>;
  readonly onOpenInCanvas: (version: number) => void;
  readonly auditLogs: readonly AuditLogRecord[];
  readonly auditPending: boolean;
  readonly onRetryTimeline: () => void;
  readonly headerSlot?: React.ReactNode | undefined;
  readonly footerSlot?: React.ReactNode | undefined;
}

/** Tab 3 of the Document Inspector: live interactive ADE session capsules, revisions with inline diff, and audit timeline. */
export function InspectorActivityThreadsTab({
  docVersion,
  isReadOnly = false,
  bindingsPending,
  bindingsError,
  bindings,
  onRetryBindings,
  onMarkRead,
  onUnbind,
  onDispatchAde,
  activityFilter,
  onChangeActivityFilter,
  revisionsPending,
  revisionsError,
  revisions,
  actorLabels,
  onOpenInCanvas,
  auditLogs,
  auditPending,
  onRetryTimeline,
  headerSlot,
  footerSlot,
}: InspectorActivityThreadsTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sessionCapabilities = useSessionCapabilities();
  const isOperatorReadOnly = Boolean(isReadOnly || sessionCapabilities.isOperatorReadOnly);

  return (
    <TabsPanel className="flex flex-col gap-3.5" value="activity">
      {headerSlot}
      <section className="flex flex-col gap-2" data-inspector-section="threads">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <BotIcon className="size-3.5" />
            <span>{t("inspector.tabThreads")}</span>
            {bindings.length > 0 && <span className="font-mono text-[11px] tabular-nums">{bindings.length}</span>}
          </span>
          {!isOperatorReadOnly && onDispatchAde && (
            <Button onClick={onDispatchAde} size="xs" type="button" variant="ghost">
              <SendIcon className="size-3" />
              {t("inspector.dispatchAgentQuick")}
            </Button>
          )}
        </div>

        {bindingsPending ? (
          <div aria-busy="true" className="flex flex-col gap-2">
            {[0, 1].map((idx) => (
              <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background p-2.5" key={idx}>
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3.5 w-3/4" />
              </div>
            ))}
          </div>
        ) : bindingsError ? (
          <InlineCallout
            actions={
              <Button onClick={onRetryBindings} size="xs" variant="outline">{t("common.retry")}</Button>
            }
            role="alert"
            tone="danger"
          >
            {t("inspector.loadFailed")}
          </InlineCallout>
        ) : bindings.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("inspector.noThreadsTitle")}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {bindings.map((b) => (
              <InspectorLiveThreadCapsule
                binding={b}
                isOperatorReadOnly={isOperatorReadOnly}
                key={b.id}
                onMarkRead={onMarkRead}
                onUnbind={onUnbind}
              />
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
        docVersion={docVersion}
        isReadOnly={isOperatorReadOnly}
        onChangeActivityFilter={onChangeActivityFilter}
        onOpenInCanvas={onOpenInCanvas}
        onRetryTimeline={onRetryTimeline}
        revisions={revisions}
        revisionsError={revisionsError}
        revisionsPending={revisionsPending}
      />
      {footerSlot}
    </TabsPanel>
  );
}
