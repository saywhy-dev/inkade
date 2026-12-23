import { useInkadeTranslation } from "@inkade/i18n";
import {
  AccentPresetControl,
  IconPackSelectControl,
  SkinSelectControl,
  SurfaceThemeControl,
} from "@inkade/ui/appearance";
import { InlineCallout, SettingsGroup, SettingsSectionHeader } from "@inkade/ui/composites";
import {
  RotateCcwIcon,
  SKIN_DEFAULT_ICON_PACKS,
  type InkadeIconPackPreference,
} from "@inkade/ui/icons";
import { Button, type InkadeSkinId } from "@inkade/ui/primitives";
import { useState } from "react";
import { DEFAULT_CLIPPER_SETTINGS } from "../../shared/storage/settings.ts";
import type { OptionsCaptureSettings } from "./useOptionsController.ts";

export interface OptionsAppearanceSectionProps {
  readonly capture: OptionsCaptureSettings;
  readonly previewSkinId: InkadeSkinId | null;
  readonly previewIconPackPreference: InkadeIconPackPreference | null;
  readonly skinMenuOpen: boolean;
  readonly onSkinMenuOpenChange: (open: boolean) => void;
  readonly onPreviewSkinChange: (next: InkadeSkinId | null) => void;
  readonly onPreviewIconPackChange: (next: InkadeIconPackPreference | null) => void;
  readonly onUpdatePatch: (nextPatch: Partial<OptionsCaptureSettings>) => void;
}

export function OptionsAppearanceSection({
  capture,
  previewSkinId,
  previewIconPackPreference,
  skinMenuOpen,
  onSkinMenuOpenChange,
  onPreviewSkinChange,
  onPreviewIconPackChange,
  onUpdatePatch,
}: OptionsAppearanceSectionProps) {
  const { t } = useInkadeTranslation();
  const [iconMenuOpen, setIconMenuOpen] = useState(false);

  const effectiveSkinId = previewSkinId ?? capture.uiSkinId;
  const recommendedIconPackId = SKIN_DEFAULT_ICON_PACKS[effectiveSkinId];

  const isDefaultAppearance =
    capture.surfaceTheme === DEFAULT_CLIPPER_SETTINGS.surfaceTheme &&
    capture.accentPreset === DEFAULT_CLIPPER_SETTINGS.accentPreset &&
    capture.uiSkinId === DEFAULT_CLIPPER_SETTINGS.uiSkinId &&
    capture.iconPackPreference === DEFAULT_CLIPPER_SETTINGS.iconPackPreference;

  const handleResetAppearance = () => {
    onPreviewSkinChange(null);
    onPreviewIconPackChange(null);
    onUpdatePatch({
      surfaceTheme: DEFAULT_CLIPPER_SETTINGS.surfaceTheme,
      accentPreset: DEFAULT_CLIPPER_SETTINGS.accentPreset,
      uiSkinId: DEFAULT_CLIPPER_SETTINGS.uiSkinId,
      iconPackPreference: DEFAULT_CLIPPER_SETTINGS.iconPackPreference,
    });
  };

  return (
    <div className="flex flex-col gap-5" data-testid="options-appearance-section">
      <SettingsSectionHeader
        actions={
          <Button
            data-testid="appearance-reset-btn"
            disabled={isDefaultAppearance}
            onClick={handleResetAppearance}
            size="xs"
            type="button"
            variant="outline"
          >
            <RotateCcwIcon className="size-3" />
            <span>{t("clipper.appearanceResetBtn")}</span>
          </Button>
        }
        description={t("clipper.appearanceSectionDesc")}
        title={t("clipper.appearanceSectionTitle")}
      />

      <InlineCallout tone="info">
        {t("clipper.appearanceScopeNote")}
      </InlineCallout>

      <SettingsGroup>
        <SurfaceThemeControl
          includeSystemOption
          onChange={(next) => onUpdatePatch({ surfaceTheme: next })}
          systemLabel={t("clipper.surfaceSystem")}
          value={capture.surfaceTheme}
        />

        <AccentPresetControl
          onChange={(next) => onUpdatePatch({ accentPreset: next })}
          value={capture.accentPreset}
        />

        <SkinSelectControl
          iconPackPreference={capture.iconPackPreference}
          onChange={(nextSkinId) => onUpdatePatch({ uiSkinId: nextSkinId })}
          onOpenChange={onSkinMenuOpenChange}
          onPreviewChange={onPreviewSkinChange}
          open={skinMenuOpen}
          previewValue={previewSkinId}
          value={capture.uiSkinId}
        />

        <IconPackSelectControl
          onChange={(nextPref) => onUpdatePatch({ iconPackPreference: nextPref })}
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
