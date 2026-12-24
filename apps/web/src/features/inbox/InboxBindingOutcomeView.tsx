import {
  CORE_ENTITY_TYPES,
  formatRelativeTime,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type ThreadBindingId,
} from "@inkade/core";
import { formatAdeKindLabel } from "@inkade/editor/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, HostBrandIcon, InlineCallout } from "@inkade/ui";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  ClockIcon,
  ExternalLinkIcon,
  RotateCcwIcon,
  StopIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { AgentStepsLog } from "../agents/AgentStepsLog.tsx";
import { formatTimestamp } from "../shell/dates.ts";
import type { EntityActionSpec } from "../shell/entity-actions.ts";
import { EntityMoreActionsMenu } from "../shell/EntityContextMenu.tsx";
import { InboxBindingContextList } from "./InboxBindingContextList.tsx";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import {
  hasNavigableInboxEntityTarget,
  type InboxDocumentOpenOptions,
  isActiveThreadStatus,
  resolveBindingDocumentOpenOptions,
} from "./inbox-binding-helpers.ts";
import { getInboxItemKindLabel } from "./inbox-kind-registry.ts";
import type { UnifiedInboxItem } from "./types.ts";

interface InboxBindingOutcomeViewProps {
  readonly item: Extract<UnifiedInboxItem, { kind: "completed" | "attention" | "failed" }>;
  readonly targetDoc: DocumentSummary | undefined;
  readonly metaControls: React.ReactNode;
  readonly isReadOnly?: boolean | undefined;
  readonly retryPending: boolean;
  readonly archivePending: boolean;
  readonly cancelPending?: boolean | undefined;
  readonly cancelingBindingId?: ThreadBindingId | undefined;
  readonly releasePending?: boolean | undefined;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId, options?: InboxDocumentOpenOptions) => void;
  readonly onOpenEntityTarget?:
    | ((
        target: AdeThreadBinding["target"],
        docOptions?: InboxDocumentOpenOptions,
      ) => void)
    | undefined;
  readonly onRetryBinding: (bindingId: ThreadBindingId) => void;
  readonly onArchiveBinding: (bindingId: ThreadBindingId) => void;
  readonly onCancelBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onReleaseBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
}

