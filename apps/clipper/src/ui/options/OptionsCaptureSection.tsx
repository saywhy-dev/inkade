import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
  TagChipsInput,
  type TagSuggestionItem,
} from "@inkade/ui/composites";
import { Field, FieldLabel, Switch } from "@inkade/ui/primitives";
import { CLIP_MODES, HIGHLIGHT_COLORS } from "../../shared/clipper-catalog.ts";
import { HostKindPicker } from "../HostKindPicker.tsx";
import { SpaceSelectField } from "../shared/SpaceSelectField.tsx";
import { TypedSelectField } from "../shared/TypedSelectField.tsx";
import { OptionsCapturePreviewCard } from "./OptionsCapturePreviewCard.tsx";
import { OptionsReaderDefaultsGroup } from "./OptionsReaderDefaultsGroup.tsx";
import type { OptionsCaptureSettings } from "./useOptionsController.ts";

export interface OptionsCaptureSectionProps {
  readonly capture: OptionsCaptureSettings;
  readonly spaces: readonly Space[];
  readonly tagSuggestions: readonly TagSuggestionItem[];
  readonly onUpdatePatch: (nextPatch: Partial<OptionsCaptureSettings>) => void;
}

export function OptionsCaptureSection({
  capture,
  spaces,
  tagSuggestions,
  onUpdatePatch,
}: OptionsCaptureSectionProps) {
  const { t } = useInkadeTranslation();

  const matchedDefaultSpace = capture.defaultSpaceId
    ? spaces.find((s) => s.id === capture.defaultSpaceId)
    : undefined;
  const isDefaultSpaceInvalid = Boolean(
    capture.defaultSpaceId && spaces.length > 0 && !matchedDefaultSpace,
  );

  const captureToggles: readonly {
    readonly id: string;
    readonly label: string;
    readonly checked: boolean;
    readonly disabled?: boolean | undefined;
    readonly onChange: (checked: boolean) => void;
  }[] = [
    {
      id: "opt-mirror-images",
      label: t("clipper.mirrorImagesToggle"),
      checked: capture.mirrorImages,
      onChange: (checked) => onUpdatePatch({ mirrorImages: checked }),
    },
    {
      id: "opt-async-mirror",
      label: t("clipper.asyncImageMirrorToggle"),
      checked: capture.autoMirrorImagesAsync,
      disabled: !capture.mirrorImages,
      onChange: (checked) => onUpdatePatch({ autoMirrorImagesAsync: checked }),
    },
    {
      id: "opt-compress-webp",
      label: t("clipper.compressWebpToggle"),
      checked: capture.compressImagesToWebp,
      disabled: !capture.mirrorImages,
      onChange: (checked) => onUpdatePatch({ compressImagesToWebp: checked }),
    },
    {
      id: "opt-save-snapshot",
      label: t("clipper.saveSnapshotToggle"),
      checked: capture.saveHtmlSnapshot,
      onChange: (checked) => onUpdatePatch({ saveHtmlSnapshot: checked }),
    },
    {
      id: "opt-floating-toolbar",
      label: t("clipper.showFloatingToolbarToggle"),
      checked: capture.showFloatingToolbar,
      onChange: (checked) => onUpdatePatch({ showFloatingToolbar: checked }),
    },
    {
      id: "opt-auto-restore",
      label: t("clipper.autoRestoreHighlightsToggle"),
      checked: capture.autoRestoreHighlights,
      onChange: (checked) => onUpdatePatch({ autoRestoreHighlights: checked }),
    },
    {
      id: "opt-append-daily",
      label: t("clipper.defaultAppendDailyToggle"),
      checked: capture.defaultAppendToDaily,
      onChange: (checked) => onUpdatePatch({ defaultAppendToDaily: checked }),
    },
    {
      id: "opt-auto-close-popup",
      label: t("clipper.autoClosePopupToggle"),
      checked: capture.autoClosePopupOnClip,
      onChange: (checked) => onUpdatePatch({ autoClosePopupOnClip: checked }),
    },
  ];

  return (
    <div className="flex flex-col gap-5" data-testid="options-capture-section">
      <SettingsSectionHeader
        description={t("clipper.optionsCaptureAutoSaveNote")}
        title={t("clipper.optionsSectionCapture")}
      />

      <OptionsCapturePreviewCard
        capture={capture}
        isDefaultSpaceInvalid={isDefaultSpaceInvalid}
        matchedDefaultSpace={matchedDefaultSpace}
        onClearDefaultSpace={() => onUpdatePatch({ defaultSpaceId: "" })}
      />

      <SettingsGroup>
        <SettingRow
          layout="vertical"
          settingId="capture-defaults"
          title={t("clipper.optionsGroupDestinationTitle")}
        >
          <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
            <SpaceSelectField
              id="opt-space"
              includeUnspecified
              label={t("clipper.defaultSpaceLabel")}
              labelClassName="text-xs text-muted-foreground"
              onChange={(next) => onUpdatePatch({ defaultSpaceId: next })}
              spaces={spaces}
              value={isDefaultSpaceInvalid ? "" : capture.defaultSpaceId}
            />

            <TypedSelectField
              id="opt-mode"
              label={t("clipper.defaultClipModeLabel")}
              labelClassName="text-xs text-muted-foreground"
              onChange={(val) => onUpdatePatch({ clipMode: val })}
              options={CLIP_MODES}
              value={capture.clipMode}
            />
          </div>

          <Field className="w-full min-w-0">
            <FieldLabel className="text-xs text-muted-foreground" htmlFor="opt-tags">
              {t("clipper.defaultTagsLabel")}
            </FieldLabel>
            <TagChipsInput
              id="opt-tags"
              onChange={(next) => onUpdatePatch({ defaultTags: next })}
              placeholder={t("clipper.defaultTagsPlaceholder")}
              suggestions={tagSuggestions}
              tags={capture.defaultTags}
            />
          </Field>

          <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
            <TypedSelectField
              id="opt-color"
              label={t("clipper.defaultHighlightColorLabel")}
              labelClassName="text-xs text-muted-foreground"
              onChange={(val) => onUpdatePatch({ highlightColor: val })}
              options={HIGHLIGHT_COLORS}
              value={capture.highlightColor}
            />

            <Field className="w-full min-w-0">
              <FieldLabel className="text-xs text-muted-foreground" htmlFor="opt-ade">
                {t("clipper.defaultAdeKindLabel")}
              </FieldLabel>
              <HostKindPicker
                customInputId="opt-ade-custom-host"
                id="opt-ade"
                onChange={(next) => onUpdatePatch({ defaultAdeKind: next })}
                value={capture.defaultAdeKind}
              />
            </Field>
          </div>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup>
        <SettingRow
          layout="vertical"
          settingId="capture-media-header"
          title={t("clipper.optionsGroupMediaTitle")}
        >
          <span className="sr-only">{t("clipper.optionsGroupMediaTitle")}</span>
        </SettingRow>
        {captureToggles.map((item) => (
          <SettingRow
            className={item.disabled ? "opacity-55" : undefined}
            key={item.id}
            settingId={item.id}
            title={
              <label
                className={item.disabled ? "cursor-not-allowed" : "cursor-pointer"}
                htmlFor={item.id}
              >
                {item.label}
              </label>
            }
          >
            <Switch
              checked={item.checked}
              disabled={item.disabled}
              id={item.id}
              onCheckedChange={(checked) => item.onChange(Boolean(checked))}
            />
          </SettingRow>
        ))}
      </SettingsGroup>

      <OptionsReaderDefaultsGroup capture={capture} onUpdatePatch={onUpdatePatch} />
    </div>
  );
}
