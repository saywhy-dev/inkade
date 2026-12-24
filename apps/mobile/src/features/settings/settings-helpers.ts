import {
  CANONICAL_SURFACE_PALETTES,
  computeLineAwareDiffTokens,
  CORE_ENTITY_TYPES,
  SYNC_OP_NAMES,
  THEME_PREFERENCES,
  WORKSPACE_ROLES,
  type InlineTokenDiff,
  type UserPreferencesPatch,
  type WorkspaceRole,
} from "@inkade/core";
import {
  MOBILE_ACCENT_PRESETS,
  MOBILE_PAPER_MODES,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
  MOBILE_SURFACE_THEMES,
  type MobileAccentPreset,
  type MobilePaperMode,
  type MobileReaderFont,
  type MobileReaderFontSize,
} from "@inkade/core/pure";
import type { useInkadeTranslation } from "@inkade/i18n";
import {
  extractDocumentPatchConflictEntries,
  extractObjectPatchConflictEntries,
  type DocumentPatchConflictField,
  type OutboxMutationRecord,
  type SyncEnginePhase,
} from "@inkade/sync-engine";
import {
  LIGHT_DIMMED_SWATCH_TOKENS,
  SURFACE_SWATCH_BORDER_TOKENS,
  type SurfacePreference,
} from "../../theme/tokens.ts";

export const SURFACE_OPTIONS: readonly SurfacePreference[] = [
  THEME_PREFERENCES.byKey.System,
  ...MOBILE_SURFACE_THEMES.values,
];

export const SETTINGS_SURFACE_PRESET_OPTIONS: readonly Exclude<SurfacePreference, "system">[] =
  MOBILE_SURFACE_THEMES.values;

export const ACCENT_OPTIONS: readonly MobileAccentPreset[] = [
  MOBILE_ACCENT_PRESETS.byKey.Mono,
  MOBILE_ACCENT_PRESETS.byKey.Indigo,
  MOBILE_ACCENT_PRESETS.byKey.Sage,
  MOBILE_ACCENT_PRESETS.byKey.Terracotta,
];

export const FONT_SIZE_OPTIONS: readonly MobileReaderFontSize[] = MOBILE_READER_FONT_SIZES.values;
export const PAPER_OPTIONS: readonly MobilePaperMode[] = MOBILE_PAPER_MODES.values;
export const READER_FONT_OPTIONS: readonly MobileReaderFont[] = MOBILE_READER_FONTS.values;

export type SettingsSheetKey =
  | "appearance"
  | "reading"
  | "workspace"
  | "sync"
  | "conflicts"
  | "createWorkspace";

export type SettingsStackRoutePath =
  | "/settings/appearance"
  | "/settings/reading"
  | "/settings/workspace"
  | "/settings/create-workspace"
  | "/settings/sync"
  | "/settings/conflicts";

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

export type ReaderFontLabelKey =
  | "mobile.settings.readerFontSans"
  | "mobile.settings.readerFontSerif"
  | "mobile.settings.readerFontMono";

export type FontSizeLabelKey =
  | "mobile.settings.readerFontSizeSm"
  | "mobile.settings.readerFontSizeBase"
  | "mobile.settings.readerFontSizeLg";

export type PaperLabelKey = "mobile.settings.paperDefault" | "mobile.settings.paperSepia";

export type WorkspaceRoleLabelKey =
  | "common.roleOwner"
  | "common.roleAdmin"
  | "common.roleEditor"
  | "common.roleViewer";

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

export interface SurfacePreviewTokens {
  readonly ground: string;
  readonly card: string;
  readonly foreground: string;
  readonly border: string;
  readonly split?:
    | {
        readonly ground: string;
        readonly card: string;
        readonly foreground: string;
      }
    | undefined;
}

