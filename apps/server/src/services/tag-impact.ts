import {
  asSpaceId,
  evaluateScopeAccess,
  normalizeTagKey,
  type ScopeTarget,
  type SavedView,
  type SavedViewFilter,
  type Space,
  type TokenScope,
  type WorkspaceTagImpactResponse,
} from "@inkade/core";
import { tagMatchesHierarchyFilter } from "@inkade/core/pure";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import { buildScopeFilter, getAllWorkspaceSpaces, isUnrestrictedAdmin } from "./scope-guard.ts";

function arrayContainsTag(values: readonly string[] | undefined, normalizedTag: string): boolean {
  if (!values || values.length === 0) return false;
  return values.some((item) => normalizeTagKey(item) === normalizedTag);
}

/**
 * Saved view tag filters match hierarchically (`eng` matches `eng/search`); reuse the shared core
 * matcher so impact counts agree with actual view evaluation.
 */
function savedViewFilterTagMatches(referenceTag: string, normalizedImpactTag: string): boolean {
  const normalizedReference = normalizeTagKey(referenceTag);
  if (!normalizedReference) return false;
  return tagMatchesHierarchyFilter(normalizedImpactTag, normalizedReference);
}

interface TagFilterNode {
  readonly tag?: string | undefined;
  readonly rules?:
    | readonly {
        readonly dimId?: string | undefined;
        readonly values?: readonly string[] | undefined;
      }[]
    | undefined;
}

