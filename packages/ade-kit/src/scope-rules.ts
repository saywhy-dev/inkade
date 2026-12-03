import {
  evaluateProjectScopeRule,
  matchProjectScopeRule,
  matchProjectScopeRules,
  normalizeGitRemote,
  type MatchedProjectScopeRule,
  type ProjectScopeRuleCandidate,
  type RepoContext,
} from "@inkade/core";

export {
  evaluateProjectScopeRule,
  matchProjectScopeRule,
  matchProjectScopeRules,
  normalizeGitRemote,
  type MatchedProjectScopeRule,
  type ProjectScopeRuleCandidate,
  type RepoContext,
};

/**
 * Evaluates all matching project scope rules for a free-text repository/remote/path query.
 */
export function matchScopeRulesForQuery<TRule extends ProjectScopeRuleCandidate>(
  rules: readonly TRule[],
  rawInput: string,
): MatchedProjectScopeRule<TRule>[] {
  return matchProjectScopeRules(rawInput, rules);
}