export interface ConflictDiffViewModel {
  readonly mutationId: string;
  readonly documentId: string;
  /** Outline conflicts have no safe mobile merge path, so they escalate differently than articles. */
  readonly isOutline: boolean;
  /** Generic non-document `object.patch` / `object.lifecycle` conflicts disable manual merge & duplicate-as-new. */
  readonly isPatchConflict: boolean;
  readonly allowManualMerge: boolean;
  readonly allowDuplicate: boolean;
  readonly nodeId: string | null;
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
        border: SURFACE_SWATCH_BORDER_TOKENS.system,
      };
    case "light":
      return {
        primary: CANONICAL_SURFACE_PALETTES.light.background,
        isSplit: false,
        border: SURFACE_SWATCH_BORDER_TOKENS.light,
      };
    case "light-dimmed":
      return {
        primary: LIGHT_DIMMED_SWATCH_TOKENS.primary,
        isSplit: false,
        border: LIGHT_DIMMED_SWATCH_TOKENS.border,
      };
    case "dark":
      return {
        primary: CANONICAL_SURFACE_PALETTES.dark.ground,
        isSplit: false,
        border: SURFACE_SWATCH_BORDER_TOKENS.dark,
      };
    case "dark-dimmed":
      return {
        primary: CANONICAL_SURFACE_PALETTES["dark-dimmed"].card,
        isSplit: false,
        border: SURFACE_SWATCH_BORDER_TOKENS["dark-dimmed"],
      };
  }
}

export function resolveSurfacePreviewTokens(surface: SurfacePreference): SurfacePreviewTokens {
  if (surface === "system") {
    const light = CANONICAL_SURFACE_PALETTES.light;
    const dark = CANONICAL_SURFACE_PALETTES.dark;
    return {
      ground: light.ground,
      card: light.card,
      foreground: light.foreground,
      border: light.border,
      split: { ground: dark.ground, card: dark.card, foreground: dark.foreground },
    };
  }
  const palette = CANONICAL_SURFACE_PALETTES[surface];
  if (surface === "light-dimmed") {
    return {
      ground: LIGHT_DIMMED_SWATCH_TOKENS.primary,
      card: LIGHT_DIMMED_SWATCH_TOKENS.card,
      foreground: palette.foreground,
      border: LIGHT_DIMMED_SWATCH_TOKENS.border,
    };
  }
  return {
    ground: palette.ground,
    card: palette.card,
    foreground: palette.foreground,
    border: palette.border,
  };
}

export function resolveAccentLabelKey(accent: MobileAccentPreset): AccentLabelKey {
  switch (accent) {
    case MOBILE_ACCENT_PRESETS.byKey.Mono:
      return "settings.accentMono";
    case MOBILE_ACCENT_PRESETS.byKey.Indigo:
      return "settings.accentIndigo";
    case MOBILE_ACCENT_PRESETS.byKey.Sage:
      return "settings.accentSage";
    case MOBILE_ACCENT_PRESETS.byKey.Terracotta:
      return "settings.accentTerracotta";
  }
}

export function resolveReaderFontLabelKey(font: MobileReaderFont): ReaderFontLabelKey {
  switch (font) {
    case MOBILE_READER_FONTS.byKey.Sans:
      return "mobile.settings.readerFontSans";
    case MOBILE_READER_FONTS.byKey.Serif:
      return "mobile.settings.readerFontSerif";
    case MOBILE_READER_FONTS.byKey.Mono:
      return "mobile.settings.readerFontMono";
  }
}

export function resolveFontSizeLabelKey(size: MobileReaderFontSize): FontSizeLabelKey {
  switch (size) {
    case MOBILE_READER_FONT_SIZES.byKey.Sm:
      return "mobile.settings.readerFontSizeSm";
    case MOBILE_READER_FONT_SIZES.byKey.Base:
      return "mobile.settings.readerFontSizeBase";
    case MOBILE_READER_FONT_SIZES.byKey.Lg:
      return "mobile.settings.readerFontSizeLg";
  }
}

