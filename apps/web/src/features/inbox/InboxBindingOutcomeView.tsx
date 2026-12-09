import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type ThreadBindingId,
} from "@inkade/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Menu, MenuItem, MenuPopup, MenuTrigger } from "@inkade/ui";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  RotateCcwIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { AgentStepsLog } from "../agents/AgentStepsLog.tsx";
import { formatTimestamp } from "../shell/dates.ts";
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
  return (
    <>
      {metaControls}
      <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-border/70 sm:inline-block" />
      {!isCompleted && (
        <Button loading={retryPending} onClick={() => onRetryBinding(bindingId)} size="xs" variant="secondary">
          <RotateCcwIcon />
          <span>{t("inbox.retryRun")}</span>
        </Button>
      )}
      <Menu>
        <MenuTrigger render={<Button aria-label={t("document.moreActionsAria")} size="icon-xs" variant="ghost" />}>
          <MoreHorizontalIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem disabled={archivePending} onClick={() => onArchiveBinding(bindingId)}>
            <ArchiveIcon />
            <span>{t("inbox.dismissAlert")}</span>
          </MenuItem>
          {targetDoc && (
            <MenuItem onClick={() => onOpenDocument(targetDoc.id)}>
              <ExternalLinkIcon />
              <span>{t("inbox.openDocForConflict")}</span>
            </MenuItem>
          )}
          <MenuItem onClick={() => onOpenThreads(false)}>
            <ExternalLinkIcon />
            <span>{t("inbox.openThreadsConsole")}</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </>
  );
}

export function InboxBindingOutcomeView(props: InboxBindingOutcomeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { item, targetDoc } = props;
  const binding = item.binding;
  const isCompleted = item.kind === "completed";
  const evidence = item.kind === "completed" ? item.evidence : null;
  const attentionReason = item.kind === "attention" ? item.attentionReason : null;
  const attentionText =
    attentionReason === "stalled"
      ? t("inbox.attentionStalled")
      : attentionReason === "stuck"
        ? t("inbox.attentionStuck")
        : attentionReason === "quiet"
          ? t("inbox.attentionQuiet")
          : null;

  return (
    <InboxDetailShell
      headerLeft={
        <>
          <Button className="md:hidden" onClick={props.onBackToQueue} size="xs" variant="ghost">
            <ArrowLeftIcon />
            {t("inbox.backToQueue")}
          </Button>
          <Badge size="sm" variant={isCompleted ? "info" : attentionText ? "warning" : "outline"}>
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
      {isCompleted ? (
        <div
          className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card p-4"
          data-slot="inbox-completion-evidence"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="uppercase">{binding.adeKind}</span>
            {targetDoc && <span>{resolveDocumentDisplayTitle(targetDoc, t("common.untitled"))}</span>}
          </div>
          <div className="text-sm text-foreground">
            {binding.lastSummary ? <InkadeRichText compact markdown={binding.lastSummary} /> : t("inbox.completedSummaryEmpty")}
          </div>
          <p className="text-xs text-muted-foreground">
            {evidence
              ? t("inbox.completionEvidence", { time: formatTimestamp(evidence.at, { variant: "local-short" }) })
              : t("inbox.completionClaimed")}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="uppercase">{binding.adeKind}</span>
            {targetDoc && <span>{resolveDocumentDisplayTitle(targetDoc, t("common.untitled"))}</span>}
          </div>
          {attentionText && <p className="text-sm text-foreground">{attentionText}</p>}
          {binding.lastSummary && (
            <InkadeRichText className="text-xs text-muted-foreground" compact markdown={binding.lastSummary} />
          )}
        </div>
      )}
      {binding.progressSteps && binding.progressSteps.length > 0 && (
        <AgentStepsLog defaultExpanded steps={binding.progressSteps} />
      )}
    </InboxDetailShell>
  );
}
