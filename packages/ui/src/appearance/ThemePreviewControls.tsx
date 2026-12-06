"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { SettingRow } from "../composites/SettingRow.tsx";
import { CheckIcon, MoonIcon, SunIcon } from "../icons/index.ts";
import { cn } from "../lib/utils.ts";
import {
  UI_ACCENT_PRESETS,
  UI_SHELL_STYLES,
  UI_SURFACE_THEMES,
  type UiAccentPreset,
  type UiMotionProfile,
  type UiShellStyle,
  type UiSurfaceTheme,
} from "./appearance-types.ts";
import { runWithThemeRipple } from "./theme-dom.ts";

type AccentLabelKey =
  | "settings.accentIndigo"
  | "settings.accentSage"
  | "settings.accentTerracotta"
  | "settings.accentMono";

type SurfaceLabelKey =
  | "settings.surfaceLightLabel"
  | "settings.surfaceLightDimmedLabel"
  | "settings.surfaceDarkLabel"
  | "settings.surfaceDarkDimmedLabel";

const ACCENT_LABEL_KEYS: Readonly<Record<UiAccentPreset, AccentLabelKey>> = {
  indigo: "settings.accentIndigo",
  sage: "settings.accentSage",
  terracotta: "settings.accentTerracotta",
  mono: "settings.accentMono",
};

const SURFACE_META: Readonly<
  Record<
    UiSurfaceTheme,
    {
      readonly labelKey: SurfaceLabelKey;
      readonly inkStrong: string;
      readonly inkMuted: string;
      readonly isDark: boolean;
    }
  >
> = {
  light: {
    labelKey: "settings.surfaceLightLabel",
    inkStrong: "bg-foreground/26",
    inkMuted: "bg-foreground/12",
    isDark: false,
  },
  "light-dimmed": {
    labelKey: "settings.surfaceLightDimmedLabel",
    inkStrong: "bg-foreground/28",
    inkMuted: "bg-foreground/14",
    isDark: false,
  },
  dark: {
    labelKey: "settings.surfaceDarkLabel",
    inkStrong: "bg-foreground/30",
    inkMuted: "bg-foreground/14",
    isDark: true,
  },
  "dark-dimmed": {
    labelKey: "settings.surfaceDarkDimmedLabel",
    inkStrong: "bg-foreground/30",
    inkMuted: "bg-foreground/14",
    isDark: true,
  },
};

const RADIO_CARD_BASE =
  "cursor-pointer rounded-lg border text-left transition-[border-color,background-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] disabled:pointer-events-none disabled:opacity-55";
const RADIO_SELECTED = "border-foreground/35 bg-muted/75";
const RADIO_UNSELECTED =
  "border-border bg-background/50 hover:border-foreground/20 hover:bg-muted/50";

function radioCardClass(selected: boolean, extra: string): string {
  return cn(extra, RADIO_CARD_BASE, selected ? RADIO_SELECTED : RADIO_UNSELECTED);
}

