import {
  asContextPackId,
  contextPackRulesSchema,
  CORE_ENTITY_TYPES,
  countBpeTokens,
  formatContextPackEntityKey,
  getTokenCountingMode,
  isContextPackTrustAllowed,
  resolveAllowedSpaceIds,
  type AdhocContextPackRender,
  type ContextPack,
  type ContextPackRules,
  type EntityRef,
  type EntityType,
  type ParsedRenderAdhocContextPackInput,
  type Space,
  type SpaceId,
} from "@inkade/core";
import {
  assembleContextPack,
  type AssembleContextPackCandidate,
} from "../../lib/context-pack-assembler.ts";
import { collectSpaceSubtreeIds } from "../../lib/space-tree-utils.ts";
import type { Principal } from "../../types.ts";
import { collectContextPackCandidates } from "./collect.ts";
import { resolveAuthorizedEntity, toAssembleCandidate } from "./entity-resolver.ts";
import type { ContextPackServiceDeps } from "./types.ts";

const ADHOC_PACK_NAME = "Ad-hoc context";
const ADHOC_PACK_SLUG = "adhoc";
const ADHOC_PACK_HEADER = `# Context Pack: ${ADHOC_PACK_NAME}\nURI: inkade://pack/${ADHOC_PACK_SLUG}\n`;

interface AdhocCandidates {
  readonly candidates: AssembleContextPackCandidate[];
  readonly omittedCount: number;
}

type AdhocTrustRules = Pick<ContextPackRules, "allowedTrustTiers">;

