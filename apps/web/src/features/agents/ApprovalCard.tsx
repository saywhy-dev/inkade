"use client";

import { cn } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import {
  type AdeKind,
  type AgentApprovalDecision,
  type AgentPendingApproval,
  DEFAULT_HOST_KIND,
} from "@inkade/core";
import { hasActiveOverlayInDom } from "../../lib/shortcuts.ts";
import { ApprovalAdjustSection } from "./ApprovalAdjustSection.tsx";
import {
  ApprovalCardHeader,
  ApprovalResolvedRow,
  computeRemainingApprovalMs,
  stepApprovalCountdown,
} from "./ApprovalResolvedRow.tsx";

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
  const [adjusting, setAdjusting] = useState(false);
  const adjustInputRef = useRef<HTMLInputElement | null>(null);
  const [adjustNote, setAdjustNote] = useState("");
  const [adjustError, setAdjustError] = useState<string | null>(null);

  useEffect(() => {
    if (adjusting) {
      adjustInputRef.current?.focus();
    }
  }, [adjusting]);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocusedWithin, setIsFocusedWithin] = useState(false);
  const [localDecision, setLocalDecision] = useState<AgentApprovalDecision | null>(null);
  const [localNote, setLocalNote] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState<number | null>(() =>
    computeRemainingApprovalMs(approval.expiresAt),
  );

  const isPaused = isHovered || isFocusedWithin;
  const expired = remainingMs === 0;
  const hasExpiry = remainingMs !== null && remainingMs > 0;
  const resolvedDecision = approval.decision ?? localDecision;
  const resolvedNote = approval.decisionNote ?? localNote;

  const syncedSnapshotRef = useRef({
    id: approval.id,
    expiresAt: approval.expiresAt,
    decision: approval.decision,
    decisionNote: approval.decisionNote,
  });

  useEffect(() => {
    const prev = syncedSnapshotRef.current;
    if (
      prev.id === approval.id &&
      prev.expiresAt === approval.expiresAt &&
      prev.decision === approval.decision &&
      prev.decisionNote === approval.decisionNote
    ) {
      return;
    }
    syncedSnapshotRef.current = {
      id: approval.id,
      expiresAt: approval.expiresAt,
      decision: approval.decision,
      decisionNote: approval.decisionNote,
    };
    setRemainingMs(computeRemainingApprovalMs(approval.expiresAt));
    if (approval.decision !== undefined) {
      setLocalDecision(approval.decision ?? null);
      setLocalNote(approval.decisionNote ?? null);
    }
  }, [approval.id, approval.expiresAt, approval.decision, approval.decisionNote]);

  useEffect(() => {
    if (!hasExpiry || isPaused || resolvedDecision) {
      return;
    }
    const timer = setInterval(() => {
      setRemainingMs((prev) => {
        if (prev === null) return null;
        return stepApprovalCountdown({ remainingMs: prev, paused: false }, 1000).remainingMs;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [hasExpiry, isPaused, resolvedDecision]);

  const commitDecision = useCallback(
    (decision: AgentApprovalDecision, note?: string) => {
      if (pending || expired) return;
      setLocalDecision(decision);
      setLocalNote(note ?? null);
      setAdjusting(false);
      setAdjustNote("");
      setAdjustError(null);
      void Promise.resolve(onDecision(decision, note)).catch((_err: unknown) => {
        setLocalDecision(null);
        setLocalNote(null);
      });
    },
    [expired, onDecision, pending],
  );

  const handleUndo = useCallback(() => {
    if (pending) return;
    setLocalDecision(null);
    setLocalNote(null);
    void onUndo?.();
  }, [onUndo, pending]);

  const handleApprovalKeyDown = useCallback(
    (
      event: {
        readonly key: string;
        readonly metaKey: boolean;
        readonly ctrlKey: boolean;
        readonly isComposing?: boolean;
        readonly defaultPrevented: boolean;
        readonly target: EventTarget | null;
        preventDefault: () => void;
      },
      isGlobalListener: boolean,
    ) => {
      if (resolvedDecision) return;
      if (event.isComposing) return;
      if (isGlobalListener && !autoFocusShortcuts) return;
      if (!isGlobalListener && autoFocusShortcuts) return;

      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        const noteValue = adjustNote.trim();
        commitDecision(adjusting && noteValue ? "adjusted" : "approved", adjusting && noteValue ? noteValue : undefined);
        return;
      }

      if (event.key === "Escape") {
        if (isGlobalListener) {
          const target = event.target as HTMLElement | null;
          const isInput =
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target?.isContentEditable;
          if (isInput || event.defaultPrevented || hasActiveOverlayInDom()) return;
        }
        event.preventDefault();
        if (adjusting) {
          setAdjusting(false);
        } else {
          commitDecision("denied");
        }
      }
    },
    [adjustNote, adjusting, autoFocusShortcuts, commitDecision, resolvedDecision],
  );

  useEventListener("keydown", (event: KeyboardEvent) => {
    handleApprovalKeyDown(event, true);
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
          setIsFocusedWithin(false);
        }
      }}
      onFocus={() => setIsFocusedWithin(true)}
      onKeyDown={(e) => handleApprovalKeyDown(e, false)}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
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
        adjustError={adjustError}
        adjustInputRef={adjustInputRef}
        adjustNote={adjustNote}
        adjusting={adjusting}
        approval={approval}
        expired={expired}
        onAdjustNoteChange={setAdjustNote}
        onCancelAdjusting={() => setAdjusting(false)}
        onCommitDecision={commitDecision}
        onSetAdjustError={setAdjustError}
        onToggleAdjusting={() => setAdjusting((prev) => !prev)}
        pending={pending}
      />
    </div>
  );
}
