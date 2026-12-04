"use client";

import type {
  AdeThreadBinding,
  BridgeSessionId,
  BridgeSessionRecord,
  HighlightComment,
  HighlightId,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, Popover, PopoverPopup, PopoverTrigger, Textarea } from "@inkade/ui";
import { BotIcon } from "@solar-icons/react/linear/bot";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { UserIcon } from "@solar-icons/react/linear/user";
import { UsersGroupRoundedIcon } from "@solar-icons/react/linear/users-group-rounded";
import type React from "react";
import { formatCompactWorkspacePath, type MarginaliaReceiptSummary } from "./marginalia-helpers.ts";

export function renderInlineCommentMarkdown(text: string): React.ReactNode {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        <code className="break-all rounded bg-muted/85 px-1 py-0.5 font-mono text-[10.5px] text-foreground" key={idx}>
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return (
        <strong className="font-semibold text-foreground" key={idx}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function HighlightCommentThread({
  comments,
}: {
  readonly comments: readonly HighlightComment[];
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (comments.length === 0) return null;

  return (
    <div className="mt-2 flex flex-col gap-1.5 border-t border-border/60 pt-2" data-testid="highlight-comment-list">
      {comments.map((comment) => {
        const authorLabel =
          comment.authorType === "agent"
            ? comment.authorName || t("reader.authorAgent")
            : comment.authorType === "collaborator"
              ? comment.authorName || t("reader.authorCollaborator")
              : t("reader.authorOwner");
        return (
          <div
            className={cn(
              "rounded-md px-2 py-1.5 text-[11px]",
              comment.authorType === "agent"
                ? "bg-primary/8 text-foreground"
                : comment.authorType === "collaborator"
                  ? "bg-amber-500/10 text-foreground"
                  : "bg-muted/50 text-foreground",
            )}
            key={comment.id}
          >
            <div className="mb-0.5 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
                {comment.authorType === "agent" ? (
                  <BotIcon className="size-3 text-primary" />
                ) : comment.authorType === "collaborator" ? (
                  <UsersGroupRoundedIcon className="size-3 text-amber-600 dark:text-amber-400" />
                ) : (
                  <UserIcon className="size-3" />
                )}
                <span>{authorLabel}</span>
              </span>
              <span className="tabular-nums">{comment.createdAt.slice(11, 16)}</span>
            </div>
            <p className="min-w-0 whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
              {renderInlineCommentMarkdown(comment.bodyMarkdown)}
            </p>
          </div>
        );
      })}
    </div>
  );
}

function BridgeSessionPickerPopover({
  onlineBridgeSessions,
  sessionPickerOpen,
  isSending,
  onSessionPickerOpenChange,
  onDispatchToAgent,
}: {
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly sessionPickerOpen: boolean;
  readonly isSending: boolean;
  readonly onSessionPickerOpenChange: (open: boolean) => void;
  readonly onDispatchToAgent: (options?: {
    readonly bridgeSessionId?: BridgeSessionId | null | undefined;
    readonly bindingId?: ThreadBindingId | null | undefined;
  }) => Promise<void>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Popover onOpenChange={onSessionPickerOpenChange} open={sessionPickerOpen}>
      <PopoverTrigger
        render={
          <Button disabled={isSending} loading={isSending} size="xs" type="button" variant="secondary">
            <PlaneIcon className="size-3" />
            {isSending ? t("reader.sendingToAgent") : t("reader.sendToAgent")}
          </Button>
        }
      />
      <PopoverPopup align="end" className="w-72 bg-popover p-1.5 shadow-[var(--inkade-shadow-overlay)]" sideOffset={6}>
        <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">{t("reader.selectTargetSession")}</p>
        <div className="flex flex-col gap-0.5">
          {onlineBridgeSessions.map((session) => {
            const sessionTitle =
              session.harnessName.trim().toLowerCase() === session.adeKind.trim().toLowerCase()
                ? session.harnessName
                : `${session.harnessName} (${session.adeKind})`;
            return (
              <button
                className="flex w-full cursor-pointer flex-col rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                key={session.id}
                onClick={() => void onDispatchToAgent({ bridgeSessionId: session.id })}
                type="button"
              >
                <span className="font-medium text-foreground">{sessionTitle}</span>
                {session.workspacePath && (
                  <span className="truncate text-[10px] text-muted-foreground" title={session.workspacePath}>
                    {formatCompactWorkspacePath(session.workspacePath)}
                  </span>
                )}
              </button>
            );
          })}
          <button
            className="mt-1 flex w-full cursor-pointer items-center rounded-md border-t border-border/60 px-2 py-1.5 text-left text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onClick={() => void onDispatchToAgent()}
            type="button"
          >
            {t("reader.unownedQueueOption")}
          </button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export interface MarginaliaReplyComposerProps {
  readonly highlightId: HighlightId;
  readonly replyDraft: string;
  readonly boundThread: AdeThreadBinding | null;
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly sessionPickerOpen: boolean;
  readonly isReplying: boolean;
  readonly isSending: boolean;
  readonly receiptSummary: MarginaliaReceiptSummary | null;
  readonly canAddComment: boolean;
  readonly canSendToAgent: boolean;
  readonly onReplyDraftChange: (next: string) => void;
  readonly onSubmitReply: () => Promise<void>;
  readonly onSessionPickerOpenChange: (open: boolean) => void;
  readonly onDispatchToAgent: (options?: {
    readonly bridgeSessionId?: BridgeSessionId | null | undefined;
    readonly bindingId?: ThreadBindingId | null | undefined;
  }) => Promise<void>;
}

export function MarginaliaReplyComposer({
  replyDraft,
  boundThread,
  onlineBridgeSessions,
  sessionPickerOpen,
  isReplying,
  isSending,
  receiptSummary,
  canAddComment,
  canSendToAgent,
  onReplyDraftChange,
  onSubmitReply,
  onSessionPickerOpenChange,
  onDispatchToAgent,
}: MarginaliaReplyComposerProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="mt-2 flex flex-col gap-1.5 border-t border-border/60 pt-2">
      <Textarea
        className="min-h-12 text-xs"
        onChange={(e) => onReplyDraftChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void onSubmitReply();
          }
        }}
        placeholder={t("reader.commentReplyPlaceholder")}
        value={replyDraft}
      />
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {canAddComment && (
            <Button disabled={!replyDraft.trim() || isReplying} loading={isReplying} onClick={() => void onSubmitReply()} size="xs" type="button" variant="outline">
              {t("reader.addReply")}
            </Button>
          )}
        </div>

        {canSendToAgent &&
          (boundThread || onlineBridgeSessions.length === 0 ? (
            <Button disabled={isSending} loading={isSending} onClick={() => void onDispatchToAgent(boundThread ? { bindingId: boundThread.id } : undefined)} size="xs" type="button" variant="secondary">
              <PlaneIcon className="size-3" />
              {isSending ? t("reader.sendingToAgent") : t("reader.sendToAgent")}
            </Button>
          ) : (
            <BridgeSessionPickerPopover
              isSending={isSending}
              onDispatchToAgent={onDispatchToAgent}
              onSessionPickerOpenChange={onSessionPickerOpenChange}
              onlineBridgeSessions={onlineBridgeSessions}
              sessionPickerOpen={sessionPickerOpen}
            />
          ))}
      </div>

      {receiptSummary && (
        <div className="flex items-center gap-1" data-testid="highlight-delivery-receipt">
          <Badge size="sm" variant={receiptSummary.kind === "woke" ? "success" : receiptSummary.kind === "unowned" ? "warning" : "secondary"}>
            {receiptSummary.kind === "woke"
              ? t("reader.receiptWokeAgent", { target: receiptSummary.targetLabel ?? "Agent" })
              : receiptSummary.kind === "queued"
                ? t("reader.receiptQueued")
                : receiptSummary.kind === "unowned"
                  ? t("reader.receiptAwaitingClaim")
                  : t("reader.receiptSent")}
          </Badge>
        </div>
      )}
    </div>
  );
}
