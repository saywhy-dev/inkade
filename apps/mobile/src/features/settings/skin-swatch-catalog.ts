import {
  CANONICAL_SKIN_TOKENS,
  resolveCanonicalSurfaceWithSkin,
  UI_SKIN_IDS,
} from "@inkade/core";
import type { UiSkinId } from "../../theme/tokens.ts";

export const SKIN_OPTIONS: readonly UiSkinId[] = UI_SKIN_IDS;

export type SkinNameKey =
  | "settings.uiSkinInkade"
  | "settings.uiSkinMinimal"
  | "settings.uiSkinModernApple"
  | "settings.uiSkinLinear"
  | "settings.uiSkinSketch"
  | "settings.uiSkinCuicui"
  | "settings.uiSkinMastra"
  | "settings.uiSkinRig"
  | "settings.uiSkinXp"
  | "settings.uiSkinWindows98";

export type SkinTagKey =
  | "settings.uiSkinTagInkade"
  | "settings.uiSkinTagMinimal"
  | "settings.uiSkinTagModernApple"
  | "settings.uiSkinTagLinear"
  | "settings.uiSkinTagSketch"
  | "settings.uiSkinTagCuicui"
  | "settings.uiSkinTagMastra"
  | "settings.uiSkinTagRig"
  | "settings.uiSkinTagXp"
  | "settings.uiSkinTagWindows98";

export interface SkinSwatchPreview {
  readonly id: UiSkinId;
  readonly nameKey: SkinNameKey;
  readonly tagKey: SkinTagKey;
  readonly ground: string;
  readonly card: string;
  readonly foreground: string;
  readonly border: string;
  readonly borderWidth: number;
  readonly radiusScale: number;
  readonly forceLightMode: boolean;
  readonly accentBar: string;
  readonly accentDot: string;
  readonly chromeHeaderBg: string | null;
}

const SKIN_LABEL_MAP: Readonly<
  Record<UiSkinId, { readonly nameKey: SkinNameKey; readonly tagKey: SkinTagKey }>
> = {
  inkade: { nameKey: "settings.uiSkinInkade", tagKey: "settings.uiSkinTagInkade" },
  minimal: { nameKey: "settings.uiSkinMinimal", tagKey: "settings.uiSkinTagMinimal" },
  "modern-apple": {
    nameKey: "settings.uiSkinModernApple",
    tagKey: "settings.uiSkinTagModernApple",
  },
  linear: { nameKey: "settings.uiSkinLinear", tagKey: "settings.uiSkinTagLinear" },
  sketch: { nameKey: "settings.uiSkinSketch", tagKey: "settings.uiSkinTagSketch" },
  cuicui: { nameKey: "settings.uiSkinCuicui", tagKey: "settings.uiSkinTagCuicui" },
  mastra: { nameKey: "settings.uiSkinMastra", tagKey: "settings.uiSkinTagMastra" },
  rig: { nameKey: "settings.uiSkinRig", tagKey: "settings.uiSkinTagRig" },
  xp: { nameKey: "settings.uiSkinXp", tagKey: "settings.uiSkinTagXp" },
  "windows-98": {
    nameKey: "settings.uiSkinWindows98",
    tagKey: "settings.uiSkinTagWindows98",
  },
};

interface SkinVisualSignature {
  readonly lightAccentBar: string;
  readonly darkAccentBar: string;
  readonly lightAccentDot: string;
  readonly darkAccentDot: string;
  readonly lightHeaderBg: string | null;
  readonly darkHeaderBg: string | null;
}

