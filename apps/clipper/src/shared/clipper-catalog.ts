import { ACCENT_PRESETS as CORE_ACCENT_PRESETS, type CommentColor } from "@inkade/core/clipper-lite";
import type { InkadeLocale } from "@inkade/i18n/locale";
import type {
  ClipExtractionMode,
  ClipperAccentPreset,
  ClipperAiProviderKind,
  ClipperReaderTheme,
  ClipperSurfaceTheme,
} from "./storage/types.ts";
import { COMMENT_COLORS, SUPPORTED_LOCALES } from "@inkade/core/pure";

export type ClipperCatalogLabelKey =
  | "clipper.clipModeClientDom"
  | "clipper.clipModeServerIngest"
  | "clipper.readerThemeLight"
  | "clipper.readerThemeSepia"
  | "clipper.readerThemeDimmed"
  | "clipper.readerThemeDark"
  | "clipper.surfaceSystem"
  | "clipper.surfaceLight"
  | "clipper.surfaceLightDimmed"
  | "clipper.surfaceDark"
  | "clipper.surfaceDarkDimmed"
  | "clipper.accentMono"
  | "clipper.accentIndigo"
  | "clipper.accentSage"
  | "clipper.accentTerracotta"
  | "clipper.languageZh"
  | "clipper.languageEn"
  | "clipper.colorAmber"
  | "clipper.colorRose"
  | "clipper.colorEmerald"
  | "clipper.colorSky"
  | "clipper.colorViolet"
  | "clipper.colorSlate"
  | "clipper.aiProviderOpenAi"
  | "clipper.aiProviderAnthropic"
  | "clipper.aiProviderGemini";

export interface CatalogOption<
  Id extends string,
  LabelKey extends ClipperCatalogLabelKey = ClipperCatalogLabelKey,
> {
  readonly id: Id;
  readonly labelKey: LabelKey;
}

export const CLIP_MODES = [
  { id: "client-dom", labelKey: "clipper.clipModeClientDom" },
  { id: "server-ingest", labelKey: "clipper.clipModeServerIngest" },
] as const satisfies readonly CatalogOption<ClipExtractionMode>[];

export const READER_THEMES = [
  { id: "light", labelKey: "clipper.readerThemeLight" },
  { id: "sepia", labelKey: "clipper.readerThemeSepia" },
  { id: "dimmed", labelKey: "clipper.readerThemeDimmed" },
  { id: "dark", labelKey: "clipper.readerThemeDark" },
] as const satisfies readonly CatalogOption<ClipperReaderTheme>[];

export const SURFACE_THEMES = [
  { id: "system", labelKey: "clipper.surfaceSystem" },
  { id: "light", labelKey: "clipper.surfaceLight" },
  { id: "light-dimmed", labelKey: "clipper.surfaceLightDimmed" },
  { id: "dark", labelKey: "clipper.surfaceDark" },
  { id: "dark-dimmed", labelKey: "clipper.surfaceDarkDimmed" },
] as const satisfies readonly CatalogOption<ClipperSurfaceTheme>[];

export const ACCENT_PRESETS = [
  { id: CORE_ACCENT_PRESETS.byKey.Mono, labelKey: "clipper.accentMono" },
  { id: CORE_ACCENT_PRESETS.byKey.Indigo, labelKey: "clipper.accentIndigo" },
  { id: CORE_ACCENT_PRESETS.byKey.Sage, labelKey: "clipper.accentSage" },
  { id: CORE_ACCENT_PRESETS.byKey.Terracotta, labelKey: "clipper.accentTerracotta" },
] as const satisfies readonly CatalogOption<ClipperAccentPreset>[];

export const CLIPPER_LOCALES = [
  { id: SUPPORTED_LOCALES.byKey.ZhCn, labelKey: "clipper.languageZh" },
  { id: SUPPORTED_LOCALES.byKey.EnUs, labelKey: "clipper.languageEn" },
] as const satisfies readonly CatalogOption<InkadeLocale>[];

export const HIGHLIGHT_COLORS = [
  { id: COMMENT_COLORS.byKey.Amber, labelKey: "clipper.colorAmber", swatchCss: "var(--color-amber-500, #f59e0b)" },
  { id: COMMENT_COLORS.byKey.Rose, labelKey: "clipper.colorRose", swatchCss: "var(--color-rose-500, #f43f5e)" },
  { id: COMMENT_COLORS.byKey.Emerald, labelKey: "clipper.colorEmerald", swatchCss: "var(--color-emerald-500, #10b981)" },
  { id: COMMENT_COLORS.byKey.Sky, labelKey: "clipper.colorSky", swatchCss: "var(--color-sky-500, #0ea5e9)" },
  { id: COMMENT_COLORS.byKey.Violet, labelKey: "clipper.colorViolet", swatchCss: "var(--color-violet-500, #8b5cf6)" },
  { id: COMMENT_COLORS.byKey.Slate, labelKey: "clipper.colorSlate", swatchCss: "var(--color-slate-500, #64748b)" },
] as const satisfies readonly (CatalogOption<CommentColor> & { readonly swatchCss: string })[];

export const HIGHLIGHT_COLOR_ORDER = [
  HIGHLIGHT_COLORS[0].id,
  HIGHLIGHT_COLORS[1].id,
  HIGHLIGHT_COLORS[2].id,
  HIGHLIGHT_COLORS[3].id,
  HIGHLIGHT_COLORS[4].id,
  HIGHLIGHT_COLORS[5].id,
] as const;

export const HIGHLIGHT_SWATCH_CSS: Readonly<Record<CommentColor, string>> = {
  amber: HIGHLIGHT_COLORS[0].swatchCss,
  rose: HIGHLIGHT_COLORS[1].swatchCss,
  emerald: HIGHLIGHT_COLORS[2].swatchCss,
  sky: HIGHLIGHT_COLORS[3].swatchCss,
  violet: HIGHLIGHT_COLORS[4].swatchCss,
  slate: HIGHLIGHT_COLORS[5].swatchCss,
};

