import {
  CANONICAL_SKIN_TOKENS,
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

export type PaperLabelKey = "settings.paperDefaultLabel" | "settings.paperSepiaLabel";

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

export interface SkinSwatchPreview {
  readonly id: UiSkinId;
  readonly nameKey: SkinNameKey;
  readonly tagKey: SkinTagKey;
  readonly ground: string;
  readonly card: string;
  readonly foreground: string;
  readonly border: string;
  readonly radiusScale: number;
  readonly forceLightMode: boolean;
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
  return paper === "sepia" ? "settings.paperSepiaLabel" : "settings.paperDefaultLabel";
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
 * Builds semantic preview swatches for all 10 Control UI skins aligned to light/dark surface polarity.
 */
export function buildSkinSwatchPreviews(isDark: boolean): readonly SkinSwatchPreview[] {
  const baseSurface = isDark ? "dark" : "light";
  return UI_SKIN_IDS.map((id) => {
    const token = CANONICAL_SKIN_TOKENS[id];
    const palette = resolveCanonicalSurfaceWithSkin(baseSurface, id);
    const labels = SKIN_LABEL_MAP[id];
    return {
      id,
      nameKey: labels.nameKey,
      tagKey: labels.tagKey,
      ground: palette.ground,
      card: palette.card,
      foreground: palette.foreground,
      border: palette.border,
      radiusScale: token.radiusScale,
      forceLightMode: Boolean(token.forceLightMode),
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
