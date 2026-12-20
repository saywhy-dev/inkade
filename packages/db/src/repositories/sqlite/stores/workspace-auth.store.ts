import type {
  AiProviderPreset,
  ApiTokenId,
  ApiTokenRecord,
  CreateApiTokenInput,
  EmbeddingProviderPreset,
  UserId,
  WorkspaceId,
  WorkspaceInvitationId,
  WorkspaceRole,
} from "@inkade/core";
import type { SqliteRepoContext } from "../helpers/common.ts";
import { createAiConfigOps } from "./workspace-auth/ai-config-ops.ts";
import { createPreferencesOps } from "./workspace-auth/preferences-ops.ts";
import { createSpaceOps } from "./workspace-auth/space-ops.ts";
import { createTokenRuleOps } from "./workspace-auth/token-rule-ops.ts";
import { createWorkspaceOps } from "./workspace-auth/workspace-ops.ts";

export interface CreateWorkspaceAuthStoreOptions {
  /**
   * Synchronously drops the kernel's per-workspace space-tree cache after every space mutation,
   * so the next authorization lookup within the same workspace never observes stale parent or
   * archive state. Kept as a callback because the cache lives on the kernel instance.
   */
  readonly onSpacesMutated?: ((workspaceId: WorkspaceId) => void) | undefined;
}

/**
 * Workspace identity & authorization persistence: workspaces, members, invitations, sessions,
 * document templates, spaces (with synchronous kernel cache invalidation), API tokens and
 * project scope rules, AI settings, and per-principal preferences.
 *
 * Record/option contracts live here beside the store that owns them so no file in this domain
 * is a type-only module that LCOV cannot instrument.
 */
export function createWorkspaceAuthStore(
  ctx: SqliteRepoContext,
  options?: CreateWorkspaceAuthStoreOptions,
) {
  return {
    ...createWorkspaceOps(ctx),
    ...createSpaceOps(ctx, options),
    ...createTokenRuleOps(ctx),
    ...createAiConfigOps(ctx),
    ...createPreferencesOps(ctx),
  };
}

export type WorkspaceAuthStore = ReturnType<typeof createWorkspaceAuthStore>;

export interface CreateWorkspaceRecordInput {
  readonly id?: WorkspaceId | undefined;
  readonly slug: string;
  readonly name: string;
  readonly ownerUserId: UserId | string;
}

export interface UpdateWorkspaceInput {
  readonly name: string;
}

export interface CreateWorkspaceInvitationRepoInput {
  readonly id?: WorkspaceInvitationId | undefined;
  readonly workspaceId: WorkspaceId | string;
  readonly email: string;
  readonly role: WorkspaceRole;
  readonly tokenHash: string;
  readonly tokenPrefix: string;
  readonly invitedByUserId: UserId | string;
  readonly expiresAt: string;
}

export interface ListSpacesOptions {
  readonly includeArchived?: boolean | undefined;
}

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

export interface CreateApiTokenRecordInput extends CreateApiTokenInput {
  readonly id?: ApiTokenId | undefined;
  readonly tokenHash: string;
  readonly tokenPrefix: string;
  /** Preserves explicit `null` when clearing or leaving issuer attribution unset. */
  readonly issuerRef?: string | null | undefined;
}

export interface ApiTokenWithHash {
  readonly token: ApiTokenRecord;
  readonly tokenHash: string;
}
