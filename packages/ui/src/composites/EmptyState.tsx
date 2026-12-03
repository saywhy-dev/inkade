"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../control-ui/adapters/inkade-empty.tsx";
import { cn } from "../lib/utils.ts";

export interface EmptyStateProps {
  readonly density?: "default" | "compact" | undefined;
  readonly icon?: React.ReactNode;
  readonly title?: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly actions?: React.ReactNode;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

export function EmptyState({
  density = "default",
  icon,
  title,
  description,
  actions,
  className,
  testId,
}: EmptyStateProps): React.ReactElement {
  return (
    <Empty className={className} density={density} data-testid={testId}>
      <EmptyHeader>
        {icon ? <EmptyMedia variant="icon">{icon}</EmptyMedia> : null}
        {title ? <EmptyTitle>{title}</EmptyTitle> : null}
        {description ? <EmptyDescription>{description}</EmptyDescription> : null}
      </EmptyHeader>
      {actions ? <EmptyContent>{actions}</EmptyContent> : null}
    </Empty>
  );
}

export interface SettingsEmptyCardProps {
  readonly icon?: React.ReactNode;
  readonly title?: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly actions?: React.ReactNode;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

/** Dashed empty card used across settings panels. */
export function SettingsEmptyCard({
  icon,
  title,
  description,
  actions,
  className,
  testId,
}: SettingsEmptyCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border/80 px-6 py-10 text-center",
        className,
      )}
      data-testid={testId}
    >
      <EmptyState
        actions={actions}
        density="compact"
        description={description}
        icon={icon}
        title={title ?? t("composites.settingsEmptyTitle")}
      />
    </div>
  );
}
