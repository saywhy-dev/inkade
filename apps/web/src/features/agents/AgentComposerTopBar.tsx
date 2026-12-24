"use client";

import type { AdeKind } from "@inkade/core";
import { formatAdeKindLabel } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Card,
  cn,
  getHostToneStyle,
  HostKindPicker,
  StatusDot,
} from "@inkade/ui";
import { ChevronDownIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import type React from "react";

export interface AgentComposerCollapsedBannerProps {
  readonly adeKind: AdeKind;
  readonly scopeText: string;
  readonly className?: string | undefined;
  readonly onExpand: () => void;
}

export function AgentComposerCollapsedBanner({
  adeKind,
  scopeText,
  className,
  onExpand,
}: AgentComposerCollapsedBannerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Card
      className={cn(
        "flex-row items-center justify-between gap-2 px-3 py-2",
        className,
      )}
      data-collapsed="true"
      data-slot="agent-composer-panel"
    >
      <div className="flex min-w-0 items-center gap-2">
        <StatusDot className={getHostToneStyle(adeKind).dotClass} size="xs" />
        <span className="truncate text-xs font-medium text-foreground">
          {t("agentControl.composerCollapseLabel")}
        </span>
        <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
          · {t("agentControl.scopeBadgePrefix", { summary: scopeText })}
        </span>
      </div>
      <Button onClick={onExpand} size="xs" type="button" variant="outline">
        <ChevronDownIcon className="size-3.5" />
        <span>{t("agentControl.composerExpand")}</span>
      </Button>
    </Card>
  );
}

export interface AgentComposerTopBarProps {
  readonly adeKind: AdeKind;
  readonly hostOptions: readonly AdeKind[];
  readonly hideHostPicker: boolean;
  readonly scopeText: string;
  readonly collapsible: boolean;
  readonly onSelectHost: (kind: AdeKind) => void;
  readonly onApplyCustomHost: (rawHost: string) => void;
  readonly onCollapse: () => void;
}

export function AgentComposerTopBar({
  adeKind,
  hostOptions,
  hideHostPicker,
  scopeText,
  collapsible,
  onSelectHost,
  onApplyCustomHost,
  onCollapse,
}: AgentComposerTopBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className="flex min-h-[34px] flex-wrap items-center justify-between gap-2 border-b border-[var(--inkade-divider)] bg-muted/50 px-3 py-1"
      data-slot="composer-attachment-bar"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {!hideHostPicker ? (
          <HostKindPicker
            allowCustom
            customLabel={t("common.customHostLabel")}
            customPlaceholder={t("common.customHostPlaceholder")}
            customSubmitLabel={t("common.useCustomHostBtn")}
            leading={<StatusDot className={getHostToneStyle(adeKind).dotClass} size="xs" />}
            onChange={(next) => onSelectHost(next)}
            onSubmitCustom={(raw) => {
              if (raw) onApplyCustomHost(raw);
            }}
            options={hostOptions.map((kind) => ({
              value: kind,
              label: formatAdeKindLabel(kind, t),
              dataAttributes: { "data-ade-kind": kind },
            }))}
            size="xs"
            value={adeKind}
            variant="chips"
          />
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <span className="inline-flex max-w-52 shrink-0" data-slot="composer-scope-badge">
          <Badge
            className="max-w-full bg-card text-muted-foreground"
            size="sm"
            variant="outline"
          >
            <ShieldCheckIcon aria-hidden="true" className="size-3 shrink-0 text-success-text" />
            <span className="truncate">
              {t("agentControl.scopeBadgePrefix", { summary: scopeText })}
            </span>
          </Badge>
        </span>
        {collapsible ? (
          <Button
            aria-label={t("agentControl.composerCollapse")}
            onClick={onCollapse}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <ChevronDownIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