export const CLIPPER_READER_FONT_SIZE = {
  min: 13,
  max: 24,
  default: 17,
} as const;

export function clampReaderFontSize(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return CLIPPER_READER_FONT_SIZE.default;
  }
  return Math.max(
    CLIPPER_READER_FONT_SIZE.min,
    Math.min(CLIPPER_READER_FONT_SIZE.max, Math.round(raw)),
  );
}

export interface AiProviderRequestParams {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly systemText: string;
  readonly userText: string;
}

export interface AiProviderDescriptor<Id extends ClipperAiProviderKind = ClipperAiProviderKind> {
  readonly id: Id;
  readonly labelKey: ClipperCatalogLabelKey;
  readonly displayName: string;
  readonly defaultBaseUrl: string;
  readonly defaultModel: string;
  readonly buildRequest: (params: AiProviderRequestParams) => {
    readonly endpoint: string;
    readonly init: RequestInit;
  };
  readonly extractText: (data: unknown) => string;
}

export const AI_PROVIDER_REGISTRY: {
  readonly [K in ClipperAiProviderKind]: AiProviderDescriptor<K>;
} = {
  "openai-compatible": {
    id: "openai-compatible",
    labelKey: "clipper.aiProviderOpenAi",
    displayName: "OpenAI-compatible",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    buildRequest: ({ baseUrl, model, apiKey, systemText, userText }) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (apiKey.trim()) {
        headers.authorization = `Bearer ${apiKey}`;
      }
      return {
        endpoint: `${baseUrl || "https://api.openai.com/v1"}/chat/completions`,
        init: {
          method: "POST",
          headers,
          body: JSON.stringify({
            model,
            temperature: 0.2,
            messages: [
              { role: "system", content: systemText },
              { role: "user", content: userText },
            ],
          }),
        },
      };
    },
    extractText: (data) => {
      const payload = data as {
        readonly choices?: ReadonlyArray<{ readonly message?: { readonly content?: string | null } }>;
      } | null;
      return payload?.choices?.[0]?.message?.content?.trim() ?? "";
    },
  },
  anthropic: {
    id: "anthropic",
    labelKey: "clipper.aiProviderAnthropic",
    displayName: "Anthropic",
    defaultBaseUrl: "https://api.anthropic.com",
    defaultModel: "claude-3-5-haiku-latest",
    buildRequest: ({ baseUrl, model, apiKey, systemText, userText }) => ({
      endpoint: baseUrl.endsWith("/v1")
        ? `${baseUrl}/messages`
        : `${baseUrl || "https://api.anthropic.com"}/v1/messages`,
      init: {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          // Anthropic answers the CORS preflight only when the caller opts into direct browser
          // access. Extension pages fetch without a host permission, so BYOK Anthropic calls
          // otherwise always fail with a generic network/CORS error.
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({
          model,
          max_tokens: 1024,
          system: systemText,
          messages: [{ role: "user", content: userText }],
        }),
      },
    }),
    extractText: (data) => {
      const payload = data as {
        readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
      } | null;
      return (payload?.content ?? [])
        .filter((block) => block.type === "text" && typeof block.text === "string")
        .map((block) => block.text ?? "")
        .join("\n")
        .trim();
    },
  },
  gemini: {
    id: "gemini",
    labelKey: "clipper.aiProviderGemini",
    displayName: "Gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.0-flash",
    buildRequest: ({ baseUrl, model, apiKey, systemText, userText }) => {
      const root = baseUrl || "https://generativelanguage.googleapis.com/v1beta";
      return {
        endpoint: `${root}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemText }] },
            contents: [{ role: "user", parts: [{ text: userText }] }],
          }),
        },
      };
    },
    extractText: (data) => {
      const payload = data as {
        readonly candidates?: ReadonlyArray<{
          readonly content?: { readonly parts?: ReadonlyArray<{ readonly text?: string }> };
        }>;
      } | null;
      return (payload?.candidates?.[0]?.content?.parts ?? [])
        .map((part) => part.text ?? "")
        .join("\n")
        .trim();
    },
  },
};

export const AI_PROVIDERS: readonly AiProviderDescriptor[] = Object.values(AI_PROVIDER_REGISTRY);

export function findCatalogOption<T extends string, O extends CatalogOption<T>>(
  options: readonly O[],
  id: unknown,
  fallbackId?: T,
): O {
  const matched = options.find((item) => item.id === id);
  if (matched) return matched;
  if (fallbackId !== undefined) {
    const fallback = options.find((item) => item.id === fallbackId);
    if (fallback) return fallback;
  }
  return options[0]!;
}

export function isOptionMember<T extends string>(
  options: readonly CatalogOption<T>[],
  value: unknown,
): value is T {
  return typeof value === "string" && options.some((item) => item.id === value);
}

export function isAiProviderKind(value: unknown): value is ClipperAiProviderKind {
  return typeof value === "string" && Object.hasOwn(AI_PROVIDER_REGISTRY, value);
}

/** Local passwordless OpenAI-compatible servers (e.g. Ollama / llama.cpp) do not require an API key. */
export function isLocalOpenAiCompatibleEndpoint(
  kind: ClipperAiProviderKind,
  baseUrl: string,
): boolean {
  if (kind !== "openai-compatible") return false;
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  if (typeof URL.canParse === "function") {
    if (!URL.canParse(candidate)) return false;
  } else if (!/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(candidate)) {
    return false;
  }
  const parsed = new URL(candidate);
  const host = parsed.hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    parsed.port === "11434"
  );
}
