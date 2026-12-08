import type { ConnectHostKind, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { GridDisclosure, HostBrandIcon, Input, cn } from "@inkade/ui";
import { ChevronRightIcon } from "@inkade/ui/icons";
import type React from "react";

interface ConnectHostSelectorProps {
  readonly hostKinds: readonly ConnectHostKind[];
  readonly hostLabelMap: Readonly<Record<ConnectHostKind, string>>;
  readonly selectedHost: ConnectHostKind;
  readonly onSelectHost: (host: ConnectHostKind) => void;
}

export function ConnectHostSelector({
  hostKinds,
  hostLabelMap,
  selectedHost,
  onSelectHost,
}: ConnectHostSelectorProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-sm font-semibold text-foreground">{t("connect.step1HostTitle")}</h2>
      <div className="flex flex-wrap gap-1.5">
        {hostKinds.map((host) => {
          const active = selectedHost === host;
          return (
            <button
              aria-pressed={active}
              className={cn(
                "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors duration-[var(--duration-micro)]",
                active
                  ? "border-foreground bg-foreground text-background shadow-2xs"
                  : "border-border/80 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground",
              )}
              key={host}
              onClick={() => onSelectHost(host)}
              type="button"
            >
              <HostBrandIcon
                className="size-3.5 shrink-0"
                kind={host}
                variant={active ? "mono" : "color"}
              />
              <span>{hostLabelMap[host]}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

interface TokenPresetCustomizePanelProps {
  readonly open: boolean;
  readonly onToggleOpen: () => void;
  readonly hasCustomOverrides: boolean;
  readonly presetSpaceIds: readonly SpaceId[];
  readonly spaces: readonly Space[];
  readonly serverAlias: string;
  readonly manualToken: string;
  readonly onClearSpaces: () => void;
  readonly onToggleSpace: (spaceId: SpaceId) => void;
  readonly onServerAliasChange: (alias: string) => void;
  readonly onManualTokenChange: (token: string) => void;
}

export function TokenPresetCustomizePanel({
  open,
  onToggleOpen,
  hasCustomOverrides,
  presetSpaceIds,
  spaces,
  serverAlias,
  manualToken,
  onClearSpaces,
  onToggleSpace,
  onServerAliasChange,
  onManualTokenChange,
}: TokenPresetCustomizePanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col">
      <button
        aria-expanded={open}
        className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        data-testid="connect-customize-toggle"
        onClick={onToggleOpen}
        type="button"
      >
        <ChevronRightIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-[var(--duration-fast)]",
            open && "rotate-90",
          )}
        />
        <span>{t("connect.customizeToggle")}</span>
        {hasCustomOverrides && !open ? (
          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
            {presetSpaceIds.length > 0
              ? t("connect.customizeActiveSummary", { count: presetSpaceIds.length })
              : serverAlias}
          </span>
        ) : null}
      </button>

      <GridDisclosure open={open}>
        <div className="mt-3 flex flex-col gap-4 rounded-xl border border-border/70 bg-muted/30 p-4">
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t("connect.presetSpaceFilterLabel")}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                aria-pressed={presetSpaceIds.length === 0}
                className={cn(
                  "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs transition-colors duration-[var(--duration-micro)]",
                  presetSpaceIds.length === 0
                    ? "border-foreground bg-foreground text-background"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                )}
                onClick={onClearSpaces}
                type="button"
              >
                {t("connect.allSpacesPill")}
              </button>
              {spaces.map((space) => {
                const active = presetSpaceIds.includes(space.id);
                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs transition-colors duration-[var(--duration-micro)]",
                      active
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                    )}
                    key={space.id}
                    onClick={() => onToggleSpace(space.id)}
                    type="button"
                  >
                    {space.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              <span>{t("connect.serverNameLabel")}</span>
              <Input
                aria-label={t("connect.serverNameLabel")}
                onChange={(e) => onServerAliasChange(e.target.value)}
                size="sm"
                value={serverAlias}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground sm:col-span-2">
              <span>{t("connect.manualTokenLabel")}</span>
              <Input
                aria-label={t("connect.manualTokenPlaceholder")}
                onChange={(e) => onManualTokenChange(e.target.value)}
                placeholder={t("connect.manualTokenPlaceholder")}
                size="sm"
                type="password"
                value={manualToken}
              />
            </label>
          </div>
        </div>
      </GridDisclosure>
    </div>
  );
}
