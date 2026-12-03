"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { CloseIcon } from "@solar-icons/react/linear/close";
import type React from "react";
import { Badge } from "../control-ui/adapters/inkade-badge.tsx";
import { Button } from "../control-ui/adapters/inkade-button.tsx";
import { cn } from "../lib/utils.ts";

export interface FloatingBulkActionBarProps {
  readonly selectedLabel: React.ReactNode;
  readonly onClear?: (() => void) | undefined;
  readonly clearLabel?: string | undefined;
  readonly testId?: string | undefined;
  readonly className?: string | undefined;
  readonly children: React.ReactNode;
}

/** Stateless floating glass bar; business actions stay in the feature as children. */
export function FloatingBulkActionBar({
  selectedLabel,
  onClear,
  clearLabel,
  testId,
  className,
  children,
}: FloatingBulkActionBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedClearLabel = clearLabel ?? t("common.clear");

  return (
    <div
      className={cn(
        "fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] z-40 flex flex-col gap-1.5 rounded-[var(--radius-panel)] border border-[var(--border-overlay)] bg-popover/96 px-3 py-2 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-md md:inset-x-auto md:bottom-6 md:left-1/2 md:max-w-[94vw] md:-translate-x-1/2 md:flex-row md:flex-nowrap md:items-center md:gap-1.5 md:py-1.5",
        className,
      )}
      data-testid={testId}
    >
      <div className="flex items-center justify-between gap-2 md:contents">
        <Badge className="shrink-0 tabular-nums" size="sm" variant="secondary">
          {selectedLabel}
        </Badge>

        {onClear ? (
          <Button
            aria-label={resolvedClearLabel}
            className="shrink-0 md:order-last"
            onClick={onClear}
            size="icon-xs"
            title={resolvedClearLabel}
            variant="ghost"
          >
            <CloseIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1 md:flex-nowrap">{children}</div>
    </div>
  );
}
