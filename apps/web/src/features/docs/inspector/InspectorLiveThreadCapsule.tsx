import {
  ADE_THREAD_STATUSES,
  AGENT_STEERING_MODES,
  isSafeExternalDeepLink,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentApprovalDecision,
  type AgentSteeringMode,
  type ThreadBindingId,
} from "@inkade/core";
import { AdeThreadChip, readBindingQuote } from "@inkade/editor/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCancelThreadBindingMutation, useReleaseThreadBindingMutation } from "@inkade/client-runtime";
import { Badge, Button, CopyButton } from "@inkade/ui";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ExternalLinkIcon,
  InboxIcon,
  StopIcon,
  TrashIcon,
  UnlinkIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { AgentStepsLog } from "../../agents/AgentStepsLog.tsx";
import { ApprovalCard } from "../../agents/ApprovalCard.tsx";
import { ThreadSteeringBar } from "../../agents/ThreadSteeringBar.tsx";
import { useThreadBindingControlMutations } from "../../agents/useThreadBindingControlMutations.ts";
import {
  getEmbedHostBridgeAdapter,
  openExternalUrlWithHostFallback,
} from "../../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../../shell/navigation.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";

function isActiveBindingStatus(status: AdeThreadStatus): boolean {
  return status === ADE_THREAD_STATUSES.byKey.Queued || status === ADE_THREAD_STATUSES.byKey.Running || status === ADE_THREAD_STATUSES.byKey.WaitingInput;
}

export interface InspectorLiveThreadCapsuleProps {
  readonly binding: AdeThreadBinding;
  readonly isOperatorReadOnly: boolean;
  readonly onMarkRead?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onUnbind?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onOpenTarget?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMutationSuccess?: (() => void) | undefined;
  readonly compact?: boolean | undefined;
}

/**
 * Interactive live ADE session capsule shared across Document Inspector Activity tab
 * and Space Collaboration tab: supports collapsible execution steps, inline steering,
 * approval decisions gated by `isOperatorReadOnly`, Stop (active) / Remove (terminal),
 * and direct target or Inbox navigation with zero `/threads` route links.
 */
