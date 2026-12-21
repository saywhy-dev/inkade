"use client";

import { ADE_THREAD_STATUSES, AGENT_STEP_STATUSES, formatRelativeTime } from "@inkade/core/pure";
import type { AdeThreadBinding, AdeThreadStatus } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  AlertCircleIcon,
  ArchiveIcon,
  ChatIcon,
  CheckCircleIcon,
  ClockIcon,
  CloseCircleIcon,
  ExternalLinkIcon,
  EyeIcon,
  UnlinkIcon,
} from "@inkade/ui/icons";
import type React from "react";
import {
  Badge,
  Button,
  cn,
  HostBrandIcon,
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
  Separator,
  Spinner,
  StatusDot,
} from "@inkade/ui";
import { ADE_STATUS_META, getAdeStatusLabel, readBindingHeadingSlug } from "./ade-status.ts";
import { formatAdeKindLabel } from "./editor-formatters.ts";

export { ADE_STATUS_META, formatAdeKindLabel };

function StatusIcon({ status }: { status: AdeThreadStatus }): React.ReactElement {
  switch (status) {
    case ADE_THREAD_STATUSES.byKey.Running:
      return <Spinner className="size-3" size="xs" />;
    case ADE_THREAD_STATUSES.byKey.WaitingInput:
      return <ChatIcon className="size-3" />;
    case ADE_THREAD_STATUSES.byKey.Completed:
      return <CheckCircleIcon className="size-3" />;
    case ADE_THREAD_STATUSES.byKey.Failed:
      return <AlertCircleIcon className="size-3" />;
    case ADE_THREAD_STATUSES.byKey.Archived:
      return <ArchiveIcon className="size-3" />;
    case ADE_THREAD_STATUSES.byKey.Canceled:
      return <CloseCircleIcon className="size-3" />;
    case ADE_THREAD_STATUSES.byKey.Expired:
    case ADE_THREAD_STATUSES.byKey.Queued:
      return <ClockIcon className="size-3" />;
  }
}

