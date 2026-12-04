import { eq } from "drizzle-orm";
import {
  AI_PROVIDER_DEFAULTS,
  asWorkspaceId,
  EMBEDDING_PROVIDER_DEFAULTS,
  maskApiKey,
  type AiProviderPreset,
  type AiSettingsRecord,
  type EmbeddingProviderPreset,
  type UpdateAiSettingsInput,
} from "@inkade/core";
import { aiSettings } from "../../schema/sqlite.ts";
import type { AiConfigRepo, AiSettingsSecretRecord } from "../ports/ai-config.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";

function normalizeAiProviderPreset(raw: string): AiProviderPreset {
  if (
    raw === "openai" ||
    raw === "anthropic" ||
    raw === "deepseek" ||
    raw === "ollama" ||
    raw === "custom"
  ) {
    return raw;
  }
  return "custom";
}

function normalizeEmbeddingProviderPreset(raw: string): EmbeddingProviderPreset {
  if (
    raw === "local" ||
    raw === "ollama" ||
    raw === "openai" ||
    raw === "openai-compatible"
  ) {
    return raw;
  }
  return "local";
}

export class SqliteAiConfigRepo implements AiConfigRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private mapAiSettingsRow(row: typeof aiSettings.$inferSelect): AiSettingsRecord {
    const provider = normalizeAiProviderPreset(row.provider);
    const embeddingProvider = normalizeEmbeddingProviderPreset(row.embeddingProvider);
    return {
      workspaceId: asWorkspaceId(row.workspaceId),
      enabled: Boolean(row.enabled),
      provider,
      baseUrl: row.baseUrl,
      model: row.model,
      hasApiKey: row.apiKey.trim().length > 0,
      apiKeyMasked: maskApiKey(row.apiKey),
      temperature: Number.isFinite(row.temperature) ? row.temperature : 0.3,
      embeddingProvider,
      embeddingBaseUrl: row.embeddingBaseUrl,
      embeddingModel: row.embeddingModel,
      hasEmbeddingApiKey: row.embeddingApiKey.trim().length > 0,
      embeddingApiKeyMasked: maskApiKey(row.embeddingApiKey),
      updatedAt: row.updatedAt,
    };
  }

  async getAiSettings(workspaceId: string): Promise<AiSettingsRecord> {
    const s = await this.getAiSettingsSecret(workspaceId);
    return {
      workspaceId: s.workspaceId,
      enabled: s.enabled,
      provider: s.provider,
      baseUrl: s.baseUrl,
      model: s.model,
      hasApiKey: s.apiKey.trim().length > 0,
      apiKeyMasked: maskApiKey(s.apiKey),
      temperature: s.temperature,
      embeddingProvider: s.embeddingProvider,
      embeddingBaseUrl: s.embeddingBaseUrl,
      embeddingModel: s.embeddingModel,
      hasEmbeddingApiKey: s.embeddingApiKey.trim().length > 0,
      embeddingApiKeyMasked: maskApiKey(s.embeddingApiKey),
      updatedAt: s.updatedAt,
    };
  }

  getAiSettingsSecret(workspaceId: string): Promise<AiSettingsSecretRecord> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(aiSettings)
        .where(eq(aiSettings.workspaceId, workspaceId))
        .get();
      if (!row) {
        return {
          workspaceId: asWorkspaceId(workspaceId),
          enabled: false,
          provider: "openai",
          baseUrl: AI_PROVIDER_DEFAULTS.openai.baseUrl,
          model: AI_PROVIDER_DEFAULTS.openai.model,
          apiKey: "",
          temperature: 0.3,
          embeddingProvider: "local",
          embeddingBaseUrl: EMBEDDING_PROVIDER_DEFAULTS.local.baseUrl,
          embeddingModel: EMBEDDING_PROVIDER_DEFAULTS.local.model,
          embeddingApiKey: "",
          updatedAt: nowIso(),
        };
      }
      const provider = normalizeAiProviderPreset(row.provider);
      const embeddingProvider = normalizeEmbeddingProviderPreset(row.embeddingProvider);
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
    });
  }

  upsertAiSettings(
    workspaceId: string,
    input: UpdateAiSettingsInput,
  ): Promise<AiSettingsRecord> {
    return this.ctx.tx.runInTx(async () => {
      const cur = await this.getAiSettingsSecret(workspaceId);
      const nextProvider = input.provider ?? cur.provider;
      const changed = input.provider !== undefined && input.provider !== cur.provider;
      const def = AI_PROVIDER_DEFAULTS[nextProvider];
      const nextBaseUrl =
        input.baseUrl !== undefined
          ? input.baseUrl.trim()
          : changed && def.baseUrl
            ? def.baseUrl
            : cur.baseUrl;
      const nextModel =
        input.model !== undefined
          ? input.model.trim() || def.model
          : changed
            ? def.model
            : cur.model;
      const nextKey = input.clearApiKey
        ? ""
        : input.apiKey !== undefined && input.apiKey.trim().length > 0
          ? input.apiKey.trim()
          : cur.apiKey;

      const nextEmbProvider = input.embeddingProvider ?? cur.embeddingProvider;
      const embChanged =
        input.embeddingProvider !== undefined && input.embeddingProvider !== cur.embeddingProvider;
      const embDef = EMBEDDING_PROVIDER_DEFAULTS[nextEmbProvider];
      const nextEmbBaseUrl =
        input.embeddingBaseUrl !== undefined
          ? input.embeddingBaseUrl.trim()
          : embChanged
            ? embDef.baseUrl
            : cur.embeddingBaseUrl;
      const nextEmbModel =
        input.embeddingModel !== undefined
          ? input.embeddingModel.trim() || embDef.model
          : embChanged
            ? embDef.model
            : cur.embeddingModel;
      const nextEmbKey = input.clearEmbeddingApiKey
        ? ""
        : input.embeddingApiKey !== undefined && input.embeddingApiKey.trim().length > 0
          ? input.embeddingApiKey.trim()
          : cur.embeddingApiKey;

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
      this.ctx.db
        .insert(aiSettings)
        .values(vals)
        .onConflictDoUpdate({ target: aiSettings.workspaceId, set: vals })
        .run();
      const saved = this.ctx.db
        .select()
        .from(aiSettings)
        .where(eq(aiSettings.workspaceId, workspaceId))
        .get();
      return saved ? this.mapAiSettingsRow(saved) : this.getAiSettings(workspaceId);
    });
  }
}