function resolveBindingTargetLabel(
  binding: AdeThreadBinding,
  targetDoc: DocumentSummary | undefined,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string | null {
  if (targetDoc) return t("inbox.openDocForConflict");
  if (!hasNavigableInboxEntityTarget(binding.target)) return null;
  if (binding.target.entityType === CORE_ENTITY_TYPES.byKey.Task) return t("agentControl.threadsOpenTask");
  if (binding.target.entityType === CORE_ENTITY_TYPES.byKey.Project) return t("agentControl.threadsOpenProject");
  return t("inbox.openDocForConflict");
}

function InboxBindingOutcomeHeaderActions({
  binding,
  isCompleted,
  isReadOnly,
  targetDoc,
  metaControls,
  retryPending,
  archivePending,
  cancelPending,
  cancelingBindingId,
  releasePending,
  onOpenDocument,
  onOpenEntityTarget,
  onRetryBinding,
  onArchiveBinding,
  onCancelBinding,
  onReleaseBinding,
}: {
  readonly binding: AdeThreadBinding;
  readonly isCompleted: boolean;
  readonly isReadOnly: boolean;
  readonly targetDoc: DocumentSummary | undefined;
  readonly metaControls: React.ReactNode;
  readonly retryPending: boolean;
  readonly archivePending: boolean;
  readonly cancelPending: boolean;
  readonly cancelingBindingId?: ThreadBindingId | undefined;
  readonly releasePending: boolean;
  readonly onOpenDocument: (docId: DocumentId, options?: InboxDocumentOpenOptions) => void;
  readonly onOpenEntityTarget?:
    | ((
        target: AdeThreadBinding["target"],
        docOptions?: InboxDocumentOpenOptions,
      ) => void)
    | undefined;
  readonly onRetryBinding: (bindingId: ThreadBindingId) => void;
  readonly onArchiveBinding: (bindingId: ThreadBindingId) => void;
  readonly onCancelBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onReleaseBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isActive = isActiveThreadStatus(binding.status);
  const canOpenTarget =
    Boolean(targetDoc) ||
    Boolean(onOpenEntityTarget && hasNavigableInboxEntityTarget(binding.target));
  const openTargetLabel = resolveBindingTargetLabel(binding, targetDoc, t);
  const handleOpenTarget = () => {
    const anchorOptions = resolveBindingDocumentOpenOptions(binding);
    if (targetDoc) {
      onOpenDocument(targetDoc.id, anchorOptions);
      return;
    }
    onOpenEntityTarget?.(binding.target, anchorOptions);
  };
  const overflowItems: EntityActionSpec[] = [
    ...(!isReadOnly && isActive && !binding.cancelRequestedAt && onCancelBinding
      ? [
          {
            kind: "item" as const,
            id: "stop-thread",
            label: t("tasks.delegateStopBtn"),
            icon: <StopIcon className="size-3.5" />,
            disabled: cancelPending || cancelingBindingId === binding.id,
            onSelect: () => onCancelBinding(binding.id),
          },
        ]
      : []),
    ...(!isReadOnly && isActive && binding.cancelRequestedAt && onReleaseBinding
      ? [
          {
            kind: "item" as const,
            id: "release-thread",
            label: t("threads.releaseThread"),
            icon: <TrashIcon className="size-3.5" />,
            disabled: releasePending,
            onSelect: () => onReleaseBinding(binding.id),
          },
        ]
      : []),
    ...(!isReadOnly && !isActive
      ? [
          {
            kind: "item" as const,
            id: "remove-record",
            label: t("common.remove"),
            icon: <TrashIcon className="size-3.5" />,
            disabled: archivePending,
            onSelect: () => onArchiveBinding(binding.id),
          },
        ]
      : []),
    ...(canOpenTarget && openTargetLabel
      ? [
          {
            kind: "item" as const,
            id: "open-target",
            label: openTargetLabel,
            icon: <ExternalLinkIcon className="size-3.5" />,
            onSelect: handleOpenTarget,
          },
        ]
      : []),
  ];
  const showRetry = !isReadOnly && !isCompleted && !isActive;
  return (
    <>
      {metaControls}
      {metaControls && (showRetry || overflowItems.length > 0) ? (
        <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-border/70 sm:inline-block" />
      ) : null}
      {showRetry && (
        <Button
          aria-label={t("inbox.retryRun")}
          loading={retryPending}
          onClick={() => onRetryBinding(binding.id)}
          size="xs"
          title={t("inbox.retryRun")}
          variant="secondary"
        >
          <RotateCcwIcon />
          <span>{t("inbox.retryRun")}</span>
        </Button>
      )}
      {overflowItems.length > 0 ? (
        <EntityMoreActionsMenu
          items={overflowItems}
          label={t("document.moreActionsAria")}
          size="icon-xs"
        />
      ) : null}
    </>
  );
}

function InboxBindingStatusCallout({
  item,
  attentionText,
}: {
  readonly item: Extract<UnifiedInboxItem, { kind: "completed" | "attention" | "failed" }>;
  readonly attentionText: string | null;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const isCompleted = item.kind === "completed";
  const isFailed = item.kind === "failed";
  const evidence = item.kind === "completed" ? item.evidence : null;
  const binding = item.binding;

  let tone: "warning" | "danger" | "neutral" = "warning";
  let headline = getInboxItemKindLabel(item, t);
  let detailText = attentionText ?? t("threads.groupWaitingDesc");
  let StatusIcon = ClockIcon;
  let iconToneClass = "text-warning";

  if (isFailed) {
    tone = "danger";
    detailText = t("threads.groupFailedDesc");
    StatusIcon = AlertTriangleIcon;
    iconToneClass = "text-destructive-text";
  } else if (isCompleted) {
    tone = "neutral";
    headline = t("inbox.kindCompleted");
    detailText = evidence
      ? t("inbox.completionEvidence", { time: formatTimestamp(evidence.at, { variant: "local-short" }) })
      : t("inbox.completionClaimed");
    StatusIcon = CheckCircleIcon;
    iconToneClass = "text-primary";
  }

  return (
    <InlineCallout
      className={cn("items-start p-4", isCompleted && "bg-muted/25")}
      dataSlot={isCompleted ? "inbox-completion-evidence" : "inbox-binding-status-callout"}
      icon={<StatusIcon className={cn("mt-0.5", iconToneClass)} />}
      role={isFailed || attentionText ? "status" : undefined}
      title={
        <div className="flex flex-wrap items-center justify-between gap-2 text-foreground">
          <span className="text-xs font-semibold">{headline}</span>
          <span className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums">
            {formatRelativeTime(binding.lastSyncedAt, { locale })}
          </span>
        </div>
      }
      tone={tone}
    >
      <p className="min-h-5 text-xs leading-relaxed text-muted-foreground">{detailText}</p>
    </InlineCallout>
  );
}

function InboxBindingActionsBar({
  binding,
  targetDoc,
  isCompleted,
  isReadOnly,
  retryPending,
  archivePending,
  cancelPending,
  cancelingBindingId,
  releasePending,
  onRetryBinding,
  onArchiveBinding,
  onCancelBinding,
  onReleaseBinding,
  onOpenDocument,
  onOpenEntityTarget,
}: {
  readonly binding: AdeThreadBinding;
  readonly targetDoc: DocumentSummary | undefined;
  readonly isCompleted: boolean;
  readonly isReadOnly: boolean;
  readonly retryPending: boolean;
  readonly archivePending: boolean;
  readonly cancelPending: boolean;
  readonly cancelingBindingId?: ThreadBindingId | undefined;
  readonly releasePending: boolean;
  readonly onRetryBinding: (bindingId: ThreadBindingId) => void;
  readonly onArchiveBinding: (bindingId: ThreadBindingId) => void;
  readonly onCancelBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onReleaseBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onOpenDocument: (docId: DocumentId, options?: InboxDocumentOpenOptions) => void;
  readonly onOpenEntityTarget?:
    | ((
        target: AdeThreadBinding["target"],
        docOptions?: InboxDocumentOpenOptions,
      ) => void)
    | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const isActive = isActiveThreadStatus(binding.status);
  const canOpenTarget =
    Boolean(targetDoc) ||
    Boolean(onOpenEntityTarget && hasNavigableInboxEntityTarget(binding.target));
  const openTargetLabel = resolveBindingTargetLabel(binding, targetDoc, t);
  const showRetry = !isReadOnly && !isCompleted && !isActive;
  const showStop = !isReadOnly && isActive && !binding.cancelRequestedAt && Boolean(onCancelBinding);
  const showRelease = !isReadOnly && isActive && Boolean(binding.cancelRequestedAt);
  const showRemove = !isReadOnly && !isActive;
  if (!showRetry && !showStop && !showRelease && !showRemove && !(canOpenTarget && openTargetLabel)) {
    return null;
  }
  return (
    <div
      className="flex flex-row flex-wrap items-center justify-between gap-2 border-t border-[var(--inkade-divider)] pt-3"
      data-slot="inbox-binding-actions-bar"
    >
      <div className="flex flex-wrap items-center gap-2">
        {showRetry ? (
          <Button
            aria-label={t("inbox.retryRun")}
            loading={retryPending}
            onClick={() => onRetryBinding(binding.id)}
            size="xs"
            title={t("inbox.retryRun")}
            variant="default"
          >
            <RotateCcwIcon />
            <span>{t("inbox.retryRun")}</span>
          </Button>
        ) : null}
        {showStop ? (
          <Button
            data-testid="inbox-binding-stop-btn"
            disabled={cancelPending || cancelingBindingId === binding.id}
            loading={cancelingBindingId === binding.id}
            onClick={() => onCancelBinding?.(binding.id)}
            size="xs"
            title={t("tasks.delegateStopBtn")}
            variant="destructive"
          >
            <StopIcon />
            <span>{t("tasks.delegateStopBtn")}</span>
          </Button>
        ) : null}
        {showRelease ? (
          <>
            <Badge size="sm" variant="warning">
              {t("threads.cancelRequested")}
            </Badge>
            {onReleaseBinding ? (
              <Button
                disabled={releasePending}
                onClick={() => onReleaseBinding(binding.id)}
                size="xs"
                title={t("threads.releaseThread")}
                variant="outline"
              >
                <span>{t("threads.releaseThread")}</span>
              </Button>
            ) : null}
          </>
        ) : null}
        {showRemove ? (
          <Button
            data-testid="inbox-binding-remove-btn"
            disabled={archivePending}
            onClick={() => onArchiveBinding(binding.id)}
            size="xs"
            title={t("common.remove")}
            variant="outline"
          >
            <TrashIcon />
            <span>{t("common.remove")}</span>
          </Button>
        ) : null}
      </div>
      {canOpenTarget && openTargetLabel ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            onClick={() => {
              const anchorOptions = resolveBindingDocumentOpenOptions(binding);
              if (targetDoc) {
                onOpenDocument(targetDoc.id, anchorOptions);
                return;
              }
              onOpenEntityTarget?.(binding.target, anchorOptions);
            }}
            size="xs"
            title={openTargetLabel}
            variant="ghost"
          >
            <ExternalLinkIcon />
            <span>{openTargetLabel}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function InboxBindingOutcomeView(props: InboxBindingOutcomeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { item, targetDoc } = props;
  const binding = item.binding;
  const isCompleted = item.kind === "completed";
  const isReadOnly = props.isReadOnly === true;
  const attentionReason = item.kind === "attention" ? item.attentionReason : null;
  const attentionText =
    attentionReason === "stalled"
      ? t("inbox.attentionStalled")
      : attentionReason === "stuck"
        ? t("inbox.attentionStuck")
        : attentionReason === "quiet"
          ? t("inbox.attentionQuiet")
          : null;
  const docTitle = targetDoc ? resolveDocumentDisplayTitle(targetDoc, t("common.untitled")) : binding.targetTitle ?? undefined;

  return (
    <InboxDetailShell
      headerLeft={
        <>
          <Button className="md:hidden" onClick={props.onBackToQueue} size="xs" variant="ghost">
            <ArrowLeftIcon />
            {t("inbox.backToQueue")}
          </Button>
          <Badge size="sm" variant={isCompleted ? "info" : item.kind === "failed" ? "destructive" : attentionText ? "warning" : "outline"}>
            {getInboxItemKindLabel(item, t)}
          </Badge>
          <span className="truncate text-sm font-medium text-foreground">
            {binding.title || binding.externalThreadId}
          </span>
        </>
      }
      headerRight={
        <InboxBindingOutcomeHeaderActions
          archivePending={props.archivePending}
          binding={binding}
          cancelPending={props.cancelPending ?? false}
          cancelingBindingId={props.cancelingBindingId}
          isCompleted={isCompleted}
          isReadOnly={isReadOnly}
          metaControls={props.metaControls}
          onArchiveBinding={props.onArchiveBinding}
          onCancelBinding={props.onCancelBinding}
          onOpenDocument={props.onOpenDocument}
          onOpenEntityTarget={props.onOpenEntityTarget}
          onReleaseBinding={props.onReleaseBinding}
          onRetryBinding={props.onRetryBinding}
          releasePending={props.releasePending ?? false}
          retryPending={props.retryPending}
          targetDoc={targetDoc}
        />
      }
    >
      <InboxBindingStatusCallout attentionText={attentionText} item={item} />

      <div className="flex flex-col gap-2.5 border-t border-[var(--inkade-divider)] pt-4" data-slot="inbox-binding-summary-card">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <HostBrandIcon className="size-3.5 shrink-0" kind={binding.adeKind} variant="color" />
            <span>{formatAdeKindLabel(binding.adeKind, t)}</span>
          </span>
          {docTitle ? (
            <span className="truncate font-medium text-muted-foreground">{docTitle}</span>
          ) : null}
        </div>
        <div className="text-sm leading-relaxed text-foreground">
          {binding.lastSummary ? (
            <InkadeRichText compact markdown={binding.lastSummary} />
          ) : (
            <p className="text-xs text-muted-foreground">
              {isCompleted ? t("inbox.completedSummaryEmpty") : t("inbox.failedSummaryEmpty")}
            </p>
          )}
        </div>
      </div>

      <InboxBindingActionsBar
        archivePending={props.archivePending}
        binding={binding}
        cancelPending={props.cancelPending ?? false}
        cancelingBindingId={props.cancelingBindingId}
        isCompleted={isCompleted}
        isReadOnly={isReadOnly}
        onArchiveBinding={props.onArchiveBinding}
        onCancelBinding={props.onCancelBinding}
        onOpenDocument={props.onOpenDocument}
        onOpenEntityTarget={props.onOpenEntityTarget}
        onReleaseBinding={props.onReleaseBinding}
        onRetryBinding={props.onRetryBinding}
        releasePending={props.releasePending ?? false}
        retryPending={props.retryPending}
        targetDoc={targetDoc}
      />

      <InboxBindingContextList
        binding={binding}
        documentTitle={docTitle}
        onOpenTarget={
          targetDoc || hasNavigableInboxEntityTarget(binding.target)
            ? () => {
                const anchorOptions = resolveBindingDocumentOpenOptions(binding);
                if (targetDoc) {
                  props.onOpenDocument(targetDoc.id, anchorOptions);
                  return;
                }
                props.onOpenEntityTarget?.(binding.target, anchorOptions);
              }
            : undefined
        }
      />

      {binding.progressSteps && binding.progressSteps.length > 0 ? (
        <AgentStepsLog defaultExpanded steps={binding.progressSteps} />
      ) : null}
    </InboxDetailShell>
  );
}
