"use client";

import type {
  AdeThreadBinding,
  BridgeSessionId,
  BridgeSessionRecord,
  EntityCommentRecord,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  HostBrandIcon,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { BotIcon, SendIcon, UserIcon, UsersIcon } from "@inkade/ui/icons";
import type React from "react";
import { getAdeStatusLabel } from "./ade-status.ts";
import type { AgentMentionCandidate } from "./agent-mention.ts";
import { formatCompactTimeHm } from "./editor-formatters.ts";
import { formatCompactWorkspacePath } from "./marginalia-helpers.ts";
import {
  getMarginaliaSlots,
  type MarginaliaRichTextSlotProps,
} from "./marginalia-slots.tsx";

export function EntityCommentReplyThread({
  replies,
  RichTextSlot,
}: {
  readonly replies: readonly EntityCommentRecord[];
  readonly RichTextSlot?: React.ComponentType<MarginaliaRichTextSlotProps> | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const visibleReplies = replies.filter((r) => r.deletedAt === null);
  if (visibleReplies.length === 0) return null;

  const MarkdownView = RichTextSlot ?? getMarginaliaSlots().RichText;

  return (
    <div className="mt-2 flex flex-col divide-y divide-border/50 border-t border-border/50 pt-1.5" data-testid="highlight-comment-list">
      {visibleReplies.map((reply) => {
        const authorLabel =
          reply.authorType === "agent"
            ? reply.authorName || t("reader.authorAgent")
            : reply.authorType === "collaborator"
              ? reply.authorName || t("reader.authorCollaborator")
              : t("reader.authorOwner");
        return (
          <div
            className={cn(
              "px-1.5 py-1.5 text-[11px]",
              reply.authorType === "agent"
                ? "bg-primary/[0.04] text-foreground"
                : reply.authorType === "collaborator"
                  ? "bg-amber-500/[0.06] text-foreground"
                  : "bg-muted/25 text-foreground",
            )}
            key={reply.id}
          >
            <div className="mb-0.5 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
                {reply.authorType === "agent" ? (
                  <BotIcon className="size-3 text-primary" />
                ) : reply.authorType === "collaborator" ? (
                  <UsersIcon className="size-3 text-amber-600 dark:text-amber-400" />
                ) : (
                  <UserIcon className="size-3" />
                )}
                <span>{authorLabel}</span>
              </span>
              <span className="tabular-nums">{formatCompactTimeHm(reply.createdAt)}</span>
            </div>
            <MarkdownView
              compact
              markdown={reply.bodyMarkdown}
            />
          </div>
        );
      })}
    </div>
  );
}

export function AgentMentionInlineMenu({
  candidates,
  onSelectCandidate,
}: {
  readonly candidates: readonly AgentMentionCandidate[];
  readonly onSelectCandidate: (candidate: AgentMentionCandidate) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex flex-col gap-0.5 rounded-md border border-border bg-popover p-1 shadow-[var(--inkade-shadow-overlay)]"
      data-testid="marginalia-agent-mention-menu"
      role="listbox"
    >
      <p className="px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {t("editor.agentMentionTriggerLabel")}
      </p>
      {candidates.length === 0 ? (
        <p className="px-2 py-1 text-[11px] text-muted-foreground">
          {t("editor.agentMentionNoActive")}
        </p>
      ) : (
        candidates.map((candidate) => (
          <button
            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-xs transition-colors hover:bg-accent"
            data-testid={`marginalia-agent-mention-option-${candidate.bindingId}`}
            key={candidate.bindingId}
            onClick={() => onSelectCandidate(candidate)}
            type="button"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <HostBrandIcon className="size-3.5 shrink-0" kind={candidate.adeKind} variant="mono" />
              <span className="truncate font-medium text-foreground">{candidate.label}</span>
            </span>
            <Badge size="sm" variant="outline">
              {getAdeStatusLabel(candidate.status, t)}
            </Badge>
          </button>
        ))
      )}
    </div>
  );
}

export function BridgeSessionPickerPopover({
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

export function resolveEffectiveDispatchTarget(
  structured: { readonly mentionBindingId?: ThreadBindingId | undefined },
  boundThread: AdeThreadBinding | null,
): ThreadBindingId | undefined {
  return structured.mentionBindingId ?? boundThread?.id;
}
