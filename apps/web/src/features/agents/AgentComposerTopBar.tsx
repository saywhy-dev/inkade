"use client";

import type { AdeKind } from "@inkade/core";
import { formatAdeKindLabel } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, getHostToneStyle, Input } from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import type React from "react";
import { useState } from "react";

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
    <div
      className={cn(
        "flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2",
        className,
      )}
      data-collapsed="true"
      data-slot="agent-composer-panel"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", getHostToneStyle(adeKind).dotClass)}
        />
        <span className="truncate text-xs font-medium text-foreground">
          {t("agentControl.composerCollapseLabel")}
        </span>
        <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
          · {t("agentControl.scopeBadgePrefix", { summary: scopeText })}
        </span>
      </div>
      <Button onClick={onExpand} size="xs" type="button" variant="outline">
        <AltArrowDownIcon className="size-3.5" />
        <span>{t("agentControl.composerExpand")}</span>
      </Button>
    </div>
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
  const [customHostOpen, setCustomHostOpen] = useState(false);
  const [customHostDraft, setCustomHostDraft] = useState("");

  const submitCustomHost = (): void => {
    const trimmed = customHostDraft.trim();
    if (trimmed) {
      onApplyCustomHost(trimmed);
      setCustomHostDraft("");
    }
    setCustomHostOpen(false);
  };

  return (
    <div
      className="flex min-h-[34px] flex-wrap items-center justify-between gap-2 border-b border-[var(--inkade-divider)] bg-muted/50 px-3 py-1"
      data-slot="composer-attachment-bar"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {!hideHostPicker ? (
          <>
            <span
              aria-hidden="true"
              className={cn("size-1.5 shrink-0 rounded-full", getHostToneStyle(adeKind).dotClass)}
            />
            <div className="flex min-w-0 flex-wrap items-center gap-0.5" role="group">
              {hostOptions.map((kind) => (
                <button
                  aria-pressed={adeKind === kind}
                  className={cn(
                    "cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)]",
                    adeKind === kind
                      ? "bg-card text-foreground ring-1 ring-border/70"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  data-ade-kind={kind}
                  key={kind}
                  onClick={() => onSelectHost(kind)}
                  type="button"
                >
                  {formatAdeKindLabel(kind, t)}
                </button>
              ))}
              {customHostOpen ? (
                <div className="flex items-center gap-1 pl-1">
                  <Input
                    aria-label={t("common.customHostLabel")}
                    className="h-6 w-28 text-[11px]"
                    onChange={(e) => setCustomHostDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        submitCustomHost();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setCustomHostOpen(false);
                      }
                    }}
                    placeholder={t("common.customHostPlaceholder")}
                    size="sm"
                    type="text"
                    value={customHostDraft}
                  />
                  <Button onClick={submitCustomHost} size="xs" type="button" variant="outline">
                    {t("common.useCustomHostBtn")}
                  </Button>
                </div>
              ) : (
                <button
                  aria-label={t("common.customHostLabel")}
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
                  onClick={() => setCustomHostOpen(true)}
                  title={t("common.customHostLabel")}
                  type="button"
                >
                  <AddIcon className="size-3" />
                </button>
              )}
            </div>
          </>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <span
          className="inline-flex max-w-52 items-center gap-1 truncate rounded-md border border-border/80 bg-card px-1.5 py-0.5 text-[11px] text-muted-foreground"
          data-slot="composer-scope-badge"
        >
          <ShieldCheckIcon aria-hidden="true" className="size-3 shrink-0 text-success-text" />
          <span className="truncate">
            {t("agentControl.scopeBadgePrefix", { summary: scopeText })}
          </span>
        </span>
        {collapsible ? (
          <Button
            aria-label={t("agentControl.composerCollapse")}
            onClick={onCollapse}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <AltArrowDownIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
