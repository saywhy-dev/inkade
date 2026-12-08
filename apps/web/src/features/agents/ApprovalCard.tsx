"use client";

import {
  type AdeKind,
  type AgentApprovalDecision,
  type AgentPendingApproval,
  DEFAULT_HOST_KIND,
} from "@inkade/core";
import { cn } from "@inkade/ui";
import type React from "react";
import { ApprovalAdjustSection } from "./ApprovalAdjustSection.tsx";
import {
  ApprovalCardHeader,
  ApprovalResolvedRow,
  computeRemainingApprovalMs,
  stepApprovalCountdown,
} from "./ApprovalResolvedRow.tsx";
import { useApprovalCardState } from "./useApprovalCardState.ts";

export { computeRemainingApprovalMs, stepApprovalCountdown };

export interface ApprovalCardProps {
  readonly approval: AgentPendingApproval;
  readonly adeKind?: AdeKind | undefined;
  readonly title?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly onDecision: (decision: AgentApprovalDecision, note?: string) => void | Promise<unknown>;
  readonly onUndo?: (() => void | Promise<unknown>) | undefined;
  readonly autoFocusShortcuts?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly variant?: "card" | "embedded" | undefined;
  readonly className?: string | undefined;
}

/**
 * Single-layer crisp card (or borderless embedded tray) for inline human-in-the-loop agent approval.
 * Pauses expiry countdown on hover/focus and morphs into a compact confirmation row with Undo upon resolution.
 */
export function ApprovalCard({
  approval,
  adeKind = DEFAULT_HOST_KIND,
  title,
  createdAt,
  onDecision,
  onUndo,
  autoFocusShortcuts = false,
  pending = false,
  variant = "card",
  className,
}: ApprovalCardProps): React.ReactElement {
  const {
    adjustInputRef,
    adjustState,
    setAdjustState,
    isPaused,
    expired,
    remainingMs,
    resolvedDecision,
    resolvedNote,
    setInteraction,
    commitDecision,
    handleUndo,
    handleApprovalKeyDown,
  } = useApprovalCardState({
    approval,
    onDecision,
    onUndo,
    autoFocusShortcuts,
    pending,
  });

  if (resolvedDecision) {
    return (
      <ApprovalResolvedRow
        actionTitle={title || approval.action}
        className={className}
        decision={resolvedDecision}
        onUndo={onUndo ? handleUndo : undefined}
        pending={pending}
        resolvedNote={resolvedNote}
        variant={variant}
      />
    );
  }

  return (
    <div
      className={cn(
        variant === "card"
          ? "flex min-h-[52px] flex-col gap-2.5 rounded-[var(--radius-panel)] border border-border bg-card px-3 py-2.5 shadow-[var(--shadow-card)]"
          : "flex min-h-[52px] flex-col gap-2.5 rounded-md bg-muted/35 px-3 py-2.5",
        className,
      )}
      data-countdown-paused={isPaused ? "true" : "false"}
      data-slot="approval-card"
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) {
          setInteraction((prev) => ({ ...prev, focusedWithin: false }));
        }
      }}
      onFocus={() => setInteraction((prev) => ({ ...prev, focusedWithin: true }))}
      onKeyDown={(e) => handleApprovalKeyDown(e, false)}
      onMouseEnter={() => setInteraction((prev) => ({ ...prev, hovered: true }))}
      onMouseLeave={() => setInteraction((prev) => ({ ...prev, hovered: false }))}
    >
      <ApprovalCardHeader
        adeKind={adeKind}
        approval={approval}
        createdAt={createdAt}
        isPaused={isPaused}
        remainingMs={remainingMs}
        title={title}
      />

      <ApprovalAdjustSection
        adjustError={adjustState.error}
        adjustInputRef={adjustInputRef}
        adjustNote={adjustState.note}
        adjusting={adjustState.adjusting}
        approval={approval}
        expired={expired}
        onAdjustNoteChange={(note) => setAdjustState((prev) => ({ ...prev, note }))}
        onCancelAdjusting={() => setAdjustState((prev) => ({ ...prev, adjusting: false }))}
        onCommitDecision={commitDecision}
        onSetAdjustError={(error) => setAdjustState((prev) => ({ ...prev, error }))}
        onToggleAdjusting={() => setAdjustState((prev) => ({ ...prev, adjusting: !prev.adjusting }))}
        pending={pending}
      />
    </div>
  );
}
