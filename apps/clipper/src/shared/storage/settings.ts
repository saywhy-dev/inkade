import {
  ACCENT_PRESETS as CORE_ACCENT_PRESETS,
  type AdeKind,
  asSpaceId,
  type CommentColor,
  deduplicateTags,
  DEFAULT_HOST_KIND,
  DEFAULT_SERVER_URL,
  ICON_PACK_PREFERENCES,
  ignoreExpectedError,
  normalizeHostKind,
  READER_FONT_FAMILIES,
  TYPESET_PRESETS,
  UI_SKIN_IDS,
} from "@inkade/core/clipper-lite";
import { DEFAULT_LOCALE, normalizeInkadeLocale } from "@inkade/i18n/locale";
import {
  ACCENT_PRESETS,
  AI_PROVIDER_REGISTRY,
  CLIP_MODES,
  CLIPPER_READER_FONT_SIZE,
  clampReaderFontSize,
  findCatalogOption,
  HIGHLIGHT_COLORS,
  isAiProviderKind,
  READER_THEMES,
  SURFACE_THEMES,
} from "../clipper-catalog.ts";
import {
  asRecord,
  CLIPPER_LOCAL_SECRETS_KEY,
  CLIPPER_STORAGE_KEY,
  getLocalOnlyArea,
  getSyncOrLocalArea,
  readStored,
  removeStored,
  writeStored,
} from "./area.ts";
import { resolveClipperConnectionScopeKey } from "./scope.ts";
import type {
  ClipExtractionMode,
  ClipperAccentPreset,
  ClipperAiProviderConfig,
  ClipperAiProviderKind,
  ClipperReaderTheme,
  ClipperSettings,
  ClipperSurfaceTheme,
} from "./types.ts";
import { COMMENT_COLORS } from "@inkade/core/pure";

const DEFAULT_AI_SPEC = AI_PROVIDER_REGISTRY["openai-compatible"];

export const DEFAULT_AI_PROVIDER: ClipperAiProviderConfig = {
  enabled: false,
  kind: DEFAULT_AI_SPEC.id,
  baseUrl: DEFAULT_AI_SPEC.defaultBaseUrl,
  model: DEFAULT_AI_SPEC.defaultModel,
  apiKey: "",
};

export const DEFAULT_CLIPPER_SETTINGS: ClipperSettings = {
  serverUrl: DEFAULT_SERVER_URL,
  webAppUrl: "",
  token: "",
  defaultSpaceId: "",
  defaultTags: [],
  clipMode: "client-dom",
  mirrorImages: true,
  autoMirrorImagesAsync: true,
  compressImagesToWebp: false,
  saveHtmlSnapshot: true,
  highlightColor: COMMENT_COLORS.byKey.Amber,
  showFloatingToolbar: true,
  autoRestoreHighlights: true,
  defaultAppendToDaily: false,
  defaultAdeKind: DEFAULT_HOST_KIND,
  autoClosePopupOnClip: false,
  readerTheme: "sepia",
  readerFontSize: CLIPPER_READER_FONT_SIZE.default,
  readerFontFamily: READER_FONT_FAMILIES.byKey.Sans,
  readerLineHeight: TYPESET_PRESETS.byKey.Standard,
  readerWidth: "default",
  surfaceTheme: "system",
  accentPreset: CORE_ACCENT_PRESETS.byKey.Mono,
  uiSkinId: UI_SKIN_IDS.byKey.Inkade,
  iconPackPreference: ICON_PACK_PREFERENCES.byKey.Auto,
  disabledToolbarDomains: [],
  locale: DEFAULT_LOCALE,
  aiProvider: DEFAULT_AI_PROVIDER,
};

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    if (!parsed.host) {
      return "";
    }
    const pathname = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.protocol}//${parsed.host}${pathname}`.replace(/\/+$/, "");
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return "";
  }
}

export function resolveWebAppBaseUrl(
  settings: Pick<ClipperSettings, "serverUrl" | "webAppUrl">,
): string {
  const web = normalizeServerUrl(settings.webAppUrl);
  if (web) return web;
  return normalizeServerUrl(settings.serverUrl);
}

export function resolveWebAppDocUrl(
  settings: Pick<ClipperSettings, "serverUrl" | "webAppUrl">,
  docId: string,
): string {
  const base = resolveWebAppBaseUrl(settings);
  if (!base) return "";
  return `${base}/docs/${encodeURIComponent(docId)}`;
}

export function parseTagsCsv(raw: string): string[] {
  return deduplicateTags(raw.split(/[,，]/));
}