export function resolveSettingsSheetFromSection(
  raw: string | null | undefined,
): SettingsSheetKey | null {
  const normalized = (raw ?? "").trim().toLowerCase();
  switch (normalized) {
    case "appearance":
      return "appearance";
    case "reading":
      return "reading";
    case "workspace":
      return "workspace";
    case "createworkspace":
    case "create-workspace":
      return "createWorkspace";
    case "sync":
    case "deadletter":
      return "sync";
    case "conflicts":
      return "conflicts";
    default:
      return null;
  }
}

export function resolveSettingsRouteFromSection(
  raw: string | null | undefined,
): SettingsStackRoutePath | null {
  switch (resolveSettingsSheetFromSection(raw)) {
    case "appearance":
      return "/settings/appearance";
    case "reading":
      return "/settings/reading";
    case "workspace":
      return "/settings/workspace";
    case "createWorkspace":
      return "/settings/create-workspace";
    case "sync":
      return "/settings/sync";
    case "conflicts":
      return "/settings/conflicts";
    default:
      return null;
  }
}

export function resolveServerHostLabel(baseUrl: string | null | undefined): string {
  const trimmed = (baseUrl ?? "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/.*$/, "");
}

export function resolvePaperLabelKey(paper: MobilePaperMode): PaperLabelKey {
  return paper === MOBILE_PAPER_MODES.byKey.Sepia
    ? "mobile.settings.paperSepia"
    : "mobile.settings.paperDefault";
}

export function resolveWorkspaceRoleLabelKey(role: WorkspaceRole): WorkspaceRoleLabelKey {
  switch (role) {
    case WORKSPACE_ROLES.byKey.Owner:
      return "common.roleOwner";
    case WORKSPACE_ROLES.byKey.Admin:
      return "common.roleAdmin";
    case WORKSPACE_ROLES.byKey.Editor:
      return "common.roleEditor";
    case WORKSPACE_ROLES.byKey.Viewer:
      return "common.roleViewer";
  }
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

export function buildFontSizePreferencesPatch(
  fontSize: MobileReaderFontSize,
): UserPreferencesPatch {
  return { reader: { fontSize } };
}

export function buildReaderFontPreferencesPatch(
  fontFamily: MobileReaderFont,
): UserPreferencesPatch {
  return { reader: { fontFamily } };
}

export function buildPaperPreferencesPatch(paper: MobilePaperMode): UserPreferencesPatch {
  return { reader: { paper } };
}

function excerptText(raw: string, maxChars = 280): string {
  const trimmed = raw.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars).trimEnd()}…`;
}

/**
 * Outline conflicts are detected exactly like the Web drawer does it: an `outline.batch` op or a
 * structured outline conflict detail. They can never be duplicated or merged on this device.
 */
export function isOutlineConflictRecord(record: OutboxMutationRecord): boolean {
  return record.op.op === SYNC_OP_NAMES.byKey.OutlineBatch || Boolean(record.conflictDetail?.outline);
}

/**
 * Builds the canonical Web main-canvas document URL used to hand an unresolved conflict to the
 * full editor. Returns `null` when there is no reachable Web origin, so callers never render a
 * dead "open on Web" affordance.
 */
export function buildConflictWebDocUrl(
  baseUrl: string,
  target: { readonly documentId: string; readonly nodeId?: string | null | undefined },
): string | null {
  const base = baseUrl.trim().replace(/\/+$/, "");
  const documentId = target.documentId.trim();
  if (!base || !documentId) return null;
  const docUrl = `${base}/docs/${encodeURIComponent(documentId)}`;
  const nodeId = target.nodeId?.trim();
  return nodeId ? `${docUrl}?nodeId=${encodeURIComponent(nodeId)}` : docUrl;
}

type SettingsTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

function formatMobileMetaFieldLabel(
  field: DocumentPatchConflictField,
  t: SettingsTranslateFn,
): string {
  switch (field) {
    case "title":
      return t("sync.conflictMetaFieldTitle");
    case "spaceId":
      return t("sync.conflictMetaFieldSpace");
    case "archived":
      return t("sync.conflictMetaFieldArchived");
    case "snoozedUntil":
      return t("sync.conflictMetaFieldSnoozedUntil");
    case "markedUnread":
      return t("sync.conflictMetaFieldUnread");
    case "pinned":
      return t("sync.conflictMetaFieldPinned");
  }
}

function formatMobileGenericFieldLabel(field: string, t: SettingsTranslateFn): string {
  switch (field) {
    case "title":
      return t("sync.conflictMetaFieldTitle");
    case "spaceId":
      return t("sync.conflictMetaFieldSpace");
    case "pinned":
      return t("sync.conflictMetaFieldPinned");
    default:
      return field;
  }
}

function formatMobileMetaValue(value: string | boolean | number | null, t: SettingsTranslateFn): string {
  if (value === true) return t("sync.conflictMetaBoolTrue");
  if (value === false) return t("sync.conflictMetaBoolFalse");
  if (value === null || value === "") return t("sync.conflictMetaUnset");
  return String(value);
}

/**
 * Transforms a conflicted `OutboxMutationRecord` into a diff-tokenized view model
 * comparing server content vs local draft content (or localized metadata/patch diffs for
 * document and non-document `object.patch` conflicts).
 */
export function buildConflictDiffViewModel(
  record: OutboxMutationRecord,
  t?: SettingsTranslateFn,
): ConflictDiffViewModel | null {
  const detail = record.conflictDetail;
  if (!detail) {
    return null;
  }

  const isOutline = isOutlineConflictRecord(record);
  const isPatchConflict =
    record.op.op === SYNC_OP_NAMES.byKey.ObjectPatch ||
    (record.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle && record.op.entityType !== CORE_ENTITY_TYPES.byKey.Document);

  let localSource = detail.localContentMarkdown;
  let serverSource = detail.serverContentMarkdown;
  if (t && record.op.op === SYNC_OP_NAMES.byKey.ObjectPatch && record.op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const entries = extractDocumentPatchConflictEntries(record);
    if (entries.length > 0) {
      localSource = entries
        .map((e) =>
          t("sync.conflictMetaLine", {
            field: formatMobileMetaFieldLabel(e.field, t),
            value: formatMobileMetaValue(e.localValue, t),
          }),
        )
        .join("\n");
      serverSource = entries
        .map((e) =>
          t("sync.conflictMetaLine", {
            field: formatMobileMetaFieldLabel(e.field, t),
            value: formatMobileMetaValue(e.serverValue, t),
          }),
        )
        .join("\n");
    }
  } else if (t && record.op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    const entries = extractObjectPatchConflictEntries(record);
    if (entries.length > 0) {
      localSource = entries
        .map((e) =>
          t("sync.conflictMetaLine", {
            field: formatMobileGenericFieldLabel(e.field, t),
            value: formatMobileMetaValue(e.localValue, t),
          }),
        )
        .join("\n");
      serverSource = entries
        .map((e) =>
          t("sync.conflictMetaLine", {
            field: formatMobileGenericFieldLabel(e.field, t),
            value: formatMobileMetaValue(e.serverValue, t),
          }),
        )
        .join("\n");
    }
  }

  const tokens = computeLineAwareDiffTokens(serverSource, localSource);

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
    isOutline,
    isPatchConflict,
    allowManualMerge: !isPatchConflict,
    allowDuplicate: !isOutline && !isPatchConflict,
    nodeId: detail.outline?.nodeId ?? detail.nodeId ?? null,
    baseVersion: detail.baseVersion,
    serverVersion: detail.serverVersion,
    reason:
      t && detail.reason === "metadata_version_conflict"
        ? t("sync.conflictReasonMetadataVersionConflict")
        : detail.reason,
    localExcerpt: excerptText(localSource),
    serverExcerpt: excerptText(serverSource),
    tokens,
    additions,
    deletions,
  };
}