function ShellWireframeThumb({ style }: { readonly style: UiShellStyle }): React.ReactElement {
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

function SurfacePreviewThumb({ surface }: { readonly surface: UiSurfaceTheme }): React.ReactElement {
  const palette = SURFACE_META[surface];
  return (
    <div
      className={cn(
        "flex h-14 w-full gap-1 overflow-hidden rounded-[calc(var(--radius-card)-0.25rem)] border border-border bg-background p-1.5",
        palette.isDark && "dark",
      )}
      data-surface-preview={surface}
    >
      <div className="flex w-1/4 flex-col gap-1 px-0.5 py-1">
        <div className={cn("h-1 w-4/5 rounded-full", palette.inkStrong)} />
        <div className={cn("h-1 w-full rounded-full", palette.inkStrong)} />
        <div className={cn("h-1 w-2/3 rounded-full", palette.inkMuted)} />
      </div>
      <div className="flex flex-1 flex-col gap-1.5 rounded-sm border border-border bg-card p-2">
        <div className={cn("h-1.5 w-1/2 rounded-full", palette.inkStrong)} />
        <div className={cn("h-1 w-full rounded-full", palette.inkMuted)} />
        <div className={cn("h-1 w-3/4 rounded-full", palette.inkMuted)} />
      </div>
    </div>
  );
}

export interface ShellStyleControlProps {
  readonly value: UiShellStyle;
  readonly onChange: (next: UiShellStyle) => void;
  readonly highlighted?: boolean | undefined;
  readonly settingId?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export function ShellStyleControl({
  value,
  onChange,
  highlighted = false,
  settingId = "shell-style",
  disabled = false,
}: ShellStyleControlProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <SettingRow
      description={t("settings.appearanceShellDesc")}
      highlighted={highlighted}
      layout="vertical"
      settingId={settingId}
      title={t("settings.appearanceShellTitle")}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="radiogroup">
        {UI_SHELL_STYLES.map((style) => {
          const selected = value === style;
          const labelKey =
            style === "inset" ? "settings.shellInsetLabel" : "settings.shellFlushLabel";
          const descKey =
            style === "inset" ? "settings.shellInsetDesc" : "settings.shellFlushDesc";
          return (
            <button
              aria-checked={selected}
              className={radioCardClass(selected, "group flex flex-col gap-2.5 p-2.5")}
              disabled={disabled}
              key={style}
              onClick={() => onChange(style)}
              role="radio"
              type="button"
            >
              <ShellWireframeThumb style={style} />
              <div className="flex items-start justify-between gap-2 px-0.5">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">{t(labelKey)}</div>
                  <div className="text-[11px] text-muted-foreground">{t(descKey)}</div>
                </div>
                {selected ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
              </div>
            </button>
          );
        })}
      </div>
    </SettingRow>
  );
}

export interface SurfaceThemeControlProps {
  readonly value: UiSurfaceTheme | "system";
  readonly onChange: (next: UiSurfaceTheme | "system") => void;
  readonly includeSystemOption?: boolean | undefined;
  readonly systemLabel?: string | undefined;
  readonly motionProfile?: UiMotionProfile | undefined;
  readonly highlighted?: boolean | undefined;
  readonly settingId?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export function SurfaceThemeControl({
  value,
  onChange,
  includeSystemOption = false,
  systemLabel,
  motionProfile,
  highlighted = false,
  settingId = "surface-theme",
  disabled = false,
}: SurfaceThemeControlProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <SettingRow
      description={t("settings.appearanceSurfaceDesc")}
      highlighted={highlighted}
      layout="vertical"
      settingId={settingId}
      title={t("settings.appearanceSurfaceTitle")}
    >
      <div
        className={cn(
          "grid grid-cols-2 gap-2.5",
          includeSystemOption ? "sm:grid-cols-3 lg:grid-cols-5" : "sm:grid-cols-2 lg:grid-cols-4",
        )}
        role="radiogroup"
      >
        {includeSystemOption ? (
          <button
            aria-checked={value === "system"}
            className={radioCardClass(value === "system", "group flex flex-col gap-2 p-2")}
            disabled={disabled}
            onClick={(event) =>
              runWithThemeRipple(() => onChange("system"), event, { motionProfile })
            }
            role="radio"
            type="button"
          >
            <div className="flex h-14 w-full overflow-hidden rounded-[calc(var(--radius-card)-0.25rem)] border border-border">
              <div className="flex w-1/2 flex-col gap-1 bg-background p-1.5" data-surface-preview="light">
                <div className="h-1.5 w-3/4 rounded-full bg-foreground/26" />
                <div className="h-1 w-full rounded-full bg-foreground/12" />
              </div>
              <div className="dark flex w-1/2 flex-col gap-1 bg-background p-1.5" data-surface-preview="dark">
                <div className="h-1.5 w-3/4 rounded-full bg-foreground/30" />
                <div className="h-1 w-full rounded-full bg-foreground/14" />
              </div>
            </div>
            <div className="flex items-center justify-between gap-1.5 px-0.5">
              <span className="truncate text-xs font-medium text-foreground">
                {systemLabel ?? t("settings.themeSystem")}
              </span>
              {value === "system" ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
            </div>
          </button>
        ) : null}

        {UI_SURFACE_THEMES.map((surface) => {
          const selected = value === surface;
          const meta = SURFACE_META[surface];
          const Icon = meta.isDark ? MoonIcon : SunIcon;
          return (
            <button
              aria-checked={selected}
              className={radioCardClass(selected, "group flex flex-col gap-2 p-2")}
              disabled={disabled}
              key={surface}
              onClick={(event) =>
                runWithThemeRipple(() => onChange(surface), event, { motionProfile })
              }
              role="radio"
              type="button"
            >
              <SurfacePreviewThumb surface={surface} />
              <div className="flex items-center justify-between gap-1.5 px-0.5">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                  <Icon className="size-3 shrink-0 text-foreground/70" />
                  <span className="truncate">{t(meta.labelKey)}</span>
                </span>
                {selected ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
              </div>
            </button>
          );
        })}
      </div>
    </SettingRow>
  );
}

export interface AccentPresetControlProps {
  readonly value: UiAccentPreset;
  readonly onChange: (next: UiAccentPreset) => void;
  readonly highlighted?: boolean | undefined;
  readonly settingId?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export function AccentPresetControl({
  value,
  onChange,
  highlighted = false,
  settingId = "accent-preset",
  disabled = false,
}: AccentPresetControlProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <SettingRow
      description={t("settings.appearanceAccentDesc")}
      highlighted={highlighted}
      layout="vertical"
      settingId={settingId}
      title={t("settings.appearanceAccentTitle")}
    >
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" role="radiogroup">
        {UI_ACCENT_PRESETS.map((preset) => {
          const selected = value === preset;
          const label = t(ACCENT_LABEL_KEYS[preset]);
          return (
            <button
              aria-checked={selected}
              className={radioCardClass(selected, "flex items-center justify-between gap-1.5 px-2.5 py-2")}
              disabled={disabled}
              key={preset}
              onClick={() => onChange(preset)}
              role="radio"
              title={label}
              type="button"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-3.5 shrink-0 rounded-full bg-primary"
                  data-accent={preset}
                />
                <span className="truncate text-xs font-medium text-foreground">
                  {label}
                </span>
              </span>
              {selected ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
            </button>
          );
        })}
      </div>
    </SettingRow>
  );
}
