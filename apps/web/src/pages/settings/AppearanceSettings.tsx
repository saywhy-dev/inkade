import {
  ACCENT_PRESETS,
  type AccentPreset,
  type ShellStyle,
  type SurfaceTheme,
  TYPESET_PRESETS,
  type TypesetPreset,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  INKADE_MEDIA_QUERIES,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getAccentLabels } from "../../components/shell/domain-labels.ts";
import {
  useAccentPreset,
  useShellStyle,
  useSurfaceTheme,
  useThemePreference,
  useTypesetPreset,
} from "../../features/shell/preferences-store.ts";
import { IconPackSelectRow } from "./appearance/IconPackSelectRow.tsx";
import { SkinSelectRow } from "./appearance/SkinSelectRow.tsx";
import { DescriptorSettingRows } from "./DescriptorSettingRows.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

type UnifiedThemeMode = "system" | SurfaceTheme;

function AppearanceDeviceSelectRows({
  highlightedSettingId,
  isDesktop,
}: {
  readonly highlightedSettingId: string | null;
  readonly isDesktop: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { preference, setPreference } = useThemePreference();
  const { surfaceTheme, setSurfaceTheme } = useSurfaceTheme();
  const { shellStyle, setShellStyle } = useShellStyle();
  const { accent, setAccent } = useAccentPreset();
  const { typesetPreset, setTypesetPreset } = useTypesetPreset();

  const accentLabels = getAccentLabels(t, "short");
  const currentThemeMode: UnifiedThemeMode = preference === "system" ? "system" : surfaceTheme;
  const themeLabels: Readonly<Record<UnifiedThemeMode, string>> = {
    system: t("settings.appearanceThemeModeSystem"),
    light: t("settings.appearanceThemeModeLight"),
    "light-dimmed": t("settings.appearanceThemeModeLightDimmed"),
    dark: t("settings.appearanceThemeModeDark"),
    "dark-dimmed": t("settings.appearanceThemeModeDarkDimmed"),
  };
  const shellLabels: Readonly<Record<ShellStyle, string>> = {
    flush: t("settings.shellFlushLabel"),
    inset: t("settings.shellInsetLabel"),
  };
  const typesetLabels: Readonly<Record<TypesetPreset, string>> = {
    compact: t("settings.typesetCompact"),
    standard: t("settings.typesetStandard"),
    relaxed: t("settings.typesetRelaxed"),
  };

  return (
    <>
      <SettingRow
        description={t("settings.appearanceSurfaceDesc")}
        highlighted={highlightedSettingId === "surface-theme"}
        settingId="surface-theme"
        title={t("settings.appearanceSurfaceTitle")}
      >
        <Select<UnifiedThemeMode>
          onValueChange={(next) => {
            if (!next) return;
            if (next === "system") setPreference("system");
            else setSurfaceTheme(next);
          }}
          value={currentThemeMode}
        >
          <SelectTrigger aria-label={t("settings.appearanceSurfaceTitle")} className="min-w-52 sm:min-w-60" size="sm">
            <SelectValue>{themeLabels[currentThemeMode]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {(["system", "light", "light-dimmed", "dark", "dark-dimmed"] as const).map((mode) => (
              <SelectItem key={mode} value={mode}>{themeLabels[mode]}</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </SettingRow>

      {isDesktop ? (
        <SettingRow
          description={t("settings.appearanceShellDesc")}
          highlighted={highlightedSettingId === "shell-style"}
          settingId="shell-style"
          title={t("settings.appearanceShellTitle")}
        >
          <Select<ShellStyle> onValueChange={(next) => { if (next) setShellStyle(next); }} value={shellStyle}>
            <SelectTrigger aria-label={t("settings.appearanceShellTitle")} className="min-w-52 sm:min-w-60" size="sm">
              <SelectValue>{shellLabels[shellStyle]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="flush">{shellLabels.flush}</SelectItem>
              <SelectItem value="inset">{shellLabels.inset}</SelectItem>
            </SelectPopup>
          </Select>
        </SettingRow>
      ) : null}

      <SettingRow
        description={t("settings.appearanceAccentDesc")}
        highlighted={highlightedSettingId === "accent-preset"}
        settingId="accent-preset"
        title={t("settings.appearanceAccentTitle")}
      >
        <Select<AccentPreset> onValueChange={(next) => { if (next) setAccent(next); }} value={accent}>
          <SelectTrigger aria-label={t("settings.appearanceAccentTitle")} className="min-w-52 sm:min-w-60" size="sm">
            <SelectValue>{accentLabels[accent]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {ACCENT_PRESETS.map((preset) => (
              <SelectItem key={preset} value={preset}>{accentLabels[preset]}</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </SettingRow>

      <SettingRow
        description={t("settings.appearanceStreamRhythmDesc")}
        highlighted={highlightedSettingId === "stream-rhythm"}
        settingId="stream-rhythm"
        title={t("settings.appearanceTypesetLabel")}
      >
        <Select<TypesetPreset> onValueChange={(next) => { if (next) setTypesetPreset(next); }} value={typesetPreset}>
          <SelectTrigger aria-label={t("settings.appearanceTypesetLabel")} className="min-w-52 sm:min-w-60" size="sm">
            <SelectValue>{typesetLabels[typesetPreset]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {TYPESET_PRESETS.map((preset) => (
              <SelectItem key={preset} value={preset}>{typesetLabels[preset]}</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </SettingRow>
    </>
  );
}

export function AppearanceSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const [skinMenuOpen, setSkinMenuOpen] = useState(false);
  const [iconPackMenuOpen, setIconPackMenuOpen] = useState(false);
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);

  return (
    <div
      className="flex flex-col gap-4"
      data-icon-pack-menu-open={iconPackMenuOpen ? "true" : undefined}
      data-skin-menu-open={skinMenuOpen ? "true" : undefined}
    >
      <SettingsSectionHeader
        description={t("settings.sectionAppearanceDesc")}
        title={t("settings.sectionAppearanceLabel")}
      />

      <SettingsGroup
        className="[&_[data-testid=ui-skin-select-trigger]]:w-auto [&_[data-testid=ui-skin-select-trigger]]:min-w-52 sm:[&_[data-testid=ui-skin-select-trigger]]:min-w-60 [&_[data-testid=icon-pack-select-trigger]]:w-auto [&_[data-testid=icon-pack-select-trigger]]:min-w-52 sm:[&_[data-testid=icon-pack-select-trigger]]:min-w-60"
        title={t("settings.appearanceDeviceGroupTitle")}
      >
        <AppearanceDeviceSelectRows highlightedSettingId={highlightedSettingId} isDesktop={isDesktop} />
        <SkinSelectRow onOpenChange={setSkinMenuOpen} open={skinMenuOpen} />
        <IconPackSelectRow onOpenChange={setIconPackMenuOpen} open={iconPackMenuOpen} />
      </SettingsGroup>

      <SettingsGroup title={t("settings.appearanceSyncedGroupTitle")}>
        <DescriptorSettingRows group="appearance-reading" />
      </SettingsGroup>
    </div>
  );
}
