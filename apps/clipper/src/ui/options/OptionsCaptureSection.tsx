import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
  StepperNumberInput,
  TagChipsInput,
  type TagSuggestionItem,
} from "@inkade/ui/composites";
import {
  Field,
  FieldLabel,
  SegmentedControl,
  SegmentedControlItem,
  Switch,
} from "@inkade/ui/primitives";
import {
  CLIP_MODES,
  CLIPPER_LOCALES,
  CLIPPER_READER_FONT_SIZE,
  HIGHLIGHT_COLORS,
  READER_THEMES,
} from "../../shared/clipper-catalog.ts";
import { HostKindPicker } from "../HostKindPicker.tsx";
import { SpaceSelectField } from "../shared/SpaceSelectField.tsx";
import { TypedSelectField } from "../shared/TypedSelectField.tsx";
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
    <div className="flex flex-col gap-5">
      <SettingsSectionHeader
        description={t("clipper.optionsAutoSaveHint")}
        title={t("clipper.optionsSectionCapture")}
      />

      <SettingsGroup>
        <SettingRow
          layout="vertical"
          settingId="capture-defaults"
          title={t("clipper.optionsCaptureDefaultsTitle")}
        >
          <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
            <SpaceSelectField
              id="opt-space"
              includeUnspecified
              label={t("clipper.defaultSpaceLabel")}
              labelClassName="text-xs text-muted-foreground"
              onChange={(next) => onUpdatePatch({ defaultSpaceId: next })}
              spaces={spaces}
              value={capture.defaultSpaceId}
            />

            <TypedSelectField
              id="opt-locale"
              label={t("clipper.languageLabel")}
              labelClassName="text-xs text-muted-foreground"
              onChange={(val) => onUpdatePatch({ locale: val })}
              options={CLIPPER_LOCALES}
              value={capture.locale}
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

          <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,0.85fr)_minmax(0,1fr)]">
            <TypedSelectField
              id="opt-mode"
              label={t("clipper.defaultClipModeLabel")}
              labelClassName="text-xs text-muted-foreground"
              onChange={(val) => onUpdatePatch({ clipMode: val })}
              options={CLIP_MODES}
              value={capture.clipMode}
            />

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

        <SettingRow
          layout="vertical"
          settingId="reader-defaults"
          title={t("clipper.optionsReaderDefaultsTitle")}
        >
          <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
            <TypedSelectField
              id="opt-reader-theme"
              label={t("clipper.defaultReaderThemeLabel")}
              labelClassName="text-xs text-muted-foreground"
              onChange={(val) => onUpdatePatch({ readerTheme: val })}
              options={READER_THEMES}
              value={capture.readerTheme}
            />

            <Field className="w-full min-w-0">
              <FieldLabel className="text-xs text-muted-foreground" htmlFor="opt-reader-font">
                {t("clipper.defaultReaderFontSizeLabel")}
              </FieldLabel>
              <StepperNumberInput
                ariaLabel={t("clipper.defaultReaderFontSizeLabel")}
                id="opt-reader-font"
                max={CLIPPER_READER_FONT_SIZE.max}
                min={CLIPPER_READER_FONT_SIZE.min}
                onChange={(next) => onUpdatePatch({ readerFontSize: next })}
                unit="px"
                value={capture.readerFontSize}
              />
            </Field>
          </div>

          <div className="flex flex-wrap items-end gap-4">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground" id="opt-reader-font-family-label">
                {t("clipper.readerFontFamilyLabel")}
              </span>
              <SegmentedControl aria-labelledby="opt-reader-font-family-label" size="sm">
                <SegmentedControlItem
                  onClick={() => onUpdatePatch({ readerFontFamily: "sans" })}
                  pressed={capture.readerFontFamily === "sans"}
                >
                  {t("clipper.readerFontSans")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  onClick={() => onUpdatePatch({ readerFontFamily: "serif" })}
                  pressed={capture.readerFontFamily === "serif"}
                >
                  {t("clipper.readerFontSerif")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  onClick={() => onUpdatePatch({ readerFontFamily: "mono" })}
                  pressed={capture.readerFontFamily === "mono"}
                >
                  {t("clipper.readerFontMono")}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground" id="opt-reader-line-height-label">
                {t("clipper.readerLineHeightLabel")}
              </span>
              <SegmentedControl aria-labelledby="opt-reader-line-height-label" size="sm">
                <SegmentedControlItem
                  onClick={() => onUpdatePatch({ readerLineHeight: "compact" })}
                  pressed={capture.readerLineHeight === "compact"}
                >
                  {t("clipper.readerLineHeightCompact")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  onClick={() => onUpdatePatch({ readerLineHeight: "standard" })}
                  pressed={capture.readerLineHeight === "standard"}
                >
                  {t("clipper.readerLineHeightStandard")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  onClick={() => onUpdatePatch({ readerLineHeight: "relaxed" })}
                  pressed={capture.readerLineHeight === "relaxed"}
                >
                  {t("clipper.readerLineHeightRelaxed")}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground" id="opt-reader-width-label">
                {t("clipper.readerMeasureLabel")}
              </span>
              <SegmentedControl aria-labelledby="opt-reader-width-label" size="sm">
                <SegmentedControlItem
                  onClick={() => onUpdatePatch({ readerWidth: "narrow" })}
                  pressed={capture.readerWidth === "narrow"}
                >
                  {t("clipper.readerWidthNarrow")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  onClick={() => onUpdatePatch({ readerWidth: "default" })}
                  pressed={capture.readerWidth === "default"}
                >
                  {t("clipper.readerWidthDefault")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  onClick={() => onUpdatePatch({ readerWidth: "wide" })}
                  pressed={capture.readerWidth === "wide"}
                >
                  {t("clipper.readerWidthWide")}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>
          </div>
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
    </div>
  );
}
