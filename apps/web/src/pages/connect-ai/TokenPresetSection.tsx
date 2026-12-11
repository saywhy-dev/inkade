import {
  CONNECT_PRESET_TEMPLATES,
  type ConnectHostKind,
  type ConnectPresetId,
  type CreateApiTokenInput,
  type Space,
  type SpaceId,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCreateTokenMutation } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  CopyButton,
  HostBrandIcon,
  MonoPreviewBlock,
  SettingRow,
  SettingsGroup,
  cn,
} from "@inkade/ui";
import { CheckCircleIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  ConnectHostSelector,
  TokenPresetCustomizePanel,
} from "./TokenPresetCustomizePanel.tsx";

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

function buildPresetTokenInput(
  tmpl: (typeof CONNECT_PRESET_TEMPLATES)[number],
  presetSpaceIds: readonly SpaceId[],
): CreateApiTokenInput {
  let resolvedSpaceIds: "*" | SpaceId[];
  if (presetSpaceIds.length > 0) {
    resolvedSpaceIds = [...presetSpaceIds];
  } else if (tmpl.scopeTemplate.spaceIds === "*") {
    resolvedSpaceIds = "*";
  } else {
    resolvedSpaceIds = [...tmpl.scopeTemplate.spaceIds];
  }
  const scope: TokenScope = { ...tmpl.scopeTemplate, spaceIds: resolvedSpaceIds };
  return {
    name: `${tmpl.defaultTokenName} (${formatTimestamp(new Date().toISOString(), { variant: "month-day" })})`,
    scope,
  };
}

