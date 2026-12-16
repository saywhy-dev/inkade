"use client";

import {
  type AdeKind,
  type AgentActivityItem,
  type AgentApprovalDecision,
  type AgentPendingApproval,
  DEFAULT_HOST_KIND,
} from "@inkade/core";
import { Card, cn } from "@inkade/ui";
import type React from "react";
import { ApprovalActivitySection } from "./ApprovalActivitySection.tsx";
import { ApprovalAdjustSection } from "./ApprovalAdjustSection.tsx";
import { ApprovalContextSection } from "./ApprovalContextSection.tsx";
import { ApprovalCardHeader, ApprovalResolvedRow, computeRemainingApprovalMs } from "./ApprovalResolvedRow.tsx";
import { useApprovalCardState } from "./useApprovalCardState.ts";

export { computeRemainingApprovalMs };

export interface ApprovalCardProps {
  readonly approval: AgentPendingApproval;
  readonly adeKind?: AdeKind | undefined;
  readonly title?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly activities?: readonly AgentActivityItem[] | undefined;
  readonly deepLink?: string | null | undefined;
  readonly onDecision: (decision: AgentApprovalDecision, note?: string) => void | Promise<unknown>;
  readonly onUndo?: (() => void | Promise<unknown>) | undefined;
  readonly autoFocusShortcuts?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly variant?: "card" | "embedded" | undefined;
  readonly className?: string | undefined;
}

/** Honest approval card: the deadline always follows the server `expiresAt`, never a local pause. */
export function ApprovalCard({
  approval,
  adeKind = DEFAULT_HOST_KIND,
  title,
  createdAt,
  activities,
  deepLink,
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
    expired,
    remainingMs,
    resolvedDecision,
    resolvedNote,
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

  const content = (
    <>
      <ApprovalCardHeader
        adeKind={adeKind}
        approval={approval}
        createdAt={createdAt}
        remainingMs={remainingMs}
        title={title}
      />

      <ApprovalContextSection approval={approval} deepLink={deepLink} />
      <ApprovalActivitySection activities={activities ?? []} />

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
    </>
  );

  if (variant === "card") {
    return (
      <Card
        className={cn("min-h-[52px] gap-2.5 px-3 py-2.5", className)}
        data-slot="approval-card"
        elevation="raised"
        onKeyDown={(e) => handleApprovalKeyDown(e, false)}
      >
        {content}
      </Card>
    );
  }

  return (
    <div
      className={cn("flex min-h-[52px] flex-col gap-2.5 rounded-md bg-muted/35 px-3 py-2.5", className)}
      data-slot="approval-card"
      onKeyDown={(e) => handleApprovalKeyDown(e, false)}
    >
      {content}
    </div>
  );
}
