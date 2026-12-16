import type {
  AdeThreadBinding,
  AgentApprovalDecision,
  DocumentId,
  DocumentSummary,
  ThreadBindingId,
} from "@inkade/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card } from "@inkade/ui";
import { ArrowLeftIcon, ExternalLinkIcon } from "@inkade/ui/icons";
import type React from "react";
import { ApprovalCard } from "../agents/ApprovalCard.tsx";
import type { EntityActionSpec } from "../shell/entity-actions.ts";
import { EntityMoreActionsMenu } from "../shell/EntityContextMenu.tsx";
import { InboxBindingContextList } from "./InboxBindingContextList.tsx";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import type { UnifiedInboxItem } from "./types.ts";

export function InboxBlockingQuestionView({
  item,
  targetDoc,
  metaControls,
  approvePending,
  onBackToQueue,
  onOpenDocument,
  onOpenThreads,
  onApprove,
  onUndoApproval,
}: {
  readonly item: Extract<UnifiedInboxItem, { kind: "blocking_question" }>;
  readonly targetDoc: DocumentSummary | undefined;
  readonly metaControls: React.ReactNode;
  readonly approvePending: boolean;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenThreads: (conflictMode?: boolean) => void;
  readonly onApprove: (vars: {
    readonly bindingId: ThreadBindingId;
    readonly approvalId?: string | undefined;
    readonly decision: AgentApprovalDecision;
    readonly note?: string | undefined;
  }) => Promise<unknown>;
  readonly onUndoApproval: (binding: AdeThreadBinding) => Promise<unknown>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const binding = item.binding;
  const approval = binding.pendingApproval;

  const overflowItems: EntityActionSpec[] = [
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
    <InboxDetailShell
      headerLeft={
        <>
          <Button className="md:hidden" onClick={onBackToQueue} size="xs" variant="ghost">
            <ArrowLeftIcon />
            {t("inbox.backToQueue")}
          </Button>
          <Badge size="sm" variant={approval?.urgency === "high" ? "error" : "warning"}>
            {t("inbox.kindBlockingQuestion")}
          </Badge>
          <span className="truncate text-sm font-medium text-foreground">{binding.title}</span>
        </>
      }
      headerRight={
        <>
          {metaControls}
          <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-border/70 sm:inline-block" />
          <EntityMoreActionsMenu
            items={overflowItems}
            label={t("document.moreActionsAria")}
            size="icon-xs"
          />
        </>
      }
    >
      {approval ? (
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
      ) : null}
      {binding.lastSummary && (
        <Card className="gap-0 p-3.5 text-xs leading-relaxed text-muted-foreground">
          <InkadeRichText compact markdown={binding.lastSummary} />
        </Card>
      )}
      <Card className="flex-row flex-wrap items-center gap-2 bg-card/60 px-4 py-3">
        {targetDoc ? (
          <Button
            onClick={() => onOpenDocument(targetDoc.id)}
            size="xs"
            title={t("inbox.openDocForConflict")}
            variant="outline"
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
      </Card>
      <InboxBindingContextList binding={binding} documentTitle={targetDoc?.title ?? binding.targetTitle ?? undefined} />
    </InboxDetailShell>
  );
}
