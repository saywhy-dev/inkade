import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { CloseIcon, MinusIcon, PlusIcon, RotateCcwIcon } from "./page-ui-icons.tsx";
import {
  CLIPPER_READER_FONT_SIZE,
  clampReaderFontSize,
  READER_THEMES,
} from "../shared/clipper-catalog.ts";
import type {
  ClipperReaderFontFamily,
  ClipperReaderLineHeight,
  ClipperReaderTheme,
  ClipperReaderWidth,
} from "../shared/storage/types.ts";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import { InkButton } from "./ui/InkButton.tsx";
import { InkTag } from "./ui/InkTag.tsx";

export interface ReaderPrefsUpdate {
  readonly readerTheme: ClipperReaderTheme;
  readonly readerFontSize: number;
  readonly readerFontFamily: ClipperReaderFontFamily;
  readonly readerLineHeight: ClipperReaderLineHeight;
  readonly readerWidth: ClipperReaderWidth;
}

const ZEN_SHORTCUT_KEY = "Z";

export interface ReaderPrefsPopoverProps {
  readonly open: boolean;
  readonly theme: ClipperReaderTheme;
  readonly fontSize: number;
  readonly fontFamily: ClipperReaderFontFamily;
  readonly lineHeight: ClipperReaderLineHeight;
  readonly width: ClipperReaderWidth;
  readonly zenMode: boolean;
  readonly onEmitPrefs: (patch: Partial<ReaderPrefsUpdate>) => void;
  readonly onToggleZen: () => void;
  readonly onResetDefaults: () => void;
  readonly onClose: () => void;
}

export function ReaderPrefsPopover({
  open,
  theme,
  fontSize,
  fontFamily,
  lineHeight,
  width,
  zenMode,
  onEmitPrefs,
  onToggleZen,
  onResetDefaults,
  onClose,
}: ReaderPrefsPopoverProps) {
  const { t } = useInkadeTranslation();
  if (!open) return null;

  const safeFontSize = clampReaderFontSize(fontSize);

  return (
    <div
      aria-label={t("clipper.readerPrefsTitle")}
      className="ink-float-card ink-reader-prefs-popover"
      {...INKADE_UI_CHROME_PROPS}
      onClick={(e) => e.stopPropagation()}
      role="dialog"
    >
      <div className="ink-popover-actions">
        <span className="ink-popover-title">{t("clipper.readerPrefsTitle")}</span>
        <InkButton aria-label={t("common.close")} onClick={onClose} variant="icon">
          <CloseIcon size={13} />
        </InkButton>
      </div>

      {/* Paper surface swatches */}
      <div className="ink-reader-prefs-section">
        <span className="ink-reader-prefs-label">{t("clipper.readerPaperLabel")}</span>
        <div className="ink-reader-swatch-row">
          {READER_THEMES.map((mode) => (
            <button
              aria-pressed={theme === mode.id}
              className={`ink-reader-swatch ${theme === mode.id ? "active" : ""}`}
              key={mode.id}
              onClick={() => onEmitPrefs({ readerTheme: mode.id })}
              type="button"
            >
              <span className="ink-reader-swatch-chip" data-paper={mode.id} />
              <span>{t(mode.labelKey)}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Typeface */}
      <div className="ink-reader-prefs-section">
        <span className="ink-reader-prefs-label">{t("clipper.readerFontFamilyLabel")}</span>
        <div className="ink-reader-seg">
          {(
            [
              { id: "sans", labelKey: "clipper.readerFontSans" },
              { id: "serif", labelKey: "clipper.readerFontSerif" },
              { id: "mono", labelKey: "clipper.readerFontMono" },
            ] as const
          ).map((f) => (
            <button
              aria-pressed={fontFamily === f.id}
              className={`ink-reader-seg-btn ${fontFamily === f.id ? "active" : ""}`}
              key={f.id}
              onClick={() => onEmitPrefs({ readerFontFamily: f.id })}
              type="button"
            >
              {t(f.labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* Font size stepper */}
      <div className="ink-reader-prefs-section">
        <div className="ink-reader-prefs-label">
          <span>{t("clipper.defaultReaderFontSizeLabel")}</span>
          <span className="ink-reader-fontsize">
            {t("clipper.fontSizePx", { count: safeFontSize })}
          </span>
        </div>
        <div className="ink-reader-stepper-grid">
          <InkButton
            aria-label={t("clipper.readerDecreaseFont")}
            disabled={safeFontSize <= CLIPPER_READER_FONT_SIZE.min}
            onClick={() => onEmitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize - 1) })}
          >
            <MinusIcon size={12} />
          </InkButton>
          <InkButton
            aria-label={t("clipper.readerIncreaseFont")}
            disabled={safeFontSize >= CLIPPER_READER_FONT_SIZE.max}
            onClick={() => onEmitPrefs({ readerFontSize: clampReaderFontSize(safeFontSize + 1) })}
          >
            <PlusIcon size={12} />
          </InkButton>
        </div>
      </div>

      {/* Line height */}
      <div className="ink-reader-prefs-section">
        <span className="ink-reader-prefs-label">{t("clipper.readerLineHeightLabel")}</span>
        <div className="ink-reader-seg">
          {(
            [
              { id: "compact", labelKey: "clipper.readerLineHeightCompact" },
              { id: "standard", labelKey: "clipper.readerLineHeightStandard" },
              { id: "relaxed", labelKey: "clipper.readerLineHeightRelaxed" },
            ] as const
          ).map((lh) => (
            <button
              aria-pressed={lineHeight === lh.id}
              className={`ink-reader-seg-btn ${lineHeight === lh.id ? "active" : ""}`}
              key={lh.id}
              onClick={() => onEmitPrefs({ readerLineHeight: lh.id })}
              type="button"
            >
              {t(lh.labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* Column measure */}
      <div className="ink-reader-prefs-section">
        <span className="ink-reader-prefs-label">{t("clipper.readerMeasureLabel")}</span>
        <div className="ink-reader-seg">
          {(
            [
              { id: "narrow", labelKey: "clipper.readerWidthNarrow" },
              { id: "default", labelKey: "clipper.readerWidthDefault" },
              { id: "wide", labelKey: "clipper.readerWidthWide" },
            ] as const
          ).map((w) => (
            <button
              aria-pressed={width === w.id}
              className={`ink-reader-seg-btn ${width === w.id ? "active" : ""}`}
              key={w.id}
              onClick={() => onEmitPrefs({ readerWidth: w.id })}
              type="button"
            >
              {t(w.labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* Zen focus + Reset */}
      <div className="ink-popover-actions spaced">
        <InkButton active={zenMode} aria-pressed={zenMode} onClick={onToggleZen}>
          <span>{t("clipper.readerZenModeLabel")}</span>
          <InkTag variant="kbd">{ZEN_SHORTCUT_KEY}</InkTag>
        </InkButton>
        <InkButton onClick={onResetDefaults}>
          <RotateCcwIcon size={12} />
          <span>{t("clipper.readerResetPrefsBtn")}</span>
        </InkButton>
      </div>
    </div>
  );
}
