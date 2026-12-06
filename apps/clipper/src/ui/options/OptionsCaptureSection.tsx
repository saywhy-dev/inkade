import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { TagChipsInput, type TagSuggestionItem } from "@inkade/ui/composites";
import { Card, Field, FieldLabel, Input, Separator, Switch } from "@inkade/ui/primitives";
import {
  ACCENT_PRESETS,
  CLIP_MODES,
  CLIPPER_LOCALES,
  CLIPPER_READER_FONT_SIZE,
  HIGHLIGHT_COLORS,
  READER_THEMES,
  SURFACE_THEMES,
  clampReaderFontSize,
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
    <Card className="gap-4 rounded-lg px-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-[13px] font-semibold text-foreground">
          {t("clipper.optionsSectionCapture")}
        </h2>
        <span className="text-[11px] text-muted-foreground">{t("clipper.optionsAutoSaveHint")}</span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TypedSelectField
          id="opt-surface-theme"
          label={t("clipper.appearanceSurfaceLabel")}
          labelClassName="text-xs text-muted-foreground"
          onChange={(val) => onUpdatePatch({ surfaceTheme: val })}
          options={SURFACE_THEMES}
          value={capture.surfaceTheme}
        />

        <TypedSelectField
          id="opt-accent-preset"
          label={t("clipper.appearanceAccentLabel")}
          labelClassName="text-xs text-muted-foreground"
          onChange={(val) => onUpdatePatch({ accentPreset: val })}
          options={ACCENT_PRESETS}
          value={capture.accentPreset}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
          <div className="flex w-full items-center gap-2">
            <Input
              className="flex-1 tabular-nums"
              id="opt-reader-font"
              max={CLIPPER_READER_FONT_SIZE.max}
              min={CLIPPER_READER_FONT_SIZE.min}
              onChange={(e) => {
                onUpdatePatch({ readerFontSize: clampReaderFontSize(Number(e.target.value)) });
              }}
              size="sm"
              type="number"
              value={String(capture.readerFontSize)}
            />
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {t("clipper.fontSizePx", { count: capture.readerFontSize })}
            </span>
          </div>
        </Field>
      </div>

      <Separator />

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {captureToggles.map((item) => (
          <div
            className={`flex items-center justify-between gap-3 rounded-md bg-muted/45 px-3 py-2 ${
              item.disabled ? "opacity-55" : ""
            }`}
            key={item.id}
          >
            <label
              className={`flex-1 text-xs font-medium text-foreground ${
                item.disabled ? "cursor-not-allowed" : "cursor-pointer"
              }`}
              htmlFor={item.id}
            >
              {item.label}
            </label>
            <Switch
              checked={item.checked}
              disabled={item.disabled}
              id={item.id}
              onCheckedChange={(checked) => item.onChange(Boolean(checked))}
            />
          </div>
        ))}
      </div>
    </Card>
  );
}
