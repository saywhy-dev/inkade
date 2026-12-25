import {
  AI_PROVIDER_DEFAULTS,
  AI_PROVIDER_PRESETS,
  type AiSettingsRecord,
  EMBEDDING_PROVIDER_DEFAULTS,
  EMBEDDING_PROVIDER_PRESETS,
  type UpdateAiSettingsInput,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { z } from "zod";

export function createIntelligenceFormSchema(
  t: ReturnType<typeof useInkadeTranslation>["t"],
) {
  return z
    .object({
      enabled: z.boolean(),
      provider: z.enum(AI_PROVIDER_PRESETS.values),
      baseUrl: z.string(),
      model: z.string(),
      temperature: z.string().refine(
        (val) => {
          const n = Number.parseFloat(val);
          return Number.isFinite(n) && n >= 0 && n <= 2;
        },
        { message: t("validation.numberRange", { min: 0, max: 2 }) },
      ),
      apiKeyDraft: z.string(),
      clearApiKey: z.boolean(),
      embeddingProvider: z.enum(EMBEDDING_PROVIDER_PRESETS.values),
      embeddingBaseUrl: z.string(),
      embeddingModel: z.string(),
      embeddingApiKeyDraft: z.string(),
      clearEmbeddingApiKey: z.boolean(),
    })
    .superRefine((vals, ctx) => {
      if (vals.enabled) {
        if (!vals.baseUrl.trim()) {
          ctx.addIssue({ code: "custom", path: ["baseUrl"], message: t("validation.required") });
        }
        if (!vals.model.trim()) {
          ctx.addIssue({ code: "custom", path: ["model"], message: t("validation.required") });
        }
      }
      if (vals.embeddingProvider !== EMBEDDING_PROVIDER_PRESETS.byKey.Local) {
        if (!vals.embeddingBaseUrl.trim()) {
          ctx.addIssue({
            code: "custom",
            path: ["embeddingBaseUrl"],
            message: t("validation.required"),
          });
        }
        if (!vals.embeddingModel.trim()) {
          ctx.addIssue({
            code: "custom",
            path: ["embeddingModel"],
            message: t("validation.required"),
          });
        }
      }
    });
}

export type AiFormValues = z.infer<ReturnType<typeof createIntelligenceFormSchema>>;

export const AI_FORM_DEFAULTS: AiFormValues = {
  enabled: false,
  provider: AI_PROVIDER_PRESETS.byKey.Openai,
  baseUrl: AI_PROVIDER_DEFAULTS.openai.baseUrl,
  model: AI_PROVIDER_DEFAULTS.openai.model,
  temperature: "0.3",
  apiKeyDraft: "",
  clearApiKey: false,
  embeddingProvider: EMBEDDING_PROVIDER_PRESETS.byKey.Local,
  embeddingBaseUrl: EMBEDDING_PROVIDER_DEFAULTS.local.baseUrl,
  embeddingModel: EMBEDDING_PROVIDER_DEFAULTS.local.model,
  embeddingApiKeyDraft: "",
  clearEmbeddingApiKey: false,
};

export function toAiFormValues(data: AiSettingsRecord): AiFormValues {
  return {
    enabled: data.enabled,
    provider: data.provider,
    baseUrl: data.baseUrl,
    model: data.model,
    temperature: String(data.temperature),
    apiKeyDraft: "",
    clearApiKey: false,
    embeddingProvider: data.embeddingProvider,
    embeddingBaseUrl: data.embeddingBaseUrl,
    embeddingModel: data.embeddingModel,
    embeddingApiKeyDraft: "",
    clearEmbeddingApiKey: false,
  };
}

export function buildUpdateAiPayload(
  values: AiFormValues,
  options?: { readonly baseUrlDirty?: boolean | undefined },
): UpdateAiSettingsInput {
  const parsedTemp = Number.parseFloat(values.temperature);
  const safeTemp = Number.isFinite(parsedTemp) ? Math.min(2, Math.max(0, parsedTemp)) : 0.3;
  const trimmedBaseUrl = values.baseUrl.trim();
  const omitBaseUrl =
    !values.enabled && (!options?.baseUrlDirty || trimmedBaseUrl.length === 0);
  return {
    enabled: values.enabled,
    provider: values.provider,
    ...(omitBaseUrl ? {} : { baseUrl: trimmedBaseUrl }),
    model: values.model.trim(),
    temperature: safeTemp,
    ...(values.clearApiKey
      ? { clearApiKey: true }
      : values.apiKeyDraft.trim().length > 0
        ? { apiKey: values.apiKeyDraft.trim() }
        : {}),
    embeddingProvider: values.embeddingProvider,
    embeddingBaseUrl: values.embeddingBaseUrl.trim(),
    embeddingModel: values.embeddingModel.trim(),
    ...(values.clearEmbeddingApiKey
      ? { clearEmbeddingApiKey: true }
      : values.embeddingApiKeyDraft.trim().length > 0
        ? { embeddingApiKey: values.embeddingApiKeyDraft.trim() }
        : {}),
  };
}
