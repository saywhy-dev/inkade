"use client";

import type { AdeThreadBinding, AgentSteeringMode, ThreadBindingId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Input, ThinkingIndicator } from "@inkade/ui";
import { SendAltIcon } from "@inkade/ui/icons";
import type React from "react";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../lib/send-key.ts";
import { AGENT_STEERING_MODES } from "@inkade/core";

export interface ThreadSteeringBarProps {
  readonly binding: AdeThreadBinding;
  readonly draft: string;
  readonly mode: AgentSteeringMode;
  readonly pending?: boolean | undefined;
  readonly variant?: "stacked" | "inline" | undefined;
  readonly showThinkingIndicator?: boolean | undefined;
  readonly showQueuePreview?: boolean | undefined;
  readonly onDraftChange: (text: string) => void;
  readonly onToggleMode: () => void;
  readonly onSubmit: (payload: {
    readonly bindingId: ThreadBindingId;
    readonly text: string;
    readonly mode: AgentSteeringMode;
  }) => void;
}

/**
 * Shared live steering composer bar for running `AdeThreadBinding` sessions
 * used by both `DailyPendingAdeSection` and `InboxThreadDetail`.
 */
export function ThreadSteeringBar({
  binding,
  draft,
  mode,
  pending = false,
  variant = "stacked",
  showThinkingIndicator = variant === "stacked",
  showQueuePreview = variant === "stacked",
  onDraftChange,
  onToggleMode,
  onSubmit,
}: ThreadSteeringBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sendMessageKey = useSendMessageKey();
  const trimmedDraft = draft.trim();
  const submit = (): void => {
    if (!trimmedDraft || pending) return;
    onSubmit({
      bindingId: binding.id,
      text: trimmedDraft,
      mode,
    });
  };

  const modeToggleButton = (
    <Button
      onClick={onToggleMode}
      size={variant === "inline" ? "sm" : "xs"}
      type="button"
      variant="outline"
    >
      {mode === AGENT_STEERING_MODES.byKey.Interrupt
        ? t("agentControl.steeringInterruptMode")
        : t("agentControl.steeringQueueMode")}
    </Button>
  );

  const steeringInput = (
    <Input
      className="flex-1 text-xs"
      onChange={(event) => onDraftChange(event.target.value)}
      onKeyDown={(event) => {
        // Confirming a pinyin candidate with Enter must not send a truncated steering note.
        if (!shouldSubmitWithSendKey(event, sendMessageKey)) return;
        event.preventDefault();
        submit();
      }}
      placeholder={t("agentControl.steeringPlaceholder")}
      size="sm"
      value={draft}
    />
  );

  const sendButton = (
    <Button
      aria-label={t("agentControl.steeringSend")}
      disabled={!trimmedDraft || pending}
      onClick={submit}
      size="icon-sm"
      type="button"
    >
      <SendAltIcon className="size-3.5" />
    </Button>
  );

  if (variant === "inline") {
    return (
      <div className="flex items-center gap-1.5 pt-1">
        {modeToggleButton}
        {steeringInput}
        {sendButton}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 pt-1.5">
      {(showThinkingIndicator || variant === "stacked") && (
        <div className="flex items-center justify-between gap-1.5">
          {showThinkingIndicator ? (
            <ThinkingIndicator
              showTimer
              size="sm"
              startedAt={binding.runningSince ?? binding.lastSyncedAt}
            />
          ) : (
            <span />
          )}
          {modeToggleButton}
        </div>
      )}
      <div className="flex items-center gap-1">
        {steeringInput}
        {sendButton}
      </div>
      {showQueuePreview && binding.steeringQueue && binding.steeringQueue.length > 0 && (
        <div className="flex flex-col gap-1">
          {binding.steeringQueue.slice(-2).map((note) => {
            let statusBadge = t("agentControl.steeringQueuedBadge");
            if (note.deliveredAt) {
              statusBadge = t("agentControl.steeringDeliveredBadge");
            } else if (note.mode === AGENT_STEERING_MODES.byKey.Interrupt) {
              statusBadge = t("agentControl.steeringInterruptBadge");
            }
            return (
              <div
                className="flex items-center justify-between gap-1.5 rounded bg-muted/45 px-2 py-0.5 text-[11px]"
                key={note.id}
              >
                <span className="truncate text-foreground/85">{note.text}</span>
                <span className="shrink-0 text-muted-foreground">{statusBadge}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
