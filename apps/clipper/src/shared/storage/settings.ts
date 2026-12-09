import {
  type AdeKind,
  asSpaceId,
  deduplicateTags,
  DEFAULT_HOST_KIND,
  DEFAULT_SERVER_URL,
  type HighlightColor,
  ICON_PACK_PREFERENCES,
  isEnumValue,
  normalizeHostKind,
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
  writeStored,
} from "./area.ts";
import { clearAllPopupDrafts } from "./popup-draft.ts";
import {
  computeClipperConnectionScopeKey,
  isClipperConnectionConfigured,
  purgeForeignScopeStoredOfflineQueue,
} from "./scope.ts";
import { clearCachedWorkspaceTags } from "./tag-cache.ts";
import type {
  ClipExtractionMode,
  ClipperAccentPreset,
  ClipperAiProviderConfig,
  ClipperAiProviderKind,
  ClipperReaderTheme,
  ClipperSettings,
  ClipperSurfaceTheme,
} from "./types.ts";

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
  highlightColor: "amber",
  showFloatingToolbar: true,
  autoRestoreHighlights: true,
  defaultAppendToDaily: false,
  defaultAdeKind: DEFAULT_HOST_KIND,
  autoClosePopupOnClip: false,
  readerTheme: "sepia",
  readerFontSize: CLIPPER_READER_FONT_SIZE.default,
  readerFontFamily: "sans",
  readerLineHeight: "standard",
  readerWidth: "default",
  surfaceTheme: "system",
  accentPreset: "mono",
  uiSkinId: "inkade",
  iconPackPreference: "auto",
  followMainAppAppearance: true,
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
  } catch {
    // intentional-fallback: best-effort parse failed; empty string is a safe fallback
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
      raw.readerFontFamily === "serif" ||
      raw.readerFontFamily === "sans" ||
      raw.readerFontFamily === "mono"
        ? raw.readerFontFamily
        : DEFAULT_CLIPPER_SETTINGS.readerFontFamily,
    readerLineHeight:
      raw.readerLineHeight === "compact" ||
      raw.readerLineHeight === "standard" ||
      raw.readerLineHeight === "relaxed"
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
  | "followMainAppAppearance"
> {
  const highlightColor: HighlightColor = findCatalogOption(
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
    uiSkinId: isEnumValue(UI_SKIN_IDS, raw.uiSkinId)
      ? raw.uiSkinId
      : DEFAULT_CLIPPER_SETTINGS.uiSkinId,
    iconPackPreference: isEnumValue(ICON_PACK_PREFERENCES, raw.iconPackPreference)
      ? raw.iconPackPreference
      : DEFAULT_CLIPPER_SETTINGS.iconPackPreference,
    followMainAppAppearance:
      typeof raw.followMainAppAppearance === "boolean"
        ? raw.followMainAppAppearance
        : DEFAULT_CLIPPER_SETTINGS.followMainAppAppearance,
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
    followMainAppAppearance: appearance.followMainAppAppearance,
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

export async function saveClipperSettings(
  next: Partial<ClipperSettings>,
): Promise<ClipperSettings> {
  const current = await loadClipperSettings();
  const mergedAi = next.aiProvider
    ? { ...current.aiProvider, ...next.aiProvider }
    : current.aiProvider;
  const merged = sanitizeSettings({ ...current, ...next, aiProvider: mergedAi });

  // Secrets never leave local-only storage; the sync area receives a fully scrubbed settings copy.
  const syncSafeSettings: ClipperSettings = {
    ...merged,
    token: "",
    aiProvider: {
      ...merged.aiProvider,
      apiKey: "",
    },
  };
  await writeStored(getSyncOrLocalArea(), CLIPPER_STORAGE_KEY, syncSafeSettings);
  await writeStored(
    getLocalOnlyArea(),
    CLIPPER_LOCAL_SECRETS_KEY,
    {
      token: merged.token,
      aiApiKey: merged.aiProvider.apiKey,
    },
    { mirrorToLocalStorage: false },
  );

  // Re-pairing to a different server or principal token must never carry over the previous
  // principal's queued writes, workspace tag cache, or in-progress popup/ADE drafts.
  const prevConfigured = isClipperConnectionConfigured(current.serverUrl, current.token);
  const prevScope = computeClipperConnectionScopeKey(current.serverUrl, current.token);
  const nextScope = computeClipperConnectionScopeKey(merged.serverUrl, merged.token);
  if (prevConfigured && prevScope !== nextScope) {
    await Promise.all([
      purgeForeignScopeStoredOfflineQueue(nextScope),
      clearCachedWorkspaceTags(),
      clearAllPopupDrafts(),
    ]);
  }

  return merged;
}
