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
import { Badge, Button, cn, Popover, PopoverPopup, PopoverTrigger } from "@inkade/ui";
import { BotIcon, SendIcon, UserIcon, UsersIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatCompactTimeHm } from "./editor-formatters.ts";
import { formatCompactWorkspacePath, type MarginaliaReceiptSummary } from "./marginalia-helpers.ts";
import {
  getMarginaliaSlots,
  type MarginaliaComposerSlotProps,
  type MarginaliaRichTextSlotProps,
} from "./marginalia-slots.tsx";

export function HighlightCommentThread({
  comments,
  RichTextSlot,
}: {
  readonly comments: readonly HighlightComment[];
  readonly RichTextSlot?: React.ComponentType<MarginaliaRichTextSlotProps> | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (comments.length === 0) return null;

  const MarkdownView = RichTextSlot ?? getMarginaliaSlots().RichText;

  return (
    <div className="mt-2 flex flex-col divide-y divide-border/50 border-t border-border/50 pt-1.5" data-testid="highlight-comment-list">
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
              "px-1.5 py-1.5 text-[11px]",
              comment.authorType === "agent"
                ? "bg-primary/[0.04] text-foreground"
                : comment.authorType === "collaborator"
                  ? "bg-amber-500/[0.06] text-foreground"
                  : "bg-muted/25 text-foreground",
            )}
            key={comment.id}
          >
            <div className="mb-0.5 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
                {comment.authorType === "agent" ? (
                  <BotIcon className="size-3 text-primary" />
                ) : comment.authorType === "collaborator" ? (
                  <UsersIcon className="size-3 text-amber-600 dark:text-amber-400" />
                ) : (
                  <UserIcon className="size-3" />
                )}
                <span>{authorLabel}</span>
              </span>
              <span className="tabular-nums">{formatCompactTimeHm(comment.createdAt)}</span>
            </div>
            <MarkdownView
              compact
              markdown={comment.bodyMarkdown}
            />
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
            <SendIcon className="size-3" />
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
  readonly ComposerSlot?: React.ComponentType<MarginaliaComposerSlotProps> | undefined;
  readonly onReplyDraftChange: (next: string) => void;
  readonly onSubmitReply: () => Promise<void>;
  /**
   * Host-owned send-key policy. When provided, the composer stops submitting on its own and the
   * host decides (e.g. `Enter` vs `⌘+Enter`) while this component still guards IME + IME resets.
   */
  readonly shouldSubmitOnKeyDown?: ((event: React.KeyboardEvent) => boolean) | undefined;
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
  ComposerSlot,
  onReplyDraftChange,
  onSubmitReply,
  shouldSubmitOnKeyDown,
  onSessionPickerOpenChange,
  onDispatchToAgent,
}: MarginaliaReplyComposerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const MarkdownComposer = ComposerSlot ?? getMarginaliaSlots().MarkdownComposer;
  const submitReply = (): void => {
    if (replyDraft.trim() && canAddComment) {
      void onSubmitReply();
    }
  };

  return (
    <div className="mt-2 flex flex-col gap-1.5 border-t border-border/60 pt-2">
      <div
        onKeyDown={(event) => {
          if (!shouldSubmitOnKeyDown || !shouldSubmitOnKeyDown(event)) return;
          if (!replyDraft.trim() || !canAddComment) return;
          event.preventDefault();
          submitReply();
        }}
      >
        <MarkdownComposer
          minRows={1}
          onChange={onReplyDraftChange}
          onSubmit={shouldSubmitOnKeyDown ? undefined : submitReply}
          placeholder={t("reader.commentReplyPlaceholder")}
          preset="inline"
          value={replyDraft}
          variant="borderless"
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {canAddComment && (
            <Button disabled={!replyDraft.trim() || isReplying} loading={isReplying} onClick={() => void onSubmitReply()} size="xs" type="button" variant="ghost">
              {t("reader.addReply")}
            </Button>
          )}
        </div>

        {canSendToAgent &&
          (boundThread || onlineBridgeSessions.length === 0 ? (
            <Button disabled={isSending} loading={isSending} onClick={() => void onDispatchToAgent(boundThread ? { bindingId: boundThread.id } : undefined)} size="xs" type="button" variant="secondary">
              <SendIcon className="size-3" />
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
