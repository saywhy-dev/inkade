import type {
  AdeThreadBinding,
  AgentApprovalDecision,
  DocumentId,
  DocumentSummary,
  ThreadBindingId,
} from "@inkade/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button } from "@inkade/ui";
import { ArrowLeftIcon, ExternalLinkIcon, StopIcon } from "@inkade/ui/icons";
import type React from "react";
import { ApprovalCard } from "../agents/ApprovalCard.tsx";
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
import type { UnifiedInboxItem } from "./types.ts";
import { CORE_ENTITY_TYPES, HUMAN_DECISION_URGENCIES } from "@inkade/core";

function InboxBlockingActionCard({
  bindingId,
  canOpenTarget,
  openTargetLabel,
  showStop,
  showRelease,
  cancelPending,
  cancelingBindingId,
  releasePending,
  onOpenTarget,
  onCancelBinding,
  onReleaseBinding,
}: {
  readonly bindingId: ThreadBindingId;
  readonly canOpenTarget: boolean;
  readonly openTargetLabel: string;
  readonly showStop: boolean;
  readonly showRelease: boolean;
  readonly cancelPending: boolean;
  readonly cancelingBindingId?: ThreadBindingId | undefined;
  readonly releasePending: boolean;
  readonly onOpenTarget: () => void;
  readonly onCancelBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onReleaseBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!canOpenTarget && !showStop && !showRelease) return null;
  return (
    <div className="flex flex-row flex-wrap items-center gap-2 border-t border-[var(--inkade-divider)] pt-3">
      {canOpenTarget ? (
        <Button onClick={onOpenTarget} size="xs" title={openTargetLabel} variant="outline">
          <ExternalLinkIcon />
          <span>{openTargetLabel}</span>
        </Button>
      ) : null}
      {showStop && onCancelBinding ? (
        <Button
          data-testid="inbox-blocking-stop-btn"
          disabled={cancelPending || cancelingBindingId === bindingId}
          loading={cancelingBindingId === bindingId}
          onClick={() => onCancelBinding(bindingId)}
          size="xs"
          title={t("tasks.delegateStopBtn")}
          variant="destructive"
        >
          <StopIcon />
          <span>{t("tasks.delegateStopBtn")}</span>
        </Button>
      ) : null}
      {showRelease && onReleaseBinding ? (
        <Button
          disabled={releasePending}
          onClick={() => onReleaseBinding(bindingId)}
          size="xs"
          variant="outline"
        >
          <span>{t("threads.releaseThread")}</span>
        </Button>
      ) : null}
    </div>
  );
}

export function InboxBlockingQuestionView({
  item,
  targetDoc,
  metaControls,
  isReadOnly = false,
  approvePending,
  cancelPending = false,
  cancelingBindingId,
  releasePending = false,
  onBackToQueue,
  onOpenDocument,
  onOpenEntityTarget,
  onApprove,
  onUndoApproval,
  onCancelBinding,
  onReleaseBinding,
}: {
  readonly item: Extract<UnifiedInboxItem, { kind: "blocking_question" }>;
  readonly targetDoc: DocumentSummary | undefined;
  readonly metaControls: React.ReactNode;
  readonly isReadOnly?: boolean | undefined;
  readonly approvePending: boolean;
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
  readonly onApprove: (vars: {
    readonly bindingId: ThreadBindingId;
    readonly approvalId?: string | undefined;
    readonly decision: AgentApprovalDecision;
    readonly note?: string | undefined;
  }) => Promise<unknown>;
  readonly onUndoApproval: (binding: AdeThreadBinding) => Promise<unknown>;
  readonly onCancelBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onReleaseBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const binding = item.binding;
  const approval = binding.pendingApproval;
  const isActive = isActiveThreadStatus(binding.status);
  const canOpenTarget =
    Boolean(targetDoc) ||
    Boolean(onOpenEntityTarget && hasNavigableInboxEntityTarget(binding.target));
  const openTargetLabel = targetDoc
    ? t("inbox.openDocForConflict")
    : binding.target.entityType === CORE_ENTITY_TYPES.byKey.Task
      ? t("agentControl.threadsOpenTask")
      : t("agentControl.threadsOpenProject");
  const handleOpenTarget = () => {
    const anchorOptions = resolveBindingDocumentOpenOptions(binding);
    if (targetDoc) {
      onOpenDocument(targetDoc.id, anchorOptions);
      return;
    }
    onOpenEntityTarget?.(binding.target, anchorOptions);
  };
  const showStop = !isReadOnly && isActive && !binding.cancelRequestedAt && Boolean(onCancelBinding);
  const showRelease = !isReadOnly && isActive && Boolean(binding.cancelRequestedAt) && Boolean(onReleaseBinding);

  const overflowItems: EntityActionSpec[] = [
    ...(canOpenTarget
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
    ...(showStop && onCancelBinding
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
  ];

  return (
    <InboxDetailShell
      headerLeft={
        <>
          <Button className="md:hidden" onClick={onBackToQueue} size="xs" variant="ghost">
            <ArrowLeftIcon />
            {t("inbox.backToQueue")}
          </Button>
          <Badge size="sm" variant={approval?.urgency === HUMAN_DECISION_URGENCIES.byKey.High ? "error" : "warning"}>
            {t("inbox.kindBlockingQuestion")}
          </Badge>
          <span className="truncate text-sm font-medium text-foreground">{binding.title}</span>
        </>
      }
      headerRight={
        <>
          {metaControls}
          {metaControls && overflowItems.length > 0 ? (
            <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-border/70 sm:inline-block" />
          ) : null}
          {overflowItems.length > 0 ? (
            <EntityMoreActionsMenu
              items={overflowItems}
              label={t("document.moreActionsAria")}
              size="icon-xs"
            />
          ) : null}
        </>
      }
    >
      {approval && !isReadOnly ? (
        <ApprovalCard
          adeKind={binding.adeKind}
          approval={approval}
          createdAt={binding.createdAt}
          onDecision={(decision, note) =>
            onApprove({ bindingId: binding.id, approvalId: approval.id, decision, note })
          }
          onUndo={() => onUndoApproval(binding)}
          pending={approvePending}
          title={binding.title}
        />
      ) : approval ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-4 text-xs">
          <span className="font-medium text-foreground">{approval.question || approval.action}</span>
          {approval.context ? (
            <p className="text-muted-foreground">{approval.context}</p>
          ) : null}
        </div>
      ) : null}
      {binding.lastSummary && (
        <div className="border-t border-[var(--inkade-divider)] pt-3 text-xs leading-relaxed text-muted-foreground">
          <InkadeRichText compact markdown={binding.lastSummary} />
        </div>
      )}
      <InboxBlockingActionCard
        bindingId={binding.id}
        cancelingBindingId={cancelingBindingId}
        cancelPending={cancelPending}
        canOpenTarget={canOpenTarget}
        onCancelBinding={onCancelBinding}
        onOpenTarget={handleOpenTarget}
        onReleaseBinding={onReleaseBinding}
        openTargetLabel={openTargetLabel}
        releasePending={releasePending}
        showRelease={showRelease}
        showStop={showStop}
      />
      <InboxBindingContextList
        binding={binding}
        documentTitle={targetDoc?.title ?? binding.targetTitle ?? undefined}
        onOpenTarget={canOpenTarget ? handleOpenTarget : undefined}
      />
    </InboxDetailShell>
  );
}
