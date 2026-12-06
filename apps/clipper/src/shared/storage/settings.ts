import {
  type AdeKind,
  asSpaceId,
  DEFAULT_HOST_KIND,
  DEFAULT_SERVER_URL,
  type HighlightColor,
  normalizeHostKind,
} from "@inkade/core";
import { DEFAULT_LOCALE, normalizeInkadeLocale } from "@inkade/i18n";
import {
  asRecord,
  CLIPPER_LOCAL_SECRETS_KEY,
  CLIPPER_STORAGE_KEY,
  getLocalOnlyArea,
  getSyncOrLocalArea,
  readStored,
  writeStored,
} from "./area.ts";
import type {
  ClipExtractionMode,
  ClipperAccentPreset,
  ClipperAiProviderConfig,
  ClipperAiProviderKind,
  ClipperReaderTheme,
  ClipperSettings,
  ClipperSurfaceTheme,
} from "./types.ts";

export const DEFAULT_AI_PROVIDER: ClipperAiProviderConfig = {
  enabled: false,
  kind: "openai-compatible",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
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
  readerFontSize: 17,
  surfaceTheme: "system",
  accentPreset: "mono",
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
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(/[,，]/)) {
    const cleaned = part.trim().replace(/^#+/, "");
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      tags.push(cleaned);
    }
  }
  return tags;
}

export function formatTagsCsv(tags: readonly string[]): string {
  return tags.join(", ");
}

function sanitizeAiProvider(
  raw: Partial<ClipperAiProviderConfig> | null | undefined,
  localApiKey?: string,
): ClipperAiProviderConfig {
  const kind: ClipperAiProviderKind =
    raw?.kind === "anthropic" || raw?.kind === "gemini" || raw?.kind === "openai-compatible"
      ? raw.kind
      : DEFAULT_AI_PROVIDER.kind;
  const normalizedBaseUrl =
    typeof raw?.baseUrl === "string" ? normalizeServerUrl(raw.baseUrl) : "";
  return {
    enabled: Boolean(raw?.enabled),
    kind,
    baseUrl: normalizedBaseUrl || DEFAULT_AI_PROVIDER.baseUrl,
    model:
      typeof raw?.model === "string" && raw.model.trim()
        ? raw.model.trim()
        : DEFAULT_AI_PROVIDER.model,
    apiKey:
      typeof localApiKey === "string"
        ? localApiKey.trim()
        : typeof raw?.apiKey === "string"
          ? raw.apiKey.trim()
          : "",
  };
}

function sanitizeSettings(
  raw: Partial<ClipperSettings> | null | undefined,
  localSecrets?: { token?: string; aiApiKey?: string } | null,
): ClipperSettings {
  if (!raw) {
    return {
      ...DEFAULT_CLIPPER_SETTINGS,
      ...(localSecrets?.token ? { token: localSecrets.token.trim() } : {}),
      aiProvider: sanitizeAiProvider(undefined, localSecrets?.aiApiKey),
    };
  }
  const highlightColor: HighlightColor =
    raw.highlightColor === "amber" ||
    raw.highlightColor === "emerald" ||
    raw.highlightColor === "blue" ||
    raw.highlightColor === "rose"
      ? raw.highlightColor
      : DEFAULT_CLIPPER_SETTINGS.highlightColor;
  const clipMode: ClipExtractionMode =
    raw.clipMode === "server-ingest" || raw.clipMode === "client-dom"
      ? raw.clipMode
      : DEFAULT_CLIPPER_SETTINGS.clipMode;
  const defaultAdeKind: AdeKind = normalizeHostKind(raw.defaultAdeKind);
  const readerTheme: ClipperReaderTheme =
    raw.readerTheme === "light" || raw.readerTheme === "dark" || raw.readerTheme === "sepia"
      ? raw.readerTheme
      : DEFAULT_CLIPPER_SETTINGS.readerTheme;
  const surfaceTheme: ClipperSurfaceTheme =
    raw.surfaceTheme === "system" ||
    raw.surfaceTheme === "light" ||
    raw.surfaceTheme === "light-dimmed" ||
    raw.surfaceTheme === "dark" ||
    raw.surfaceTheme === "dark-dimmed"
      ? raw.surfaceTheme
      : DEFAULT_CLIPPER_SETTINGS.surfaceTheme;
  const accentPreset: ClipperAccentPreset =
    raw.accentPreset === "mono" ||
    raw.accentPreset === "indigo" ||
    raw.accentPreset === "sage" ||
    raw.accentPreset === "terracotta"
      ? raw.accentPreset
      : DEFAULT_CLIPPER_SETTINGS.accentPreset;
  const readerFontSize =
    typeof raw.readerFontSize === "number" && Number.isFinite(raw.readerFontSize)
      ? Math.max(13, Math.min(24, Math.round(raw.readerFontSize)))
      : DEFAULT_CLIPPER_SETTINGS.readerFontSize;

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
    defaultTags: Array.isArray(raw.defaultTags)
      ? raw.defaultTags.filter(
          (tag): tag is string => typeof tag === "string" && tag.trim().length > 0,
        )
      : [],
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
    highlightColor,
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
    readerTheme,
    readerFontSize,
    surfaceTheme,
    accentPreset,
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

  return merged;
}
