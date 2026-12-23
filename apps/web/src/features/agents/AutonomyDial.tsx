"use client";

import { EXECUTION_MODES, type ExecutionMode, type QuietGovernanceSummary } from "@inkade/core";
import { type InkadeTranslationSchema, useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import { CheckCircleIcon, LockIcon, RotateCcwIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import type * as React from "react";

type SettingsTranslationKey = `settings.${keyof InkadeTranslationSchema["settings"]}`;

const STOP_LABEL_KEYS: Readonly<Record<ExecutionMode, SettingsTranslationKey>> = {
  autonomous: "settings.autonomyStopAuto",
  sandbox_only: "settings.autonomyStopDraft",
  read_only: "settings.autonomyStopAsk",
};

const ACTION_LABEL_KEYS: Readonly<Record<string, SettingsTranslationKey>> = {
  read: "settings.autonomyActionRead",
  append: "settings.autonomyActionAppend",
  write: "settings.autonomyActionWrite",
  soft_delete: "settings.autonomyActionSoftDelete",
  admin: "settings.autonomyActionAdmin",
  hard_delete: "settings.autonomyActionHardDelete",
};

export interface AutonomyDialProps {
  readonly value: ExecutionMode;
  readonly onChange?: ((mode: ExecutionMode) => void) | undefined;
  readonly summary: QuietGovernanceSummary;
  readonly disabled?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly variant?: "card" | "embedded" | undefined;
  readonly className?: string | undefined;
}

function AutonomyActionMatrix({
  value,
  allowedActions,
  blockedActions,
}: {
  readonly value: ExecutionMode;
  readonly allowedActions: readonly string[];
  readonly blockedActions: readonly string[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="grid gap-2.5 @[26rem]:grid-cols-2">
      <div
        className="flex flex-col gap-1.5 rounded-md border border-border/75 bg-muted/20 p-2.5"
        data-slot="autonomy-dial-auto-matrix"
      >
        <span className="text-[11px] font-medium text-foreground">
          {t("settings.autonomyAutoColTitle")}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {allowedActions.map((action) => {
            const labelKey = ACTION_LABEL_KEYS[action];
            return (
              <Badge
                className="border-border/70 bg-background/80 font-normal text-foreground"
                key={action}
                size="sm"
                variant="outline"
              >
                <CheckCircleIcon className="size-3 shrink-0 text-[color-mix(in_srgb,var(--success-text)_65%,var(--muted-foreground))]" />
                <span>{labelKey ? t(labelKey) : action}</span>
              </Badge>
            );
          })}
        </div>
        {value === EXECUTION_MODES.byKey.ReadOnly && (
          <span className="text-[11px] text-muted-foreground">
            {t("settings.autonomyNoAutoActions")}
          </span>
        )}
      </div>

      <div
        className="flex flex-col gap-1.5 rounded-md border border-border/75 bg-muted/25 p-2.5"
        data-slot="autonomy-dial-safety-locks"
      >
        <span className="text-[11px] font-medium text-foreground">
          {t("settings.autonomyApprovalColTitle")}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {blockedActions.map((action) => {
            const labelKey = ACTION_LABEL_KEYS[action];
            return (
              <Badge
                className="bg-background/80 font-normal text-muted-foreground"
                key={action}
                size="sm"
                variant="outline"
              >
                <LockIcon className="size-3 shrink-0" />
                <span>{labelKey ? t(labelKey) : action}</span>
              </Badge>
            );
          })}
        </div>
        <span className="text-[11px] leading-relaxed text-muted-foreground">
          {value === EXECUTION_MODES.byKey.ReadOnly
            ? t("settings.autonomyNoAutoActions")
            : t("settings.autonomyNoExtraApprovals")}
        </span>
      </div>
    </div>
  );
}

export function AutonomyDial({
  value,
  onChange,
  summary,
  disabled = false,
  readOnly = false,
  variant = "card",
  className,
}: AutonomyDialProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isEmbedded = variant === "embedded";
  const interactive = Boolean(onChange) && !disabled && !readOnly;

  return (
    <div
      className={cn(
        "@container flex flex-col gap-3",
        !isEmbedded && "rounded-[var(--radius-panel)] border border-border bg-card p-3.5 sm:p-4",
        className,
      )}
      data-mode={value}
      data-slot="autonomy-dial"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">
          {t("settings.autonomyDialTitle")}
        </span>
        <span className="inline-flex shrink-0" data-slot="autonomy-dial-badge">
          <Badge
            className="bg-muted/40 text-muted-foreground"
            size="sm"
            variant="outline"
          >
            <ShieldCheckIcon className="size-3 shrink-0 text-muted-foreground" />
            <span>{t("settings.autonomyDialServerLockBadge")}</span>
          </Badge>
        </span>
      </div>

      <SegmentedControl
        aria-label={t("settings.autonomyDialAria")}
        className="grid w-full grid-cols-1 @[26rem]:grid-cols-3"
        role="radiogroup"
      >
        {EXECUTION_MODES.values.map((mode) => {
          const checked = value === mode;
          return (
            <SegmentedControlItem
              aria-checked={checked}
              data-autonomy-stop={mode}
              disabled={!interactive}
              key={mode}
              onClick={() => {
                if (!interactive) return;
                onChange?.(mode);
              }}
              pressed={checked}
              role="radio"
            >
              {t(STOP_LABEL_KEYS[mode])}
            </SegmentedControlItem>
          );
        })}
      </SegmentedControl>

      <AutonomyActionMatrix
        allowedActions={summary.allowedActions}
        blockedActions={summary.blockedActions}
        value={value}
      />

      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/25 px-2.5 py-1.5 text-[11px] text-muted-foreground"
        data-slot="autonomy-dial-server-lock"
      >
        <span className="inline-flex items-center gap-1.5">
          <LockIcon className="size-3 shrink-0 text-muted-foreground" />
          <span>{t("settings.autonomyHardDeleteLock")}</span>
        </span>
        <span className="inline-flex items-center gap-1 font-medium text-[color-mix(in_srgb,var(--success-text)_62%,var(--foreground))]">
          <RotateCcwIcon className="size-3 shrink-0" />
          <span>{t("settings.autonomyRollbackGuarantee")}</span>
        </span>
      </div>
    </div>
  );
}
