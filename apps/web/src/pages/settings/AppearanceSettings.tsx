import {
  ACCENT_PRESETS,
  type AccentPreset,
  MOTION_PROFILES,
  READER_FONT_FAMILIES,
  READER_FONT_SIZES,
  READER_MEASURES,
  type ReaderFontFamilyPref,
  type ReaderFontSizePref,
  type ReaderMeasurePref,
  SHELL_STYLES,
  type ShellStyle,
  SURFACE_THEMES,
  type SurfaceTheme,
  TYPESET_PRESETS,
} from "@inkade/core";
import { SUPPORTED_LOCALES, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWorkspaceSummary, useReindexSearchMutation } from "@inkade/sdk/react";
import {
  useAccentPreset,
  useUiSkinId,
  useMotionProfile,
  usePaperMode,
  useReaderFont,
  useReaderMeasure,
  useShellStyle,
  useSurfaceTheme,
  useThemePreference,
  useTypesetPreset,
  useUserPreferences,
} from "../../features/shell/preferences-store.ts";
import {
  Badge,
  Button,
  cn,
  type InkadeSkinId,
  isInkadeSkinId,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@inkade/ui";
import { BookBookmarkIcon } from "@solar-icons/react/linear/book-bookmark";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { MoonIcon } from "@solar-icons/react/linear/moon";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import { SunIcon } from "@solar-icons/react/linear/sun";
import type React from "react";
import { useEffect, useState } from "react";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";
import { SettingRow, SettingsGroup, SettingsSectionHeader } from "@inkade/ui";
import { runWithThemeRipple } from "../../lib/theme.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import type { SettingsSectionId, SettingsTranslationKey } from "./types.ts";

const STANDARD_SKIN_IDS: readonly InkadeSkinId[] = [
  "inkade",
  "refined",
  "modern-apple",
  "linear",
];

const EXPRESSIVE_SKIN_IDS: readonly InkadeSkinId[] = [
  "sketch",
  "cuicui",
  "mastra",
  "rig",
  "xp",
  "windows-98",
];

const SKIN_SWATCH_STYLES: Readonly<Record<InkadeSkinId, React.CSSProperties>> = {
  inkade: { backgroundColor: "#334155" },
  refined: { background: "linear-gradient(135deg, #18181b 50%, #e4e4e7 50%)" },
  "modern-apple": { backgroundColor: "#007aff" },
  linear: { backgroundColor: "#5e6ad2" },
  sketch: {
    background: "repeating-linear-gradient(-45deg, #334155 0 2px, #f8fafc 2px 4px)",
  },
  cuicui: {
    background: "linear-gradient(135deg, #38bdf8, #a855f7, #fb7185, #fb923c)",
  },
  mastra: { background: "linear-gradient(135deg, #09090b 55%, #ffffff 55%)" },
  rig: { backgroundColor: "#ea580c", borderRadius: "2px" },
  xp: { background: "linear-gradient(180deg, #245edb 50%, #3d9a3e 50%)" },
  "windows-98": {
    background: "linear-gradient(135deg, #000080 55%, #008080 55%)",
    borderRadius: "0px",
  },
};

const ACCENT_META: Readonly<
  Record<
    AccentPreset,
    {
      readonly labelKey: SettingsTranslationKey;
      readonly swatchBg: string;
      readonly ringClass: string;
    }
  >
> = {
  indigo: {
    labelKey: "settings.accentIndigo",
    swatchBg: "bg-primary",
    ringClass: "border-foreground/35 bg-muted/75",
  },
  sage: {
    labelKey: "settings.accentSage",
    swatchBg: "bg-primary",
    ringClass: "border-foreground/35 bg-muted/75",
  },
  terracotta: {
    labelKey: "settings.accentTerracotta",
    swatchBg: "bg-primary",
    ringClass: "border-foreground/35 bg-muted/75",
  },
  mono: {
    labelKey: "settings.accentMono",
    swatchBg: "bg-primary",
    ringClass: "border-foreground/35 bg-muted/75",
  },
};

const SURFACE_PALETTE: Readonly<
  Record<
    SurfaceTheme,
    {
      readonly labelKey: SettingsTranslationKey;
      readonly groundBg: string;
      readonly cardBg: string;
      readonly borderCol: string;
      readonly inkStrong: string;
      readonly inkMuted: string;
      readonly isDark: boolean;
    }
  >
> = {
  light: {
    labelKey: "settings.surfaceLightLabel",
    groundBg: "bg-background",
    cardBg: "bg-card",
    borderCol: "border-border",
    inkStrong: "bg-foreground/26",
    inkMuted: "bg-foreground/12",
    isDark: false,
  },
  "light-dimmed": {
    labelKey: "settings.surfaceLightDimmedLabel",
    groundBg: "bg-background",
    cardBg: "bg-card",
    borderCol: "border-border",
    inkStrong: "bg-foreground/28",
    inkMuted: "bg-foreground/14",
    isDark: false,
  },
  dark: {
    labelKey: "settings.surfaceDarkLabel",
    groundBg: "bg-background",
    cardBg: "bg-card",
    borderCol: "border-border",
    inkStrong: "bg-foreground/30",
    inkMuted: "bg-foreground/14",
    isDark: true,
  },
  "dark-dimmed": {
    labelKey: "settings.surfaceDarkDimmedLabel",
    groundBg: "bg-background",
    cardBg: "bg-card",
    borderCol: "border-border",
    inkStrong: "bg-foreground/30",
    inkMuted: "bg-foreground/14",
    isDark: true,
  },
};

function ShellWireframeThumb({ style }: { readonly style: ShellStyle }): React.ReactElement {
  if (style === "inset") {
    return (
      <div className="flex h-16 w-full gap-1.5 overflow-hidden rounded-[calc(var(--radius-card)-0.25rem)] border border-border bg-muted/50 p-1.5">
        <div className="flex w-1/4 flex-col gap-1.5 px-1 py-1">
          <div className="h-1.5 w-3/4 rounded-full bg-foreground/20" />
          <div className="h-1.5 w-full rounded-full bg-primary/70" />
          <div className="h-1.5 w-2/3 rounded-full bg-foreground/12" />
        </div>
        <div className="flex flex-1 flex-col gap-1.5 rounded-sm border border-border bg-background p-2">
          <div className="h-1.5 w-2/5 rounded-full bg-foreground/20" />
          <div className="h-1.5 w-full rounded-full bg-foreground/10" />
          <div className="h-1.5 w-4/5 rounded-full bg-foreground/10" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-16 w-full overflow-hidden rounded-[calc(var(--radius-card)-0.25rem)] border border-border bg-background">
      <div className="flex w-1/3 flex-col gap-1.5 border-r border-border bg-sidebar p-2">
        <div className="h-1.5 w-3/4 rounded-full bg-foreground/20" />
        <div className="h-1.5 w-2/3 rounded-full bg-primary/70" />
        <div className="h-1.5 w-1/2 rounded-full bg-foreground/12" />
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-2.5">
        <div className="h-1.5 w-2/5 rounded-full bg-foreground/20" />
        <div className="h-1.5 w-full rounded-full bg-foreground/10" />
        <div className="h-1.5 w-4/5 rounded-full bg-foreground/10" />
      </div>
    </div>
  );
}

function SurfacePreviewThumb({ surface }: { readonly surface: SurfaceTheme }): React.ReactElement {
  const palette = SURFACE_PALETTE[surface];
  return (
    <div
      className={cn(
        "flex h-14 w-full gap-1 overflow-hidden rounded-[calc(var(--radius-card)-0.25rem)] border p-1.5",
        palette.isDark && "dark",
        palette.borderCol,
        palette.groundBg,
      )}
      data-surface-preview={surface}
    >
      <div className="flex w-1/4 flex-col gap-1 px-0.5 py-1">
        <div className={cn("h-1 w-4/5 rounded-full", palette.inkStrong)} />
        <div className={cn("h-1 w-full rounded-full", palette.inkStrong)} />
        <div className={cn("h-1 w-2/3 rounded-full", palette.inkMuted)} />
      </div>
      <div
        className={cn(
          "flex flex-1 flex-col gap-1.5 rounded-sm border p-2",
          palette.borderCol,
          palette.cardBg,
        )}
      >
        <div className={cn("h-1.5 w-1/2 rounded-full", palette.inkStrong)} />
        <div className={cn("h-1 w-full rounded-full", palette.inkMuted)} />
        <div className={cn("h-1 w-3/4 rounded-full", palette.inkMuted)} />
      </div>
    </div>
  );
}

export interface AppearanceSettingsProps {
  readonly onNavigateSection?: ((section: SettingsSectionId) => void) | undefined;
}

export function AppearanceSettings({
  onNavigateSection,
}: AppearanceSettingsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const { locale, setLocale } = useInkadeLocale();
  const { preference, effectiveTheme, setPreference } = useThemePreference();
  const { shellStyle, setShellStyle } = useShellStyle();
  const { surfaceTheme, setSurfaceTheme } = useSurfaceTheme();
  const { accent, setAccent } = useAccentPreset();
  const { uiSkinId, previewUiSkinId, effectiveUiSkinId, setUiSkinId, setPreviewUiSkinId } =
    useUiSkinId();
  const [skinMenuOpen, setSkinMenuOpen] = useState(false);
  const { paper, setPaper } = usePaperMode();
  const { readerFont, setReaderFont } = useReaderFont();
  const { readerMeasure, setReaderMeasure } = useReaderMeasure();
  const { preferences, updatePreferences } = useUserPreferences();
  const { typesetPreset, setTypesetPreset } = useTypesetPreset();
  const { motionProfile, setMotionProfile } = useMotionProfile();

  const summaryQuery = useInkadeWorkspaceSummary();

  const reindexMutation = useReindexSearchMutation({
    onSuccess: (res) => {
      showSuccessToast(
        t("settings.ragReindexSuccessToast"),
        t("settings.ragReindexResultBanner", {
          indexed: res.indexedCount,
          skipped: res.skippedCount,
          provider: res.provider,
          model: res.model,
        }),
      );
    },
    onError: (err) => showErrorToast(t("settings.ragReindexFailedToast"), err),
  });

  const activeDocCount = (summaryQuery.data?.spaces ?? []).reduce(
    (sum, s) => sum + s.activeCount,
    0,
  );

  const fontLabels: Readonly<Record<ReaderFontFamilyPref, string>> = {
    sans: t("settings.readerFontSans"),
    serif: t("settings.readerFontSerif"),
    mono: t("settings.readerFontMono"),
  };

  const fontSizeLabels: Readonly<Record<ReaderFontSizePref, string>> = {
    sm: t("settings.readerFontSizeSm"),
    base: t("settings.readerFontSizeBase"),
    lg: t("settings.readerFontSizeLg"),
  };

  useEffect(() => {
    return () => {
      setPreviewUiSkinId(null);
    };
  }, [setPreviewUiSkinId]);

  useEffect(() => {
    if (!skinMenuOpen) {
      return;
    }
    let observer: MutationObserver | null = null;
    const attach = (): boolean => {
      const popup = document.querySelector<HTMLElement>('[data-testid="ui-skin-select-popup"]');
      if (!popup) return false;
      const syncHighlighted = (): void => {
        const highlighted = popup.querySelector<HTMLElement>("[data-highlighted][data-skin-option]");
        const skinAttr = highlighted?.dataset.skinOption;
        if (isInkadeSkinId(skinAttr)) {
          setPreviewUiSkinId(skinAttr === uiSkinId ? null : skinAttr);
        }
      };
      observer = new MutationObserver(syncHighlighted);
      observer.observe(popup, {
        attributes: true,
        attributeFilter: ["data-highlighted"],
        subtree: true,
      });
      return true;
    };
    const rafId = attach() ? 0 : requestAnimationFrame(() => { attach(); });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [skinMenuOpen, setPreviewUiSkinId, uiSkinId]);

  const updateSkinPreview = (skinId: InkadeSkinId): void => {
    setPreviewUiSkinId(skinId === uiSkinId ? null : skinId);
  };

  const skinLabels: Readonly<Record<InkadeSkinId, string>> = {
    inkade: t("settings.uiSkinInkade"),
    refined: t("settings.uiSkinRefined"),
    "modern-apple": t("settings.uiSkinModernApple"),
    linear: t("settings.uiSkinLinear"),
    sketch: t("settings.uiSkinSketch"),
    cuicui: t("settings.uiSkinCuicui"),
    mastra: t("settings.uiSkinMastra"),
    rig: t("settings.uiSkinRig"),
    xp: t("settings.uiSkinXp"),
    "windows-98": t("settings.uiSkinWindows98"),
  };

  const skinTags: Readonly<Record<InkadeSkinId, string>> = {
    inkade: t("settings.uiSkinTagInkade"),
    refined: t("settings.uiSkinTagRefined"),
    "modern-apple": t("settings.uiSkinTagModernApple"),
    linear: t("settings.uiSkinTagLinear"),
    sketch: t("settings.uiSkinTagSketch"),
    cuicui: t("settings.uiSkinTagCuicui"),
    mastra: t("settings.uiSkinTagMastra"),
    rig: t("settings.uiSkinTagRig"),
    xp: t("settings.uiSkinTagXp"),
    "windows-98": t("settings.uiSkinTagWindows98"),
  };

  const renderSkinOption = (skinId: InkadeSkinId): React.ReactElement => (
    <SelectItem
      className="h-9 min-h-9 py-0 font-sans text-xs leading-tight"
      data-skin-option={skinId}
      key={skinId}
      onFocus={() => updateSkinPreview(skinId)}
      onPointerEnter={() => updateSkinPreview(skinId)}
      value={skinId}
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="size-2.5 shrink-0 rounded-full border border-border/80"
          style={SKIN_SWATCH_STYLES[skinId]}
        />
        <span className="truncate font-medium">{skinLabels[skinId]}</span>
        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
          {skinTags[skinId]}
        </span>
      </span>
    </SelectItem>
  );

  const measureLabels: Readonly<Record<ReaderMeasurePref, string>> = {
    "65ch": t("settings.measure65ch"),
    "72ch": t("settings.measure72ch"),
    "88ch": t("settings.measure88ch"),
    full: t("settings.measureFull"),
  };

  return (
    <div
      className="flex flex-col gap-6"
      data-skin-menu-open={skinMenuOpen ? "true" : undefined}
    >
      <SettingsSectionHeader
        description={t("settings.sectionAppearanceDesc")}
        title={t("settings.sectionAppearanceLabel")}
      />

      {/* Device-local Appearance */}
      <SettingsGroup
        description={t("settings.appearanceDeviceGroupDesc")}
        title={t("settings.appearanceDeviceGroupTitle")}
      >
        <SettingRow
          description={t("settings.appearanceShellDesc")}
          highlighted={highlightedSettingId === "shell-style"}
          layout="vertical"
          settingId="shell-style"
          title={t("settings.appearanceShellTitle")}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="radiogroup">
            {SHELL_STYLES.map((style) => {
              const selected = shellStyle === style;
              const labelKey =
                style === "inset" ? "settings.shellInsetLabel" : "settings.shellFlushLabel";
              const descKey =
                style === "inset" ? "settings.shellInsetDesc" : "settings.shellFlushDesc";
              return (
                <button
                  aria-checked={selected}
                  className={cn(
                    "group flex cursor-pointer flex-col gap-2.5 rounded-lg border p-2.5 text-left transition-[border-color,background-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]",
                    selected
                      ? "border-foreground/35 bg-muted/75"
                      : "border-border bg-background/50 hover:border-foreground/20 hover:bg-muted/50",
                  )}
                  key={style}
                  onClick={() => setShellStyle(style)}
                  role="radio"
                  type="button"
                >
                  <ShellWireframeThumb style={style} />
                  <div className="flex items-start justify-between gap-2 px-0.5">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">{t(labelKey)}</div>
                      <div className="text-[11px] text-muted-foreground">{t(descKey)}</div>
                    </div>
                    {selected ? (
                      <CheckIcon className="size-3.5 shrink-0 text-primary" />
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </SettingRow>

        <SettingRow
          description={t("settings.appearanceSurfaceDesc")}
          highlighted={highlightedSettingId === "surface-theme"}
          layout="vertical"
          settingId="surface-theme"
          title={t("settings.appearanceSurfaceTitle")}
        >
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" role="radiogroup">
            {SURFACE_THEMES.map((surface) => {
              const selected = surfaceTheme === surface;
              const palette = SURFACE_PALETTE[surface];
              const Icon = palette.isDark ? MoonIcon : SunIcon;
              return (
                <button
                  aria-checked={selected}
                  className={cn(
                    "group flex cursor-pointer flex-col gap-2 rounded-lg border p-2 text-left transition-[border-color,background-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]",
                    selected
                      ? "border-foreground/35 bg-muted/75"
                      : "border-border bg-background/50 hover:border-foreground/20 hover:bg-muted/50",
                  )}
                  key={surface}
                  onClick={(event) =>
                    runWithThemeRipple(() => setSurfaceTheme(surface), event, { motionProfile })
                  }
                  role="radio"
                  type="button"
                >
                  <SurfacePreviewThumb surface={surface} />
                  <div className="flex items-center justify-between gap-1.5 px-0.5">
                    <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                      <Icon className="size-3 shrink-0 text-foreground/70" />
                      <span className="truncate">{t(palette.labelKey)}</span>
                    </span>
                    {selected ? (
                      <CheckIcon className="size-3.5 shrink-0 text-primary" />
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </SettingRow>

        <SettingRow
          description={t("settings.followSystemDesc")}
          highlighted={highlightedSettingId === "follow-system"}
          settingId="follow-system"
          title={t("settings.followSystemTitle")}
        >
          <Switch
            aria-label={t("settings.followSystemTitle")}
            checked={preference === "system"}
            onCheckedChange={(checked) => setPreference(checked ? "system" : effectiveTheme)}
          />
        </SettingRow>

        {/* Brand Accent Swatches */}
        <SettingRow
          description={t("settings.appearanceAccentDesc")}
          highlighted={highlightedSettingId === "accent-preset"}
          layout="vertical"
          settingId="accent-preset"
          title={t("settings.appearanceAccentTitle")}
        >
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup">
            {ACCENT_PRESETS.map((preset) => {
              const meta = ACCENT_META[preset];
              const selected = accent === preset;
              return (
                <button
                  aria-checked={selected}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-left transition-[border-color,background-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]",
                    selected
                      ? meta.ringClass
                      : "border-border bg-background/50 hover:border-foreground/20 hover:bg-muted/50",
                  )}
                  key={preset}
                  onClick={() => setAccent(preset)}
                  role="radio"
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={cn("size-3.5 shrink-0 rounded-full", meta.swatchBg)}
                      data-accent={preset}
                    />
                    <span className="truncate text-xs font-medium text-foreground">
                      {t(meta.labelKey)}
                    </span>
                  </span>
                  {selected ? (
                    <CheckIcon className="size-3.5 shrink-0 text-primary" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </SettingRow>
        {/* Control UI Skin */}
        <SettingRow
          badge={
            previewUiSkinId ? (
              <Badge data-testid="ui-skin-preview-badge" size="sm" variant="outline">
                {t("settings.uiSkinPreviewingBadge", { name: skinLabels[previewUiSkinId] })}
              </Badge>
            ) : null
          }
          description={t("settings.uiSkinDesc")}
          highlighted={highlightedSettingId === "ui-skin"}
          settingId="ui-skin"
          title={t("settings.uiSkinTitle")}
        >
          <Select<InkadeSkinId>
            onOpenChange={(nextOpen) => {
              setSkinMenuOpen(nextOpen);
              if (!nextOpen) {
                setPreviewUiSkinId(null);
              }
            }}
            onValueChange={(nextValue) => {
              if (isInkadeSkinId(nextValue)) {
                setUiSkinId(nextValue);
              }
            }}
            open={skinMenuOpen}
            value={uiSkinId}
          >
            <SelectTrigger
              aria-label={t("settings.uiSkinSelectAria")}
              className="h-7! min-h-7! w-52"
              data-testid="ui-skin-select-trigger"
              size="sm"
            >
              <SelectValue>
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="size-2.5 shrink-0 rounded-full border border-border/80"
                    style={SKIN_SWATCH_STYLES[effectiveUiSkinId]}
                  />
                  <span className="truncate">{skinLabels[effectiveUiSkinId]}</span>
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectPopup
              align="end"
              alignItemWithTrigger={false}
              className="w-80 max-h-[min(32rem,calc(100dvh-6rem))]"
              data-testid="ui-skin-select-popup"
              onPointerLeave={() => setPreviewUiSkinId(null)}
              side="bottom"
            >
              <SelectGroup>
                <SelectGroupLabel>{t("settings.uiSkinGroupStandard")}</SelectGroupLabel>
                {STANDARD_SKIN_IDS.map((skinId) => renderSkinOption(skinId))}
              </SelectGroup>
              <SelectSeparator />
              <SelectGroup>
                <SelectGroupLabel>{t("settings.uiSkinGroupExpressive")}</SelectGroupLabel>
                {EXPRESSIVE_SKIN_IDS.map((skinId) => renderSkinOption(skinId))}
              </SelectGroup>
            </SelectPopup>
          </Select>
        </SettingRow>

        <SettingRow
          badge={
            <Badge size="sm" variant="secondary">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
              {t("settings.appearanceSmoothStreamBadge")}
            </Badge>
          }
          description={t("settings.appearanceStreamRhythmDesc")}
          highlighted={highlightedSettingId === "stream-rhythm"}
          layout="vertical"
          settingId="stream-rhythm"
          title={t("settings.appearanceStreamRhythmTitle")}
        >
          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {t("settings.appearanceTypesetLabel")}
              </span>
              <SegmentedControl size="sm">
                {TYPESET_PRESETS.map((preset) => {
                  const label =
                    preset === "compact"
                      ? t("settings.typesetCompact")
                      : preset === "relaxed"
                        ? t("settings.typesetRelaxed")
                        : `${t("settings.typesetStandard")} · ${t("settings.appearanceTypesetStandardNote")}`;
                  return (
                    <SegmentedControlItem
                      data-typeset-option={preset}
                      key={preset}
                      onClick={() => setTypesetPreset(preset)}
                      pressed={typesetPreset === preset}
                    >
                      {label}
                    </SegmentedControlItem>
                  );
                })}
              </SegmentedControl>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {t("settings.appearanceMotionProfileLabel")}
              </span>
              <SegmentedControl size="sm">
                {MOTION_PROFILES.map((profile) => (
                  <SegmentedControlItem
                    data-motion-option={profile}
                    key={profile}
                    onClick={() => setMotionProfile(profile)}
                    pressed={motionProfile === profile}
                  >
                    {profile === "comfort"
                      ? t("settings.motionComfort")
                      : t("settings.motionReducedPulse")}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          </div>
        </SettingRow>

        <SettingRow
          description={t("settings.appearanceLanguageDesc")}
          highlighted={highlightedSettingId === "language"}
          settingId="language"
          title={t("settings.appearanceLanguageTitle")}
        >
          <SegmentedControl size="sm">
            {SUPPORTED_LOCALES.map((loc) => (
              <SegmentedControlItem
                key={loc}
                onClick={() => void setLocale(loc)}
                pressed={locale === loc}
              >
                {loc === "zh-CN" ? t("settings.localeZhCn") : t("settings.localeEnUs")}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingRow>
      </SettingsGroup>

      {/* Cross-device Synced Reading & Workspace Preferences */}
      <SettingsGroup
        description={t("settings.appearanceSyncedGroupDesc")}
        title={t("settings.appearanceSyncedGroupTitle")}
      >
        <SettingRow
          description={t("settings.appearancePaperDesc")}
          highlighted={highlightedSettingId === "paper-mode"}
          layout="vertical"
          settingId="paper-mode"
          title={t("settings.appearancePaperTitle")}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <BookBookmarkIcon className="size-3.5" />
              <span>
                {paper === "sepia"
                  ? t("settings.paperSepiaLabel")
                  : t("settings.paperDefaultLabel")}
              </span>
            </div>
            <Switch
              aria-label={t("settings.appearancePaperTitle")}
              checked={paper === "sepia"}
              onCheckedChange={(checked) => setPaper(checked ? "sepia" : "default")}
            />
          </div>
          <div
            className={cn(
              "rounded-[var(--radius-panel)] border px-4 py-3 text-xs leading-relaxed transition-colors duration-150",
              paper === "sepia"
                ? "inkade-paper-sepia border-[var(--paper-sepia-border)]"
                : "border-border bg-background text-foreground",
            )}
            data-paper={paper}
          >
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider opacity-70">
              {t("settings.paperPreviewTitle")}
            </div>
            <p className="m-0">{t("settings.paperPreviewSample")}</p>
          </div>
        </SettingRow>

        <SettingRow
          description={t("settings.appearanceReaderFontDesc")}
          highlighted={highlightedSettingId === "reader-font"}
          settingId="reader-font"
          title={t("settings.appearanceReaderFontTitle")}
        >
          <SegmentedControl size="sm">
            {READER_FONT_FAMILIES.map((font) => (
              <SegmentedControlItem
                key={font}
                onClick={() => setReaderFont(font)}
                pressed={readerFont === font}
              >
                {fontLabels[font]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingRow>

        <SettingRow
          description={t("settings.appearanceReaderFontSizeDesc")}
          highlighted={highlightedSettingId === "reader-font-size"}
          settingId="reader-font-size"
          title={t("settings.appearanceReaderFontSizeTitle")}
        >
          <SegmentedControl size="sm">
            {READER_FONT_SIZES.map((fontSize) => (
              <SegmentedControlItem
                key={fontSize}
                onClick={() => updatePreferences({ reader: { fontSize } })}
                pressed={preferences.reader.fontSize === fontSize}
              >
                {fontSizeLabels[fontSize]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingRow>

        <SettingRow
          description={t("settings.appearanceReaderMeasureDesc")}
          highlighted={highlightedSettingId === "reader-measure"}
          settingId="reader-measure"
          title={t("settings.appearanceReaderMeasureTitle")}
        >
          <SegmentedControl size="sm">
            {READER_MEASURES.map((measure) => (
              <SegmentedControlItem
                key={measure}
                onClick={() => setReaderMeasure(measure)}
                pressed={readerMeasure === measure}
              >
                {measureLabels[measure]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </SettingRow>

        <SettingRow
          description={t("settings.workspaceWidthDesc")}
          highlighted={highlightedSettingId === "canvas-width"}
          settingId="canvas-width"
          title={t("settings.workspaceWidthTitle")}
        >
          <SegmentedControl size="sm">
            <SegmentedControlItem
              onClick={() => updatePreferences({ layout: { workspaceCanvasWidth: "fluid" } })}
              pressed={preferences.layout.workspaceCanvasWidth === "fluid"}
            >
              {t("settings.workspaceWidthFluid")}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => updatePreferences({ layout: { workspaceCanvasWidth: "centered" } })}
              pressed={preferences.layout.workspaceCanvasWidth === "centered"}
            >
              {t("settings.workspaceWidthCentered")}
            </SegmentedControlItem>
          </SegmentedControl>
        </SettingRow>

        <SettingRow
          description={t("tabs.enableDesc")}
          highlighted={highlightedSettingId === "workspace-tabs"}
          settingId="workspace-tabs"
          title={t("tabs.enableLabel")}
        >
          <Switch
            aria-label={t("tabs.enableLabel")}
            checked={preferences.layout.enableWorkspaceTabs}
            onCheckedChange={(checked) =>
              updatePreferences({ layout: { enableWorkspaceTabs: checked } })
            }
          />
        </SettingRow>
      </SettingsGroup>

      {/* Compact Hybrid RAG Status Summary Card */}
      <SettingsGroup>
        <SettingRow
          badge={
            <Badge size="sm" variant="secondary">
              <SparklesIcon className="size-3 text-primary" />
              {t("settings.ragStatusReady")}
            </Badge>
          }
          description={t("settings.ragSummaryDesc", { count: activeDocCount })}
          title={t("settings.ragSummaryTitle")}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              loading={reindexMutation.isPending}
              onClick={() => reindexMutation.mutate()}
              size="xs"
              variant="outline"
            >
              <RefreshIcon className={reindexMutation.isPending ? "animate-spin" : undefined} />
              <span>{t("settings.ragReindexAction")}</span>
            </Button>
            {onNavigateSection ? (
              <Button
                onClick={() => onNavigateSection("rag")}
                size="xs"
                variant="secondary"
              >
                {t("settings.ragSummaryAction")}
              </Button>
            ) : null}
          </div>
        </SettingRow>
      </SettingsGroup>

      {/* Third-Party Icon & Visual Asset Attributions (CC BY 4.0 / MIT) */}
      <SettingsGroup
        description={t("settings.openSourceGroupDesc")}
        title={t("settings.openSourceGroupTitle")}
      >
        {(
          [
            {
              key: "solar",
              titleKey: "settings.openSourceSolarTitle",
              descKey: "settings.openSourceSolarDesc",
              badgeKey: "settings.openSourceCcBy4Badge",
              badgeVariant: "info",
              repoUrl: "https://github.com/480-Design/Solar-Icon-Set",
              licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
            },
            {
              key: "kubai",
              titleKey: "settings.openSourceKubaiTitle",
              descKey: "settings.openSourceKubaiDesc",
              badgeKey: "settings.openSourceMitBadge",
              badgeVariant: "secondary",
              repoUrl: "https://github.com/kubai087/kubai-icons",
            },
            {
              key: "lobe",
              titleKey: "settings.openSourceLobeTitle",
              descKey: "settings.openSourceLobeDesc",
              badgeKey: "settings.openSourceMitBadge",
              badgeVariant: "secondary",
              repoUrl: "https://github.com/lobehub/lobe-icons",
            },
          ] as const satisfies ReadonlyArray<{
            readonly key: string;
            readonly titleKey: SettingsTranslationKey;
            readonly descKey: SettingsTranslationKey;
            readonly badgeKey: SettingsTranslationKey;
            readonly badgeVariant: "info" | "secondary";
            readonly repoUrl: string;
            readonly licenseUrl?: string;
          }>
        ).map((item) => (
          <SettingRow
            badge={
              <Badge size="sm" variant={item.badgeVariant}>
                {t(item.badgeKey)}
              </Badge>
            }
            description={t(item.descKey)}
            key={item.key}
            title={t(item.titleKey)}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {"licenseUrl" in item && item.licenseUrl ? (
                <Button
                  render={
                    <a
                      href={item.licenseUrl}
                      rel="noopener noreferrer"
                      target="_blank"
                    />
                  }
                  size="xs"
                  variant="outline"
                >
                  <SquareTopDownIcon />
                  <span>{t("settings.openSourceLicenseLink")}</span>
                </Button>
              ) : null}
              <Button
                render={
                  <a href={item.repoUrl} rel="noopener noreferrer" target="_blank" />
                }
                size="xs"
                variant="outline"
              >
                <SquareTopDownIcon />
                <span>{t("settings.openSourceRepoLink")}</span>
              </Button>
            </div>
          </SettingRow>
        ))}
      </SettingsGroup>
    </div>
  );
}
