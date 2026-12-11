"use client";

import type {
  AdeThreadBinding,
  BridgeSessionId,
  BridgeSessionRecord,
  EntityCommentId,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, HostBrandIcon } from "@inkade/ui";
import { AtSignIcon, CloseIcon, SendIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import {
  applyAgentMentionSelection,
  buildAgentMentionCandidates,
  buildStructuredCommentReplyPayload,
  detectAgentMentionTrigger,
  formatAgentMentionMarkdown,
  type AgentMentionCandidate,
  type StructuredCommentMentionOutput,
} from "./agent-mention.ts";
import type { MarginaliaReceiptSummary } from "./marginalia-helpers.ts";
import {
  AgentMentionInlineMenu,
  BridgeSessionPickerPopover,
  EntityCommentReplyThread,
  resolveEffectiveDispatchTarget,
} from "./MarginaliaReplyParts.tsx";
import { getMarginaliaSlots, type MarginaliaComposerSlotProps } from "./marginalia-slots.tsx";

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
  const [selectedMentionBindingId, setSelectedMentionBindingId] = useState<ThreadBindingId | null>(null);
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false);

  const mentionCandidates = useMemo(() => buildAgentMentionCandidates(bindings), [bindings]);
  const activeTrigger = useMemo(() => detectAgentMentionTrigger(replyDraft), [replyDraft]);
  const filteredMentionCandidates = useMemo(
    () => (activeTrigger ? buildAgentMentionCandidates(bindings, activeTrigger.query) : mentionCandidates),
    [activeTrigger, bindings, mentionCandidates],
  );
  const structuredPayload = useMemo(
    () => buildStructuredCommentReplyPayload({ bodyMarkdown: replyDraft, selectedBindingId: selectedMentionBindingId, bindings }),
    [bindings, replyDraft, selectedMentionBindingId],
  );
  const selectedMentionCandidate = useMemo(
    () =>
      structuredPayload.mentionBindingId
        ? mentionCandidates.find((c) => c.bindingId === structuredPayload.mentionBindingId) ?? null
        : null,
    [mentionCandidates, structuredPayload.mentionBindingId],
  );

  const showMentionMenu = (Boolean(activeTrigger) && mentionCandidates.length > 0) || mentionPickerOpen;
  const effectiveDispatchBindingId = resolveEffectiveDispatchTarget(structuredPayload, boundThread);

  const handleSelectMentionCandidate = (candidate: AgentMentionCandidate): void => {
    if (activeTrigger) {
      const applied = applyAgentMentionSelection({ draft: replyDraft, trigger: activeTrigger, candidate });
      onReplyDraftChange(applied.nextDraft);
      setSelectedMentionBindingId(applied.mentionBindingId);
    } else {
      const prefix = replyDraft && !replyDraft.endsWith(" ") ? `${replyDraft} ` : replyDraft;
      onReplyDraftChange(`${prefix}${formatAgentMentionMarkdown(candidate)} `);
      setSelectedMentionBindingId(candidate.bindingId);
    }
    setMentionPickerOpen(false);
  };

  const submitReply = (): void => {
    if (!replyDraft.trim() || !canAddComment) return;
    void onSubmitReply(structuredPayload)
      .then(() => {
        setSelectedMentionBindingId(null);
        setMentionPickerOpen(false);
      })
      .catch(() => {
        /* intentional-fallback: caller handles error feedback */
      });
  };

  return (
    <div className="mt-2 flex flex-col gap-1.5 border-t border-border/60 pt-2">
      <div
        onKeyDown={(event) => {
          if (!shouldSubmitOnKeyDown || !shouldSubmitOnKeyDown(event) || !replyDraft.trim() || !canAddComment) return;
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

      {showMentionMenu && (
        <AgentMentionInlineMenu
          candidates={filteredMentionCandidates}
          onSelectCandidate={handleSelectMentionCandidate}
        />
      )}

      {selectedMentionCandidate && (
        <div className="flex items-center gap-1" data-testid="marginalia-selected-agent-mention">
          <Badge size="sm" variant="info">
            <HostBrandIcon className="size-3" kind={selectedMentionCandidate.adeKind} variant="mono" />
            <span>@{selectedMentionCandidate.label}</span>
          </Badge>
          <button
            aria-label={t("editor.agentMentionClearAria")}
            className="inline-flex cursor-pointer items-center text-muted-foreground hover:text-foreground"
            onClick={() => setSelectedMentionBindingId(null)}
            type="button"
          >
            <CloseIcon className="size-3" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {canAddComment && (
            <Button disabled={!replyDraft.trim() || isReplying} loading={isReplying} onClick={submitReply} size="xs" type="button" variant="ghost">
              {t("reader.addReply")}
            </Button>
          )}
          {mentionCandidates.length > 0 && (
            <Button
              aria-expanded={mentionPickerOpen}
              data-testid="marginalia-mention-agent-trigger"
              onClick={() => setMentionPickerOpen((prev) => !prev)}
              size="xs"
              title={t("editor.agentMentionTriggerLabel")}
              type="button"
              variant={mentionPickerOpen ? "secondary" : "ghost"}
            >
              <AtSignIcon className="size-3" />
              <span>{t("editor.agentMentionButtonLabel")}</span>
            </Button>
          )}
        </div>

        {canSendToAgent &&
          (effectiveDispatchBindingId || onlineBridgeSessions.length === 0 ? (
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
