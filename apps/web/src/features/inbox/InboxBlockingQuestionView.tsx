import type {
  AdeThreadBinding,
  AgentApprovalDecision,
  DocumentId,
  DocumentSummary,
  ThreadBindingId,
} from "@inkade/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Menu, MenuItem, MenuPopup, MenuTrigger } from "@inkade/ui";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { ApprovalCard } from "../agents/ApprovalCard.tsx";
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
          <Menu>
            <MenuTrigger
              render={
                <Button aria-label={t("document.moreActionsAria")} size="icon-xs" variant="ghost" />
              }
            >
              <MenuDotsIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {targetDoc && (
                <MenuItem onClick={() => onOpenDocument(targetDoc.id)}>
                  <SquareTopDownIcon />
                  <span>{t("inbox.openDocForConflict")}</span>
                </MenuItem>
              )}
              <MenuItem onClick={() => onOpenThreads(false)}>
                <SquareTopDownIcon />
                <span>{t("inbox.openThreadsConsole")}</span>
              </MenuItem>
            </MenuPopup>
          </Menu>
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
        <div className="rounded-lg border border-border/70 bg-card p-3.5 text-xs leading-relaxed text-muted-foreground">
          <InkadeRichText compact markdown={binding.lastSummary} />
        </div>
      )}
    </InboxDetailShell>
  );
}