function isTagFilterNode(value: unknown): value is TagFilterNode {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function filterNodeMatchesTag(
  node: TagFilterNode | undefined,
  normalizedTag: string,
): boolean {
  if (!node) return false;
  if (
    typeof node.tag === "string" &&
    savedViewFilterTagMatches(node.tag, normalizedTag)
  ) {
    return true;
  }
  const rules = node.rules;
  if (!rules || rules.length === 0) return false;
  return rules.some(
    (rule) =>
      rule.dimId === "tag" &&
      rule.values !== undefined &&
      rule.values.some((value) => savedViewFilterTagMatches(value, normalizedTag)),
  );
}

function savedViewMatchesTag(filter: SavedViewFilter, normalizedTag: string): boolean {
  if (filterNodeMatchesTag(filter, normalizedTag)) return true;
  const taskFilter = (filter as { readonly taskFilter?: unknown }).taskFilter;
  if (isTagFilterNode(taskFilter)) {
    return filterNodeMatchesTag(taskFilter, normalizedTag);
  }
  return false;
}

/**
 * Saved views are workspace config wrappers, not tagged entities. Evaluating them with the raw
 * scope fails closed whenever `tagAllowlist` (or `allowedTrustTiers`) is set because a view has
 * no tags/trustTier of its own; keep permission/space/entity-type constraints only.
 */
function savedViewVisibilityScope(scope: TokenScope): TokenScope {
  const { tagAllowlist: _tagAllowlist, allowedTrustTiers: _allowedTrustTiers, ...rest } = scope;
  return rest;
}

function isSavedViewVisibleToPrincipal(
  principal: Principal,
  view: SavedView,
  allSpaces: readonly Space[],
): boolean {
  const visibilityScope = savedViewVisibilityScope(principal.scope);
  const targetForSpace = (spaceId: string): ScopeTarget => ({
    entityType: view.targetEntityType,
    spaceId: asSpaceId(spaceId),
  });
  const spaceId = view.filter.spaceId ?? view.filter.taskFilter?.spaceId;
  if (!spaceId) {
    return allSpaces.some(
      (space) =>
        evaluateScopeAccess(
          visibilityScope,
          "read",
          targetForSpace(space.id),
          allSpaces,
        ).allowed,
    );
  }
  if (!allSpaces.some((space) => space.id === spaceId)) {
    return false;
  }
  return evaluateScopeAccess(
    visibilityScope,
    "read",
    targetForSpace(spaceId),
    allSpaces,
  ).allowed;
}

function emptyTagImpact(tag: string, includesWorkspaceConfigs: boolean): WorkspaceTagImpactResponse {
  return {
    tag,
    totalEntityCount: 0,
    documents: 0,
    tasks: 0,
    savedViews: 0,
    apiTokens: 0,
    contextPacks: 0,
    webhooks: 0,
    briefings: 0,
    includesWorkspaceConfigs,
  };
}

function findTagCount(
  entries: readonly { readonly tagKey: string; readonly count: number }[],
  normalizedTag: string,
): number {
  const matched = entries.find((entry) => normalizeTagKey(entry.tagKey) === normalizedTag);
  return matched ? matched.count : 0;
}

/**
 * Computes a fail-closed, scope-enforced read-only impact breakdown for renaming/merging/deleting
 * a workspace tag across polymorphic entities and workspace config sites.
 */
export async function computeWorkspaceTagImpact(
  kernel: InkadeDbKernel,
  principal: Principal,
  rawTag: string,
): Promise<WorkspaceTagImpactResponse> {
  const normalizedTag = normalizeTagKey(rawTag);
  if (!normalizedTag) {
    return emptyTagImpact("", false);
  }
  const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  const filter = buildScopeFilter(principal, allSpaces);
  if (filter.isEmpty) {
    return emptyTagImpact(normalizedTag, false);
  }
  if (
    filter.tagAllowlist &&
    !filter.tagAllowlist.some((allowed) => normalizeTagKey(allowed) === normalizedTag)
  ) {
    return emptyTagImpact(normalizedTag, false);
  }

  const includesWorkspaceConfigs = isUnrestrictedAdmin(principal);
  const [allTagEntries, docTagEntries, taskTagEntries, savedViews] = await Promise.all([
    kernel.object.listTags(principal.workspaceId, ["*"], filter),
    kernel.object.listTags(principal.workspaceId, ["document"], filter),
    kernel.object.listTags(principal.workspaceId, ["task"], filter),
    kernel.object.listSavedViews(principal.workspaceId),
  ]);

  const totalEntityCount = findTagCount(allTagEntries, normalizedTag);
  const documents = findTagCount(docTagEntries, normalizedTag);
  const tasks = findTagCount(taskTagEntries, normalizedTag);

  const visibleSavedViews = includesWorkspaceConfigs
    ? savedViews
    : savedViews.filter((view) => isSavedViewVisibleToPrincipal(principal, view, allSpaces));
  const savedViewsCount = visibleSavedViews.filter((view) =>
    savedViewMatchesTag(view.filter, normalizedTag),
  ).length;

  if (!includesWorkspaceConfigs) {
    return {
      tag: normalizedTag,
      totalEntityCount,
      documents,
      tasks,
      savedViews: savedViewsCount,
      apiTokens: 0,
      contextPacks: 0,
      webhooks: 0,
      briefings: 0,
      includesWorkspaceConfigs: false,
    };
  }

  const [tokens, packs, webhooks, briefings] = await Promise.all([
    kernel.workspaceAuth.listApiTokens(principal.workspaceId),
    kernel.object.listContextPacks(principal.workspaceId),
    kernel.object.listIngestWebhooks(principal.workspaceId),
    kernel.object.listBriefingJobs(principal.workspaceId),
  ]);

  return {
    tag: normalizedTag,
    totalEntityCount,
    documents,
    tasks,
    savedViews: savedViewsCount,
    apiTokens: tokens.filter((token) =>
      arrayContainsTag(token.scope.tagAllowlist, normalizedTag),
    ).length,
    contextPacks: packs.filter((pack) => arrayContainsTag(pack.rules.tags, normalizedTag)).length,
    webhooks: webhooks.filter((hook) => arrayContainsTag(hook.tags, normalizedTag)).length,
    briefings: briefings.filter((job) => arrayContainsTag(job.target.tags, normalizedTag)).length,
    includesWorkspaceConfigs: true,
  };
}
