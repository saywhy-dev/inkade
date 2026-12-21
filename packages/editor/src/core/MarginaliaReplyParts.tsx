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
  SelectPopoverList,
} from "@inkade/ui";
import { AtSignIcon, BotIcon, CloseIcon, SendIcon, UserIcon, UsersIcon } from "@inkade/ui/icons";
import type React from "react";
import { getAdeStatusLabel } from "./ade-status.ts";
import type { AgentMentionCandidate } from "./agent-mention.ts";
import { formatCompactTimeHm } from "./editor-formatters.ts";
import { formatCompactWorkspacePath } from "./marginalia-helpers.ts";
import {
  getMarginaliaSlots,
  type MarginaliaRichTextSlotProps,
} from "./marginalia-slots.tsx";
import { COMMENT_AUTHOR_TYPES } from "@inkade/core/pure";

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
          reply.authorType === COMMENT_AUTHOR_TYPES.byKey.Agent
            ? reply.authorName || t("reader.authorAgent")
            : reply.authorType === COMMENT_AUTHOR_TYPES.byKey.Collaborator
              ? reply.authorName || t("reader.authorCollaborator")
              : t("reader.authorOwner");
        return (
          <div
            className={cn(
              "px-1.5 py-1.5 text-[11px]",
              reply.authorType === COMMENT_AUTHOR_TYPES.byKey.Agent
                ? "bg-primary/[0.04] text-foreground"
                : reply.authorType === COMMENT_AUTHOR_TYPES.byKey.Collaborator
                  ? "bg-amber-500/[0.06] text-foreground"
                  : "bg-muted/25 text-foreground",
            )}
            key={reply.id}
          >
            <div className="mb-0.5 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
                {reply.authorType === COMMENT_AUTHOR_TYPES.byKey.Agent ? (
                  <BotIcon className="size-3 text-primary" />
                ) : reply.authorType === COMMENT_AUTHOR_TYPES.byKey.Collaborator ? (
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
  testId = "marginalia-agent-mention-menu",
  optionTestIdPrefix = "marginalia-agent-mention-option",
}: {
  readonly candidates: readonly AgentMentionCandidate[];
  readonly onSelectCandidate: (candidate: AgentMentionCandidate) => void;
  readonly testId?: string | undefined;
  readonly optionTestIdPrefix?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SelectPopoverList
      ariaLabel={t("editor.agentMentionTriggerLabel")}
      className="rounded-md border border-border bg-popover p-1 shadow-[var(--inkade-shadow-overlay)]"
      emptyLabel={t("editor.agentMentionNoActive")}
      onSelect={(opt) => {
        const candidate = candidates.find((c) => c.bindingId === opt.value);
        if (candidate) onSelectCandidate(candidate);
      }}
      options={candidates.map((candidate) => ({
        value: candidate.bindingId,
        label: candidate.label,
        leading: <HostBrandIcon className="size-3.5 shrink-0" kind={candidate.adeKind} variant="mono" />,
        trailing: (
          <Badge size="sm" variant="outline">
            {getAdeStatusLabel(candidate.status, t)}
          </Badge>
        ),
        testId: `${optionTestIdPrefix}-${candidate.bindingId}`,
      }))}
      overlay
      scrollable={false}
      showCheckIcon={false}
      testId={testId}
      title={t("editor.agentMentionTriggerLabel")}
    />
  );
}

export function AgentMentionSelectedPill({
  candidate,
  onClear,
  testId = "marginalia-selected-agent-mention",
}: {
  readonly candidate: AgentMentionCandidate;
  readonly onClear: () => void;
  readonly testId?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center gap-1" data-testid={testId}>
      <Badge size="sm" variant="info">
        <HostBrandIcon className="size-3" kind={candidate.adeKind} variant="mono" />
        <span>@{candidate.label}</span>
      </Badge>
      <Button
        aria-label={t("editor.agentMentionClearAria")}
        onClick={onClear}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <CloseIcon />
      </Button>
    </div>
  );
}

export function AgentMentionPickerTriggerButton({
  open,
  onToggle,
  testId = "marginalia-mention-agent-trigger",
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly testId?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Button
      aria-expanded={open}
      data-testid={testId}
      onClick={onToggle}
      size="xs"
      title={t("editor.agentMentionTriggerLabel")}
      type="button"
      variant={open ? "secondary" : "ghost"}
    >
      <AtSignIcon className="size-3" />
      <span>{t("editor.agentMentionButtonLabel")}</span>
    </Button>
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
        <SelectPopoverList
          footer={
            <div className="mt-1 border-t border-border/60 pt-1">
              <button
                className="flex w-full cursor-pointer items-center rounded-md px-2 py-1.5 text-left text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => void onDispatchToAgent()}
                type="button"
              >
                {t("reader.unownedQueueOption")}
              </button>
            </div>
          }
          onSelect={(opt) => void onDispatchToAgent({ bridgeSessionId: opt.value })}
          options={onlineBridgeSessions.map((session) => ({
            value: session.id,
            label:
              session.harnessName.trim().toLowerCase() === session.adeKind.trim().toLowerCase()
                ? session.harnessName
                : `${session.harnessName} (${session.adeKind})`,
            description: session.workspacePath ? formatCompactWorkspacePath(session.workspacePath) : undefined,
          }))}
          scrollable={false}
          showCheckIcon={false}
          title={t("reader.selectTargetSession")}
        />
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
