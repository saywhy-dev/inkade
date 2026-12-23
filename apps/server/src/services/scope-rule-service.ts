import {
  AUDIT_PRINCIPAL_KINDS,
  evaluateScopeAccess,
  InkadeError,
  intersectScopeRuleWithTokenScope,
  matchProjectScopeRules,
  type MatchProjectScopeRulesInput,
  type MatchProjectScopeRulesResponse,
  type ProjectRuleId,
  type ProjectScopeRule,
  type ProjectScopeRuleInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  assertAdminPrincipal,
  assertPrincipalGovernanceAllowed,
  getAllWorkspaceSpaces,
} from "./scope-guard.ts";

export type UpdateProjectScopeRuleInput = {
  readonly [K in keyof ProjectScopeRuleInput]?: ProjectScopeRuleInput[K] | undefined;
};

export class ScopeRuleService {
  constructor(
    private readonly kernel: Pick<
      InkadeDbKernel,
      "workspaceAuth" | "getCachedWorkspaceSpaces"
    >,
  ) {}

  private async assertWorkspaceReadPrincipal(principal: Principal): Promise<void> {
    if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User || principal.scope.spaceIds === "*") {
      return;
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    const hasReadableSpace = allSpaces.some(
      (space) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id },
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
    return this.kernel.workspaceAuth.listProjectScopeRules(principal.workspaceId);
  }

  async matchRules(
    principal: Principal,
    input: MatchProjectScopeRulesInput,
  ): Promise<MatchProjectScopeRulesResponse> {
    await this.assertWorkspaceReadPrincipal(principal);
    const [rules, allSpaces] = await Promise.all([
      this.kernel.workspaceAuth.listProjectScopeRules(principal.workspaceId),
      getAllWorkspaceSpaces(this.kernel, principal.workspaceId),
    ]);
    const matches = matchProjectScopeRules(input, rules);
    const matched = matches[0] ?? null;
    const effectiveScope = matched
      ? intersectScopeRuleWithTokenScope(matched, principal.scope, allSpaces)
      : undefined;
    return {
      matched,
      matches,
      ...(effectiveScope ? { effectiveScope } : {}),
    };
  }

  async createRule(
    principal: Principal,
    input: ProjectScopeRuleInput,
  ): Promise<ProjectScopeRule> {
    assertPrincipalGovernanceAllowed(principal, "scope_rule.create");
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    return this.kernel.workspaceAuth.createProjectScopeRule(principal.workspaceId, input);
  }

  async updateRule(
    principal: Principal,
    ruleId: ProjectRuleId,
    input: UpdateProjectScopeRuleInput,
  ): Promise<ProjectScopeRule> {
    assertPrincipalGovernanceAllowed(principal, "scope_rule.update");
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    const cleaned: Partial<ProjectScopeRuleInput> = {};
    if (input.matchType !== undefined) cleaned.matchType = input.matchType;
    if (input.pattern !== undefined) cleaned.pattern = input.pattern;
    if (input.writableSpaceIds !== undefined) cleaned.writableSpaceIds = input.writableSpaceIds;
    if (input.readonlySpaceIds !== undefined) cleaned.readonlySpaceIds = input.readonlySpaceIds;
    if (input.defaultInboxSpaceId !== undefined) {
      cleaned.defaultInboxSpaceId = input.defaultInboxSpaceId;
    }
    if (input.defaultResearchSpaceId !== undefined) {
      cleaned.defaultResearchSpaceId = input.defaultResearchSpaceId;
    }
    if (input.extraInstructions !== undefined) {
      cleaned.extraInstructions = input.extraInstructions;
    }
    if (input.priority !== undefined) cleaned.priority = input.priority;
    return this.kernel.workspaceAuth.updateProjectScopeRule(principal.workspaceId, ruleId, cleaned);
  }

  async deleteRule(principal: Principal, ruleId: ProjectRuleId): Promise<void> {
    assertPrincipalGovernanceAllowed(principal, "scope_rule.delete");
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    await this.kernel.workspaceAuth.deleteProjectScopeRule(principal.workspaceId, ruleId);
  }
}
