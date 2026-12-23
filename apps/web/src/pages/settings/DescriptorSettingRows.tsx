import {
  MOTION_PROFILES,
  READER_PAPER_MODES,
  type MotionProfile,
  type ReaderFontFamilyPref,
  type ReaderFontSizePref,
  type ReaderMeasurePref,
  type WorkspaceCanvasWidth,
} from "@inkade/core";
import { SUPPORTED_LOCALES, type InkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  StatusDot,
  Switch,
} from "@inkade/ui";
import type React from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  useHoverPeekPreference,
  useMotionProfile,
  usePaperMode,
  useReaderFont,
  useReaderMeasure,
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

function DescriptorControl({
  descriptor,
  binding,
}: {
  readonly descriptor: PreferenceSettingDescriptor;
  readonly binding: PreferenceBinding | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!binding) return null;

  if (descriptor.control === "switch") {
    return (
      <Switch
        aria-label={t(descriptor.labelKey)}
        checked={Boolean(binding.value)}
        onCheckedChange={(nextChecked) => binding.onChange(nextChecked)}
      />
    );
  }

  const currentVal = String(binding.value);
  const currentOption = descriptor.options.find((opt) => opt.value === currentVal);

  return (
    <Select<string>
      onValueChange={(next) => {
        if (next) binding.onChange(next);
      }}
      value={currentVal}
    >
      <SelectTrigger aria-label={t(descriptor.labelKey)} className="min-w-52 sm:min-w-60" size="sm">
        <SelectValue>{currentOption ? t(currentOption.labelKey) : currentVal}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {descriptor.options.map((option) => (
          <SelectItem
            data-motion-profile-option={
              option.testDataAttr === "data-motion-profile-option" ? option.value : undefined
            }
            key={option.value}
            value={option.value}
          >
            {t(option.labelKey)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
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
  const { paperMode, setPaperMode } = usePaperMode();
  const { readerFont, setReaderFont } = useReaderFont();
  const { readerMeasure, setReaderMeasure } = useReaderMeasure();
  const { preferences, updatePreferences } = useUserPreferences();
  const { motionProfile, setMotionProfile } = useMotionProfile();
  const { hoverPeek, setHoverPeek } = useHoverPeekPreference();

  const bindings: Readonly<Record<string, PreferenceBinding>> = {
    language: {
      value: locale,
      onChange: (next) => {
        if (typeof next === "string" && isLocaleOption(next)) {
          const showFailure = (): void => {
            inkadeNotifier.error(t("settings.languageLoadFailed"));
          };
          setLocale(next, (result) => {
            if (!result.ok && !result.stale) showFailure();
          });
        }
      },
    },
    "workspace-tabs": {
      value: preferences.layout.enableWorkspaceTabs,
      onChange: (checked) => updatePreferences({ layout: { enableWorkspaceTabs: Boolean(checked) } }),
    },
    "paper-mode": {
      value: paperMode === READER_PAPER_MODES.byKey.Sepia,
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
        if (typeof next === "string") updatePreferences({ reader: { fontSize: next as ReaderFontSizePref } });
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
    "show-ai-shortcuts": {
      value: preferences.layout.showAiShortcuts,
      onChange: (checked) => updatePreferences({ layout: { showAiShortcuts: Boolean(checked) } }),
    },
  };

  const rows = PREFERENCE_SETTING_DESCRIPTORS.filter((item) => item.descriptorGroup === group);

  return (
    <>
      {rows.map((descriptor) => (
        <SettingRow
          badge={
            descriptor.control === "select" && descriptor.showMotionBadge ? (
              <Badge size="sm" variant="secondary">
                <StatusDot size="xs" tone="success" />
                {motionProfile === MOTION_PROFILES.byKey.ReducedPulse
                  ? t("settings.motionReducedExplain")
                  : t("settings.appearanceSmoothStreamBadge")}
              </Badge>
            ) : undefined
          }
          description={descriptor.descriptionKey ? t(descriptor.descriptionKey) : undefined}
          highlighted={highlightedSettingId === descriptor.id}
          key={descriptor.id}
          settingId={descriptor.id}
          title={t(descriptor.labelKey)}
        >
          <DescriptorControl binding={bindings[descriptor.id]} descriptor={descriptor} />
        </SettingRow>
      ))}
    </>
  );
}
