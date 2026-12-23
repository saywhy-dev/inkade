"use client";

import type {
  AdeThreadBinding,
  BridgeSessionId,
  BridgeSessionRecord,
  EntityCommentId,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, isImeReactKeyEvent } from "@inkade/ui";
import { SendIcon } from "@inkade/ui/icons";
import type React from "react";
import { hasOnlineBridgeConsumer, type StructuredCommentMentionOutput } from "./agent-mention.ts";
import type { MarginaliaReceiptSummary } from "./marginalia-helpers.ts";
import {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
  BridgeSessionPickerPopover,
  EntityCommentReplyThread,
  resolveEffectiveDispatchTarget,
} from "./MarginaliaReplyParts.tsx";
import { getMarginaliaSlots, type MarginaliaComposerSlotProps } from "./marginalia-slots.tsx";
import { useAgentMentionComposer } from "./useAgentMentionComposer.ts";

export { EntityCommentReplyThread };

export interface MarginaliaReplyComposerProps {
  readonly commentId: EntityCommentId;
  readonly replyDraft: string;
  readonly boundThread: AdeThreadBinding | null;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly sessionPickerOpen: boolean;
  readonly isReplying: boolean;
  readonly isSending: boolean;
  readonly receiptSummary: MarginaliaReceiptSummary | null;
  readonly canAddComment: boolean;
  readonly canSendToAgent: boolean;
  readonly ComposerSlot?: React.ComponentType<MarginaliaComposerSlotProps> | undefined;
  readonly onReplyDraftChange: (next: string) => void;
  readonly onSubmitReply: (structured: StructuredCommentMentionOutput) => Promise<void>;
  readonly shouldSubmitOnKeyDown?: ((event: React.KeyboardEvent) => boolean) | undefined;
  readonly onSessionPickerOpenChange: (open: boolean) => void;
  readonly onDispatchToAgent: (options?: {
    readonly bridgeSessionId?: BridgeSessionId | null | undefined;
    readonly bindingId?: ThreadBindingId | null | undefined;
    readonly mentionBindingId?: ThreadBindingId | null | undefined;
  }) => Promise<void>;
}

const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];

export function MarginaliaReplyComposer({
  replyDraft,
  boundThread,
  bindings = EMPTY_BINDINGS,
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
  const {
    mentionCandidates,
    filteredMentionCandidates,
    selectedMentionCandidate,
    structuredPayload,
    mentionPickerOpen,
    setMentionPickerOpen,
    showMentionMenu,
    hasAgentSurface,
    handleSelectMentionCandidate,
    clearMentionSelection,
  } = useAgentMentionComposer({
    draft: replyDraft,
    onDraftChange: onReplyDraftChange,
    bindings,
    onlineBridgeSessions,
  });

  const effectiveDispatchBindingId = resolveEffectiveDispatchTarget(structuredPayload, boundThread);
  const hasAnyOnlineBridge = hasOnlineBridgeConsumer(onlineBridgeSessions);
  const hasOnlineDirectDispatch = Boolean(
    effectiveDispatchBindingId &&
      (structuredPayload.mentionBindingId === effectiveDispatchBindingId ||
        (boundThread?.id === effectiveDispatchBindingId &&
          hasOnlineBridgeConsumer(onlineBridgeSessions, boundThread))),
  );
  const replyPlaceholder = hasAgentSurface
    ? t("reader.commentReplyPlaceholder")
    : t("mobile.tasks.commentReplyPlaceholder");

  const submitReply = (): void => {
    if (!replyDraft.trim() || !canAddComment) return;
    void onSubmitReply(structuredPayload)
      .then(() => {
        clearMentionSelection();
      })
      .catch(() => {
        /* intentional-fallback: caller handles error feedback */
      });
  };

  return (
    <div className="mt-2 flex flex-col gap-1.5 border-t border-border/60 pt-2">
      <div
        onKeyDown={(event) => {
          if (isImeReactKeyEvent(event)) return;
          if (!shouldSubmitOnKeyDown || !shouldSubmitOnKeyDown(event) || !replyDraft.trim() || !canAddComment) return;
          event.preventDefault();
          submitReply();
        }}
      >
        <MarkdownComposer
          minRows={1}
          onChange={onReplyDraftChange}
          onSubmit={shouldSubmitOnKeyDown ? undefined : submitReply}
          placeholder={replyPlaceholder}
          preset="inline"
          value={replyDraft}
          variant="borderless"
        />
      </div>

      {showMentionMenu && (
        <AgentMentionInlineMenu
          candidates={filteredMentionCandidates}
          onSelectCandidate={handleSelectMentionCandidate}
        />
      )}

      {selectedMentionCandidate && (
        <AgentMentionSelectedPill
          candidate={selectedMentionCandidate}
          onClear={clearMentionSelection}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {canAddComment && (
            <Button disabled={!replyDraft.trim() || isReplying} loading={isReplying} onClick={submitReply} size="xs" type="button" variant="ghost">
              {t("reader.addReply")}
            </Button>
          )}
          {mentionCandidates.length > 0 && (
            <AgentMentionPickerTriggerButton
              onToggle={() => setMentionPickerOpen((prev) => !prev)}
              open={mentionPickerOpen}
            />
          )}
        </div>

        {canSendToAgent &&
          hasAnyOnlineBridge &&
          (hasOnlineDirectDispatch ? (
            <Button
              disabled={isSending}
              loading={isSending}
              onClick={() =>
                void onDispatchToAgent(
                  effectiveDispatchBindingId
                    ? {
                        bindingId: effectiveDispatchBindingId,
                        ...(structuredPayload.mentionBindingId ? { mentionBindingId: structuredPayload.mentionBindingId } : {}),
                      }
                    : undefined,
                )
              }
              size="xs"
              type="button"
              variant="secondary"
            >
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
