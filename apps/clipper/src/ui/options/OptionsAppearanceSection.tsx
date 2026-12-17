import { useInkadeTranslation } from "@inkade/i18n";
import {
  AccentPresetControl,
  IconPackSelectControl,
  SkinSelectControl,
  SurfaceThemeControl,
} from "@inkade/ui/appearance";
import { SettingsGroup, SettingsSectionHeader } from "@inkade/ui/composites";
import {
  SKIN_DEFAULT_ICON_PACKS,
  type InkadeIconPackPreference,
} from "@inkade/ui/icons";
import type { InkadeSkinId } from "@inkade/ui/primitives";
import { useState } from "react";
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

  return (
    <div className="flex flex-col gap-5">
      <SettingsSectionHeader
        description={t("clipper.appearanceSectionDesc")}
        title={t("clipper.appearanceSectionTitle")}
      />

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
