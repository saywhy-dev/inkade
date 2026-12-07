import {
  CANONICAL_SKIN_TOKENS,
  CANONICAL_SURFACE_PALETTES,
  computeLineAwareDiffTokens,
  isDarkSurfaceTheme,
  MOBILE_ACCENT_PRESETS,
  MOBILE_PAPER_MODES,
  MOBILE_READER_FONT_SIZES,
  resolveCanonicalSurfaceWithSkin,
  UI_SKIN_IDS,
  type InlineTokenDiff,
  type MobileAccentPreset,
  type MobilePaperMode,
  type MobileReaderFontSize,
  type UserPreferencesPatch,
} from "@inkade/core";
import type { OutboxMutationRecord, SyncEnginePhase } from "@inkade/sync-engine";
import type { SurfacePreference, UiSkinId } from "../../theme/tokens.ts";

export const SURFACE_OPTIONS: readonly SurfacePreference[] = [
  "system",
  "light",
  "light-dimmed",
  "dark",
  "dark-dimmed",
];

export const ACCENT_OPTIONS: readonly MobileAccentPreset[] = [
  "mono",
  "indigo",
  "sage",
  "terracotta",
];

export const FONT_SIZE_OPTIONS: readonly MobileReaderFontSize[] = MOBILE_READER_FONT_SIZES;
export const PAPER_OPTIONS: readonly MobilePaperMode[] = MOBILE_PAPER_MODES;
export const SKIN_OPTIONS: readonly UiSkinId[] = UI_SKIN_IDS;

export type SurfaceLabelKey =
  | "settings.themeSystem"
  | "settings.surfaceLightLabel"
  | "settings.surfaceLightDimmedLabel"
  | "settings.surfaceDarkLabel"
  | "settings.surfaceDarkDimmedLabel";

export type AccentLabelKey =
  | "settings.accentMono"
  | "settings.accentIndigo"
  | "settings.accentSage"
  | "settings.accentTerracotta";

export type FontSizeLabelKey =
  | "settings.readerFontSizeSm"
  | "settings.readerFontSizeBase"
  | "settings.readerFontSizeLg";

export type PaperLabelKey = "mobile.settings.paperDefault" | "mobile.settings.paperSepia";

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

export type SyncPhaseLabelKey =
  | "sync.phaseIdle"
  | "sync.phaseBootstrapping"
  | "sync.phaseSyncing"
  | "sync.phaseOffline"
  | "sync.phasePausedSessionExpired"
  | "sync.phaseRevoked"
  | "sync.phaseDegradedQuota";

export interface SurfaceSwatchDot {
  readonly primary: string;
  readonly secondary?: string | undefined;
  readonly isSplit: boolean;
  readonly border: string;
}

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

export interface ConflictDiffViewModel {
  readonly mutationId: string;
  readonly documentId: string;
  readonly baseVersion: number;
  readonly serverVersion: number;
  readonly reason: string;
  readonly localExcerpt: string;
  readonly serverExcerpt: string;
  readonly tokens: readonly InlineTokenDiff[];
  readonly additions: number;
  readonly deletions: number;
}

export function resolveSurfaceLabelKey(surface: SurfacePreference): SurfaceLabelKey {
  switch (surface) {
    case "system":
      return "settings.themeSystem";
    case "light":
      return "settings.surfaceLightLabel";
    case "light-dimmed":
      return "settings.surfaceLightDimmedLabel";
    case "dark":
      return "settings.surfaceDarkLabel";
    case "dark-dimmed":
      return "settings.surfaceDarkDimmedLabel";
  }
}

export function resolveSurfaceSwatchDot(surface: SurfacePreference): SurfaceSwatchDot {
  switch (surface) {
    case "system":
      return {
        primary: CANONICAL_SURFACE_PALETTES.light.background,
        secondary: CANONICAL_SURFACE_PALETTES.dark.ground,
        isSplit: true,
        border: "rgba(128, 128, 128, 0.45)",
      };
    case "light":
      return {
        primary: CANONICAL_SURFACE_PALETTES.light.background,
        isSplit: false,
        border: "rgba(0, 0, 0, 0.24)",
      };
    case "light-dimmed":
      return {
        primary: CANONICAL_SURFACE_PALETTES["light-dimmed"].ground,
        isSplit: false,
        border: "rgba(45, 40, 30, 0.30)",
      };
    case "dark":
      return {
        primary: CANONICAL_SURFACE_PALETTES.dark.ground,
        isSplit: false,
        border: "rgba(255, 255, 255, 0.32)",
      };
    case "dark-dimmed":
      return {
        primary: CANONICAL_SURFACE_PALETTES["dark-dimmed"].card,
        isSplit: false,
        border: "rgba(255, 255, 255, 0.30)",
      };
  }
}

