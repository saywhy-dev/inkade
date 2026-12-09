"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { CloseIcon } from "../icons/index.ts";
import type React from "react";
import { cn } from "../lib/utils.ts";

export type InlineCalloutTone = "info" | "warning" | "danger" | "neutral";

const TONE_CLASS: Readonly<Record<InlineCalloutTone, string>> = {
  info: "border-info/30 bg-info/10 text-info-text",
  warning: "border-warning/35 bg-warning/10 text-warning-text",
  danger: "border-destructive/30 bg-destructive/10 text-destructive-text",
  neutral: "border-border/80 bg-muted/50 text-foreground",
};

export interface InlineCalloutProps {
  readonly tone?: InlineCalloutTone | undefined;
  readonly icon?: React.ReactNode;
  readonly title?: React.ReactNode;
  readonly children?: React.ReactNode;
  readonly actions?: React.ReactNode;
  readonly onDismiss?: (() => void) | undefined;
  readonly dismissLabel?: string | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

/** Compact inline strip for warnings, hints and dismissible notices. */
export function InlineCallout({
  tone = "neutral",
  icon,
  title,
  children,
  actions,
  onDismiss,
  dismissLabel,
  className,
  testId,
}: InlineCalloutProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-xs",
        TONE_CLASS[tone],
        className,
      )}
      data-testid={testId}
      data-tone={tone}
    >
      {icon ? <span className="mt-0.5 shrink-0 [&_svg]:size-3.5">{icon}</span> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {title ? <span className="font-medium">{title}</span> : null}
        {children ? <span className="min-w-0 text-[11px] opacity-90">{children}</span> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      {onDismiss ? (
        <button
          aria-label={dismissLabel ?? t("composites.dismissAria")}
          data-touch-expand="true"
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-70 transition-opacity [--inkade-touch-expand-block-pad:6px] [--inkade-touch-expand-inline-pad:3px] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
          onClick={onDismiss}
          type="button"
        >
          <CloseIcon className="size-3" />
        </button>
      ) : null}
    </div>
  );
}
