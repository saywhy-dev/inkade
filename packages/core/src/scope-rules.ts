import { z } from "zod";
import { assertNever } from "./domain-literals.ts";
import { matchGlob } from "./glob.ts";
import type { SpaceId } from "./ids.ts";
import { PERMISSION_RANK, resolveAllowedSpaceIds } from "./scope.ts";
import type { ProjectScopeRule, Space, TokenScope } from "./types/index.ts";
import { PROJECT_SCOPE_RULE_MATCH_TYPES } from "./types/common.ts";

export interface RepoContext {
  readonly repoName?: string | undefined;
  readonly gitRemote?: string | undefined;
  readonly localPath?: string | undefined;
}

export type ProjectScopeRuleCandidate = Pick<
  ProjectScopeRule,
  "id" | "matchType" | "pattern" | "writableSpaceIds" | "readonlySpaceIds" | "priority"
> & {
  readonly defaultInboxSpaceId?: SpaceId | undefined;
  readonly defaultResearchSpaceId?: SpaceId | undefined;
  readonly extraInstructions?: string | undefined;
};

export interface MatchedProjectScopeRule<
  TRule extends ProjectScopeRuleCandidate = ProjectScopeRule,
> {
  readonly rule: TRule;
  readonly writableSpaceIds: readonly SpaceId[];
  readonly readonlySpaceIds: readonly SpaceId[];
  readonly allReadableSpaceIds: readonly SpaceId[];
}

export const matchProjectScopeRulesInputSchema = z.object({
  repoName: z.string().trim().max(260).optional(),
  gitRemote: z.string().trim().max(500).optional(),
  localPath: z.string().trim().max(1000).optional(),
});
export type MatchProjectScopeRulesInput = z.input<typeof matchProjectScopeRulesInputSchema>;
export type ParsedMatchProjectScopeRulesInput = z.infer<
  typeof matchProjectScopeRulesInputSchema
>;

export interface MatchProjectScopeRulesResponse {
  readonly matched: MatchedProjectScopeRule<ProjectScopeRule> | null;
  readonly matches: readonly MatchedProjectScopeRule<ProjectScopeRule>[];
  readonly effectiveScope?: EffectiveScopeRuleIntersection | undefined;
}

function hasGlobWildcards(pattern: string): boolean {
  return /[*?[\]{}]/.test(pattern);
}

/**
 * Normalizes SSH, HTTPS, and scp-style git remote URLs into a canonical `host/owner/repo` string.
 */
