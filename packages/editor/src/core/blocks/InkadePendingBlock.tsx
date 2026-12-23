"use client";

import { ADE_THREAD_STATUSES, AGENT_STEP_STATUSES, formatHostDisplayName } from "@inkade/core/pure";
import { INKADE_PENDING_STATUSES } from "@inkade/core/editor-lite";
import type { AdeThreadBinding, InkadePendingStatus } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  AlertCircleIcon,
  ClockIcon,
  PenSquareIcon,
  SparklesIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import {
  Badge,
  Button,
  cn,
  Skeleton,
  ThinkingIndicator,
} from "@inkade/ui";
import { getAdeStatusLabel } from "../ade-status.ts";

export interface InkadePendingBlockProps {
  readonly pendingId: string;
  readonly label?: string | undefined;
  readonly status?: InkadePendingStatus | undefined;
  readonly bindingId?: string | undefined;
  readonly binding?: AdeThreadBinding | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onConvertToProse?: (() => void) | undefined;
  readonly onRemovePlaceholder?: (() => void) | undefined;
  readonly className?: string | undefined;
}

function resolveEffectiveStatus(
  rawStatus: InkadePendingStatus,
  binding?: AdeThreadBinding,
): InkadePendingStatus {
  if (!binding) return rawStatus;
  if (binding.status === ADE_THREAD_STATUSES.byKey.Failed) return INKADE_PENDING_STATUSES.byKey.Error;
  if (binding.status === ADE_THREAD_STATUSES.byKey.Running) return INKADE_PENDING_STATUSES.byKey.Generating;
  if (binding.status === ADE_THREAD_STATUSES.byKey.Queued || binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput) return INKADE_PENDING_STATUSES.byKey.Queued;
  return rawStatus;
}

const PENDING_STATUS_UI = {
  error: {
    labelKey: "inkadePending.badgeError",
    badgeVariant: "error",
    containerClass: "border-destructive/35 bg-destructive/6",
  },
  queued: {
    labelKey: "inkadePending.badgeQueued",
    badgeVariant: "secondary",
    containerClass: "border-border bg-muted/30",
  },
  generating: {
    labelKey: "inkadePending.badgeGenerating",
    badgeVariant: "info",
    containerClass: "border-info/30 bg-muted/40",
  },
} as const;

function renderPendingStatusIcon(
  status: InkadePendingStatus,
  startedAt: string | null,
): React.ReactElement {
  if (status === INKADE_PENDING_STATUSES.byKey.Generating) {
    return (
      <ThinkingIndicator
        shimmer={false}
        showTimer={Boolean(startedAt)}
        size="sm"
        startedAt={startedAt}
      />
    );
  }
  if (status === INKADE_PENDING_STATUSES.byKey.Error) {
    return <AlertCircleIcon className="size-3.5 shrink-0 text-destructive-text" />;
  }
  return <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

export function InkadePendingBlock({
  pendingId,
  label,
  status = "generating",
  bindingId,
  binding,
  readOnly = false,
  onOpenBinding,
  onConvertToProse,
  onRemovePlaceholder,
  className,
}: InkadePendingBlockProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const effectiveStatus = resolveEffectiveStatus(status, binding);
  const effectiveBindingId = binding?.id ?? (bindingId?.trim() || "");
  const displayLabel = label?.trim() || t("inkadePending.defaultLabel");
  const statusUi = PENDING_STATUS_UI[effectiveStatus];
  const statusLabel = t(statusUi.labelKey);
  const threadStatusLabel = binding ? getAdeStatusLabel(binding.status, t) : "";

  const runningStep = binding?.progressSteps?.find((step) => step.status === AGENT_STEP_STATUSES.byKey.Running);
  const latestStep = binding?.progressSteps?.[binding.progressSteps.length - 1];
  const stepText = runningStep?.label ?? latestStep?.label ?? binding?.lastSummary ?? null;
  const startedAt =
    effectiveStatus === INKADE_PENDING_STATUSES.byKey.Generating && binding
      ? (binding.runningSince ?? binding.createdAt)
      : null;

  let bindingNode: React.ReactElement | null = null;
  if (binding) {
    const bindingDisplay = `${formatHostDisplayName(binding.adeKind, binding.adeKind)} · ${binding.title}`;
    bindingNode = onOpenBinding ? (
      <Button
        aria-label={t("inkadePending.openBoundThreadAria", { title: binding.title })}
        className="h-5 max-w-52 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
        onClick={() => onOpenBinding(binding)}
        size="xs"
        type="button"
        variant="ghost"
      >
        <SparklesIcon className="size-3 shrink-0" />
        <span className="truncate">{bindingDisplay}</span>
      </Button>
    ) : (
      <Badge className="max-w-52" size="sm" variant="outline">
        <SparklesIcon className="size-3 shrink-0" />
        <span className="truncate">{bindingDisplay}</span>
      </Badge>
    );
  } else if (effectiveBindingId) {
    bindingNode = (
      <Badge className="font-mono" size="sm" variant="outline">
        {effectiveBindingId}
      </Badge>
    );
  }

  return (
    <div
      className={cn(
        "not-typeset my-3 rounded-[var(--radius-card)] border border-dashed px-4 py-3 text-card-foreground transition-[border-color,background-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]",
        statusUi.containerClass,
        className,
      )}
      data-binding-id={effectiveBindingId || undefined}
      data-pending-id={pendingId}
      data-pending-status={effectiveStatus}
      data-testid="inkade-pending-block"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {renderPendingStatusIcon(effectiveStatus, startedAt)}

          <Badge size="sm" variant={statusUi.badgeVariant}>
            {statusLabel}
          </Badge>

          {pendingId ? (
            <span
              className="truncate font-mono text-[10px] text-muted-foreground/70"
              title={pendingId}
            >
              {pendingId}
            </span>
          ) : null}

          {bindingNode}
        </div>

        {!readOnly && (onConvertToProse || onRemovePlaceholder) ? (
          <div className="flex shrink-0 items-center gap-1">
            {onConvertToProse ? (
              <Button
                aria-label={t("inkadePending.convertToProseAria")}
                onClick={onConvertToProse}
                size="xs"
                title={t("inkadePending.convertToProseAria")}
                type="button"
                variant="outline"
              >
                <PenSquareIcon className="size-3" />
                <span>{t("inkadePending.convertToProse")}</span>
              </Button>
            ) : null}
            {onRemovePlaceholder ? (
              <Button
                aria-label={t("inkadePending.removePlaceholderAria")}
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive-text"
                onClick={onRemovePlaceholder}
                size="xs"
                title={t("inkadePending.removePlaceholderAria")}
                type="button"
                variant="ghost"
              >
                <TrashIcon className="size-3" />
                <span>{t("inkadePending.removePlaceholder")}</span>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <p className="mt-2 text-sm font-medium leading-relaxed text-foreground/90">
        {displayLabel}
      </p>

      {binding && (stepText || binding.status) ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>
            {t("inkadePending.threadStatusPrefix", {
              status: threadStatusLabel,
            })}
          </span>
          {stepText ? (
            <span className="truncate">
              {t("inkadePending.threadStepPrefix", { step: stepText })}
            </span>
          ) : null}
        </div>
      ) : null}

      {effectiveStatus !== INKADE_PENDING_STATUSES.byKey.Error ? (
        <div aria-hidden="true" className="mt-2.5 flex flex-col gap-1.5">
          <Skeleton className="h-2.5 w-4/5" />
          <Skeleton className="h-2.5 w-3/5" />
        </div>
      ) : null}
    </div>
  );
}
