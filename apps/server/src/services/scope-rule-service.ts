import {
  assertGovernanceAllowed,
  evaluateScopeAccess,
  InkadeError,
  matchProjectScopeRules,
  type MatchProjectScopeRulesInput,
  type MatchProjectScopeRulesResponse,
  type ProjectRuleId,
  type ProjectScopeRule,
  type ProjectScopeRuleInput,
} from "@inkade/core";
import type { SpaceRepo, TokenRuleRepo } from "@inkade/db";
import type { WorkspaceSpacesCache } from "../cache/workspace-spaces-cache.ts";
import type { Principal } from "../types.ts";
import { assertAdminPrincipal, getAllWorkspaceSpaces } from "./scope-guard.ts";

export type UpdateProjectScopeRuleInput = {
  readonly [K in keyof ProjectScopeRuleInput]?: ProjectScopeRuleInput[K] | undefined;
};

export class ScopeRuleService {
  constructor(
    private readonly tokenRuleRepo: TokenRuleRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly spacesCache?: WorkspaceSpacesCache,
  ) {}

  private async assertWorkspaceReadPrincipal(principal: Principal): Promise<void> {
    if (principal.kind === "user" || principal.scope.spaceIds === "*") {
      return;
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.spacesCache ?? this.spaceRepo,
      principal.workspaceId,
    );
    const hasReadableSpace = allSpaces.some(
      (space) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: space.id, resourceType: "space" },
          allSpaces,
        ).allowed,
    );
    if (!hasReadableSpace) {
      throw new InkadeError(
        "FORBIDDEN",
        "Workspace read permission is required to access project scope rules",
      );
    }
  }

  async listRules(principal: Principal): Promise<readonly ProjectScopeRule[]> {
    await this.assertWorkspaceReadPrincipal(principal);
    return this.tokenRuleRepo.listProjectScopeRules(principal.workspaceId);
  }

  async matchRules(
    principal: Principal,
    input: MatchProjectScopeRulesInput,
  ): Promise<MatchProjectScopeRulesResponse> {
    await this.assertWorkspaceReadPrincipal(principal);
    const rules = await this.tokenRuleRepo.listProjectScopeRules(principal.workspaceId);
    const matches = matchProjectScopeRules(input, rules);
    return {
      matched: matches[0] ?? null,
      matches,
    };
  }

  async createRule(
    principal: Principal,
    input: ProjectScopeRuleInput,
  ): Promise<ProjectScopeRule> {
    assertGovernanceAllowed(principal.kind, principal.scope, "scope_rule.create");
    const allSpaces = await getAllWorkspaceSpaces(
      this.spacesCache ?? this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    return this.tokenRuleRepo.createProjectScopeRule(principal.workspaceId, input);
  }

  async updateRule(
    principal: Principal,
    ruleId: ProjectRuleId,
    input: UpdateProjectScopeRuleInput,
  ): Promise<ProjectScopeRule> {
    assertGovernanceAllowed(principal.kind, principal.scope, "scope_rule.update");
    const allSpaces = await getAllWorkspaceSpaces(
      this.spacesCache ?? this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    const cleaned = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined),
    ) as Partial<ProjectScopeRuleInput>;
    return this.tokenRuleRepo.updateProjectScopeRule(principal.workspaceId, ruleId, cleaned);
  }

  async deleteRule(principal: Principal, ruleId: ProjectRuleId): Promise<void> {
    assertGovernanceAllowed(principal.kind, principal.scope, "scope_rule.delete");
    const allSpaces = await getAllWorkspaceSpaces(
      this.spacesCache ?? this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    await this.tokenRuleRepo.deleteProjectScopeRule(principal.workspaceId, ruleId);
  }
}
