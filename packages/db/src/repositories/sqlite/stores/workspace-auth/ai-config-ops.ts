import { eq } from "drizzle-orm";
import {
  AI_PROVIDER_DEFAULTS,
  aiProviderPresetSchema,
  asWorkspaceId,
  EMBEDDING_PROVIDER_DEFAULTS,
  embeddingProviderPresetSchema,
  maskApiKey,
  type AiProviderPreset,
  type AiSettingsRecord,
  type EmbeddingProviderPreset,
  type UpdateAiSettingsInput,
  AI_PROVIDER_PRESETS,
  EMBEDDING_PROVIDER_PRESETS,
} from "@inkade/core";
import { aiSettings } from "../../../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import type { AiSettingsSecretRecord } from "../workspace-auth.store.ts";

function parseAiProviderPreset(raw: string): AiProviderPreset {
  const parsed = aiProviderPresetSchema.safeParse(raw);
  return parsed.success ? parsed.data : "custom";
}

function parseEmbeddingProviderPreset(raw: string): EmbeddingProviderPreset {
  const parsed = embeddingProviderPresetSchema.safeParse(raw);
  return parsed.success ? parsed.data : "local";
}

function toPublicAiSettings(secret: AiSettingsSecretRecord): AiSettingsRecord {
  return {
    workspaceId: secret.workspaceId,
    enabled: secret.enabled,
    provider: secret.provider,
    baseUrl: secret.baseUrl,
    model: secret.model,
    hasApiKey: secret.apiKey.trim().length > 0,
    apiKeyMasked: maskApiKey(secret.apiKey),
    temperature: secret.temperature,
    embeddingProvider: secret.embeddingProvider,
    embeddingBaseUrl: secret.embeddingBaseUrl,
    embeddingModel: secret.embeddingModel,
    hasEmbeddingApiKey: secret.embeddingApiKey.trim().length > 0,
    embeddingApiKeyMasked: maskApiKey(secret.embeddingApiKey),
    updatedAt: secret.updatedAt,
  };
}
function mapAiSettingsSecretRow(ctx: SqliteRepoContext, row: typeof aiSettings.$inferSelect): AiSettingsSecretRecord {
    const provider = parseAiProviderPreset(row.provider);
    const embeddingProvider = parseEmbeddingProviderPreset(row.embeddingProvider);
    return {
      workspaceId: asWorkspaceId(row.workspaceId),
      enabled: Boolean(row.enabled),
      provider,
      baseUrl: row.baseUrl,
      model: row.model,
      apiKey: row.apiKey,
      temperature: Number.isFinite(row.temperature) ? row.temperature : 0.3,
      embeddingProvider,
      embeddingBaseUrl: row.embeddingBaseUrl,
      embeddingModel: row.embeddingModel || EMBEDDING_PROVIDER_DEFAULTS[embeddingProvider].model,
      embeddingApiKey: row.embeddingApiKey,
      updatedAt: row.updatedAt,
    };
}

async function getAiSettings(ctx: SqliteRepoContext, workspaceId: string): Promise<AiSettingsRecord> {
  return toPublicAiSettings(await getAiSettingsSecret(ctx, workspaceId));
}

function getAiSettingsSecret(ctx: SqliteRepoContext, workspaceId: string): Promise<AiSettingsSecretRecord> {
    return syncToPromise(() => {
      const row = ctx.db
        .select()
        .from(aiSettings)
        .where(eq(aiSettings.workspaceId, workspaceId))
        .get();
      if (!row) {
        return {
          workspaceId: asWorkspaceId(workspaceId),
          enabled: false,
          provider: AI_PROVIDER_PRESETS.byKey.Openai,
          baseUrl: AI_PROVIDER_DEFAULTS.openai.baseUrl,
          model: AI_PROVIDER_DEFAULTS.openai.model,
          apiKey: "",
          temperature: 0.3,
          embeddingProvider: EMBEDDING_PROVIDER_PRESETS.byKey.Local,
          embeddingBaseUrl: EMBEDDING_PROVIDER_DEFAULTS.local.baseUrl,
          embeddingModel: EMBEDDING_PROVIDER_DEFAULTS.local.model,
          embeddingApiKey: "",
          updatedAt: nowIso(),
        };
      }
      return mapAiSettingsSecretRow(ctx, row);
    });
  }

