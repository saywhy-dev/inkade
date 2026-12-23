import type { EffectiveTheme } from "@inkade/core";
import {
  ACCENT_PRESETS,
  type AccentPreset,
  ICON_PACK_PREFERENCES,
  THEME_PREFERENCES,
  type SurfaceTheme,
} from "@inkade/core";
import {
  cn,
  INKADE_ICON_PACK_IDS,
  INKADE_SKIN_IDS,
  type InkadeIconPackId,
  type InkadeIconPackPreference,
  type InkadeSkinId,
} from "@inkade/ui";
import { INKADE_ICON_PACK_META, INKADE_SKIN_META } from "@inkade/ui/appearance";
import {
  Grid2x2Icon,
  LayoutFreeformIcon,
  MoonIcon,
  PaletteIcon,
  SparklesIcon,
  SunIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { getAccentLabels } from "../shell/domain-labels.ts";
import type { CommandPaletteAction } from "./CommandPalette.tsx";
import { commandKeywords } from "./command-keywords.ts";
import type { CommandTranslateFn } from "./command-translate-types.ts";

const SURFACE_THEME_LABEL_KEYS = {
  light: "command.switchToLightLabel",
  "light-dimmed": "command.switchToLightDimmedLabel",
  dark: "command.switchToDarkLabel",
  "dark-dimmed": "command.switchToDarkDimmedLabel",
} as const satisfies Readonly<Record<SurfaceTheme, string>>;

const SURFACE_THEME_ICONS = {
  light: <SunIcon className="size-4" />,
  "light-dimmed": <SunIcon className="size-4 opacity-75" />,
  dark: <MoonIcon className="size-4" />,
  "dark-dimmed": <MoonIcon className="size-4 opacity-75" />,
} as const satisfies Readonly<Record<SurfaceTheme, React.ReactNode>>;

export interface AppearanceCommandActionParams {
  readonly t: CommandTranslateFn;
  readonly effectiveTheme: EffectiveTheme;
  readonly surfaceTheme: SurfaceTheme;
  readonly accent: AccentPreset;
  readonly skinId?: InkadeSkinId | undefined;
  readonly iconPackPreference?: InkadeIconPackPreference | undefined;
  readonly setSurfaceTheme: (next: SurfaceTheme) => void;
  readonly setAccent: (next: AccentPreset) => void;
  readonly setSkinId?: ((next: InkadeSkinId) => void) | undefined;
  readonly setIconPackPreference?: ((next: InkadeIconPackPreference) => void) | undefined;
  readonly onToggleTheme: () => void;
}

/**
 * Appearance commands. Each family is a first-class command that pushes a second-level panel
 * (`…` suffix) instead of spraying every theme/accent/skin/icon option into the flat list.
 */
export function buildAppearanceCommandActions(params: AppearanceCommandActionParams): CommandPaletteAction[] {
  const { t, effectiveTheme, surfaceTheme, accent, setSurfaceTheme, setAccent, onToggleTheme } = params;
  const accentLabels = getAccentLabels(t, "command");
  const surfaceThemes = Object.keys(SURFACE_THEME_LABEL_KEYS) as SurfaceTheme[];

  const actions: CommandPaletteAction[] = [
    {
      id: "surface-theme-submenu",
      label: t("cmdk.switchSurfaceTheme"),
      description: t("command.toggleThemeDesc"),
      icon: <SunIcon className="size-4" />,
      keywords: ["theme", "surface", "light", "dark", "dimmed", ...commandKeywords(t, "cmdk.keywordTheme")],
      onSelect: () => undefined,
      submenu: surfaceThemes.map((theme) => ({
        id: `surface-${theme}`,
        label: t(SURFACE_THEME_LABEL_KEYS[theme]),
        icon: SURFACE_THEME_ICONS[theme],
        keywords: [theme],
        active: theme === surfaceTheme,
        onSelect: () => setSurfaceTheme(theme),
      })),
    },
    {
      id: "toggle-theme",
      label:
        effectiveTheme === THEME_PREFERENCES.byKey.Dark
          ? t("command.switchToLightLabel")
          : t("command.switchToDarkLabel"),
      description: t("command.toggleThemeDesc"),
      icon:
        effectiveTheme === THEME_PREFERENCES.byKey.Dark ? (
          <SunIcon className="size-4" />
        ) : (
          <MoonIcon className="size-4" />
        ),
      keywords: ["theme", "dark", "light", surfaceTheme, ...commandKeywords(t, "cmdk.keywordTheme")],
      onSelect: onToggleTheme,
    },
    {
      id: "accent-submenu",
      label: t("cmdk.switchAccent"),
      description: t("command.accentActionDesc"),
      icon: <PaletteIcon className="size-4" />,
      keywords: ["accent", "color", "theme", ...commandKeywords(t, "cmdk.keywordAccent")],
      onSelect: () => undefined,
      submenu: ACCENT_PRESETS.values.map((preset) => ({
        id: `accent-${preset}`,
        label: accentLabels[preset],
        icon: <PaletteIcon className="size-4" />,
        keywords: ["accent", preset],
        active: preset === accent,
        onSelect: () => setAccent(preset),
      })),
    },
  ];

  if (params.setSkinId) {
    const setSkinId = params.setSkinId;
    const skinId = params.skinId ?? INKADE_SKIN_IDS[0];
    actions.push({
      id: "skin-submenu",
      label: t("cmdk.switchSkin"),
      description: t("cmdk.subHint"),
      icon: <LayoutFreeformIcon className="size-4" />,
      keywords: ["skin", "interface", "theme", ...commandKeywords(t, "cmdk.keywordSkin")],
      onSelect: () => undefined,
      submenu: INKADE_SKIN_IDS.map((id) => ({
        id: `skin-${id}`,
        label: t(INKADE_SKIN_META[id].labelKey),
        icon: (
          <span
            aria-hidden="true"
            className={cn("inline-block size-3 shrink-0 rounded-[3px] border border-border/60", id === skinId && "ring-1 ring-primary/60")}
            style={INKADE_SKIN_META[id].swatch}
          />
        ),
        keywords: [id],
        active: id === skinId,
        onSelect: () => setSkinId(id),
      })),
    });
  }

  if (params.setIconPackPreference) {
    const setIconPackPreference = params.setIconPackPreference;
    const iconPackPref = params.iconPackPreference ?? "auto";
    actions.push({
      id: "icon-pack-submenu",
      label: t("cmdk.switchIconPack"),
      description: t("cmdk.subHint"),
      icon: <Grid2x2Icon className="size-4" />,
      keywords: ["icon", "pack", "lucide", "solar", "phosphor", ...commandKeywords(t, "cmdk.keywordIconPack")],
      onSelect: () => undefined,
      submenu: [
        {
          id: "icon-pack-auto",
          label: t("settings.iconPackAuto"),
          icon: <SparklesIcon className="size-4" />,
          keywords: ["auto", "match", ...commandKeywords(t, "cmdk.keywordIconPackAuto")],
          active: iconPackPref === ICON_PACK_PREFERENCES.byKey.Auto,
          onSelect: () => setIconPackPreference(ICON_PACK_PREFERENCES.byKey.Auto),
        },
        ...INKADE_ICON_PACK_IDS.map((id: InkadeIconPackId) => ({
          id: `icon-pack-${id}`,
          label: t(INKADE_ICON_PACK_META[id].labelKey),
          icon: (
            <span
              aria-hidden="true"
              className="inline-block size-3 shrink-0 rounded-[3px] border border-border/60"
              style={INKADE_ICON_PACK_META[id].swatch}
            />
          ),
          keywords: [id],
          active: id === iconPackPref,
          onSelect: () => setIconPackPreference(id),
        })),
      ],
    });
  }

  return actions;
}
