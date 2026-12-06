import type { AdeKind, AgentApprovalDecision, AgentApprovalRisk, AgentPendingApproval } from "@inkade/core";
import { formatAdeKindLabel } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, getHostToneStyle } from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { CloseCircleIcon } from "@solar-icons/react/linear/close-circle";
import { PauseIcon } from "@solar-icons/react/linear/pause";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { ShieldWarningIcon } from "@solar-icons/react/linear/shield-warning";
import { SliderHorizontalIcon } from "@solar-icons/react/linear/slider-horizontal";
import type React from "react";
import { formatCountdownMmSs, formatLocalHmTimestamp } from "../shared/formatters.ts";

export function computeRemainingApprovalMs(
  expiresAt: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!expiresAt) return null;
  const target = Date.parse(expiresAt);
  if (!Number.isFinite(target)) return null;
  return Math.max(0, target - nowMs);
}

export function stepApprovalCountdown(
  state: { readonly remainingMs: number; readonly paused: boolean },
  deltaMs: number,
): { readonly remainingMs: number; readonly expired: boolean } {
  if (state.paused) {
    const safe = Math.max(0, state.remainingMs);
    return { remainingMs: safe, expired: safe === 0 };
  }
  const next = Math.max(0, state.remainingMs - Math.max(0, deltaMs));
  return { remainingMs: next, expired: next === 0 };
}

const RISK_BADGE_VARIANT: Readonly<Record<AgentApprovalRisk, "secondary" | "warning" | "error">> = {
  low: "secondary",
  medium: "warning",
  high: "error",
};

const RISK_LABEL_KEYS: Readonly<
  Record<AgentApprovalRisk, "agentControl.riskLow" | "agentControl.riskMedium" | "agentControl.riskHigh">
> = {
  low: "agentControl.riskLow",
  medium: "agentControl.riskMedium",
  high: "agentControl.riskHigh",
};

const RESOLVED_DECISION_META: Readonly<
  Record<
    AgentApprovalDecision,
    {
      readonly labelKey:
        | "agentControl.resolvedApproved"
        | "agentControl.resolvedDenied"
        | "agentControl.resolvedAdjusted";
      readonly Icon: React.ComponentType<{ readonly className?: string | undefined }>;
      readonly iconClassName: string;
    }
  >
> = {
  approved: {
    labelKey: "agentControl.resolvedApproved",
    Icon: CheckCircleIcon,
    iconClassName: "text-success-text",
  },
  denied: {
    labelKey: "agentControl.resolvedDenied",
    Icon: CloseCircleIcon,
    iconClassName: "text-destructive-text",
  },
  adjusted: {
    labelKey: "agentControl.resolvedAdjusted",
    Icon: SliderHorizontalIcon,
    iconClassName: "text-warning-text",
  },
};

export interface ApprovalResolvedRowProps {
  readonly decision: AgentApprovalDecision;
  readonly actionTitle: string;
  readonly resolvedNote: string | null;
  readonly pending: boolean;
  readonly variant: "card" | "embedded";
  readonly className?: string | undefined;
  readonly onUndo?: (() => void) | undefined;
}

export function ApprovalResolvedRow({
  decision,
  actionTitle,
  resolvedNote,
  pending,
  variant,
  className,
  onUndo,
}: ApprovalResolvedRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const meta = RESOLVED_DECISION_META[decision];
  const DecisionIcon = meta.Icon;

  return (
    <div
      className={cn(
        variant === "card"
          ? "flex min-h-[52px] flex-wrap items-center justify-between gap-2 rounded-[var(--radius-panel)] border border-border bg-card px-3 py-2.5 shadow-[var(--shadow-card)] transition-colors duration-[var(--duration-quick)] ease-[var(--ease-out-strong)]"
          : "flex min-h-[52px] flex-wrap items-center justify-between gap-2 rounded-md bg-muted/35 px-3 py-2.5 transition-colors duration-[var(--duration-quick)] ease-[var(--ease-out-strong)]",
        className,
      )}
      data-approval-decision={decision}
      data-slot="approval-card"
      style={{
        animation: "inkade-pop-in var(--duration-fast) var(--ease-out-strong) both",
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <DecisionIcon className={cn("size-4 shrink-0", meta.iconClassName)} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium text-foreground">
            {actionTitle} · {t(meta.labelKey)}
          </p>
          {resolvedNote ? (
            <p className="truncate text-[11px] text-muted-foreground">{resolvedNote}</p>
          ) : null}
        </div>
      </div>

      {onUndo ? (
        <Button
          disabled={pending}
          onClick={onUndo}
          size="xs"
          type="button"
          variant="ghost"
        >
          <RotateAnticlockwiseIcon className="size-3" />
          <span>{t("agentControl.undoDecision")}</span>
        </Button>
      ) : null}
    </div>
  );
}

export interface ApprovalCardHeaderProps {
  readonly approval: AgentPendingApproval;
  readonly adeKind: AdeKind;
  readonly title?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly remainingMs: number | null;
  readonly isPaused: boolean;
}

export function ApprovalCardHeader({
  approval,
  adeKind,
  title,
  createdAt,
  remainingMs,
  isPaused,
}: ApprovalCardHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const kindLabel = formatAdeKindLabel(adeKind, t);
  const dotClass = getHostToneStyle(adeKind).dotClass;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-warning/10 text-warning-text dark:bg-warning/15 dark:text-warning"
          >
            <ShieldWarningIcon className="size-3.5" />
          </span>

          <div className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
            <span className="truncate text-[11px] font-medium text-muted-foreground">
              {kindLabel}
            </span>
            {createdAt ? (
              <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground/75">
                {formatLocalHmTimestamp(createdAt)}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Badge size="sm" variant={RISK_BADGE_VARIANT[approval.risk]}>
            {t(RISK_LABEL_KEYS[approval.risk])}
          </Badge>
          {remainingMs !== null ? (
            <span
              className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground"
              data-slot="approval-countdown"
              style={{ fontVariantNumeric: "tabular-nums" }}
              title={isPaused && remainingMs > 0 ? t("agentControl.countdownPaused") : undefined}
            >
              {isPaused && remainingMs > 0 ? (
                <PauseIcon className="size-3 text-amber-600 dark:text-warning" />
              ) : (
                <ClockCircleIcon className="size-3" />
              )}
              <span>
                {remainingMs === 0
                  ? t("agentControl.countdownExpired")
                  : formatCountdownMmSs(remainingMs)}
              </span>
              {isPaused && remainingMs > 0 ? (
                <span className="sr-only">{t("agentControl.countdownPaused")}</span>
              ) : null}
            </span>
          ) : null}
        </div>
      </div>

      <div className="min-w-0">
        <p className="text-xs font-semibold leading-snug text-foreground break-words">
          {approval.question || title || approval.action || t("agentControl.approvalTitleFallback")}
        </p>
        {approval.question && (title || approval.action) ? (
          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground break-words">
            {title || approval.action}
          </p>
        ) : title && approval.action && title !== approval.action ? (
          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground break-words">
            {approval.action}
          </p>
        ) : null}
      </div>
    </div>
  );
}