export function resolveAccentLabelKey(accent: MobileAccentPreset): AccentLabelKey {
  switch (accent) {
    case "mono":
      return "settings.accentMono";
    case "indigo":
      return "settings.accentIndigo";
    case "sage":
      return "settings.accentSage";
    case "terracotta":
      return "settings.accentTerracotta";
  }
}

export function resolveFontSizeLabelKey(size: MobileReaderFontSize): FontSizeLabelKey {
  switch (size) {
    case "sm":
      return "settings.readerFontSizeSm";
    case "base":
      return "settings.readerFontSizeBase";
    case "lg":
      return "settings.readerFontSizeLg";
  }
}

export function resolvePaperLabelKey(paper: MobilePaperMode): PaperLabelKey {
  return paper === "sepia" ? "mobile.settings.paperSepia" : "mobile.settings.paperDefault";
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

export function resolveSyncPhaseLabelKey(phase: SyncEnginePhase | null | undefined): SyncPhaseLabelKey {
  switch (phase) {
    case "bootstrapping":
      return "sync.phaseBootstrapping";
    case "syncing":
      return "sync.phaseSyncing";
    case "offline":
      return "sync.phaseOffline";
    case "paused_session_expired":
      return "sync.phasePausedSessionExpired";
    case "revoked":
      return "sync.phaseRevoked";
    case "degraded_quota":
      return "sync.phaseDegradedQuota";
    default:
      return "sync.phaseIdle";
  }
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

/**
 * Maps a mobile `SurfacePreference` into a canonical `UserPreferencesPatch` for server persistence.
 */
export function buildSurfacePreferencesPatch(surface: SurfacePreference): UserPreferencesPatch {
  if (surface === "system") {
    return { appearance: { themePreference: "system" } };
  }
  return {
    appearance: {
      themePreference: isDarkSurfaceTheme(surface) ? "dark" : "light",
      surfaceTheme: surface,
    },
  };
}

export function buildAccentPreferencesPatch(accent: MobileAccentPreset): UserPreferencesPatch {
  return { appearance: { accentPreset: accent } };
}

export function buildUiSkinPreferencesPatch(uiSkinId: UiSkinId): UserPreferencesPatch {
  return { appearance: { uiSkinId } };
}

export function buildFontSizePreferencesPatch(
  fontSize: MobileReaderFontSize,
): UserPreferencesPatch {
  return { reader: { fontSize } };
}

export function buildPaperPreferencesPatch(paper: MobilePaperMode): UserPreferencesPatch {
  return { reader: { paper } };
}

export function resolveAvailableAccents(): readonly MobileAccentPreset[] {
  return MOBILE_ACCENT_PRESETS;
}

function excerptText(raw: string, maxChars = 280): string {
  const trimmed = raw.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars).trimEnd()}…`;
}

/**
 * Transforms a conflicted `OutboxMutationRecord` into a diff-tokenized view model
 * comparing server content vs local draft content.
 */
export function buildConflictDiffViewModel(
  record: OutboxMutationRecord,
): ConflictDiffViewModel | null {
  const detail = record.conflictDetail;
  if (!detail) {
    return null;
  }

  const tokens = computeLineAwareDiffTokens(
    detail.serverContentMarkdown,
    detail.localContentMarkdown,
  );

  let additions = 0;
  let deletions = 0;
  for (const token of tokens) {
    if (!token.text.trim()) continue;
    if (token.kind === "insert") additions += 1;
    if (token.kind === "delete") deletions += 1;
  }

  return {
    mutationId: record.mutationId,
    documentId: detail.entityId,
    baseVersion: detail.baseVersion,
    serverVersion: detail.serverVersion,
    reason: detail.reason,
    localExcerpt: excerptText(detail.localContentMarkdown),
    serverExcerpt: excerptText(detail.serverContentMarkdown),
    tokens,
    additions,
    deletions,
  };
}
