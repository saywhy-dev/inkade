import { MOTION_PROFILES, TYPESET_PRESETS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  INKADE_MEDIA_QUERIES,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { useMotionProfile, useTypesetPreset } from "../../features/shell/preferences-store.ts";
import { IconPackSelectRow } from "./appearance/IconPackSelectRow.tsx";
import { OpenSourceAttributions } from "./appearance/OpenSourceAttributions.tsx";
import { SkinSelectRow } from "./appearance/SkinSelectRow.tsx";
import {
  AccentPresetSettingCard,
  ShellStyleSettingCard,
  SurfaceThemeSettingCard,
} from "./appearance/ThemePreviewCards.tsx";
import { DescriptorSettingRows } from "./DescriptorSettingRows.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

export function AppearanceSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const [skinMenuOpen, setSkinMenuOpen] = useState(false);
  const [iconPackMenuOpen, setIconPackMenuOpen] = useState(false);
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const { typesetPreset, setTypesetPreset } = useTypesetPreset();
  const { motionProfile, setMotionProfile } = useMotionProfile();

  return (
    <div
      className="flex flex-col gap-6"
      data-icon-pack-menu-open={iconPackMenuOpen ? "true" : undefined}
      data-skin-menu-open={skinMenuOpen ? "true" : undefined}
    >
      <SettingsSectionHeader
        description={t("settings.sectionAppearanceDesc")}
        title={t("settings.sectionAppearanceLabel")}
      />

      {/* Device-local Appearance */}
      <SettingsGroup
        description={t("settings.appearanceDeviceGroupDesc")}
        title={t("settings.appearanceDeviceGroupTitle")}
      >
        {isDesktop ? <ShellStyleSettingCard /> : null}
        <SurfaceThemeSettingCard />
        <DescriptorSettingRows group="appearance-device" />
        <AccentPresetSettingCard />
        <SkinSelectRow onOpenChange={setSkinMenuOpen} open={skinMenuOpen} />
        <IconPackSelectRow onOpenChange={setIconPackMenuOpen} open={iconPackMenuOpen} />

        <SettingRow
          badge={
            <Badge size="sm" variant="secondary">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
              {t("settings.appearanceSmoothStreamBadge")}
            </Badge>
          }
          description={t("settings.appearanceStreamRhythmDesc")}
          highlighted={highlightedSettingId === "stream-rhythm"}
          layout="vertical"
          settingId="stream-rhythm"
          title={t("settings.appearanceStreamRhythmTitle")}
        >
          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {t("settings.appearanceTypesetLabel")}
              </span>
              <SegmentedControl size="sm">
                {TYPESET_PRESETS.map((preset) => {
                  const label =
                    preset === "compact"
                      ? t("settings.typesetCompact")
                      : preset === "relaxed"
                        ? t("settings.typesetRelaxed")
                        : `${t("settings.typesetStandard")} · ${t("settings.appearanceTypesetStandardNote")}`;
                  return (
                    <SegmentedControlItem
                      data-typeset-option={preset}
                      key={preset}
                      onClick={() => setTypesetPreset(preset)}
                      pressed={typesetPreset === preset}
                    >
                      {label}
                    </SegmentedControlItem>
                  );
                })}
              </SegmentedControl>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {t("settings.appearanceMotionProfileLabel")}
              </span>
              <SegmentedControl size="sm">
                {MOTION_PROFILES.map((profile) => (
                  <SegmentedControlItem
                    data-motion-option={profile}
                    key={profile}
                    onClick={() => setMotionProfile(profile)}
                    pressed={motionProfile === profile}
                  >
                    {profile === "comfort"
                      ? t("settings.motionComfort")
                      : t("settings.motionReducedPulse")}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          </div>
        </SettingRow>
      </SettingsGroup>

      {/* Cross-device Synced Reading & Workspace Preferences */}
      <SettingsGroup
        description={t("settings.appearanceSyncedGroupDesc")}
        title={t("settings.appearanceSyncedGroupTitle")}
      >
        <DescriptorSettingRows group="appearance-reading" />
      </SettingsGroup>

      <OpenSourceAttributions />
    </div>
  );
}
