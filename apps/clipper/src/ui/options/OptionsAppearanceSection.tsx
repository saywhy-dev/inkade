import { useInkadeTranslation } from "@inkade/i18n";
import {
  AccentPresetControl,
  IconPackSelectControl,
  SkinSelectControl,
  SurfaceThemeControl,
} from "@inkade/ui/appearance";
import { SettingRow, SettingsGroup, SettingsSectionHeader } from "@inkade/ui/composites";
import {
  RefreshIcon,
  SKIN_DEFAULT_ICON_PACKS,
  type InkadeIconPackPreference,
} from "@inkade/ui/icons";
import type { InkadeSkinId } from "@inkade/ui/primitives";
import { Badge, Button, Switch } from "@inkade/ui/primitives";
import { useState } from "react";
import type { OptionsCaptureSettings } from "./useOptionsController.ts";

export interface OptionsAppearanceSectionProps {
  readonly capture: OptionsCaptureSettings;
  readonly hasValidCredentials: boolean;
  readonly syncingAppearance: boolean;
  readonly previewSkinId: InkadeSkinId | null;
  readonly previewIconPackPreference: InkadeIconPackPreference | null;
  readonly skinMenuOpen: boolean;
  readonly onSkinMenuOpenChange: (open: boolean) => void;
  readonly onPreviewSkinChange: (next: InkadeSkinId | null) => void;
  readonly onPreviewIconPackChange: (next: InkadeIconPackPreference | null) => void;
  readonly onSyncAppearanceNow: () => void;
  readonly onUpdatePatch: (nextPatch: Partial<OptionsCaptureSettings>) => void;
}

export function OptionsAppearanceSection({
  capture,
  hasValidCredentials,
  syncingAppearance,
  previewSkinId,
  previewIconPackPreference,
  skinMenuOpen,
  onSkinMenuOpenChange,
  onPreviewSkinChange,
  onPreviewIconPackChange,
  onSyncAppearanceNow,
  onUpdatePatch,
}: OptionsAppearanceSectionProps) {
  const { t } = useInkadeTranslation();
  const [iconMenuOpen, setIconMenuOpen] = useState(false);

  const effectiveSkinId = previewSkinId ?? capture.uiSkinId;
  const recommendedIconPackId = SKIN_DEFAULT_ICON_PACKS[effectiveSkinId];

  return (
    <div className="flex flex-col gap-5">
      <SettingsSectionHeader
        actions={
          <Button
            disabled={!hasValidCredentials || syncingAppearance}
            onClick={onSyncAppearanceNow}
            size="xs"
            variant="outline"
          >
            <RefreshIcon className="size-3" />
            <span>{t("clipper.syncAppearanceNowBtn")}</span>
          </Button>
        }
        description={t("clipper.appearanceSectionDesc")}
        title={t("clipper.appearanceSectionTitle")}
      />

      <SettingsGroup>
        <SettingRow
          badge={
            <Badge
              className={capture.followMainAppAppearance ? "ink-badge ok" : undefined}
              size="sm"
              variant={capture.followMainAppAppearance ? "outline" : "secondary"}
            >
              {capture.followMainAppAppearance
                ? t("clipper.followMainAppAppearanceSyncedBadge")
                : t("clipper.followMainAppAppearanceManualBadge")}
            </Badge>
          }
          description={t("clipper.followMainAppAppearanceDesc")}
          settingId="follow-main-app-appearance"
          title={t("clipper.followMainAppAppearanceTitle")}
        >
          <Switch
            checked={capture.followMainAppAppearance}
            id="opt-follow-appearance"
            onCheckedChange={(checked) =>
              onUpdatePatch({ followMainAppAppearance: Boolean(checked) })
            }
          />
        </SettingRow>

        <SurfaceThemeControl
          includeSystemOption
          onChange={(next) =>
            onUpdatePatch({ surfaceTheme: next, followMainAppAppearance: false })
          }
          systemLabel={t("clipper.surfaceSystem")}
          value={capture.surfaceTheme}
        />

        <AccentPresetControl
          onChange={(next) =>
            onUpdatePatch({ accentPreset: next, followMainAppAppearance: false })
          }
          value={capture.accentPreset}
        />

        <SkinSelectControl
          iconPackPreference={capture.iconPackPreference}
          onChange={(nextSkinId) =>
            onUpdatePatch({ uiSkinId: nextSkinId, followMainAppAppearance: false })
          }
          onOpenChange={onSkinMenuOpenChange}
          onPreviewChange={onPreviewSkinChange}
          open={skinMenuOpen}
          previewValue={previewSkinId}
          value={capture.uiSkinId}
        />

        <IconPackSelectControl
          onChange={(nextPref) =>
            onUpdatePatch({ iconPackPreference: nextPref, followMainAppAppearance: false })
          }
          onOpenChange={setIconMenuOpen}
          onPreviewChange={onPreviewIconPackChange}
          open={iconMenuOpen}
          previewValue={previewIconPackPreference}
          recommendedPackId={recommendedIconPackId}
          value={capture.iconPackPreference}
        />
      </SettingsGroup>
    </div>
  );
}
