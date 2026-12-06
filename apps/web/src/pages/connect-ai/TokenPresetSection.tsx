import {
  CONNECT_PRESET_TEMPLATES,
  type ConnectHostKind,
  type ConnectPresetId,
  type Space,
  type SpaceId,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  Button,
  CopyButton,
  GridDisclosure,
  HostBrandIcon,
  Input,
  MonoPreviewBlock,
  cn,
} from "@inkade/ui";
import { CheckCircleIcon, ChevronRightIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";

export interface TokenPresetSectionProps {
  readonly hostKinds: readonly ConnectHostKind[];
  readonly hostLabelMap: Readonly<Record<ConnectHostKind, string>>;
  readonly selectedHost: ConnectHostKind;
  readonly onSelectHost: (host: ConnectHostKind) => void;
  readonly serverAlias: string;
  readonly onServerAliasChange: (alias: string) => void;
  readonly snippetText: string;
  readonly spaces: readonly Space[];
  readonly isAdmin: boolean;
  readonly issuedSecret: string;
  readonly manualToken: string;
  readonly onIssuedSecretChange: (secret: string) => void;
  readonly onManualTokenChange: (token: string) => void;
}

export function TokenPresetSection({
  hostKinds,
  hostLabelMap,
  selectedHost,
  onSelectHost,
  serverAlias,
  onServerAliasChange,
  snippetText,
  spaces,
  isAdmin,
  issuedSecret,
  manualToken,
  onIssuedSecretChange,
  onManualTokenChange,
}: TokenPresetSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const [selectedPresetId, setSelectedPresetId] = useState<ConnectPresetId>("daily_partner");
  const [presetSpaceIds, setPresetSpaceIds] = useState<readonly SpaceId[]>([]);
  const [customizeOpen, setCustomizeOpen] = useState(false);

  const presetCopyMap: Readonly<
    Record<
      ConnectPresetId,
      { readonly title: string; readonly desc: string; readonly badge: string }
    >
  > = useMemo(
    () => ({
      daily_partner: {
        title: t("connect.presets.daily_partner.title"),
        desc: t("connect.presets.daily_partner.desc"),
        badge: t("connect.presets.daily_partner.badge"),
      },
      research_assistant: {
        title: t("connect.presets.research_assistant.title"),
        desc: t("connect.presets.research_assistant.desc"),
        badge: t("connect.presets.research_assistant.badge"),
      },
      silent_triage: {
        title: t("connect.presets.silent_triage.title"),
        desc: t("connect.presets.silent_triage.desc"),
        badge: t("connect.presets.silent_triage.badge"),
      },
      readonly_oracle: {
        title: t("connect.presets.readonly_oracle.title"),
        desc: t("connect.presets.readonly_oracle.desc"),
        badge: t("connect.presets.readonly_oracle.badge"),
      },
    }),
    [t],
  );

  const selectedPreset = useMemo(
    () =>
      CONNECT_PRESET_TEMPLATES.find((p) => p.id === selectedPresetId) ??
      CONNECT_PRESET_TEMPLATES[0]!,
    [selectedPresetId],
  );

  const handleSelectPreset = (presetId: ConnectPresetId) => {
    setSelectedPresetId(presetId);
    const tmpl = CONNECT_PRESET_TEMPLATES.find((p) => p.id === presetId);
    if (!tmpl || tmpl.defaultSpaceSlugs === "*") {
      setPresetSpaceIds([]);
      return;
    }
    const matchedIds = spaces
      .filter((s) => tmpl.defaultSpaceSlugs.includes(s.slug))
      .map((s) => s.id);
    setPresetSpaceIds(matchedIds);
  };

  const togglePresetSpace = (spaceId: SpaceId) => {
    setPresetSpaceIds((prev) =>
      prev.includes(spaceId) ? prev.filter((id) => id !== spaceId) : [...prev, spaceId],
    );
  };

  const generateTokenMutation = useMutation({
    mutationFn: async () => {
      const tmpl = selectedPreset;
      let resolvedSpaceIds: "*" | SpaceId[];
      if (presetSpaceIds.length > 0) {
        resolvedSpaceIds = [...presetSpaceIds];
      } else if (tmpl.scopeTemplate.spaceIds === "*") {
        resolvedSpaceIds = "*";
      } else {
        resolvedSpaceIds = [...tmpl.scopeTemplate.spaceIds];
      }
      const scope: TokenScope = {
        ...tmpl.scopeTemplate,
        spaceIds: resolvedSpaceIds,
      };
      return client.tokens.create({
        name: `${tmpl.defaultTokenName} (${formatTimestamp(new Date().toISOString(), { variant: "month-day" })})`,
        scope,
      });
    },
    onSuccess: (created) => {
      onIssuedSecretChange(created.rawToken);
      onManualTokenChange(created.rawToken);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tokens() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.connectStatus() }),
      ]);
      inkadeNotifier.success(t("connect.tokenGeneratedToast", { name: created.token.name }));
    },
    onError: (err) => inkadeNotifier.error(t("connect.tokenGenerateFailedToast"), err),
  });

  const hasCustomOverrides =
    presetSpaceIds.length > 0 ||
    serverAlias.trim() !== "inkade" ||
    (manualToken.trim() !== "" && manualToken !== issuedSecret);

  let generateButtonLabel = t("connect.generatePresetAction");
  if (generateTokenMutation.isPending) {
    generateButtonLabel = t("connect.generatingAction");
  } else if (issuedSecret) {
    generateButtonLabel = t("connect.regeneratePresetAction");
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Step 1: Choose AI Host */}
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

      {/* Step 2: Role Preset + Instant Setup Config */}
      <section className="flex flex-col gap-5 rounded-2xl border bg-card p-5 shadow-[var(--shadow-card)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 sm:items-center">
          <div className="flex flex-col gap-0.5">
            <h2 className="text-sm font-semibold text-foreground">
              {t("connect.step2AccessTitle")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t("connect.step2AccessDesc", { host: hostLabelMap[selectedHost] })}
            </p>
          </div>

          {isAdmin ? (
            <Button
              loading={generateTokenMutation.isPending}
              onClick={() => generateTokenMutation.mutate()}
              size="sm"
            >
              <span>{generateButtonLabel}</span>
            </Button>
          ) : (
            <p className="text-xs text-warning-text">{t("connect.adminRequiredNote")}</p>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {CONNECT_PRESET_TEMPLATES.map((preset) => {
            const active = selectedPresetId === preset.id;
            return (
              <button
                aria-pressed={active}
                className={cn(
                  "flex cursor-pointer flex-col items-start justify-between gap-2.5 rounded-xl border p-3.5 text-left transition-[border-color,background-color,box-shadow] duration-[var(--duration-micro)]",
                  active
                    ? "border-primary bg-primary/[0.06] ring-1 ring-primary/25"
                    : "border-border/80 bg-background/70 hover:border-foreground/20 hover:bg-background",
                )}
                key={preset.id}
                onClick={() => handleSelectPreset(preset.id)}
                type="button"
              >
                <div className="flex w-full flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-foreground">
                      {presetCopyMap[preset.id].title}
                    </span>
                    {active ? <CheckCircleIcon className="size-3.5 shrink-0 text-primary" /> : null}
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {presetCopyMap[preset.id].desc}
                  </p>
                </div>
                <span
                  className={cn(
                    "font-mono text-[11px]",
                    active ? "font-medium text-primary" : "text-muted-foreground",
                  )}
                >
                  {presetCopyMap[preset.id].badge}
                </span>
              </button>
            );
          })}
        </div>

        {/* Progressive disclosure for Space restrictions, Server Alias & existing token */}
        <div className="flex flex-col">
          <button
            aria-expanded={customizeOpen}
            className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            data-testid="connect-customize-toggle"
            onClick={() => setCustomizeOpen((prev) => !prev)}
            type="button"
          >
            <ChevronRightIcon
              className={cn(
                "size-3.5 shrink-0 transition-transform duration-[var(--duration-fast)]",
                customizeOpen && "rotate-90",
              )}
            />
            <span>{t("connect.customizeToggle")}</span>
            {hasCustomOverrides && !customizeOpen ? (
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                {presetSpaceIds.length > 0
                  ? t("connect.customizeActiveSummary", { count: presetSpaceIds.length })
                  : serverAlias}
              </span>
            ) : null}
          </button>

          <GridDisclosure open={customizeOpen}>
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
                    onClick={() => setPresetSpaceIds([])}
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
                        onClick={() => togglePresetSpace(space.id)}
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

        {issuedSecret ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-success/35 bg-success/10 px-3.5 py-2.5 text-xs">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-success-text">
                {t("connect.newTokenSecretHint")}
              </span>
              <code className="truncate font-mono text-[11px] text-foreground">{issuedSecret}</code>
            </div>
            <CopyButton
              copiedLabel={t("connect.copiedTokenToast")}
              label={t("connect.copyTokenBtn")}
              showLabel
              size="xs"
              value={issuedSecret}
              variant="outline"
            />
          </div>
        ) : null}

        <MonoPreviewBlock
          content={snippetText}
          copiedLabel={t("connect.copiedConfigToast", {
            host: hostLabelMap[selectedHost],
          })}
          copyLabel={t("connect.copyConfigBtn")}
          title={
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-muted-foreground">
              <HostBrandIcon className="size-3.5 shrink-0" kind={selectedHost} variant="color" />
              <span>{hostLabelMap[selectedHost]}</span>
            </span>
          }
          wrap
        />

        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheckIcon className="size-3.5 shrink-0 text-muted-foreground/80" />
          <span>{t("connect.quietGuardrailFooter")}</span>
        </p>
      </section>
    </div>
  );
}