export function normalizeGitRemote(remote: string): string {
  let value = remote.trim();
  if (!value) return "";

  const sshProtocolMatch = /^ssh:\/\/(?:[^@]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(value);
  if (sshProtocolMatch) {
    value = `${sshProtocolMatch[1] ?? ""}/${sshProtocolMatch[2] ?? ""}`;
  } else {
    const scpMatch = /^(?:[^@]+@)?([^/:]+):([^/].*)$/.exec(value);
    if (scpMatch && !/^https?$/i.test(scpMatch[1] ?? "")) {
      value = `${scpMatch[1] ?? ""}/${scpMatch[2] ?? ""}`;
    } else {
      const httpMatch = /^https?:\/\/(?:[^@]+@)?([^/]+)\/(.+)$/i.exec(value);
      if (httpMatch) {
        value = `${httpMatch[1] ?? ""}/${httpMatch[2] ?? ""}`;
      }
    }
  }

  return value
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}

function normalizeRepoName(name: string): string {
  return name
    .trim()
    .replace(/\.git$/i, "")
    .toLowerCase();
}

function normalizeLocalPath(targetPath: string): string {
  const forward = targetPath.trim().replace(/\\/g, "/");
  if (forward === "/") return "/";
  return forward.replace(/\/+$/, "");
}

function dedupePreserveOrder<T extends string>(ids: readonly T[]): T[] {
  const seen = new Set<T>();
  const result: T[] = [];
  for (const id of ids) {
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function coerceRepoContext(repoContext: RepoContext | string): RepoContext | null {
  if (typeof repoContext === "string") {
    const trimmed = repoContext.trim();
    if (!trimmed) return null;
    return {
      repoName: trimmed,
      gitRemote: trimmed,
      localPath: trimmed,
    };
  }
  const hasAny =
    Boolean(repoContext.repoName?.trim()) ||
    Boolean(repoContext.gitRemote?.trim()) ||
    Boolean(repoContext.localPath?.trim());
  return hasAny ? repoContext : null;
}

/**
 * Evaluates whether a single `ProjectScopeRule` matches the supplied repository context or free-text query.
 */
export function evaluateProjectScopeRule(
  rule: Pick<ProjectScopeRuleCandidate, "matchType" | "pattern">,
  repoContext: RepoContext | string,
): boolean {
  const context = coerceRepoContext(repoContext);
  const rawPattern = rule.pattern.trim();
  if (!context || !rawPattern) return false;

  switch (rule.matchType) {
    case PROJECT_SCOPE_RULE_MATCH_TYPES.byKey.GitRemote: {
      if (!context.gitRemote) return false;
      const target = normalizeGitRemote(context.gitRemote);
      const pattern = normalizeGitRemote(rawPattern);
      if (!target || !pattern) return false;
      if (hasGlobWildcards(pattern)) {
        return matchGlob(pattern, target);
      }
      return target === pattern || (!pattern.includes(":") && target.endsWith(`/${pattern}`));
    }
    case PROJECT_SCOPE_RULE_MATCH_TYPES.byKey.RepoName: {
      if (!context.repoName) return false;
      const target = normalizeRepoName(context.repoName);
      const pattern = normalizeRepoName(rawPattern);
      if (!target || !pattern) return false;
      if (hasGlobWildcards(pattern)) {
        return matchGlob(pattern, target);
      }
      return target === pattern;
    }
    case PROJECT_SCOPE_RULE_MATCH_TYPES.byKey.PathGlob: {
      if (!context.localPath) return false;
      const target = normalizeLocalPath(context.localPath);
      const pattern = normalizeLocalPath(rawPattern);
      if (!target || !pattern) return false;
      return matchGlob(pattern, target);
    }
    default:
      return assertNever(rule.matchType, "ProjectScopeRuleMatchType");
  }
}

/**
 * Returns all matching `ProjectScopeRule` records ordered by descending priority (tie-broken by original order).
 */
export function matchProjectScopeRules<TRule extends ProjectScopeRuleCandidate>(
  repoContext: RepoContext | string,
  rules: readonly TRule[],
): MatchedProjectScopeRule<TRule>[] {
  const context = coerceRepoContext(repoContext);
  if (!context || rules.length === 0) return [];

  const sorted = rules
    .map((rule, index) => ({ rule, index }))
    .sort((a, b) => {
      if (b.rule.priority !== a.rule.priority) {
        return b.rule.priority - a.rule.priority;
      }
      return a.index - b.index;
    });

  const matches: MatchedProjectScopeRule<TRule>[] = [];
  for (const entry of sorted) {
    if (!evaluateProjectScopeRule(entry.rule, context)) {
      continue;
    }
    const writableSpaceIds = dedupePreserveOrder(entry.rule.writableSpaceIds);
    const readonlySpaceIds = dedupePreserveOrder(entry.rule.readonlySpaceIds);
    const allReadableSpaceIds = dedupePreserveOrder([
      ...writableSpaceIds,
      ...readonlySpaceIds,
    ]);
    matches.push({
      rule: entry.rule,
      writableSpaceIds,
      readonlySpaceIds,
      allReadableSpaceIds,
    });
  }

  return matches;
}

/**
 * Matches the highest-priority `ProjectScopeRule` against the current repository context.
 */
export function matchProjectScopeRule<TRule extends ProjectScopeRuleCandidate>(
  repoContext: RepoContext | string,
  rules: readonly TRule[],
): MatchedProjectScopeRule<TRule> | null {
  return matchProjectScopeRules(repoContext, rules)[0] ?? null;
}

export interface EffectiveScopeRuleIntersection {
  readonly effectiveWritableSpaceIds: readonly SpaceId[];
  readonly effectiveAppendSpaceIds: readonly SpaceId[];
  readonly effectiveReadonlySpaceIds: readonly SpaceId[];
  readonly effectiveReadableSpaceIds: readonly SpaceId[];
  readonly blockedWritableSpaceIds: readonly SpaceId[];
  readonly deniedByTokenSpaceIds: readonly SpaceId[];
  readonly narrowedByToken: boolean;
  readonly deniedByScopeConstraint?: boolean | undefined;
}

/**
 * Intersects a matched project scope rule with an active `TokenScope`.
 * Rules can only narrow the spaces granted by a server token and never expand its authorization.
 */
export function intersectScopeRuleWithTokenScope(
  matched: Pick<MatchedProjectScopeRule, "writableSpaceIds" | "readonlySpaceIds" | "allReadableSpaceIds">,
  tokenScope: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
): EffectiveScopeRuleIntersection {
  const deniedByScopeConstraint =
    tokenScope.allowedEntityTypes?.length === 0 ||
    tokenScope.tagAllowlist?.length === 0 ||
    tokenScope.allowedTrustTiers?.length === 0;
  if (deniedByScopeConstraint) {
    return {
      effectiveWritableSpaceIds: [],
      effectiveAppendSpaceIds: [],
      effectiveReadonlySpaceIds: [],
      effectiveReadableSpaceIds: [],
      blockedWritableSpaceIds: [...matched.writableSpaceIds],
      deniedByTokenSpaceIds: [...matched.allReadableSpaceIds],
      narrowedByToken: true,
      deniedByScopeConstraint: true,
    };
  }

  const allowedSpaces = resolveAllowedSpaceIds(tokenScope, allSpaces);
  const allowsSpace = (id: SpaceId): boolean => allowedSpaces === "*" || allowedSpaces.has(id);
  const rank = PERMISSION_RANK[tokenScope.permission];
  const canWrite = rank >= PERMISSION_RANK.write;
  const canAppend = rank >= PERMISSION_RANK.append;

  const allowedWritable = matched.writableSpaceIds.filter(allowsSpace);
  const effectiveWritableSpaceIds = canWrite ? allowedWritable : [];
  const effectiveAppendSpaceIds = !canWrite && canAppend ? allowedWritable : [];
  const elevatedSet = new Set<SpaceId>([...effectiveWritableSpaceIds, ...effectiveAppendSpaceIds]);
  const effectiveReadableSpaceIds = matched.allReadableSpaceIds.filter(allowsSpace);
  const effectiveReadonlySpaceIds = effectiveReadableSpaceIds.filter((id) => !elevatedSet.has(id));
  const deniedByTokenSpaceIds = matched.allReadableSpaceIds.filter((id) => !allowsSpace(id));
  const blockedWritableSpaceIds = matched.writableSpaceIds.filter(
    (id) => !effectiveWritableSpaceIds.includes(id),
  );
  const narrowedByToken = deniedByTokenSpaceIds.length > 0 || blockedWritableSpaceIds.length > 0;

  return {
    effectiveWritableSpaceIds,
    effectiveAppendSpaceIds,
    effectiveReadonlySpaceIds,
    effectiveReadableSpaceIds,
    blockedWritableSpaceIds,
    deniedByTokenSpaceIds,
    narrowedByToken,
  };
}
