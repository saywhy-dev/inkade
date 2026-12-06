import type {
  MotionProfile,
  ReaderFontFamilyPref,
  ReaderFontSizePref,
  ReaderMeasurePref,
  WorkspaceCanvasWidth,
} from "@inkade/core";
import { SUPPORTED_LOCALES, type InkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, SegmentedControl, SegmentedControlItem, SettingRow, Switch } from "@inkade/ui";
import { BookBookmarkIcon } from "@solar-icons/react/linear/book-bookmark";
import type React from "react";
import {
  useHoverPeekPreference,
  useMotionProfile,
  usePaperMode,
  useReaderFont,
  useReaderMeasure,
  useThemePreference,
  useUserPreferences,
} from "../../features/shell/preferences-store.ts";
import {
  PREFERENCE_SETTING_DESCRIPTORS,
  type PreferenceDescriptorGroup,
  type PreferenceSettingDescriptor,
} from "./descriptors.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

interface PreferenceBinding {
  readonly value: string | boolean;
  readonly onChange: (nextValue: string | boolean) => void;
}

function isLocaleOption(value: string): value is InkadeLocale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export interface DescriptorSettingRowsProps {
  readonly group: PreferenceDescriptorGroup;
}

export function DescriptorSettingRows({
  group,
}: DescriptorSettingRowsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const { locale, setLocale } = useInkadeLocale();
  const { preference, effectiveTheme, setPreference } = useThemePreference();
  const { paperMode, setPaperMode } = usePaperMode();
  const { readerFont, setReaderFont } = useReaderFont();
  const { readerMeasure, setReaderMeasure } = useReaderMeasure();
  const { preferences, updatePreferences } = useUserPreferences();
  const { motionProfile, setMotionProfile } = useMotionProfile();
  const { hoverPeek, setHoverPeek } = useHoverPeekPreference();

  const bindings: Readonly<Record<string, PreferenceBinding>> = {
    "follow-system": {
      value: preference === "system",
      onChange: (checked) => setPreference(checked ? "system" : effectiveTheme),
    },
    language: {
      value: locale,
      onChange: (next) => {
        if (typeof next === "string" && isLocaleOption(next)) {
          void setLocale(next);
        }
      },
    },
    "paper-mode": {
      value: paperMode === "sepia",
      onChange: (checked) => setPaperMode(checked ? "sepia" : "default"),
    },
    "reader-font": {
      value: readerFont,
      onChange: (next) => {
        if (typeof next === "string") setReaderFont(next as ReaderFontFamilyPref);
      },
    },
    "reader-font-size": {
      value: preferences.reader.fontSize,
      onChange: (next) => {
        if (typeof next === "string") {
          updatePreferences({ reader: { fontSize: next as ReaderFontSizePref } });
        }
      },
    },
    "reader-measure": {
      value: readerMeasure,
      onChange: (next) => {
        if (typeof next === "string") setReaderMeasure(next as ReaderMeasurePref);
      },
    },
    "canvas-width": {
      value: preferences.layout.workspaceCanvasWidth,
      onChange: (next) => {
        if (typeof next === "string") {
          updatePreferences({ layout: { workspaceCanvasWidth: next as WorkspaceCanvasWidth } });
        }
      },
    },
    "workspace-tabs": {
      value: preferences.layout.enableWorkspaceTabs,
      onChange: (checked) =>
        updatePreferences({ layout: { enableWorkspaceTabs: Boolean(checked) } }),
    },
    "shortcuts-motion": {
      value: motionProfile,
      onChange: (next) => {
        if (typeof next === "string") setMotionProfile(next as MotionProfile);
      },
    },
    "hover-peek": {
      value: hoverPeek,
      onChange: (checked) => setHoverPeek(Boolean(checked)),
    },
  };

  const rows = PREFERENCE_SETTING_DESCRIPTORS.filter((item) => item.descriptorGroup === group);

  const renderControl = (descriptor: PreferenceSettingDescriptor): React.ReactElement | null => {
    const binding = bindings[descriptor.id];
    if (!binding) return null;

    if (descriptor.control === "switch") {
      const checked = Boolean(binding.value);
      const switchControl = (
        <Switch
          aria-label={t(descriptor.labelKey)}
          checked={checked}
          onCheckedChange={(nextChecked) => binding.onChange(nextChecked)}
        />
      );
      if (!descriptor.showPaperPreview) return switchControl;

      return (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <BookBookmarkIcon className="size-3.5" />
              <span>
                {checked ? t("settings.paperSepiaLabel") : t("settings.paperDefaultLabel")}
              </span>
            </div>
            {switchControl}
          </div>
          <div
            className={cn(
              "rounded-[var(--radius-panel)] border px-4 py-3 text-xs leading-relaxed transition-colors duration-150",
              checked
                ? "inkade-paper-sepia border-[var(--paper-sepia-border)]"
                : "border-border bg-background text-foreground",
            )}
            data-paper={paperMode}
          >
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider opacity-70">
              {t("settings.paperPreviewTitle")}
            </div>
            <p className="m-0">{t("settings.paperPreviewSample")}</p>
          </div>
        </>
      );
    }

    return (
      <SegmentedControl size="sm">
        {descriptor.options.map((option) => (
          <SegmentedControlItem
            data-motion-profile-option={
              option.testDataAttr === "data-motion-profile-option" ? option.value : undefined
            }
            key={option.value}
            onClick={() => binding.onChange(option.value)}
            pressed={binding.value === option.value}
          >
            {t(option.labelKey)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    );
  };

  return (
    <>
      {rows.map((descriptor) => (
        <SettingRow
          badge={
            descriptor.control === "segmented" && descriptor.showMotionBadge ? (
              <Badge size="sm" variant="secondary">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
                {motionProfile === "reduced-pulse"
                  ? t("settings.motionReducedExplain")
                  : t("settings.appearanceSmoothStreamBadge")}
              </Badge>
            ) : undefined
          }
          description={descriptor.descriptionKey ? t(descriptor.descriptionKey) : undefined}
          highlighted={highlightedSettingId === descriptor.id}
          key={descriptor.id}
          layout={descriptor.control === "switch" ? descriptor.layout : undefined}
          settingId={descriptor.id}
          title={t(descriptor.labelKey)}
        >
          {renderControl(descriptor)}
        </SettingRow>
      ))}
    </>
  );
}