function TokenPresetGrid({
  selectedPresetId,
  onSelectPreset,
}: {
  readonly selectedPresetId: ConnectPresetId;
  readonly onSelectPreset: (presetId: ConnectPresetId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const presetCopyMap: Readonly<
    Record<ConnectPresetId, { readonly title: string; readonly desc: string; readonly badge: string }>
  > = {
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
  };

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="connect-preset-grid">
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
            onClick={() => onSelectPreset(preset.id)}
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
  );
}

function TokenPresetSnippetOutput({
  issuedSecret,
  snippetText,
  selectedHost,
  hostLabel,
}: {
  readonly issuedSecret: string;
  readonly snippetText: string;
  readonly selectedHost: ConnectHostKind;
  readonly hostLabel: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-3">
      {issuedSecret ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-success/35 bg-success/10 px-3.5 py-2.5 text-xs">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium text-success-text">{t("connect.newTokenSecretHint")}</span>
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
        copiedLabel={t("connect.copiedConfigToast", { host: hostLabel })}
        copyLabel={t("connect.copyConfigBtn")}
        title={
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-muted-foreground">
            <HostBrandIcon className="size-3.5 shrink-0" kind={selectedHost} variant="color" />
            <span>{hostLabel}</span>
          </span>
        }
        wrap
      />

      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <ShieldCheckIcon className="size-3.5 shrink-0 text-muted-foreground/80" />
        <span>{t("connect.quietGuardrailFooter")}</span>
      </p>
    </div>
  );
}

function TokenPresetActionControl({
  isAdmin,
  selectedPreset,
  issuedSecret,
  isPending,
  onGenerate,
}: {
  readonly isAdmin: boolean;
  readonly selectedPreset: (typeof CONNECT_PRESET_TEMPLATES)[number] | undefined;
  readonly issuedSecret: string;
  readonly isPending: boolean;
  readonly onGenerate: (preset: (typeof CONNECT_PRESET_TEMPLATES)[number]) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (!isAdmin) {
    return <span className="text-xs text-warning-text">{t("connect.adminRequiredNote")}</span>;
  }
  let label = t("connect.generatePresetAction");
  if (isPending) label = t("connect.generatingAction");
  else if (issuedSecret) label = t("connect.regeneratePresetAction");
  return (
    <Button
      disabled={!selectedPreset}
      loading={isPending}
      onClick={() => {
        if (selectedPreset) onGenerate(selectedPreset);
      }}
      size="sm"
    >
      <span>{label}</span>
    </Button>
  );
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
  const [selectedPresetId, setSelectedPresetId] = useState<ConnectPresetId>("daily_partner");
  const [presetSpaceIds, setPresetSpaceIds] = useState<readonly SpaceId[]>([]);
  const [customizeOpen, setCustomizeOpen] = useState(false);

  const selectedPreset = useMemo(
    () =>
      CONNECT_PRESET_TEMPLATES.find((p) => p.id === selectedPresetId) ??
      CONNECT_PRESET_TEMPLATES[0],
    [selectedPresetId],
  );

  const handleSelectPreset = (presetId: ConnectPresetId): void => {
    setSelectedPresetId(presetId);
    const tmpl = CONNECT_PRESET_TEMPLATES.find((p) => p.id === presetId);
    if (!tmpl || tmpl.defaultSpaceSlugs === "*") {
      setPresetSpaceIds([]);
      return;
    }
    setPresetSpaceIds(
      spaces.filter((s) => tmpl.defaultSpaceSlugs.includes(s.slug)).map((s) => s.id),
    );
  };

  const generateTokenMutation = useCreateTokenMutation({
    onSuccess: (created) => {
      onIssuedSecretChange(created.rawToken);
      onManualTokenChange(created.rawToken);
      inkadeNotifier.success(t("connect.tokenGeneratedToast", { name: created.token.name }));
    },
    onError: (err) => inkadeNotifier.error(t("connect.tokenGenerateFailedToast"), err),
  });

  const hasCustomOverrides =
    presetSpaceIds.length > 0 ||
    serverAlias.trim() !== "inkade" ||
    (manualToken.trim() !== "" && manualToken !== issuedSecret);

  return (
    <SettingsGroup
      action={
        <TokenPresetActionControl
          isAdmin={isAdmin}
          isPending={generateTokenMutation.isPending}
          issuedSecret={issuedSecret}
          onGenerate={(preset) =>
            generateTokenMutation.mutate(buildPresetTokenInput(preset, presetSpaceIds))
          }
          selectedPreset={selectedPreset}
        />
      }
      description={t("settings.itemsMcpDesc")}
      title={t("settings.itemsMcpTitle")}
    >
      <SettingRow
        badge={<Badge size="sm" variant="secondary">{t("connect.tabs.quickConnect")}</Badge>}
        layout="vertical"
        title={t("connect.step1HostTitle")}
      >
        <ConnectHostSelector
          hostKinds={hostKinds}
          hostLabelMap={hostLabelMap}
          onSelectHost={onSelectHost}
          selectedHost={selectedHost}
        />
      </SettingRow>

      <SettingRow
        description={t("connect.step2AccessDesc", { host: hostLabelMap[selectedHost] })}
        layout="vertical"
        title={t("connect.step2AccessTitle")}
      >
        <TokenPresetGrid onSelectPreset={handleSelectPreset} selectedPresetId={selectedPresetId} />
        <TokenPresetCustomizePanel
          hasCustomOverrides={hasCustomOverrides}
          manualToken={manualToken}
          onClearSpaces={() => setPresetSpaceIds([])}
          onManualTokenChange={onManualTokenChange}
          onServerAliasChange={onServerAliasChange}
          onToggleOpen={() => setCustomizeOpen((prev) => !prev)}
          onToggleSpace={(spaceId) =>
            setPresetSpaceIds((prev) =>
              prev.includes(spaceId) ? prev.filter((id) => id !== spaceId) : [...prev, spaceId],
            )
          }
          open={customizeOpen}
          presetSpaceIds={presetSpaceIds}
          serverAlias={serverAlias}
          spaces={spaces}
        />
        <TokenPresetSnippetOutput
          hostLabel={hostLabelMap[selectedHost]}
          issuedSecret={issuedSecret}
          selectedHost={selectedHost}
          snippetText={snippetText}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
