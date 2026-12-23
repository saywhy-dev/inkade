import { READER_FONT_FAMILIES, TYPESET_PRESETS } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n";
import { SettingRow, SettingsGroup, StepperNumberInput } from "@inkade/ui/composites";
import {
  Field,
  FieldLabel,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui/primitives";
import {
  CLIPPER_LOCALES,
  CLIPPER_READER_FONT_SIZE,
  READER_THEMES,
} from "../../shared/clipper-catalog.ts";
import { TypedSelectField } from "../shared/TypedSelectField.tsx";
import type { OptionsCaptureSettings } from "./useOptionsController.ts";

export interface OptionsReaderDefaultsGroupProps {
  readonly capture: OptionsCaptureSettings;
  readonly onUpdatePatch: (nextPatch: Partial<OptionsCaptureSettings>) => void;
}

export function OptionsReaderDefaultsGroup({
  capture,
  onUpdatePatch,
}: OptionsReaderDefaultsGroupProps) {
  const { t } = useInkadeTranslation();

  return (
    <SettingsGroup>
      <SettingRow
        layout="vertical"
        settingId="reader-defaults"
        title={t("clipper.optionsGroupLanguageReaderTitle")}
      >
        <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
          <TypedSelectField
            id="opt-locale"
            label={t("clipper.languageLabel")}
            labelClassName="text-xs text-muted-foreground"
            onChange={(val) => onUpdatePatch({ locale: val })}
            options={CLIPPER_LOCALES}
            value={capture.locale}
          />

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
                onClick={() => onUpdatePatch({ readerFontFamily: READER_FONT_FAMILIES.byKey.Sans })}
                pressed={capture.readerFontFamily === READER_FONT_FAMILIES.byKey.Sans}
              >
                {t("clipper.readerFontSans")}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => onUpdatePatch({ readerFontFamily: READER_FONT_FAMILIES.byKey.Serif })}
                pressed={capture.readerFontFamily === READER_FONT_FAMILIES.byKey.Serif}
              >
                {t("clipper.readerFontSerif")}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => onUpdatePatch({ readerFontFamily: READER_FONT_FAMILIES.byKey.Mono })}
                pressed={capture.readerFontFamily === READER_FONT_FAMILIES.byKey.Mono}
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
                onClick={() => onUpdatePatch({ readerLineHeight: TYPESET_PRESETS.byKey.Compact })}
                pressed={capture.readerLineHeight === TYPESET_PRESETS.byKey.Compact}
              >
                {t("clipper.readerLineHeightCompact")}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => onUpdatePatch({ readerLineHeight: TYPESET_PRESETS.byKey.Standard })}
                pressed={capture.readerLineHeight === TYPESET_PRESETS.byKey.Standard}
              >
                {t("clipper.readerLineHeightStandard")}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => onUpdatePatch({ readerLineHeight: TYPESET_PRESETS.byKey.Relaxed })}
                pressed={capture.readerLineHeight === TYPESET_PRESETS.byKey.Relaxed}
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
    </SettingsGroup>
  );
}