export function formatTagsCsv(tags: readonly string[]): string {
  return tags.join(", ");
}

function sanitizeAiProvider(
  raw: Partial<ClipperAiProviderConfig> | null | undefined,
  localApiKey?: string,
): ClipperAiProviderConfig {
  const kind: ClipperAiProviderKind = isAiProviderKind(raw?.kind)
    ? raw.kind
    : DEFAULT_AI_PROVIDER.kind;
  const preset = AI_PROVIDER_REGISTRY[kind];
  const normalizedBaseUrl =
    typeof raw?.baseUrl === "string" ? normalizeServerUrl(raw.baseUrl) : "";
  return {
    enabled: Boolean(raw?.enabled),
    kind,
    baseUrl: normalizedBaseUrl || preset.defaultBaseUrl,
    model:
      typeof raw?.model === "string" && raw.model.trim()
        ? raw.model.trim()
        : preset.defaultModel,
    apiKey:
      typeof localApiKey === "string"
        ? localApiKey.trim()
        : typeof raw?.apiKey === "string"
          ? raw.apiKey.trim()
          : "",
  };
}

/** Falls back to the pristine defaults when nothing has been persisted yet. */
function buildDefaultClipperSettings(
  localSecrets?: { token?: string; aiApiKey?: string } | null,
): ClipperSettings {
  return {
    ...DEFAULT_CLIPPER_SETTINGS,
    ...(localSecrets?.token ? { token: localSecrets.token.trim() } : {}),
    aiProvider: sanitizeAiProvider(undefined, localSecrets?.aiApiKey),
  };
}

/**
 * Normalizes reader typography and theme preferences, applying the default per field when the
 * persisted value is missing or out of range.
 */
function sanitizeReaderPreferences(
  raw: Partial<ClipperSettings>,
): Pick<
  ClipperSettings,
  "readerTheme" | "readerFontSize" | "readerFontFamily" | "readerLineHeight" | "readerWidth"
> {
  const readerTheme: ClipperReaderTheme = findCatalogOption(
    READER_THEMES,
    raw.readerTheme,
    DEFAULT_CLIPPER_SETTINGS.readerTheme,
  ).id;
  return {
    readerTheme,
    readerFontSize: clampReaderFontSize(raw.readerFontSize),
    readerFontFamily:
      raw.readerFontFamily === READER_FONT_FAMILIES.byKey.Serif ||
      raw.readerFontFamily === READER_FONT_FAMILIES.byKey.Sans ||
      raw.readerFontFamily === READER_FONT_FAMILIES.byKey.Mono
        ? raw.readerFontFamily
        : DEFAULT_CLIPPER_SETTINGS.readerFontFamily,
    readerLineHeight:
      raw.readerLineHeight === TYPESET_PRESETS.byKey.Compact ||
      raw.readerLineHeight === TYPESET_PRESETS.byKey.Standard ||
      raw.readerLineHeight === TYPESET_PRESETS.byKey.Relaxed
        ? raw.readerLineHeight
        : DEFAULT_CLIPPER_SETTINGS.readerLineHeight,
    readerWidth:
      raw.readerWidth === "narrow" || raw.readerWidth === "default" || raw.readerWidth === "wide"
        ? raw.readerWidth
        : DEFAULT_CLIPPER_SETTINGS.readerWidth,
  };
}

/**
 * Normalizes the visual appearance preferences (highlight color, surface/accent themes, skin and
 * icon pack) shared by the popup and local clipper pages.
 */
function sanitizeAppearancePreferences(
  raw: Partial<ClipperSettings>,
): Pick<
  ClipperSettings,
  | "highlightColor"
  | "surfaceTheme"
  | "accentPreset"
  | "uiSkinId"
  | "iconPackPreference"
> {
  const highlightColor: CommentColor = findCatalogOption(
    HIGHLIGHT_COLORS,
    raw.highlightColor,
    DEFAULT_CLIPPER_SETTINGS.highlightColor,
  ).id;
  const surfaceTheme: ClipperSurfaceTheme = findCatalogOption(
    SURFACE_THEMES,
    raw.surfaceTheme,
    DEFAULT_CLIPPER_SETTINGS.surfaceTheme,
  ).id;
  const accentPreset: ClipperAccentPreset = findCatalogOption(
    ACCENT_PRESETS,
    raw.accentPreset,
    DEFAULT_CLIPPER_SETTINGS.accentPreset,
  ).id;
  return {
    highlightColor,
    surfaceTheme,
    accentPreset,
    uiSkinId: UI_SKIN_IDS.is(raw.uiSkinId)
      ? raw.uiSkinId
      : DEFAULT_CLIPPER_SETTINGS.uiSkinId,
    iconPackPreference: ICON_PACK_PREFERENCES.is(raw.iconPackPreference)
      ? raw.iconPackPreference
      : DEFAULT_CLIPPER_SETTINGS.iconPackPreference,
  };
}

