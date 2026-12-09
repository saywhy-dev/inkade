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
  getAiSettings(workspaceId: WorkspaceId): Promise<AiSettingsRecord>;
  getAiSettingsSecret(workspaceId: WorkspaceId): Promise<AiSettingsSecretRecord>;
  upsertAiSettings(
    workspaceId: WorkspaceId,
    input: UpdateAiSettingsInput,
  ): Promise<AiSettingsRecord>;
}
