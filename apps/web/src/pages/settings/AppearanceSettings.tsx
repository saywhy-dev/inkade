import {
  ACCENT_PRESETS,
  type AccentPreset,
  DEFAULT_APPEARANCE_PREFERENCES,
  DEFAULT_USER_PREFERENCES,
  type ReaderFontFamilyPref,
  type ReaderFontSizePref,
  type ReaderMeasurePref,
  type ShellStyle,
  type SurfaceTheme,
  TYPESET_PRESETS,
  type TypesetPreset,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  INKADE_MEDIA_QUERIES,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getAccentLabels } from "../../components/shell/domain-labels.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  useAccentPreset,
  useIconPackPreference,
  usePaperMode,
  useReaderFont,
  useReaderMeasure,
  useShellStyle,
  useSurfaceTheme,
  useThemePreference,
  useTypesetPreset,
  useUiSkinId,
  useUserPreferences,
} from "../../features/shell/preferences-store.ts";
import { IconPackSelectRow } from "./appearance/IconPackSelectRow.tsx";
import { SkinSelectRow } from "./appearance/SkinSelectRow.tsx";
import { DescriptorSettingRows } from "./DescriptorSettingRows.tsx";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
} from "./settings-search-context.tsx";

type UnifiedThemeMode = "system" | SurfaceTheme;

const CUSTOMIZE_SETTING_IDS = [
  "shell-style",
  "accent-preset",
  "stream-rhythm",
  "ui-skin",
  "icon-pack",
] as const;

const SAMPLE_FONT_CLASS: Readonly<Record<ReaderFontFamilyPref, string>> = {
  sans: "font-sans",
  serif: "font-serif",
  mono: "font-mono",
};

const SAMPLE_SIZE_CLASS: Readonly<Record<ReaderFontSizePref, string>> = {
  sm: "text-[13px] leading-6",
  base: "text-[15px] leading-7",
  lg: "text-[17px] leading-8",
};

const SAMPLE_MEASURE_CLASS: Readonly<Record<ReaderMeasurePref, string>> = {
  "65ch": "max-w-[52ch]",
  "72ch": "max-w-[60ch]",
  "88ch": "max-w-[70ch]",
  full: "max-w-full",
};

function AppearanceReadingSampleCard(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { paperMode } = usePaperMode();
  const { readerFont } = useReaderFont();
  const { readerMeasure } = useReaderMeasure();
  const { preferences } = useUserPreferences();
  const fontSize = preferences.reader.fontSize;

  const fontLabels: Readonly<Record<ReaderFontFamilyPref, string>> = {
    sans: t("settings.readerFontSans"),
    serif: t("settings.readerFontSerif"),
    mono: t("settings.readerFontMono"),
  };
  const sizeLabels: Readonly<Record<ReaderFontSizePref, string>> = {
    sm: t("settings.readerFontSizeSm"),
    base: t("settings.readerFontSizeBase"),
    lg: t("settings.readerFontSizeLg"),
  };

  return (
    <div
      className={cn(
        "rounded-[var(--radius-panel)] border border-border/70 px-5 py-4 transition-colors",
        paperMode === "sepia" ? "inkade-paper-sepia bg-card text-foreground" : "bg-card/50 text-foreground",
      )}
      data-paper-mode={paperMode}
      data-testid="appearance-reading-sample"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="font-medium uppercase tracking-wider">{t("settings.appearanceSampleTitle")}</span>
        <span className="font-mono">
          {t("settings.appearanceSampleMeta", {
            font: fontLabels[readerFont],
            size: sizeLabels[fontSize],
            measure: readerMeasure,
          })}
        </span>
      </div>
      <div className={cn("space-y-1.5", SAMPLE_FONT_CLASS[readerFont], SAMPLE_MEASURE_CLASS[readerMeasure])}>
        <h3 className="text-base font-semibold tracking-tight text-foreground">
          {t("settings.appearanceSampleHeading")}
        </h3>
        <p className={cn("text-foreground/90", SAMPLE_SIZE_CLASS[fontSize])}>
          {t("settings.appearanceSampleBody")}
        </p>
      </div>
    </div>
  );
}

/**
 * Always rendered: settings search anchors onto this row on every viewport, and a "desktop only"
 * note is honest where the control genuinely does not exist (A1: no more 2-second silent jump).
 */
