import {
  CONNECT_PRESET_TEMPLATES,
  type ConnectPresetId,
  type Space,
  type SpaceId,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { Badge, Button, CopyButton, Input, cn } from "@inkade/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";

export interface TokenPresetSectionProps {
  readonly spaces: readonly Space[];
  readonly isAdmin: boolean;
  readonly issuedSecret: string;
  readonly manualToken: string;
  readonly onIssuedSecretChange: (secret: string) => void;
  readonly onManualTokenChange: (token: string) => void;
}

export function TokenPresetSection({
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

  return (
    <section className="flex flex-col gap-2 rounded-xl border bg-card p-3 shadow-[var(--shadow-card)]">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-semibold text-foreground">{t("connect.step1Title")}</h2>
        <p className="text-xs text-muted-foreground">{t("connect.step1Desc")}</p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {CONNECT_PRESET_TEMPLATES.map((preset) => {
          const active = selectedPresetId === preset.id;
          return (
            <button
              aria-pressed={active}
              className={cn(
                "flex cursor-pointer flex-col items-start justify-between gap-1 rounded-lg border p-2 text-left transition-[border-color,background-color,box-shadow] duration-[var(--duration-micro)]",
                active
                  ? "border-primary bg-primary/10 ring-2 ring-primary/25"
                  : "border-border bg-background hover:bg-muted/60",
              )}
              key={preset.id}
              onClick={() => handleSelectPreset(preset.id)}
              type="button"
            >
              <div className="flex w-full flex-col gap-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {presetCopyMap[preset.id].title}
                  </span>
                  {active && <CheckCircleIcon className="size-3.5 shrink-0 text-primary" />}
                </div>
                <p className="text-[11px] leading-snug text-foreground/75">
                  {presetCopyMap[preset.id].desc}
                </p>
              </div>
              <Badge size="sm" variant={active ? "default" : "secondary"}>
                {presetCopyMap[preset.id].badge}
              </Badge>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted-foreground">
          {t("connect.presetSpaceFilterLabel")}
        </span>
        <button
          aria-pressed={presetSpaceIds.length === 0}
          className={cn(
            "cursor-pointer rounded-full border px-2 py-px text-xs transition-colors duration-[var(--duration-micro)]",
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
                "cursor-pointer rounded-full border px-2 py-px text-xs transition-colors duration-[var(--duration-micro)]",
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

      <div className="flex flex-wrap items-center gap-2">
        {isAdmin ? (
          <Button
            loading={generateTokenMutation.isPending}
            onClick={() => generateTokenMutation.mutate()}
            size="sm"
          >
            <span>
              {generateTokenMutation.isPending
                ? t("connect.generatingAction")
                : t("connect.generatePresetAction")}
            </span>
          </Button>
        ) : (
          <p className="text-xs text-warning-text">{t("connect.adminRequiredNote")}</p>
        )}
        <Input
          aria-label={t("connect.manualTokenPlaceholder")}
          className="min-w-60 flex-1"
          onChange={(e) => onManualTokenChange(e.target.value)}
          placeholder={t("connect.manualTokenPlaceholder")}
          size="sm"
          type="password"
          value={manualToken}
        />
      </div>

      {issuedSecret ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-1.5 text-xs">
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
    </section>
  );
}
