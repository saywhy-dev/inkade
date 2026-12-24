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
  type EmptySurface,
} from "../control-ui/adapters/inkade-empty.tsx";
import { cn } from "../lib/utils.ts";

export interface EmptyStateProps {
  readonly density?: "default" | "compact" | undefined;
  readonly surface?: EmptySurface | undefined;
  readonly icon?: React.ReactNode;
  readonly title?: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly actions?: React.ReactNode;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

export function EmptyState({
  density = "default",
  surface = "default",
  icon,
  title,
  description,
  actions,
  className,
  testId,
}: EmptyStateProps): React.ReactElement {
  return (
    <Empty className={className} data-testid={testId} density={density} surface={surface}>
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
    <EmptyState
      actions={actions}
      className={cn("rounded-[var(--radius-panel)]", className)}
      density="compact"
      description={description}
      icon={icon}
      surface="dashed"
      testId={testId}
      title={title ?? t("composites.settingsEmptyTitle")}
    />
  );
}
