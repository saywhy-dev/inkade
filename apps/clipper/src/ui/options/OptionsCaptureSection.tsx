import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  InlineCallout,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
  StepperNumberInput,
  TagChipsInput,
  type TagSuggestionItem,
} from "@inkade/ui/composites";
import {
  Badge,
  Button,
  Card,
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

  const matchedDefaultSpace = capture.defaultSpaceId
    ? spaces.find((s) => s.id === capture.defaultSpaceId)
    : undefined;
  const isDefaultSpaceInvalid = Boolean(
    capture.defaultSpaceId && spaces.length > 0 && !matchedDefaultSpace,
  );

  const assetSummaryParts: string[] = [];
  if (capture.mirrorImages) {
    assetSummaryParts.push(t("clipper.optionsCapturePreviewMirrorOn"));
    if (capture.autoMirrorImagesAsync) {
      assetSummaryParts.push(t("clipper.optionsCapturePreviewMirrorAsync"));
    }
    if (capture.compressImagesToWebp) {
      assetSummaryParts.push(t("clipper.optionsCapturePreviewWebp"));
    }
  } else {
    assetSummaryParts.push(t("clipper.optionsCapturePreviewMirrorOff"));
  }
  if (capture.saveHtmlSnapshot) {
    assetSummaryParts.push(t("clipper.optionsCapturePreviewSnapshot"));
  }

  const clipModeLabel = t(
    CLIP_MODES.find((m) => m.id === capture.clipMode)?.labelKey ?? "clipper.clipModeClientDom",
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

  let previewSpaceLabel = t("common.unspecified");
  if (isDefaultSpaceInvalid) {
    previewSpaceLabel = t("clipper.optionsCapturePreviewInvalidSpace");
  } else if (matchedDefaultSpace) {
    previewSpaceLabel = matchedDefaultSpace.name;
  } else if (capture.defaultSpaceId) {
    previewSpaceLabel = capture.defaultSpaceId;
  }

  return (
    <div className="flex flex-col gap-5" data-testid="options-capture-section">
      <SettingsSectionHeader
        description={t("clipper.optionsCaptureAutoSaveNote")}
        title={t("clipper.optionsSectionCapture")}
      />

      {/* Next Save Effect Preview */}
      <Card
        className="gap-2.5 rounded-xl border border-border bg-muted/25 p-3.5"
        data-testid="capture-next-save-preview"
      >
        <span className="text-xs font-semibold text-foreground">
          {t("clipper.optionsCapturePreviewTitle")}
        </span>
        <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-5">
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewSpace")}
            </span>
            <Badge
              className="w-fit max-w-full truncate"
              size="sm"
              variant={isDefaultSpaceInvalid ? "warning" : "secondary"}
            >
              {previewSpaceLabel}
            </Badge>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewMode")}
            </span>
            <span className="truncate font-medium text-foreground">{clipModeLabel}</span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewAssets")}
            </span>
            <span className="truncate font-medium text-foreground">
              {assetSummaryParts.join(" · ")}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewTags")}
            </span>
            <span className="truncate font-medium text-foreground">
              {capture.defaultTags.length > 0
                ? capture.defaultTags.map((tag) => `#${tag}`).join(" ")
                : t("clipper.optionsCapturePreviewNone")}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewDaily")}
            </span>
            <span className="truncate font-medium text-foreground">
              {capture.defaultAppendToDaily
                ? t("clipper.optionsCapturePreviewDailyOn")
                : t("clipper.optionsCapturePreviewDailyOff")}
            </span>
          </div>
        </div>
      </Card>

      {isDefaultSpaceInvalid ? (
        <InlineCallout
          actions={
            <Button
              onClick={() => onUpdatePatch({ defaultSpaceId: "" })}
              size="xs"
              type="button"
              variant="outline"
            >
              {t("clipper.optionsDefaultSpaceClearBtn")}
            </Button>
          }
          testId="invalid-default-space-warning"
          role="alert"
          title={t("clipper.optionsDefaultSpaceInvalidTitle")}
          tone="warning"
        >
          {t("clipper.optionsDefaultSpaceInvalidDesc", { id: capture.defaultSpaceId })}
        </InlineCallout>
      ) : null}

      {/* Group 1: Destination & Capture Defaults */}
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

      {/* Group 2: Media, Snapshot & Highlight Behavior */}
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

      {/* Group 3: Language & Reader Typography */}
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
      </SettingsGroup>
    </div>
  );
}