const SKIN_VISUAL_SIGNATURES: Readonly<Record<UiSkinId, SkinVisualSignature>> = {
  inkade: {
    lightAccentBar: "#4f46e5",
    darkAccentBar: "#818cf8",
    lightAccentDot: "#4f46e5",
    darkAccentDot: "#818cf8",
    lightHeaderBg: null,
    darkHeaderBg: null,
  },
  minimal: {
    lightAccentBar: "#27272a",
    darkAccentBar: "#e4e4e7",
    lightAccentDot: "#71717a",
    darkAccentDot: "#a1a1aa",
    lightHeaderBg: null,
    darkHeaderBg: null,
  },
  "modern-apple": {
    lightAccentBar: "#007aff",
    darkAccentBar: "#0a84ff",
    lightAccentDot: "#34c759",
    darkAccentDot: "#30d158",
    lightHeaderBg: "rgba(0, 122, 255, 0.14)",
    darkHeaderBg: "rgba(10, 132, 255, 0.22)",
  },
  linear: {
    lightAccentBar: "#5e6ad2",
    darkAccentBar: "#7c86ff",
    lightAccentDot: "#5e6ad2",
    darkAccentDot: "#7c86ff",
    lightHeaderBg: "rgba(94, 106, 210, 0.12)",
    darkHeaderBg: "rgba(124, 134, 255, 0.18)",
  },
  sketch: {
    lightAccentBar: "#2b2b2b",
    darkAccentBar: "#ebebeb",
    lightAccentDot: "#d97706",
    darkAccentDot: "#fbbf24",
    lightHeaderBg: null,
    darkHeaderBg: null,
  },
  cuicui: {
    lightAccentBar: "#0d9488",
    darkAccentBar: "#2dd4bf",
    lightAccentDot: "#14b8a6",
    darkAccentDot: "#5eead4",
    lightHeaderBg: null,
    darkHeaderBg: null,
  },
  mastra: {
    lightAccentBar: "#171717",
    darkAccentBar: "#fafafa",
    lightAccentDot: "#ea580c",
    darkAccentDot: "#fb923c",
    lightHeaderBg: "#171717",
    darkHeaderBg: "#262626",
  },
  rig: {
    lightAccentBar: "#b45309",
    darkAccentBar: "#f59e0b",
    lightAccentDot: "#92400e",
    darkAccentDot: "#fbbf24",
    lightHeaderBg: "#e7dfd5",
    darkHeaderBg: "#25201c",
  },
  xp: {
    lightAccentBar: "#245edb",
    darkAccentBar: "#3b82f6",
    lightAccentDot: "#dc2626",
    darkAccentDot: "#f87171",
    lightHeaderBg: "#245edb",
    darkHeaderBg: "#1d4ed8",
  },
  "windows-98": {
    lightAccentBar: "#000080",
    darkAccentBar: "#000080",
    lightAccentDot: "#c0c0c0",
    darkAccentDot: "#c0c0c0",
    lightHeaderBg: "#000080",
    darkHeaderBg: "#000080",
  },
};

export function resolveSkinNameKey(skinId: UiSkinId): SkinNameKey {
  return SKIN_LABEL_MAP[skinId].nameKey;
}

export function resolveSkinTagKey(skinId: UiSkinId): SkinTagKey {
  return SKIN_LABEL_MAP[skinId].tagKey;
}

/**
 * Builds distinctive multi-element preview swatches for all 10 Control UI skins aligned to
 * light/dark surface polarity and each skin's signature border radius, thickness, and chrome bar.
 */
export function buildSkinSwatchPreviews(isDark: boolean): readonly SkinSwatchPreview[] {
  const baseSurface = isDark ? "dark" : "light";
  return UI_SKIN_IDS.map((id) => {
    const token = CANONICAL_SKIN_TOKENS[id];
    const palette = resolveCanonicalSurfaceWithSkin(baseSurface, id);
    const labels = SKIN_LABEL_MAP[id];
    const sig = SKIN_VISUAL_SIGNATURES[id];
    const effectiveDark = palette.isDark;
    return {
      id,
      nameKey: labels.nameKey,
      tagKey: labels.tagKey,
      ground: palette.ground,
      card: palette.card,
      foreground: palette.foreground,
      border: palette.border,
      borderWidth: token.borderWidth,
      radiusScale: token.radiusScale,
      forceLightMode: Boolean(token.forceLightMode),
      accentBar: effectiveDark ? sig.darkAccentBar : sig.lightAccentBar,
      accentDot: effectiveDark ? sig.darkAccentDot : sig.lightAccentDot,
      chromeHeaderBg: effectiveDark ? sig.darkHeaderBg : sig.lightHeaderBg,
    };
  });
}
