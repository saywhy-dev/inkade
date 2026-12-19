"use client";

import type { AgentApprovalDecision, AgentPendingApproval } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, GridDisclosure, InlineCallout, Input, Kbd } from "@inkade/ui";
import type React from "react";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";

export interface ApprovalAdjustSectionProps {
  readonly approval: AgentPendingApproval;
  readonly adjusting: boolean;
  readonly adjustNote: string;
  readonly adjustError: string | null;
  readonly adjustInputRef: React.RefObject<HTMLInputElement | null>;
  readonly pending: boolean;
  readonly expired: boolean;
  readonly onAdjustNoteChange: (next: string) => void;
  readonly onSetAdjustError: (err: string | null) => void;
  readonly onToggleAdjusting: () => void;
  readonly onCancelAdjusting: () => void;
  readonly onCommitDecision: (decision: AgentApprovalDecision, note?: string) => void;
}

function ApprovalDiffPreview({
  diffPreview,
}: {
  readonly diffPreview: NonNullable<AgentPendingApproval["diffPreview"]>;
}): React.ReactElement {
  return (
    <div
      className="flex flex-col gap-1 rounded-md bg-muted/45 px-2.5 py-2 font-mono text-[11px] leading-relaxed"
      data-slot="approval-diff-preview"
    >
      {diffPreview.oldSnippet ? (
        <div className="flex items-start gap-1.5 text-rose-700 dark:text-rose-300">
          <span aria-hidden="true" className="select-none opacity-75">
            -
          </span>
          <span className="whitespace-pre-wrap break-words">
            {diffPreview.oldSnippet}
          </span>
        </div>
      ) : null}
      {diffPreview.newSnippet ? (
        <div className="flex items-start gap-1.5 text-emerald-700 dark:text-emerald-300">
          <span aria-hidden="true" className="select-none opacity-75">
            +
          </span>
          <span className="whitespace-pre-wrap break-words">
            {diffPreview.newSnippet}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function ApprovalAdjustForm({
  adjusting,
  adjustNote,
  adjustError,
  adjustInputRef,
  pending,
  onAdjustNoteChange,
  onSetAdjustError,
  onCancelAdjusting,
  onCommitDecision,
  expired,
}: Pick<
  ApprovalAdjustSectionProps,
  | "adjusting"
  | "adjustNote"
  | "adjustError"
  | "adjustInputRef"
  | "pending"
  | "onAdjustNoteChange"
  | "onSetAdjustError"
  | "onCancelAdjusting"
  | "onCommitDecision"
  | "expired"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <GridDisclosure open={adjusting}>
      <form
        className="flex flex-col gap-1 pt-0.5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = adjustNote.trim();
          if (!trimmed) {
            onSetAdjustError(t("validation.required"));
            return;
          }
          onSetAdjustError(null);
          onCommitDecision("adjusted", trimmed);
        }}
      >
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5">
            <Input
              aria-invalid={adjustError ? true : undefined}
              className="flex-1"
              disabled={expired}
              onChange={(e) => {
                onAdjustNoteChange(e.target.value);
                if (adjustError) onSetAdjustError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
              }}
              placeholder={t("agentControl.adjustPlaceholder")}
              ref={adjustInputRef}
              size="sm"
              tabIndex={adjusting ? undefined : -1}
              value={adjustNote}
            />
            <Button
              disabled={pending || expired || !adjustNote.trim()}
              size="sm"
              tabIndex={adjusting ? undefined : -1}
              type="submit"
              variant="default"
            >
              {t("agentControl.submitAdjust")}
            </Button>
            <Button
              onClick={() => {
                onSetAdjustError(null);
                onCancelAdjusting();
              }}
              size="sm"
              tabIndex={adjusting ? undefined : -1}
              type="button"
              variant="ghost"
            >
              {t("agentControl.cancelAdjust")}
            </Button>
          </div>
          {adjustError ? <p className="text-destructive-text text-xs">{adjustError}</p> : null}
        </div>
      </form>
    </GridDisclosure>
  );
}

export function ApprovalAdjustSection({
  approval,
  adjusting,
  adjustNote,
  adjustError,
  adjustInputRef,
  pending,
  expired,
  onAdjustNoteChange,
  onSetAdjustError,
  onToggleAdjusting,
  onCancelAdjusting,
  onCommitDecision,
}: ApprovalAdjustSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const formatShortcut = useShortcutDisplayFormatter();

  return (
    <>
      {expired ? (
        <InlineCallout
          className="px-2 py-1.5"
          dataSlot="approval-expired"
          role="alert"
          tone="danger"
        >
          {t("agentControl.approvalExpired")}
        </InlineCallout>
      ) : null}
      {approval.options && approval.options.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" data-slot="approval-options">
          {approval.options.map((option, index) => (
            <Button
              disabled={pending || expired}
              key={option}
              onClick={() => onCommitDecision("approved", option)}
              size="xs"
              type="button"
              variant="outline"
            >
              <Kbd>{index + 1}</Kbd>
              <span>{option}</span>
            </Button>
          ))}
        </div>
      ) : null}

      {approval.diffPreview ? <ApprovalDiffPreview diffPreview={approval.diffPreview} /> : null}

      <ApprovalAdjustForm
        adjustError={adjustError}
        adjustInputRef={adjustInputRef}
        adjustNote={adjustNote}
        adjusting={adjusting}
        onAdjustNoteChange={onAdjustNoteChange}
        onCancelAdjusting={onCancelAdjusting}
        onCommitDecision={onCommitDecision}
        expired={expired}
        onSetAdjustError={onSetAdjustError}
        pending={pending}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            className="border-foreground bg-foreground text-background hover:bg-foreground/90"
            disabled={pending || expired}
            onClick={() => onCommitDecision("approved")}
            size="xs"
            type="button"
            variant="default"
          >
            <span>{t("agentControl.approveAction")}</span>
            <Kbd>{formatShortcut("Mod+Enter")}</Kbd>
          </Button>
          <Button
            disabled={pending || expired}
            onClick={onToggleAdjusting}
            size="xs"
            type="button"
            variant="outline"
          >
            <span>{t("agentControl.adjustAction")}</span>
          </Button>
        </div>

        <Button
          disabled={pending || expired}
          onClick={() => onCommitDecision("denied")}
          size="xs"
          type="button"
          variant="ghost"
        >
          <span>{t("agentControl.denyAction")}</span>
          <Kbd>{formatShortcut("Escape")}</Kbd>
        </Button>
      </div>
    </>
  );
}
