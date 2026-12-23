import {
  countBpeTokens,
  evaluateScopeAccess,
  formatContextPackEntityKey,
  getSavedViewTarget,
  intersectEntityTypePatterns,
  isContextPackTrustAllowed,
  isSystemInternalDocument,
  matchesEntityTypePattern,
  SAVED_VIEW_TARGETS,
  type ContextPack,
  type ContextPackBreakdownItem,
  type DocumentSummary,
  type EntityRef,
  type EntityTypePattern,
  type Space,
  type SpaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import {
  formatContextSectionHeader,
  type AssembleContextPackCandidate,
} from "../../lib/context-pack-assembler.ts";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import { buildScopeFilter, iterateDocumentSummaryBatches } from "../scope-guard.ts";
import { renderDocumentBody, renderTaskBody, resolveAuthorizedEntity, toAssembleCandidate } from "./entity-resolver.ts";
import type { ContextPackServiceDeps } from "./types.ts";

type CollectScopeFilter = ReturnType<typeof buildScopeFilter>;

export async function resolveSavedViewEntityKeys(
  deps: ContextPackServiceDeps,
  principal: Principal,
  pack: ContextPack,
): Promise<Set<string> | null> {
  if (!pack.rules.savedViewId) return null;
  const view = await deps.kernel.object.getSavedViewById(
    principal.workspaceId,
    pack.rules.savedViewId,
  );
  if (!view) return new Set();
  const target = getSavedViewTarget(view);
  if (target === SAVED_VIEW_TARGETS.byKey.Documents) {
    const viewRes = await deps.viewQuery.queryView(principal, {
      ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
      ...(view.filter.kind ? { kind: view.filter.kind } : {}),
      ...(view.filter.tag ? { tag: view.filter.tag } : {}),
      ...(view.filter.pinnedOnly !== undefined ? { pinnedOnly: view.filter.pinnedOnly } : {}),
      ...(view.filter.unreadOnly !== undefined ? { unreadOnly: view.filter.unreadOnly } : {}),
      ...(view.filter.query ? { query: view.filter.query } : {}),
      ...(view.filter.propertyFilter ? { propertyFilter: view.filter.propertyFilter } : {}),
      limit: 500,
      offset: 0,
    });
    return new Set(viewRes.documents.map((d) => formatContextPackEntityKey({ entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: d.id })));
  }

  const res = await deps.viewQuery.queryEntities(principal, {
    entityTypes: [target === SAVED_VIEW_TARGETS.byKey.Tasks ? "task" : "project"],
    ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
    ...(view.filter.projectId ? { projectId: view.filter.projectId } : {}),
    ...(view.filter.tag ? { tags: [view.filter.tag] } : {}),
    ...(view.filter.query ? { q: view.filter.query } : {}),
    limit: 200,
  });
  return new Set(
    res.items
      .map((item) => (typeof item.id === "string" ? item.id : null))
      .filter((id): id is string => id !== null)
      .map((id) => `${target === SAVED_VIEW_TARGETS.byKey.Tasks ? "task" : "project"}:${id}`),
  );
}

interface PackCollectContext {
  readonly deps: ContextPackServiceDeps;
  readonly principal: Principal;
  readonly pack: ContextPack;
  readonly allSpaces: readonly Space[];
  readonly candidateSpaceIds: readonly SpaceId[] | undefined;
  readonly savedViewKeys: ReadonlySet<string> | null;
  readonly scopeFilter: CollectScopeFilter;
  readonly pinnedKeys: ReadonlySet<string>;
  readonly summaryOnlyKeys: ReadonlySet<string>;
  readonly excludedKeys: ReadonlySet<string>;
  readonly effectiveTypes: readonly EntityTypePattern[] | undefined;
  readonly seenKeys: Set<string>;
  readonly candidates: AssembleContextPackCandidate[];
  readonly unloadedBreakdown: ContextPackBreakdownItem[];
  readonly tryBudget: (c: AssembleContextPackCandidate) => boolean;
  readonly remainingTokens: () => number;
  omittedCount: number;
}

function createPackBudgetTracker(pack: ContextPack, budgetTokens: number) {
  const headerText = `# Context Pack: ${pack.name}\nURI: inkade://pack/${pack.slug}\n${pack.description ? `${pack.description}\n` : ""}\n`;
  let usedTokens = countBpeTokens(headerText);
  return {
    remainingTokens: () => budgetTokens - usedTokens,
    tryBudget: (c: AssembleContextPackCandidate): boolean => {
      if (c.exclusionReason || c.excluded) return true;
      const h = formatContextSectionHeader(c, { summaryOnly: c.summaryOnly });
      const rem = budgetTokens - usedTokens;
      if (rem <= countBpeTokens(h) + 24) return false;
      usedTokens += Math.min(rem, countBpeTokens(`${h}${c.bodyText.trim()}\n\n`));
      return true;
    },
  };
}

async function collectPinnedCandidates(ctx: PackCollectContext): Promise<void> {
  const { deps, principal, pack, allSpaces, seenKeys, summaryOnlyKeys, excludedKeys, candidates, tryBudget } = ctx;
  for (const ref of pack.rules.pinnedEntities) {
    const key = formatContextPackEntityKey(ref);
    if (seenKeys.has(key)) continue;
    const resolved = await resolveAuthorizedEntity(
      deps,
      principal,
      ref,
      allSpaces,
      summaryOnlyKeys.has(key),
      pack.rules,
    );
    if (!resolved || (pack.rules.excludeSystem !== false && resolved.isSystem)) continue;
    seenKeys.add(key);
    const isExcluded = excludedKeys.has(key);
    const trustBlocked = !isContextPackTrustAllowed(resolved.trustTier, pack.rules);
    const candidate = toAssembleCandidate(resolved, 0, {
      explicitPinned: true,
      summaryOnly: summaryOnlyKeys.has(key),
      excluded: isExcluded,
      excludedByTrust: !isExcluded && trustBlocked,
    });
    candidates.push(candidate);
    tryBudget(candidate);
  }
}

function isSummaryEligibleForPack(
  ctx: PackCollectContext,
  summary: DocumentSummary,
  key: string,
  cutoffIso: string | null,
): boolean {
  if (ctx.seenKeys.has(key) || ctx.pinnedKeys.has(key)) return false;
  if (ctx.savedViewKeys !== null && !ctx.savedViewKeys.has(key)) return false;
  if (cutoffIso && summary.updatedAt < cutoffIso) return false;
  if (ctx.pack.rules.excludeSystem !== false && isSystemInternalDocument(summary)) return false;
  return evaluateScopeAccess(
    ctx.principal.scope,
    "read",
    { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: summary.spaceId, tags: summary.tags, trustTier: summary.trustTier },
    ctx.allSpaces,
  ).allowed;
}

async function processDocumentSummary(
  ctx: PackCollectContext,
  summary: DocumentSummary,
  cutoffIso: string | null,
  consecutiveSkips: number,
): Promise<number> {
  const ref: EntityRef = { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: summary.id };
  const key = formatContextPackEntityKey(ref);
  if (!isSummaryEligibleForPack(ctx, summary, key, cutoffIso)) return consecutiveSkips;

  ctx.seenKeys.add(key);
  const trustTier = summary.trustTier ?? deriveDocumentTrustTier(summary);
  const isEx = ctx.excludedKeys.has(key);
  if (isEx || !isContextPackTrustAllowed(trustTier, ctx.pack.rules)) {
    ctx.unloadedBreakdown.push({
      target: ref, title: summary.title, kind: summary.kind, spaceId: summary.spaceId,
      tokens: 0, trustTier, hop: 0,
      inclusionReason: isEx ? "excluded" : "excluded_by_trust",
      status: isEx ? "excluded" : "excluded_by_trust",
    });
    return consecutiveSkips;
  }
  if (ctx.remainingTokens() <= 48 || consecutiveSkips >= 4) {
    ctx.omittedCount += 1;
    if (ctx.unloadedBreakdown.length < 40) {
      ctx.unloadedBreakdown.push({
        target: ref, title: summary.title, kind: summary.kind, spaceId: summary.spaceId,
        tokens: 0, trustTier, hop: 0, inclusionReason: "truncated_budget", status: "truncated",
      });
    }
    return consecutiveSkips;
  }

  const doc = await ctx.deps.kernel.proseTree.getDocumentById(
    ctx.principal.workspaceId,
    summary.id,
  );
  if (!doc || doc.trashedAt !== null) return consecutiveSkips;
  const sumOnly = ctx.summaryOnlyKeys.has(key);
  const cand: AssembleContextPackCandidate = {
    target: ref,
    title: doc.title,
    kind: doc.kind,
    spaceId: doc.spaceId,
    updatedAt: doc.updatedAt,
    tags: doc.tags,
    pinned: doc.pinned,
    trustTier,
    sourceMeta: doc.sourceMeta,
    bodyText: await renderDocumentBody(
      ctx.deps,
      ctx.principal,
      doc,
      sumOnly,
      ctx.allSpaces,
      ctx.pack.rules,
    ),
    hop: 0,
    summaryOnly: sumOnly,
  };
  ctx.candidates.push(cand);
  return ctx.tryBudget(cand) ? 0 : consecutiveSkips + 1;
}

async function collectDocumentCandidates(ctx: PackCollectContext): Promise<void> {
  const allowDoc =
    ctx.effectiveTypes === undefined || ctx.effectiveTypes.some((p) => matchesEntityTypePattern("document", p));
  if (ctx.scopeFilter.isEmpty || (ctx.candidateSpaceIds !== undefined && ctx.candidateSpaceIds.length === 0) || !allowDoc) {
    return;
  }
  const cutoffIso =
    ctx.pack.rules.recentDays && ctx.pack.rules.recentDays > 0
      ? new Date(Date.now() - ctx.pack.rules.recentDays * 86_400_000).toISOString()
      : null;
  let consecutiveSkips = 0;
  for await (const batch of iterateDocumentSummaryBatches(
    ctx.deps.kernel.proseTree,
    ctx.principal.workspaceId,
    {
      ...(ctx.candidateSpaceIds !== undefined ? { spaceIds: ctx.candidateSpaceIds } : {}),
      ...(ctx.effectiveTypes !== undefined ? { allowedEntityTypes: ctx.effectiveTypes } : {}),
      ...(ctx.pack.rules.tags && ctx.pack.rules.tags.length > 0
        ? { tags: ctx.pack.rules.tags }
        : {}),
      ...(ctx.scopeFilter.tagAllowlist !== undefined
        ? { tagAllowlist: ctx.scopeFilter.tagAllowlist }
        : {}),
      includeTrashed: false,
      includeSystem: ctx.pack.rules.excludeSystem === false,
      onTruncated: () => {
        ctx.omittedCount += 1;
      },
    },
  )) {
    for (const summary of batch) {
      consecutiveSkips = await processDocumentSummary(ctx, summary, cutoffIso, consecutiveSkips);
    }
  }
}

async function collectTaskCandidates(ctx: PackCollectContext): Promise<void> {
  const ruleTypes = ctx.pack.rules.entityTypes;
  const allowTask =
    (ctx.pack.rules.includeOpenTasks ||
      (ruleTypes !== undefined && ruleTypes.some((p) => matchesEntityTypePattern("task", p)))) &&
    (ctx.effectiveTypes === undefined || ctx.effectiveTypes.some((p) => matchesEntityTypePattern("task", p)));
  if (!allowTask || ctx.scopeFilter.isEmpty) return;

  const tasksRes = await ctx.deps.kernel.work.listTasks(ctx.principal.workspaceId, {
    ...(ctx.pack.rules.includeOpenTasks ? { status: "open" as const } : {}),
    limit: 50,
    scope: {
      spaceIds: ctx.candidateSpaceIds,
      allowedEntityTypes: ctx.effectiveTypes,
      tagAllowlist: ctx.scopeFilter.tagAllowlist,
    },
  });
  for (const task of tasksRes.tasks) {
    const ref: EntityRef = { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id };
    const key = formatContextPackEntityKey(ref);
    if (ctx.seenKeys.has(key)) continue;
    if (ctx.savedViewKeys !== null && !ctx.savedViewKeys.has(key)) continue;
    if (!evaluateScopeAccess(ctx.principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: task.spaceId, tags: task.tags, trustTier: task.trustTier }, ctx.allSpaces).allowed) {
      continue;
    }
    ctx.seenKeys.add(key);
    const trustTier = task.trustTier ?? "owner_authored";
    const sumOnly = ctx.summaryOnlyKeys.has(key);
    const isExcluded = ctx.excludedKeys.has(key);
    const exclusionField = isExcluded
      ? { excluded: true }
      : !isContextPackTrustAllowed(trustTier, ctx.pack.rules)
        ? { exclusionReason: "excluded_by_trust" as const }
        : {};
    ctx.candidates.push({
      target: ref,
      title: task.taskKey ? `${task.taskKey}: ${task.title}` : task.title,
      spaceId: task.spaceId,
      updatedAt: task.updatedAt,
      tags: task.tags,
      trustTier,
      bodyText: renderTaskBody(task, sumOnly),
      hop: 0,
      summaryOnly: sumOnly,
      ...exclusionField,
    });
  }
}