export interface AdeThreadChipProps {
  readonly binding: AdeThreadBinding;
  readonly onOpenInAde?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkRead?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUnbind?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

export function AdeThreadChip({
  binding,
  onOpenInAde,
  onMarkRead,
  onUnbind,
  compact = false,
  className,
}: AdeThreadChipProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const statusMeta = ADE_STATUS_META[binding.status];
  const headingSlug = readBindingHeadingSlug(binding);
  const kindLabel = formatAdeKindLabel(binding.adeKind, t);
  const statusLabel = getAdeStatusLabel(binding.status, t);
  const relTime = formatRelativeTime(binding.lastSyncedAt, {
    locale,
    maxRelativeDays: 30,
  });

  return (
    <PreviewCard>
      <PreviewCardTrigger
        render={
          <button
            className={cn(
              "inline-flex h-5 max-w-full cursor-pointer items-center gap-1.5 rounded-[var(--nest-radius,var(--pill-radius))] border px-2 text-[11px] leading-none font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              statusMeta.chipClassName,
              className,
            )}
            data-ade-kind={binding.adeKind}
            data-ade-status={binding.status}
            data-slot="ade-thread-chip"
            onClick={() => onOpenInAde?.(binding)}
            type="button"
          />
        }
      >
        <StatusDot className={statusMeta.dotClassName} size="xs" />
        <HostBrandIcon className="size-3 shrink-0" kind={binding.adeKind} variant="mono" />
        <span className="shrink-0 font-semibold">{kindLabel}</span>
        <span aria-hidden="true" className="opacity-50">·</span>
        <span className="shrink-0">{statusLabel}</span>
        {binding.status === ADE_THREAD_STATUSES.byKey.Running && binding.progressSteps && binding.progressSteps.length > 0 && (
          <>
            <span aria-hidden="true" className="opacity-50">·</span>
            <span className="shrink-0 font-mono text-[10.5px]">
              {t("editor.adeProgressStepsCount", {
                done: binding.progressSteps.filter((s) => s.status === AGENT_STEP_STATUSES.byKey.Completed).length,
                total: binding.progressSteps.length,
              })}
            </span>
          </>
        )}
        {!compact && (
          <>
            <span aria-hidden="true" className="opacity-50">·</span>
            <span className="truncate font-mono text-[11px]">{relTime}</span>
          </>
        )}
        {binding.unreadResult && (
          <>
            <StatusDot
              className="ml-0.5 ring-2 ring-background"
              size="xs"
              tone="info"
            />
            <span className="sr-only">{t("adeChip.unreadResultAria")}</span>
          </>
        )}
      </PreviewCardTrigger>

      <PreviewCardPopup align="start" className="w-80 flex-col gap-3 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge size="sm" variant="outline">
                {kindLabel}
              </Badge>
              <Badge size="sm" variant={statusMeta.badgeVariant}>
                <StatusIcon status={binding.status} />
                {statusLabel}
              </Badge>
              {binding.unreadResult && (
                <Badge size="sm" variant="info">
                  {t("common.unread")}
                </Badge>
              )}
            </div>
            <h4 className="truncate text-sm font-semibold text-foreground">{binding.title}</h4>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{relTime}</span>
        </div>

        {binding.lastSummary ? (
          <p className="line-clamp-4 rounded-md border bg-muted/40 px-2.5 py-2 text-xs leading-relaxed text-foreground/90">
            {binding.lastSummary}
          </p>
        ) : (
          <p className="text-xs italic text-muted-foreground">{t("adeChip.noSummaryYet")}</p>
        )}

        {binding.progressSteps && binding.progressSteps.length > 0 && (
          <ul
            className="flex flex-col gap-1 rounded-md border border-border/60 bg-muted/25 px-2.5 py-2"
            data-slot="ade-chip-progress-steps"
          >
            {binding.progressSteps.slice(0, 5).map((step) => (
              <li className="flex items-center gap-1.5 text-[11px] leading-snug" key={step.id}>
                <span className="shrink-0">
                  {step.status === AGENT_STEP_STATUSES.byKey.Completed ? (
                    <CheckCircleIcon className="size-3 text-success-text" />
                  ) : step.status === AGENT_STEP_STATUSES.byKey.Running ? (
                    <Spinner className="size-3 text-info-text" size="xs" />
                  ) : step.status === AGENT_STEP_STATUSES.byKey.Failed ? (
                    <AlertCircleIcon className="size-3 text-destructive-text" />
                  ) : (
                    <ClockIcon className="size-3 text-muted-foreground" />
                  )}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    step.status === AGENT_STEP_STATUSES.byKey.Completed
                      ? "text-muted-foreground"
                      : step.status === AGENT_STEP_STATUSES.byKey.Running
                        ? "font-medium text-foreground"
                        : "text-foreground/85",
                  )}
                >
                  {step.label}
                </span>
              </li>
            ))}
          </ul>
        )}

        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="truncate font-mono">{binding.externalThreadId}</span>
          {headingSlug && (
            <span className="truncate font-mono">#{headingSlug}</span>
          )}
        </div>

        {(onOpenInAde || (binding.unreadResult && onMarkRead) || onUnbind) && (
          <>
            <Separator />
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                {onOpenInAde && (
                  <Button
                    onClick={() => onOpenInAde(binding)}
                    size="xs"
                    variant="default"
                  >
                    <ExternalLinkIcon />
                    {t("adeChip.openInAde")}
                  </Button>
                )}
                {binding.unreadResult && onMarkRead && (
                  <Button
                    onClick={() => onMarkRead(binding)}
                    size="xs"
                    variant="outline"
                  >
                    <EyeIcon />
                    {t("adeChip.markRead")}
                  </Button>
                )}
              </div>
              {onUnbind && (
                <Button
                  aria-label={t("adeChip.unbindThreadAria")}
                  onClick={() => onUnbind(binding)}
                  size="icon-xs"
                  variant="ghost"
                >
                  <UnlinkIcon className="text-muted-foreground hover:text-destructive-text" />
                </Button>
              )}
            </div>
          </>
        )}
      </PreviewCardPopup>
    </PreviewCard>
  );
}