function resolveSelectionRefs(input: ParsedRenderAdhocContextPackInput): EntityRef[] {
  const refs: EntityRef[] = [
    ...(input.entityRefs ?? []),
    ...(input.entityIds ?? []).map((entityId) => ({ entityType: "document" as const, entityId })),
    ...(input.documentIds ?? []).map((entityId) => ({ entityType: "document" as const, entityId })),
    ...(input.projectIds ?? []).map((entityId) => ({ entityType: "project" as const, entityId })),
  ];
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = formatContextPackEntityKey(ref);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function collectSelectedCandidates(
  deps: ContextPackServiceDeps,
  principal: Principal,
  refs: readonly EntityRef[],
  allSpaces: readonly Space[],
  trustRules: AdhocTrustRules,
  selectedSpaces: ReadonlySet<SpaceId> | null,
): Promise<AdhocCandidates> {
  const candidates: AssembleContextPackCandidate[] = [];
  let omittedCount = 0;
  for (const ref of refs) {
    const resolved = await resolveAuthorizedEntity(deps, principal, ref, allSpaces, false, trustRules);
    if (
      !resolved ||
      (selectedSpaces !== null && !selectedSpaces.has(resolved.spaceId)) ||
      !isContextPackTrustAllowed(resolved.trustTier, trustRules)
    ) {
      omittedCount += 1;
      continue;
    }
    candidates.push(toAssembleCandidate(resolved, 0, { explicitPinned: true }));
  }
  return { candidates, omittedCount };
}

async function collectAdhocTaskCandidates(
  deps: ContextPackServiceDeps,
  principal: Principal,
  pack: ContextPack,
  allSpaces: readonly Space[],
  candidateSpaceIds: readonly SpaceId[] | undefined,
): Promise<AdhocCandidates> {
  const collected = await collectContextPackCandidates({
    deps, principal, allSpaces, candidateSpaceIds, savedViewKeys: null, budgetTokens: pack.maxTokens,
    pack: { ...pack, rules: { ...pack.rules, entityTypes: ["task"] } },
  });
  return {
    candidates: collected.candidates.filter((candidate) => candidate.target.entityType === CORE_ENTITY_TYPES.byKey.Task),
    omittedCount: collected.unloadedOmittedCount,
  };
}

async function collectAdhocHighlightCandidates(
  deps: ContextPackServiceDeps,
  principal: Principal,
  documents: readonly AssembleContextPackCandidate[],
  allSpaces: readonly Space[],
  trustRules: AdhocTrustRules,
  selectedSpaces: ReadonlySet<SpaceId> | null,
): Promise<AdhocCandidates> {
  const candidates: AssembleContextPackCandidate[] = [];
  let omittedCount = 0;
  for (const document of documents) {
    const comments = await deps.kernel.object.listCommentsByTarget(
      principal.workspaceId,
      document.target,
    );
    for (const comment of comments) {
      if (comment.deletedAt !== null) continue;
      const ref: EntityRef = { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, entityId: comment.id };
      const resolved = await resolveAuthorizedEntity(deps, principal, ref, allSpaces, false, trustRules);
      if (
        !resolved ||
        (selectedSpaces !== null && !selectedSpaces.has(resolved.spaceId)) ||
        !isContextPackTrustAllowed(resolved.trustTier, trustRules)
      ) {
        omittedCount += 1;
        continue;
      }
      candidates.push(toAssembleCandidate(resolved, 0, { explicitPinned: true }));
    }
  }
  return { candidates, omittedCount };
}

/**
 * Renders an ephemeral context export without creating a persisted pack. Every selected entity
 * still passes `resolveAuthorizedEntity` (space, tags, trust tier, entity type) and the shared
 * scope pushdown used by saved packs; failures are counted, never surfaced in the markdown.
 */
export async function renderAdhocContextPack(
  deps: ContextPackServiceDeps,
  principal: Principal,
  input: ParsedRenderAdhocContextPackInput,
  allSpaces: readonly Space[],
): Promise<AdhocContextPackRender> {
  const refs = resolveSelectionRefs(input);
  const trustRules = { allowedTrustTiers: contextPackRulesSchema.parse({}).allowedTrustTiers };
  const rules: ContextPackRules = {
    ...contextPackRulesSchema.parse({}),
    ...(input.spaceIds ? { spaceIds: input.spaceIds } : {}),
    ...(input.tags ? { tags: input.tags } : {}),
    includeRecentComments: input.includeHighlights,
  };
  const pack: ContextPack = {
    id: asContextPackId("pack_adhoc_render"),
    workspaceId: principal.workspaceId,
    slug: ADHOC_PACK_SLUG,
    name: ADHOC_PACK_NAME,
    description: "",
    rules,
    maxTokens: input.maxTokens,
    createdAt: "",
    updatedAt: "",
  };
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const selectedSpaces = input.spaceIds ? collectSpaceSubtreeIds(input.spaceIds, allSpaces) : null;
  const candidateSpaceIds =
    allowedSpaces === "*"
      ? selectedSpaces
        ? [...selectedSpaces]
        : undefined
      : selectedSpaces
        ? [...selectedSpaces].filter((id) => allowedSpaces.has(id))
        : [...allowedSpaces];

  const candidates: AssembleContextPackCandidate[] = [];
  let omittedCount = 0;
  if (refs.length > 0) {
    const selected = await collectSelectedCandidates(
      deps, principal, refs, allSpaces, trustRules, selectedSpaces,
    );
    candidates.push(...selected.candidates);
    omittedCount += selected.omittedCount;
    if (input.includeTasks) {
      const tasks = await collectAdhocTaskCandidates(
        deps, principal, pack, allSpaces, candidateSpaceIds,
      );
      candidates.push(...tasks.candidates);
      omittedCount += tasks.omittedCount;
    }
  } else {
    const collected = await collectContextPackCandidates({
      deps, principal, allSpaces, candidateSpaceIds, savedViewKeys: null, budgetTokens: input.maxTokens,
      pack: {
        ...pack,
        rules: {
          ...rules,
          ...(input.includeTasks ? { entityTypes: ["document", "task"] satisfies EntityType[] } : {}),
        },
      },
    });
    candidates.push(...collected.candidates);
    omittedCount += collected.unloadedOmittedCount;
  }
  if (input.includeHighlights) {
    const highlights = await collectAdhocHighlightCandidates(
      deps, principal, candidates.filter((c) => c.target.entityType === CORE_ENTITY_TYPES.byKey.Document),
      allSpaces, trustRules, selectedSpaces,
    );
    candidates.push(...highlights.candidates);
    omittedCount += highlights.omittedCount;
  }

  const deduped = [...new Map(candidates.map((c) => [formatContextPackEntityKey(c.target), c])).values()];
  const rendered = assembleContextPack({
    pack: { ...pack, rules: { ...rules, pinnedEntities: [] } },
    candidates: deduped,
  });
  const markdown = rendered.renderedMarkdown.startsWith(ADHOC_PACK_HEADER)
    ? rendered.renderedMarkdown.slice(ADHOC_PACK_HEADER.length).trim()
    : rendered.renderedMarkdown.trim();
  const included = rendered.items;
  const countByType = (type: EntityType): number =>
    included.filter((item) => item.target.entityType === type).length;

  return {
    markdown,
    totalTokens: countBpeTokens(markdown),
    budgetTokens: rendered.budgetTokens,
    tokenCountingMode: getTokenCountingMode(),
    truncated: rendered.truncated || omittedCount > 0 || rendered.omittedCount > 0,
    includedCount: included.length,
    omittedCount: omittedCount + rendered.omittedCount,
    promptPreset: input.promptPreset,
    scopeSummary: {
      spaceCount: new Set(included.map((item) => item.spaceId)).size,
      documentCount: countByType("document"),
      taskCount: countByType("task"),
      highlightCount: countByType("entity_comment"),
    },
  };
}