async function collectOneHopLinkCandidates(ctx: PackCollectContext): Promise<void> {
  if (ctx.pack.rules.includeLinkHops !== 1) return;
  const hop0Accepted = ctx.candidates.filter((c) => !c.excluded && !c.exclusionReason && c.hop === 0);
  for (const parent of hop0Accepted) {
    const outgoing = await ctx.deps.kernel.object.listOutgoingLinks(
      ctx.principal.workspaceId,
      parent.target.entityType,
      parent.target.entityId,
    );
    for (const link of outgoing) {
      if (!link.dstId) continue;
      const dstRef: EntityRef = { entityType: link.dstType, entityId: link.dstId };
      const key = formatContextPackEntityKey(dstRef);
      if (ctx.seenKeys.has(key)) continue;
      if (ctx.effectiveTypes && !ctx.effectiveTypes.some((p) => matchesEntityTypePattern(dstRef.entityType, p))) continue;
      const resolved = await resolveAuthorizedEntity(
        ctx.deps,
        ctx.principal,
        dstRef,
        ctx.allSpaces,
        ctx.summaryOnlyKeys.has(key),
        ctx.pack.rules,
      );
      if (!resolved || (ctx.pack.rules.excludeSystem !== false && resolved.isSystem)) continue;
      ctx.seenKeys.add(key);
      const isEx = ctx.excludedKeys.has(key);
      const trustBlocked = !isContextPackTrustAllowed(resolved.trustTier, ctx.pack.rules);
      ctx.candidates.push(
        toAssembleCandidate(resolved, 1, {
          viaLinkId: link.id,
          summaryOnly: ctx.summaryOnlyKeys.has(key),
          excluded: isEx,
          excludedByTrust: !isEx && trustBlocked,
        }),
      );
    }
  }
}

