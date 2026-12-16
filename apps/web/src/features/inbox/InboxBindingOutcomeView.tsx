import {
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
import { Badge, Button, Card, cn, HostBrandIcon, InlineCallout } from "@inkade/ui";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  ClockIcon,
  ExternalLinkIcon,
  RotateCcwIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { AgentStepsLog } from "../agents/AgentStepsLog.tsx";
import { formatTimestamp } from "../shell/dates.ts";
import type { EntityActionSpec } from "../shell/entity-actions.ts";
import { EntityMoreActionsMenu } from "../shell/EntityContextMenu.tsx";
import { InboxBindingContextList } from "./InboxBindingContextList.tsx";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import { getInboxItemKindLabel } from "./inbox-kind-registry.ts";
import type { UnifiedInboxItem } from "./types.ts";

interface InboxBindingOutcomeViewProps {
  readonly item: Extract<UnifiedInboxItem, { kind: "completed" | "attention" | "failed" }>;
  readonly targetDoc: DocumentSummary | undefined;
  readonly metaControls: React.ReactNode;
  readonly retryPending: boolean;
  readonly archivePending: boolean;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenThreads: (conflictMode?: boolean) => void;
  readonly onRetryBinding: (bindingId: ThreadBindingId) => void;
  readonly onArchiveBinding: (bindingId: ThreadBindingId) => void;
}

function InboxBindingOutcomeHeaderActions({
  bindingId,
  isCompleted,
  targetDoc,
  metaControls,
  retryPending,
  archivePending,
  onOpenDocument,
  onOpenThreads,
  onRetryBinding,
  onArchiveBinding,
}: {
  readonly bindingId: ThreadBindingId;
  readonly isCompleted: boolean;
  readonly targetDoc: DocumentSummary | undefined;
  readonly metaControls: React.ReactNode;
  readonly retryPending: boolean;
  readonly archivePending: boolean;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenThreads: (conflictMode?: boolean) => void;
  readonly onRetryBinding: (bindingId: ThreadBindingId) => void;
  readonly onArchiveBinding: (bindingId: ThreadBindingId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const overflowItems: EntityActionSpec[] = [
    {
      kind: "item",
      id: "dismiss-alert",
      label: t("inbox.dismissAlert"),
      icon: <ArchiveIcon className="size-3.5" />,
      disabled: archivePending,
      onSelect: () => onArchiveBinding(bindingId),
    },
    ...(targetDoc
      ? [
          {
            kind: "item" as const,
            id: "open-doc",
            label: t("inbox.openDocForConflict"),
            icon: <ExternalLinkIcon className="size-3.5" />,
            onSelect: () => onOpenDocument(targetDoc.id),
          },
        ]
      : []),
    {
      kind: "item",
      id: "open-threads",
      label: t("inbox.openThreadsConsole"),
      icon: <ExternalLinkIcon className="size-3.5" />,
      onSelect: () => onOpenThreads(false),
    },
  ];
  return (
    <>
      {metaControls}
      <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-border/70 sm:inline-block" />
      {!isCompleted && (
        <Button
          aria-label={t("inbox.retryRun")}
          loading={retryPending}
          onClick={() => onRetryBinding(bindingId)}
          size="xs"
          title={t("inbox.retryRun")}
          variant="secondary"
        >
          <RotateCcwIcon />
          <span>{t("inbox.retryRun")}</span>
        </Button>
      )}
      <EntityMoreActionsMenu
        items={overflowItems}
        label={t("document.moreActionsAria")}
        size="icon-xs"
      />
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
    iconToneClass = "text-destructive";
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
  retryPending,
  archivePending,
  onRetryBinding,
  onArchiveBinding,
  onOpenDocument,
  onOpenThreads,
}: {
  readonly binding: AdeThreadBinding;
  readonly targetDoc: DocumentSummary | undefined;
  readonly isCompleted: boolean;
  readonly retryPending: boolean;
  readonly archivePending: boolean;
  readonly onRetryBinding: (bindingId: ThreadBindingId) => void;
  readonly onArchiveBinding: (bindingId: ThreadBindingId) => void;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenThreads: (conflictMode?: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Card
      className="flex-row flex-wrap items-center justify-between gap-2 bg-card/60 px-4 py-3"
      data-slot="inbox-binding-actions-bar"
    >
      <div className="flex flex-wrap items-center gap-2">
        {!isCompleted ? (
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
        <Button
          disabled={archivePending}
          onClick={() => onArchiveBinding(binding.id)}
          size="xs"
          title={t("inbox.dismissAlert")}
          variant="outline"
        >
          <ArchiveIcon />
          <span>{t("inbox.dismissAlert")}</span>
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {targetDoc ? (
          <Button
            onClick={() => onOpenDocument(targetDoc.id)}
            size="xs"
            title={t("inbox.openDocForConflict")}
            variant="ghost"
          >
            <ExternalLinkIcon />
            <span>{t("inbox.openDocForConflict")}</span>
          </Button>
        ) : null}
        <Button
          onClick={() => onOpenThreads(false)}
          size="xs"
          title={t("inbox.openThreadsConsole")}
          variant="ghost"
        >
          <ExternalLinkIcon />
          <span>{t("inbox.openThreadsConsole")}</span>
        </Button>
      </div>
    </Card>
  );
}

export function InboxBindingOutcomeView(props: InboxBindingOutcomeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { item, targetDoc } = props;
  const binding = item.binding;
  const isCompleted = item.kind === "completed";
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
          bindingId={binding.id}
          isCompleted={isCompleted}
          metaControls={props.metaControls}
          onArchiveBinding={props.onArchiveBinding}
          onOpenDocument={props.onOpenDocument}
          onOpenThreads={props.onOpenThreads}
          onRetryBinding={props.onRetryBinding}
          retryPending={props.retryPending}
          targetDoc={targetDoc}
        />
      }
    >
      <InboxBindingStatusCallout attentionText={attentionText} item={item} />

      <Card className="gap-2.5 p-4" data-slot="inbox-binding-summary-card">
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
      </Card>

      <InboxBindingActionsBar
        archivePending={props.archivePending}
        binding={binding}
        isCompleted={isCompleted}
        onArchiveBinding={props.onArchiveBinding}
        onOpenDocument={props.onOpenDocument}
        onOpenThreads={props.onOpenThreads}
        onRetryBinding={props.onRetryBinding}
        retryPending={props.retryPending}
        targetDoc={targetDoc}
      />

      <InboxBindingContextList binding={binding} documentTitle={docTitle} />

      {binding.progressSteps && binding.progressSteps.length > 0 ? (
        <AgentStepsLog defaultExpanded steps={binding.progressSteps} />
      ) : null}
    </InboxDetailShell>
  );
}