/** Keeps only string tags and de-duplicates them while preserving order. */
function sanitizeDefaultTags(raw: Partial<ClipperSettings>): string[] {
  if (!Array.isArray(raw.defaultTags)) return [];
  return deduplicateTags(raw.defaultTags.filter((tag): tag is string => typeof tag === "string"));
}

/** Normalizes the disabled-toolbar domain list to trimmed, lowercased, unique values. */
function sanitizeDisabledToolbarDomains(raw: Partial<ClipperSettings>): string[] {
  if (!Array.isArray(raw.disabledToolbarDomains)) return [];
  return [
    ...new Set(
      raw.disabledToolbarDomains
        .filter((d): d is string => typeof d === "string")
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function sanitizeSettings(
  raw: Partial<ClipperSettings> | null | undefined,
  localSecrets?: { token?: string; aiApiKey?: string } | null,
): ClipperSettings {
  if (!raw) {
    return buildDefaultClipperSettings(localSecrets);
  }

  const clipMode: ClipExtractionMode = findCatalogOption(
    CLIP_MODES,
    raw.clipMode,
    DEFAULT_CLIPPER_SETTINGS.clipMode,
  ).id;
  const defaultAdeKind: AdeKind = normalizeHostKind(raw.defaultAdeKind);
  const reader = sanitizeReaderPreferences(raw);
  const appearance = sanitizeAppearancePreferences(raw);
  const normalizedServerUrl =
    typeof raw.serverUrl === "string" ? normalizeServerUrl(raw.serverUrl) : "";

  return {
    serverUrl: normalizedServerUrl || DEFAULT_CLIPPER_SETTINGS.serverUrl,
    webAppUrl: typeof raw.webAppUrl === "string" ? normalizeServerUrl(raw.webAppUrl) : "",
    token:
      typeof raw.token === "string" && raw.token.trim()
        ? raw.token.trim()
        : typeof localSecrets?.token === "string"
          ? localSecrets.token.trim()
          : "",
    defaultSpaceId:
      typeof raw.defaultSpaceId === "string" && raw.defaultSpaceId.trim()
        ? asSpaceId(raw.defaultSpaceId)
        : "",
    defaultTags: sanitizeDefaultTags(raw),
    clipMode,
    mirrorImages:
      typeof raw.mirrorImages === "boolean"
        ? raw.mirrorImages
        : DEFAULT_CLIPPER_SETTINGS.mirrorImages,
    autoMirrorImagesAsync:
      typeof raw.autoMirrorImagesAsync === "boolean"
        ? raw.autoMirrorImagesAsync
        : DEFAULT_CLIPPER_SETTINGS.autoMirrorImagesAsync,
    compressImagesToWebp:
      typeof raw.compressImagesToWebp === "boolean"
        ? raw.compressImagesToWebp
        : DEFAULT_CLIPPER_SETTINGS.compressImagesToWebp,
    saveHtmlSnapshot:
      typeof raw.saveHtmlSnapshot === "boolean"
        ? raw.saveHtmlSnapshot
        : DEFAULT_CLIPPER_SETTINGS.saveHtmlSnapshot,
    highlightColor: appearance.highlightColor,
    showFloatingToolbar:
      typeof raw.showFloatingToolbar === "boolean"
        ? raw.showFloatingToolbar
        : DEFAULT_CLIPPER_SETTINGS.showFloatingToolbar,
    autoRestoreHighlights:
      typeof raw.autoRestoreHighlights === "boolean"
        ? raw.autoRestoreHighlights
        : DEFAULT_CLIPPER_SETTINGS.autoRestoreHighlights,
    defaultAppendToDaily:
      typeof raw.defaultAppendToDaily === "boolean"
        ? raw.defaultAppendToDaily
        : DEFAULT_CLIPPER_SETTINGS.defaultAppendToDaily,
    defaultAdeKind,
    autoClosePopupOnClip:
      typeof raw.autoClosePopupOnClip === "boolean"
        ? raw.autoClosePopupOnClip
        : DEFAULT_CLIPPER_SETTINGS.autoClosePopupOnClip,
    readerTheme: reader.readerTheme,
    readerFontSize: reader.readerFontSize,
    readerFontFamily: reader.readerFontFamily,
    readerLineHeight: reader.readerLineHeight,
    readerWidth: reader.readerWidth,
    surfaceTheme: appearance.surfaceTheme,
    accentPreset: appearance.accentPreset,
    uiSkinId: appearance.uiSkinId,
    iconPackPreference: appearance.iconPackPreference,
    disabledToolbarDomains: sanitizeDisabledToolbarDomains(raw),
    locale: normalizeInkadeLocale(raw.locale),
    aiProvider: sanitizeAiProvider(raw.aiProvider, localSecrets?.aiApiKey),
  };
}

export async function loadClipperSettings(): Promise<ClipperSettings> {
  const localSecrets = await readStored<{ token?: string; aiApiKey?: string }>(
    getLocalOnlyArea(),
    CLIPPER_LOCAL_SECRETS_KEY,
    asRecord,
    { mirrorToLocalStorage: false },
  );
  const raw = await readStored<Partial<ClipperSettings>>(
    getSyncOrLocalArea(),
    CLIPPER_STORAGE_KEY,
    asRecord,
  );
  return sanitizeSettings(raw ?? undefined, localSecrets);
}

/**
 * Raised when a caller tries to change the `(serverUrl, token)` connection pair through the plain
 * settings writer. Connection changes must flow through the background single-writer gate
 * (`applyClipperConnectionChange`), which pre-flights, quarantines or migrates the previous
 * scope's queued clips and drafts before anything is rewritten.
 */
export class ClipperConnectionGateRequiredError extends Error {
  constructor() {
    super("Connection changes must go through applyClipperConnectionChange (background gate)");
    this.name = "ClipperConnectionGateRequiredError";
  }
}

export class ClipperSettingsPersistError extends Error {
  constructor(readonly reason: "quota_exceeded" | "storage_error") {
    super(`Failed to persist clipper settings: ${reason}`);
    this.name = "ClipperSettingsPersistError";
  }
}

/** Merges a patch over the current settings without writing anything. */
export async function mergeClipperSettings(
  next: Partial<ClipperSettings>,
): Promise<ClipperSettings> {
  const current = await loadClipperSettings();
  const mergedAi = next.aiProvider
    ? { ...current.aiProvider, ...next.aiProvider }
    : current.aiProvider;
  return sanitizeSettings({ ...current, ...next, aiProvider: mergedAi });
}

/**
 * Persists a fully merged settings object. Secrets never leave local-only storage; the sync area
 * receives a fully scrubbed copy. A failed secret write rolls the sync half back so an interrupted
 * save cannot leave a mixed `(serverUrl, token)` pair behind.
 */
export async function persistClipperSettings(merged: ClipperSettings): Promise<void> {
  const syncArea = getSyncOrLocalArea();
  const localArea = getLocalOnlyArea();
  const syncSafeSettings: ClipperSettings = {
    ...merged,
    token: "",
    aiProvider: {
      ...merged.aiProvider,
      apiKey: "",
    },
  };
  const previousSync = await readStored<Record<string, unknown>>(
    syncArea,
    CLIPPER_STORAGE_KEY,
    asRecord,
  );

  const syncError = await writeStored(syncArea, CLIPPER_STORAGE_KEY, syncSafeSettings);
  if (syncError !== null) throw new ClipperSettingsPersistError(syncError);

  const secretError = await writeStored(
    localArea,
    CLIPPER_LOCAL_SECRETS_KEY,
    {
      token: merged.token,
      aiApiKey: merged.aiProvider.apiKey,
    },
    { mirrorToLocalStorage: false },
  );
  if (secretError !== null) {
    if (previousSync) {
      await writeStored(syncArea, CLIPPER_STORAGE_KEY, previousSync);
    } else {
      await removeStored(syncArea, CLIPPER_STORAGE_KEY);
    }
    throw new ClipperSettingsPersistError(secretError);
  }
}

export async function saveClipperSettings(
  next: Partial<ClipperSettings>,
): Promise<ClipperSettings> {
  const merged = await mergeClipperSettings(next);

  // A changed connection pair must never be written here: the background gate owns the
  // pre-flight/quarantine/migrate decision for the previous scope's queued clips and drafts.
  if (next.serverUrl !== undefined || next.token !== undefined) {
    const current = await loadClipperSettings();
    const previousScope = resolveClipperConnectionScopeKey(current.serverUrl, current.token);
    const nextScope = resolveClipperConnectionScopeKey(merged.serverUrl, merged.token);
    if (previousScope !== nextScope) throw new ClipperConnectionGateRequiredError();
  }

  await persistClipperSettings(merged);
  return merged;
}