function resolveAiBaseUrl(
  explicit: string | undefined,
  providerChanged: boolean,
  defaultBaseUrl: string,
  currentBaseUrl: string,
): string {
  if (explicit !== undefined) return explicit.trim();
  if (providerChanged && defaultBaseUrl) return defaultBaseUrl;
  return currentBaseUrl;
}

function resolveAiModel(
  explicit: string | undefined,
  providerChanged: boolean,
  defaultModel: string,
  currentModel: string,
): string {
  if (explicit !== undefined) return explicit.trim() || defaultModel;
  if (providerChanged) return defaultModel;
  return currentModel;
}

function resolveAiSecret(
  clear: boolean | undefined,
  explicit: string | undefined,
  currentSecret: string,
): string {
  if (clear) return "";
  if (explicit !== undefined && explicit.trim().length > 0) return explicit.trim();
  return currentSecret;
}

function resolveEmbeddingBaseUrl(
  explicit: string | undefined,
  providerChanged: boolean,
  defaultBaseUrl: string,
  currentBaseUrl: string,
): string {
  if (explicit !== undefined) return explicit.trim();
  if (providerChanged) return defaultBaseUrl;
  return currentBaseUrl;
}

function upsertAiSettings(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: UpdateAiSettingsInput,
): Promise<AiSettingsRecord> {
    return ctx.tx.runInTx(async () => {
      const cur = await getAiSettingsSecret(ctx, workspaceId);
      const nextProvider = input.provider ?? cur.provider;
      const changed = input.provider !== undefined && input.provider !== cur.provider;
      const def = AI_PROVIDER_DEFAULTS[nextProvider];
      const nextBaseUrl = resolveAiBaseUrl(input.baseUrl, changed, def.baseUrl, cur.baseUrl);
      const nextModel = resolveAiModel(input.model, changed, def.model, cur.model);
      const nextKey = resolveAiSecret(input.clearApiKey, input.apiKey, cur.apiKey);

      const nextEmbProvider = input.embeddingProvider ?? cur.embeddingProvider;
      const embChanged =
        input.embeddingProvider !== undefined && input.embeddingProvider !== cur.embeddingProvider;
      const embDef = EMBEDDING_PROVIDER_DEFAULTS[nextEmbProvider];
      const nextEmbBaseUrl = resolveEmbeddingBaseUrl(
        input.embeddingBaseUrl,
        embChanged,
        embDef.baseUrl,
        cur.embeddingBaseUrl,
      );
      const nextEmbModel = resolveAiModel(
        input.embeddingModel,
        embChanged,
        embDef.model,
        cur.embeddingModel,
      );
      const nextEmbKey = resolveAiSecret(
        input.clearEmbeddingApiKey,
        input.embeddingApiKey,
        cur.embeddingApiKey,
      );

      const ts = nowIso();
      const vals = {
        workspaceId,
        enabled: input.enabled ?? cur.enabled,
        provider: nextProvider,
        baseUrl: nextBaseUrl,
        model: nextModel,
        apiKey: nextKey,
        temperature: input.temperature ?? cur.temperature,
        embeddingProvider: nextEmbProvider,
        embeddingBaseUrl: nextEmbBaseUrl,
        embeddingModel: nextEmbModel,
        embeddingApiKey: nextEmbKey,
        updatedAt: ts,
      };
      ctx.db
        .insert(aiSettings)
        .values(vals)
        .onConflictDoUpdate({ target: aiSettings.workspaceId, set: vals })
        .run();
      const saved = ctx.db
        .select()
        .from(aiSettings)
        .where(eq(aiSettings.workspaceId, workspaceId))
        .get();
      return saved
        ? toPublicAiSettings(mapAiSettingsSecretRow(ctx, saved))
        : getAiSettings(ctx, workspaceId);
    });
}

export function createAiConfigOps(ctx: SqliteRepoContext) {
  return {
    getAiSettings: (workspaceId: string) => getAiSettings(ctx, workspaceId),
    getAiSettingsSecret: (workspaceId: string) => getAiSettingsSecret(ctx, workspaceId),
    upsertAiSettings: (workspaceId: string, input: UpdateAiSettingsInput) =>
      upsertAiSettings(ctx, workspaceId, input),
  };
}
