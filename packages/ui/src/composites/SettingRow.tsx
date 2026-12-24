"use client";

import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@ctrl-ui/react/ui/item";
import { useInkadeTranslation } from "@inkade/i18n";
import { AlertTriangleIcon, ChevronRightIcon } from "../icons/index.ts";
import type React from "react";
import { useId, useState } from "react";
import { cn } from "../lib/utils.ts";
import { GridDisclosure } from "../primitives/grid-disclosure.tsx";

export interface SettingsSectionHeaderProps {
  readonly title: string;
  readonly description?: React.ReactNode | undefined;
  readonly actions?: React.ReactNode | undefined;
}

export function SettingsSectionHeader({
  title,
  description,
  actions,
}: SettingsSectionHeaderProps): React.ReactElement {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
      <div className="min-w-0 flex-1 space-y-1">
        <h1 className="font-heading text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
          {title}
        </h1>
        {description ? (
          <p className="text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export interface SettingsGroupProps {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly action?: React.ReactNode | undefined;
  readonly children: React.ReactNode;
  readonly className?: string | undefined;
}

export function SettingsGroup({
  title,
  description,
  action,
  children,
  className,
}: SettingsGroupProps): React.ReactElement {
  return (
    <section className="flex flex-col gap-2.5">
      {title || description || action ? (
        <div className="flex items-end justify-between gap-3 px-0.5">
          <div className="min-w-0 flex-1 space-y-0.5">
            {title ? (
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {title}
              </h2>
            ) : null}
            {description ? (
              <p className="text-xs text-muted-foreground">{description}</p>
            ) : null}
          </div>
          {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
        </div>
      ) : null}
      <div
        className={cn(
          "divide-y divide-border/70 overflow-hidden rounded-[var(--radius-panel)] border border-border/70 bg-card/30 text-card-foreground",
          className,
        )}
      >
        {children}
      </div>
    </section>
  );
}

export interface SettingsDisclosureProps {
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode | undefined;
  readonly badge?: React.ReactNode | undefined;
  readonly open?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly settingId?: string | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
  readonly toggleTestId?: string | undefined;
  readonly children: React.ReactNode;
}

/**
 * Collapsible settings group backed by GridDisclosure with unified SettingsGroup panel geometry.
 */
export function SettingsDisclosure({
  title,
  description,
  badge,
  open,
  defaultOpen = false,
  onOpenChange,
  settingId,
  className,
  testId,
  toggleTestId,
  children,
}: SettingsDisclosureProps): React.ReactElement {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const contentId = useId();
  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : internalOpen;
  const rowId = settingId ? `setting-${settingId}` : undefined;

  const handleToggle = (): void => {
    const next = !isOpen;
    if (!isControlled) {
      setInternalOpen(next);
    }
    onOpenChange?.(next);
  };

  return (
    <section
      className={cn(
        "overflow-hidden rounded-[var(--radius-panel)] border border-border/70 bg-card/30 text-card-foreground",
        className,
      )}
      data-open={isOpen ? "true" : "false"}
      data-setting-id={settingId}
      data-slot="settings-disclosure"
      data-testid={testId}
      id={rowId}
    >
      <button
        aria-controls={contentId}
        aria-expanded={isOpen}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors duration-[var(--duration-fast)] hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--border-focus)] sm:px-5"
        data-testid={toggleTestId}
        onClick={handleToggle}
        type="button"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">{title}</span>
            {badge}
          </div>
          {description ? (
            <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
          ) : null}
        </div>
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
            isOpen && "rotate-90",
          )}
        />
      </button>
      <GridDisclosure duration="quick" id={contentId} open={isOpen}>
        <div className="divide-y divide-border/70 border-t border-border/70">
          {children}
        </div>
      </GridDisclosure>
    </section>
  );
}

export interface SettingRowProps {
  readonly settingId?: string | undefined;
  readonly highlighted?: boolean | undefined;
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode | undefined;
  readonly badge?: React.ReactNode | undefined;
  readonly children?: React.ReactNode | undefined;
  readonly layout?: "horizontal" | "vertical" | undefined;
  readonly className?: string | undefined;
}

export function SettingRow({
  settingId,
  highlighted = false,
  title,
  description,
  badge,
  children,
  layout = "horizontal",
  className,
}: SettingRowProps): React.ReactElement {
  const rowId = settingId ? `setting-${settingId}` : undefined;
  const isVertical = layout === "vertical";

  return (
    <Item
      className={cn(
        "flex-col flex-nowrap items-stretch rounded-none border-0 bg-transparent px-4 shadow-none transition-colors duration-[var(--duration-fast)] hover:bg-transparent sm:px-5",
        isVertical
          ? "gap-3.5 py-4"
          : "gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6",
        highlighted && "bg-primary/[0.05] ring-1 ring-inset ring-primary/40",
        className,
      )}
      data-highlighted={highlighted ? "true" : undefined}
      data-setting-id={settingId}
      id={rowId}
      variant="default"
    >
      <ItemContent
        className={cn("w-full gap-0", !isVertical && "min-w-0 flex-1 sm:w-auto")}
      >
        <div className="flex flex-wrap items-center gap-2">
          <ItemTitle className="text-sm font-medium text-foreground">{title}</ItemTitle>
          {badge}
        </div>
        {description ? (
          <ItemDescription
            className={cn(
              "line-clamp-none text-xs text-muted-foreground",
              !isVertical && "leading-relaxed",
            )}
          >
            {description}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {isVertical ? (
        children
      ) : children ? (
        <ItemActions className="flex shrink-0 items-center gap-2 self-start sm:self-auto">
          {children}
        </ItemActions>
      ) : null}
    </Item>
  );
}

export interface DangerZoneProps {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly children: React.ReactNode;
  readonly className?: string | undefined;
}

export function DangerZone({
  title,
  description,
  children,
  className,
}: DangerZoneProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <section
      className={cn(
        "overflow-hidden rounded-[var(--radius-panel)] border border-destructive-border bg-destructive/[0.025] dark:bg-destructive/[0.05]",
        className,
      )}
    >
      <div className="flex items-start gap-2.5 border-b border-destructive-border bg-destructive/[0.04] px-4 py-3 sm:px-5">
        <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-[color-mix(in_oklab,var(--destructive-text)_80%,var(--foreground))]" />
        <div className="min-w-0 space-y-0.5">
          {/* Tinted header backgrounds (`bg-destructive/[0.025]` + `bg-destructive/[0.04]`) push
              raw `--destructive-text` below WCAG AA in skins such as `linear` light;
              68% `--destructive-text` mixed toward `--foreground` exceeds 4.5:1 across all skins. */}
          <h2 className="text-sm font-semibold text-[color-mix(in_oklab,var(--destructive-text)_68%,var(--foreground))]">
            {title ?? t("settings.dangerZoneTitle")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {description ?? t("settings.dangerZoneDesc")}
          </p>
        </div>
      </div>
      <div className="divide-y divide-destructive/15">{children}</div>
    </section>
  );
}