export function InspectorLiveThreadCapsule({
  binding: b,
  isOperatorReadOnly,
  onMarkRead,
  onUnbind,
  onOpenTarget,
  onMutationSuccess,
  compact = false,
}: InspectorLiveThreadCapsuleProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const [steeringDraft, setSteeringDraft] = useState("");
  const [steeringMode, setSteeringMode] = useState<AgentSteeringMode>("queued");

  const controls = useThreadBindingControlMutations({
    onAfterMutation: onMutationSuccess,
  });
  const cancelMutation = useCancelThreadBindingMutation({
    onSuccess: () => {
      onMutationSuccess?.();
      inkadeNotifier.success(t("threads.canceledToast"));
    },
    onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
  });
  const releaseMutation = useReleaseThreadBindingMutation({
    onSuccess: () => {
      onMutationSuccess?.();
      inkadeNotifier.success(t("threads.releasedToast"));
    },
    onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
  });

  const isActive = isActiveBindingStatus(b.status);
  const quote = readBindingQuote(b);
  const adapter = getEmbedHostBridgeAdapter();
  const hasHostOpener = Boolean(adapter?.canOpenThread);
  const isLegacyThreadsRoute = /^\/threads(?:[/?#]|$)/.test((b.deepLink ?? "").trim());
  const safeDeepLink =
    b.deepLink && isSafeExternalDeepLink(b.deepLink) && !isLegacyThreadsRoute ? b.deepLink : null;
  const hasPendingApproval = Boolean(b.pendingApproval && !b.pendingApproval.decision);

  const handleOpenExternalOrHost = (): void => {
    if (adapter?.canOpenThread) {
      void adapter.requestOpenThread(b);
      return;
    }
    if (safeDeepLink) {
      openExternalUrlWithHostFallback(safeDeepLink);
    }
  };

  const handleMarkRead = (bindingId: ThreadBindingId): void => {
    if (isOperatorReadOnly) return;
    if (onMarkRead) {
      onMarkRead(bindingId);
      return;
    }
    controls.markBindingReadMutation.mutate(bindingId);
  };

  const handleRemoveRecord = (bindingId: ThreadBindingId): void => {
    if (isOperatorReadOnly) return;
    if (onUnbind) {
      onUnbind(bindingId);
      return;
    }
    controls.unbindMutation.mutate(bindingId);
  };

  const handleApprovalDecision = (
    decision: AgentApprovalDecision,
    note?: string,
  ): Promise<unknown> => {
    if (isOperatorReadOnly) return Promise.resolve();
    return controls.approveBindingMutation.mutateAsync({
      bindingId: b.id,
      approvalId: b.pendingApproval?.id,
      decision,
      note,
    });
  };

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background p-2.5 transition-colors hover:border-ring/40"
      data-binding-id={b.id}
      data-binding-status={b.status}
      data-slot="live-session-capsule"
      data-testid={`live-session-capsule-${b.id}`}
    >
      <div className="flex items-start justify-between gap-1.5">
        <AdeThreadChip
          binding={b}
          compact={compact}
          onMarkRead={isOperatorReadOnly ? undefined : (item) => handleMarkRead(item.id)}
          onOpenInAde={hasHostOpener || safeDeepLink ? handleOpenExternalOrHost : undefined}
          onUnbind={isOperatorReadOnly || isActive ? undefined : (item) => handleRemoveRecord(item.id)}
        />
        <div className="flex shrink-0 items-center gap-0.5">
          <CopyButton
            copiedLabel={t("inspector.copiedThreadId")}
            label={t("inspector.copyThreadId")}
            value={b.externalThreadId}
          />
          {safeDeepLink ? (
            <Button
              aria-label={t("adeChip.openInAde")}
              data-testid={`thread-capsule-external-${b.id}`}
              render={<a href={safeDeepLink} rel="noreferrer noopener" target="_blank" />}
              size="icon-xs"
              variant="ghost"
            >
              <ExternalLinkIcon />
            </Button>
          ) : !hasHostOpener ? (
            <Button
              aria-label={onOpenTarget ? t("common.contextOpen") : t("nav.inbox")}
              data-testid={`thread-capsule-fallback-${b.id}`}
              onClick={() => {
                if (onOpenTarget) {
                  onOpenTarget(b);
                  return;
                }
                navigation.openInbox(b.status === ADE_THREAD_STATUSES.byKey.Failed ? { tab: "system" } : undefined);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              {onOpenTarget ? (
                <>
                  <span>{t("common.contextOpen")}</span>
                  <ArrowUpRightIcon className="size-3" />
                </>
              ) : (
                <>
                  <InboxIcon className="size-3" />
                  <span>{t("nav.inbox")}</span>
                </>
              )}
            </Button>
          ) : null}
        </div>
      </div>

      <p className="text-xs font-medium text-foreground">{b.title}</p>

      {quote ? (
        <div className="flex items-start justify-between gap-1.5">
          <blockquote className="line-clamp-2 flex-1 border-l-2 border-border pl-2 text-xs text-muted-foreground">
            {quote}
          </blockquote>
          <CopyButton label={t("inspector.copyQuote")} value={quote} />
        </div>
      ) : null}

      {b.lastSummary ? (
        <div className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
          <InkadeRichText compact markdown={b.lastSummary} />
        </div>
      ) : null}

      {b.progressSteps && b.progressSteps.length > 0 ? (
        <AgentStepsLog
          collapseOnComplete
          defaultExpanded={b.status === ADE_THREAD_STATUSES.byKey.Running}
          steps={b.progressSteps}
          variant="embedded"
        />
      ) : null}

      {hasPendingApproval && b.pendingApproval ? (
        <ApprovalCard
          activities={b.activities}
          adeKind={b.adeKind}
          approval={b.pendingApproval}
          createdAt={b.createdAt}
          deepLink={safeDeepLink}
          onDecision={handleApprovalDecision}
          onUndo={
            isOperatorReadOnly
              ? undefined
              : () => controls.undoApprovalMutation.mutateAsync(b)
          }
          pending={
            controls.approveBindingMutation.isPending ||
            controls.undoApprovalMutation.isPending ||
            isOperatorReadOnly
          }
          title={b.title}
          variant="embedded"
        />
      ) : null}

      {!isOperatorReadOnly && isActive ? (
        <ThreadSteeringBar
          binding={b}
          draft={steeringDraft}
          mode={steeringMode}
          onDraftChange={setSteeringDraft}
          onSubmit={(payload) => {
            if (isOperatorReadOnly) return;
            void controls.steerBindingMutation
              .mutateAsync(payload)
              .then(() => setSteeringDraft(""))
              .catch(() => undefined);
          }}
          onToggleMode={() =>
            setSteeringMode((prev) => (prev === AGENT_STEERING_MODES.byKey.Queued ? "interrupt" : "queued"))
          }
          pending={controls.steerBindingMutation.isPending}
          showQueuePreview={false}
          showThinkingIndicator={b.status === ADE_THREAD_STATUSES.byKey.Running}
          variant="stacked"
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {b.cancelRequestedAt ? (
            <Badge size="sm" variant="warning">
              {t("threads.cancelRequested")}
            </Badge>
          ) : null}
          {!isOperatorReadOnly && b.unreadResult ? (
            <Button
              data-testid={`thread-capsule-mark-read-${b.id}`}
              onClick={() => handleMarkRead(b.id)}
              size="xs"
              type="button"
              variant="outline"
            >
              <CheckIcon className="size-3" />
              <span>{t("inspector.markResultRead")}</span>
            </Button>
          ) : null}
        </div>

        {!isOperatorReadOnly ? (
          <div className="flex items-center gap-1">
            {isActive ? (
              b.cancelRequestedAt !== null ? (
                <Button
                  data-testid={`thread-capsule-release-${b.id}`}
                  disabled={releaseMutation.isPending}
                  loading={releaseMutation.isPending}
                  onClick={() => releaseMutation.mutate(b.id)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <UnlinkIcon className="size-3" />
                  <span>{t("threads.releaseThread")}</span>
                </Button>
              ) : (
                <Button
                  data-testid={`thread-capsule-stop-${b.id}`}
                  disabled={cancelMutation.isPending}
                  loading={cancelMutation.isPending}
                  onClick={() => cancelMutation.mutate({ bindingId: b.id })}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  <StopIcon className="size-3" />
                  <span>{t("tasks.delegateStopBtn")}</span>
                </Button>
              )
            ) : (
              <Button
                data-testid={`thread-capsule-remove-${b.id}`}
                disabled={controls.unbindMutation.isPending}
                loading={controls.unbindMutation.isPending}
                onClick={() => handleRemoveRecord(b.id)}
                size="xs"
                type="button"
                variant="ghost"
              >
                <TrashIcon className="size-3" />
                <span>{t("common.remove")}</span>
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