function ShellStyleSettingRow({
  highlightedSettingId,
  isDesktop,
  labels,
  shellStyle,
  onShellStyleChange,
}: {
  readonly highlightedSettingId: string | null;
  readonly isDesktop: boolean;
  readonly labels: Readonly<Record<ShellStyle, string>>;
  readonly shellStyle: ShellStyle;
  readonly onShellStyleChange: (next: ShellStyle) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingRow
      badge={
        isDesktop ? undefined : (
          <Badge data-testid="shell-style-desktop-only" size="sm" variant="secondary">
            {t("settings.desktopOnlyBadge")}
          </Badge>
        )
      }
      description={isDesktop ? t("settings.appearanceShellDesc") : t("settings.desktopOnlyShellDesc")}
      highlighted={highlightedSettingId === "shell-style"}
      settingId="shell-style"
      title={t("settings.appearanceShellTitle")}
    >
      {isDesktop ? (
        <Select<ShellStyle> onValueChange={(next) => { if (next) onShellStyleChange(next); }} value={shellStyle}>
          <SelectTrigger aria-label={t("settings.appearanceShellTitle")} className="min-w-52 sm:min-w-60" size="sm">
            <SelectValue>{labels[shellStyle]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="flush">{labels.flush}</SelectItem>
            <SelectItem value="inset">{labels.inset}</SelectItem>
          </SelectPopup>
        </Select>
      ) : (
        <span className="text-xs text-muted-foreground">{labels[shellStyle]}</span>
      )}
    </SettingRow>
  );
}

function SurfaceThemeSettingRow({
  highlightedSettingId,
}: {
  readonly highlightedSettingId: string | null;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { preference, setPreference } = useThemePreference();
  const { surfaceTheme, setSurfaceTheme } = useSurfaceTheme();
  const currentThemeMode: UnifiedThemeMode = preference === "system" ? "system" : surfaceTheme;
  const themeLabels: Readonly<Record<UnifiedThemeMode, string>> = {
    system: t("settings.appearanceThemeModeSystem"),
    light: t("settings.appearanceThemeModeLight"),
    "light-dimmed": t("settings.appearanceThemeModeLightDimmed"),
    dark: t("settings.appearanceThemeModeDark"),
    "dark-dimmed": t("settings.appearanceThemeModeDarkDimmed"),
  };

  return (
    <SettingRow
      description={t("settings.appearanceSurfaceDesc")}
      highlighted={highlightedSettingId === "surface-theme"}
      settingId="surface-theme"
      title={t("settings.appearanceSurfaceTitle")}
    >
      <Select<UnifiedThemeMode>
        onValueChange={(next) => {
          if (!next) return;
          if (next === "system") setPreference("system");
          else setSurfaceTheme(next);
        }}
        value={currentThemeMode}
      >
        <SelectTrigger aria-label={t("settings.appearanceSurfaceTitle")} className="min-w-52 sm:min-w-60" size="sm">
          <SelectValue>{themeLabels[currentThemeMode]}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {(["system", "light", "light-dimmed", "dark", "dark-dimmed"] as const).map((mode) => (
            <SelectItem key={mode} value={mode}>{themeLabels[mode]}</SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </SettingRow>
  );
}

function AppearanceCustomizeRows({
  highlightedSettingId,
  isDesktop,
}: {
  readonly highlightedSettingId: string | null;
  readonly isDesktop: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { shellStyle, setShellStyle } = useShellStyle();
  const { accent, setAccent } = useAccentPreset();
  const { typesetPreset, setTypesetPreset } = useTypesetPreset();

  const accentLabels = getAccentLabels(t, "short");
  const shellLabels: Readonly<Record<ShellStyle, string>> = {
    flush: t("settings.shellFlushLabel"),
    inset: t("settings.shellInsetLabel"),
  };
  const typesetLabels: Readonly<Record<TypesetPreset, string>> = {
    compact: t("settings.typesetCompact"),
    standard: t("settings.typesetStandard"),
    relaxed: t("settings.typesetRelaxed"),
  };

  return (
    <>
      <ShellStyleSettingRow
        highlightedSettingId={highlightedSettingId}
        isDesktop={isDesktop}
        labels={shellLabels}
        onShellStyleChange={setShellStyle}
        shellStyle={shellStyle}
      />

      <SettingRow
        description={t("settings.appearanceAccentDesc")}
        highlighted={highlightedSettingId === "accent-preset"}
        settingId="accent-preset"
        title={t("settings.appearanceAccentTitle")}
      >
        <Select<AccentPreset> onValueChange={(next) => { if (next) setAccent(next); }} value={accent}>
          <SelectTrigger aria-label={t("settings.appearanceAccentTitle")} className="min-w-52 sm:min-w-60" size="sm">
            <SelectValue>{accentLabels[accent]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {ACCENT_PRESETS.map((preset) => (
              <SelectItem key={preset} value={preset}>{accentLabels[preset]}</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </SettingRow>

      <SettingRow
        description={t("settings.appearanceStreamRhythmDesc")}
        highlighted={highlightedSettingId === "stream-rhythm"}
        settingId="stream-rhythm"
        title={t("settings.appearanceTypesetLabel")}
      >
        <Select<TypesetPreset> onValueChange={(next) => { if (next) setTypesetPreset(next); }} value={typesetPreset}>
          <SelectTrigger aria-label={t("settings.appearanceTypesetLabel")} className="min-w-52 sm:min-w-60" size="sm">
            <SelectValue>{typesetLabels[typesetPreset]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {TYPESET_PRESETS.map((preset) => (
              <SelectItem key={preset} value={preset}>{typesetLabels[preset]}</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </SettingRow>
    </>
  );
}

export function AppearanceSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const [skinMenuOpen, setSkinMenuOpen] = useState(false);
  const [iconPackMenuOpen, setIconPackMenuOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const handleAutoExpand = useCallback(() => setCustomizeOpen(true), []);
  useSettingsDisclosureAutoExpand(CUSTOMIZE_SETTING_IDS, handleAutoExpand);

  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const { setPreference } = useThemePreference();
  const { setSurfaceTheme } = useSurfaceTheme();
  const { setPaperMode } = usePaperMode();
  const { setReaderFont } = useReaderFont();
  const { setReaderMeasure } = useReaderMeasure();
  const { setAccent } = useAccentPreset();
  const { setShellStyle } = useShellStyle();
  const { setTypesetPreset } = useTypesetPreset();
  const { setUiSkinId } = useUiSkinId();
  const { setIconPackPreference } = useIconPackPreference();
  const { updatePreferences } = useUserPreferences();

  const handleResetDefaults = (): void => {
    setSurfaceTheme(DEFAULT_APPEARANCE_PREFERENCES.surfaceTheme);
    setPreference(DEFAULT_APPEARANCE_PREFERENCES.themePreference);
    setPaperMode(DEFAULT_USER_PREFERENCES.reader.paper);
    setReaderFont(DEFAULT_USER_PREFERENCES.reader.fontFamily);
    setReaderMeasure(DEFAULT_USER_PREFERENCES.reader.measure);
    setAccent(DEFAULT_APPEARANCE_PREFERENCES.accentPreset);
    setShellStyle(DEFAULT_APPEARANCE_PREFERENCES.shellStyle);
    setTypesetPreset(DEFAULT_APPEARANCE_PREFERENCES.typesetPreset);
    setUiSkinId("inkade");
    setIconPackPreference("auto");
    updatePreferences({
      reader: { fontSize: DEFAULT_USER_PREFERENCES.reader.fontSize },
      layout: { workspaceCanvasWidth: DEFAULT_USER_PREFERENCES.layout.workspaceCanvasWidth },
    });
    inkadeNotifier.success(t("settings.appearanceResetDefaultsToast"));
  };

  return (
    <div
      className="flex flex-col gap-4"
      data-icon-pack-menu-open={iconPackMenuOpen ? "true" : undefined}
      data-skin-menu-open={skinMenuOpen ? "true" : undefined}
    >
      <SettingsSectionHeader
        actions={
          <Button
            data-testid="appearance-reset-defaults-btn"
            onClick={handleResetDefaults}
            size="sm"
            type="button"
            variant="outline"
          >
            <RotateCcwIcon className="size-3.5" />
            <span>{t("settings.appearanceResetDefaultsBtn")}</span>
          </Button>
        }
        description={t("settings.sectionAppearanceDesc")}
        title={t("settings.sectionAppearanceLabel")}
      />

      <AppearanceReadingSampleCard />

      <SettingsGroup
        description={t("settings.appearanceSyncedGroupDesc")}
        title={t("settings.appearanceSyncedGroupTitle")}
      >
        <SurfaceThemeSettingRow highlightedSettingId={highlightedSettingId} />
        <DescriptorSettingRows group="appearance-reading" />
      </SettingsGroup>

      <SettingsDisclosure
        description={`${t("settings.appearanceCustomizeDesc")} ${t("settings.appearanceDeviceGroupDesc")}`}
        onOpenChange={setCustomizeOpen}
        open={customizeOpen}
        settingId="appearance-customize"
        title={t("settings.appearanceDeviceGroupTitle")}
      >
        <div className="divide-y divide-border/70 [&_[data-testid=ui-skin-select-trigger]]:w-auto [&_[data-testid=ui-skin-select-trigger]]:min-w-52 sm:[&_[data-testid=ui-skin-select-trigger]]:min-w-60 [&_[data-testid=icon-pack-select-trigger]]:w-auto [&_[data-testid=icon-pack-select-trigger]]:min-w-52 sm:[&_[data-testid=icon-pack-select-trigger]]:min-w-60">
          <AppearanceCustomizeRows highlightedSettingId={highlightedSettingId} isDesktop={isDesktop} />
          <SkinSelectRow onOpenChange={setSkinMenuOpen} open={skinMenuOpen} />
          <IconPackSelectRow onOpenChange={setIconPackMenuOpen} open={iconPackMenuOpen} />
        </div>
      </SettingsDisclosure>
    </div>
  );
}
