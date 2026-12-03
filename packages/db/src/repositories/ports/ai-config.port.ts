import type {
  AiProviderPreset,
  AiSettingsRecord,
  EmbeddingProviderPreset,
  UpdateAiSettingsInput,
  WorkspaceId,
} from "@inkade/core";

export interface AiSettingsSecretRecord {
  readonly workspaceId: WorkspaceId;
  readonly enabled: boolean;
  readonly provider: AiProviderPreset;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly temperature: number;
  readonly embeddingProvider: EmbeddingProviderPreset;
  readonly embeddingBaseUrl: string;
  readonly embeddingModel: string;
  readonly embeddingApiKey: string;
  readonly updatedAt: string;
}

export interface AiConfigRepo {
  getAiSettings(workspaceId: string): Promise<AiSettingsRecord>;
  getAiSettingsSecret(workspaceId: string): Promise<AiSettingsSecretRecord>;
  upsertAiSettings(
    workspaceId: string,
    input: UpdateAiSettingsInput,
  ): Promise<AiSettingsRecord>;
}
