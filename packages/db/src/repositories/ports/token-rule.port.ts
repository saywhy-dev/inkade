import type {
  ApiTokenId,
  ApiTokenRecord,
  CreateApiTokenInput,
  ProjectRuleId,
  ProjectScopeRule,
  ProjectScopeRuleInput,
  UpdateApiTokenInput,
  WorkspaceId,
} from "@inkade/core";

export interface CreateApiTokenRecordInput extends CreateApiTokenInput {
  readonly id?: ApiTokenId | undefined;
  readonly tokenHash: string;
  readonly tokenPrefix: string;
}

export interface ApiTokenWithHash {
  readonly token: ApiTokenRecord;
  readonly tokenHash: string;
}

export interface TokenRuleRepo {
  createApiToken(workspaceId: WorkspaceId, input: CreateApiTokenRecordInput): Promise<ApiTokenRecord>;
  findApiTokenByHash(tokenHash: string): Promise<ApiTokenWithHash | null>;
  getApiTokenById(workspaceId: WorkspaceId, tokenId: ApiTokenId): Promise<ApiTokenRecord | null>;
  listApiTokens(workspaceId: string): Promise<readonly ApiTokenRecord[]>;
  updateApiToken(
    workspaceId: WorkspaceId,
    tokenId: ApiTokenId,
    input: UpdateApiTokenInput,
  ): Promise<ApiTokenRecord>;
  revokeApiToken(workspaceId: WorkspaceId, tokenId: ApiTokenId): Promise<ApiTokenRecord>;
  touchApiTokenLastUsed(tokenId: ApiTokenId, atIso?: string): Promise<void>;

  listProjectScopeRules(workspaceId: string): Promise<readonly ProjectScopeRule[]>;
  createProjectScopeRule(
    workspaceId: WorkspaceId,
    input: ProjectScopeRuleInput,
    options?: { readonly id?: string | undefined },
  ): Promise<ProjectScopeRule>;
  updateProjectScopeRule(
    workspaceId: WorkspaceId,
    ruleId: ProjectRuleId,
    input: Partial<ProjectScopeRuleInput>,
  ): Promise<ProjectScopeRule>;
  deleteProjectScopeRule(workspaceId: WorkspaceId, ruleId: ProjectRuleId): Promise<void>;
}