export async function collectContextPackCandidates(params: {
  readonly deps: ContextPackServiceDeps;
  readonly principal: Principal;
  readonly pack: ContextPack;
  readonly allSpaces: readonly Space[];
  readonly candidateSpaceIds: readonly SpaceId[] | undefined;
  readonly savedViewKeys: ReadonlySet<string> | null;
  readonly budgetTokens: number;
}): Promise<{
  readonly candidates: AssembleContextPackCandidate[];
  readonly unloadedBreakdown: ContextPackBreakdownItem[];
  readonly unloadedOmittedCount: number;
}> {
  const { deps, principal, pack, allSpaces, candidateSpaceIds, savedViewKeys, budgetTokens } = params;
  const scopeFilter = buildScopeFilter(principal, allSpaces);
  const ruleTypes = pack.rules.entityTypes;
  const effectiveTypes =
    ruleTypes && scopeFilter.allowedEntityTypes
      ? intersectEntityTypePatterns(ruleTypes, scopeFilter.allowedEntityTypes)
      : (ruleTypes ?? scopeFilter.allowedEntityTypes);
  const budget = createPackBudgetTracker(pack, budgetTokens);

  const ctx: PackCollectContext = {
    deps,
    principal,
    pack,
    allSpaces,
    candidateSpaceIds,
    savedViewKeys,
    scopeFilter,
    pinnedKeys: new Set(pack.rules.pinnedEntities.map(formatContextPackEntityKey)),
    summaryOnlyKeys: new Set(pack.rules.summaryOnlyEntities.map(formatContextPackEntityKey)),
    excludedKeys: new Set(pack.rules.excludedEntities.map(formatContextPackEntityKey)),
    effectiveTypes,
    seenKeys: new Set<string>(),
    candidates: [],
    unloadedBreakdown: [],
    tryBudget: budget.tryBudget,
    remainingTokens: budget.remainingTokens,
    omittedCount: 0,
  };

  await collectPinnedCandidates(ctx);
  await collectDocumentCandidates(ctx);
  await collectTaskCandidates(ctx);
  await collectOneHopLinkCandidates(ctx);

  return { candidates: ctx.candidates, unloadedBreakdown: ctx.unloadedBreakdown, unloadedOmittedCount: ctx.omittedCount };
}
