import {
  asOutlineNodeId,
  CORE_ENTITY_TYPES,
  intersectEntityTypePatterns,
  type ContentTrustTier,
  type DocumentId,
  type DocumentKind,
  type EntityChunkRecord,
  type OpenEntityType,
  type SpaceId,
} from "@inkade/core";
import type { EntityChunkVectorRow, ListEntityChunkVectorsFilter } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { assertScope, buildScopeFilter, getAllWorkspaceSpaces } from "../scope-guard.ts";
import { formatOramaEntityKey } from "./orama-schema.ts";
import type { ChunkSearchHit, SearchChunksInput, SemanticSearchKernel } from "./types.ts";

export interface FtsChunkEntry {
  readonly key: string;
  readonly chunkHit: ChunkSearchHit;
}

export interface ResolvedSqlSearchScope {
  readonly isEmpty: boolean;
  readonly searchSpaceIds: readonly SpaceId[] | undefined;
  readonly vectorFilter: ListEntityChunkVectorsFilter;
  readonly allowedEntityTypes: ReturnType<typeof buildScopeFilter>["allowedEntityTypes"];
  readonly tagAllowlist: readonly string[] | undefined;
  readonly effectiveTrustTiers: readonly ContentTrustTier[] | undefined;
}

function intersectTrustTiers(
  scopeTiers: readonly ContentTrustTier[] | undefined,
  inputTiers: readonly ContentTrustTier[] | undefined,
): ContentTrustTier[] | undefined {
  if (scopeTiers === undefined) return inputTiers ? [...inputTiers] : undefined;
  if (inputTiers === undefined) return [...scopeTiers];
  const inputSet = new Set<ContentTrustTier>(inputTiers);
  return scopeTiers.filter((tier) => inputSet.has(tier));
}

/**
 * Translates caller `TokenScope` + search filters into fail-closed SQL pushdown predicates
 * without ever materializing full workspace document ID arrays in memory.
 */
export async function resolveSearchScopePushdown(
  kernel: SemanticSearchKernel,
  principal: Principal,
  input: {
    readonly spaceId?: SpaceId | undefined;
    readonly projectId?: SearchChunksInput["projectId"] | undefined;
    readonly entityType?: OpenEntityType | undefined;
    readonly kind?: DocumentKind | undefined;
    readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
    readonly tag?: string | undefined;
    readonly entityIds?: readonly string[] | undefined;
    readonly documentIds?: readonly DocumentId[] | undefined;
  },
): Promise<ResolvedSqlSearchScope> {
  const allSpaces = await getAllWorkspaceSpaces(kernel.workspaceAuth, principal.workspaceId);

  if (input.spaceId) {
    assertScope(
      principal.scope,
      "read",
      { entityType: "space", spaceId: input.spaceId },
      allSpaces,
    );
  }

  const baseFilter = buildScopeFilter(principal, allSpaces);
  if (baseFilter.isEmpty) {
    return {
      isEmpty: true,
      searchSpaceIds: [],
      vectorFilter: {},
      allowedEntityTypes: baseFilter.allowedEntityTypes,
      tagAllowlist: baseFilter.tagAllowlist,
      effectiveTrustTiers: [],
    };
  }

  if (input.entityType && baseFilter.allowedEntityTypes) {
    const intersection = intersectEntityTypePatterns(
      [input.entityType],
      baseFilter.allowedEntityTypes,
    );
    if (intersection.length === 0) {
      return {
        isEmpty: true,
        searchSpaceIds: [],
        vectorFilter: {},
        allowedEntityTypes: baseFilter.allowedEntityTypes,
        tagAllowlist: baseFilter.tagAllowlist,
        effectiveTrustTiers: [],
      };
    }
  }

  const requestedIds = input.entityIds ?? input.documentIds;
  if (requestedIds && requestedIds.length === 0) {
    return {
      isEmpty: true,
      searchSpaceIds: [],
      vectorFilter: {},
      allowedEntityTypes: baseFilter.allowedEntityTypes,
      tagAllowlist: baseFilter.tagAllowlist,
      effectiveTrustTiers: [],
    };
  }

  const searchSpaceIds = input.spaceId ? [input.spaceId] : baseFilter.spaceIds;
  if (searchSpaceIds && searchSpaceIds.length === 0) {
    return {
      isEmpty: true,
      searchSpaceIds: [],
      vectorFilter: {},
      allowedEntityTypes: baseFilter.allowedEntityTypes,
      tagAllowlist: baseFilter.tagAllowlist,
      effectiveTrustTiers: [],
    };
  }

  const effectiveTrustTiers = intersectTrustTiers(
    baseFilter.allowedTrustTiers,
    input.allowedTrustTiers,
  );
  if (effectiveTrustTiers !== undefined && effectiveTrustTiers.length === 0) {
    return {
      isEmpty: true,
      searchSpaceIds: [],
      vectorFilter: {},
      allowedEntityTypes: baseFilter.allowedEntityTypes,
      tagAllowlist: baseFilter.tagAllowlist,
      effectiveTrustTiers,
    };
  }

  const vectorFilter: ListEntityChunkVectorsFilter = {
    ...(searchSpaceIds !== undefined ? { spaceIds: searchSpaceIds } : {}),
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    ...(input.entityType !== undefined ? { entityTypes: [input.entityType] } : {}),
    ...(baseFilter.allowedEntityTypes !== undefined
      ? { allowedEntityTypes: baseFilter.allowedEntityTypes }
      : {}),
    ...(effectiveTrustTiers !== undefined ? { allowedTrustTiers: effectiveTrustTiers } : {}),
    ...(baseFilter.tagAllowlist !== undefined ? { tagAllowlist: baseFilter.tagAllowlist } : {}),
    ...(input.tag !== undefined ? { tag: input.tag } : {}),
    ...(requestedIds !== undefined ? { entityIds: requestedIds } : {}),
    includeSystem: false,
  };

  return {
    isEmpty: false,
    searchSpaceIds,
    vectorFilter,
    allowedEntityTypes: baseFilter.allowedEntityTypes,
    tagAllowlist: baseFilter.tagAllowlist,
    effectiveTrustTiers,
  };
}

export async function collectFtsChunkHits(params: {
  readonly kernel: SemanticSearchKernel;
  readonly principal: Principal;
  readonly input: SearchChunksInput;
  readonly scope: ResolvedSqlSearchScope;
  readonly authorizedEntityKeys: ReadonlySet<string>;
}): Promise<FtsChunkEntry[]> {
  const { kernel, principal, input, scope, authorizedEntityKeys } = params;
  const requestedIds = input.entityIds ?? input.documentIds;
  const requestedIdSet = requestedIds ? new Set<string>(requestedIds) : null;

  const ftsHits = await kernel.searchRag.searchFts(principal.workspaceId, input.q, {
    spaceIds: scope.searchSpaceIds,
    projectId: input.projectId,
    entityType: input.entityType,
    allowedEntityTypes: scope.allowedEntityTypes,
    entitySubtype: input.kind,
    tag: input.tag,
    tagAllowlist: scope.tagAllowlist,
    allowedTrustTiers: scope.effectiveTrustTiers,
    includeSystem: false,
    limit: Math.min(Math.max(input.limit * 4, 40), 100),
  });

  const eligibleHits = ftsHits.filter((hit) => {
    if (requestedIdSet && !requestedIdSet.has(hit.entityId)) return false;
    return authorizedEntityKeys.has(formatOramaEntityKey(hit.entityType, hit.entityId));
  });
  if (eligibleHits.length === 0) return [];

  const hitIdsByType = new Map<OpenEntityType, Set<string>>();
  for (const hit of eligibleHits) {
    let ids = hitIdsByType.get(hit.entityType);
    if (!ids) {
      ids = new Set<string>();
      hitIdsByType.set(hit.entityType, ids);
    }
    ids.add(hit.entityId);
  }

  const chunksByEntityKey = new Map<string, EntityChunkRecord[]>();
  for (const [entityType, ids] of hitIdsByType) {
    const entityChunks = await kernel.searchRag.listEntityChunks(principal.workspaceId, {
      entityType,
      entityIds: [...ids],
      spaceIds: scope.searchSpaceIds,
      allowedEntityTypes: scope.allowedEntityTypes,
      allowedTrustTiers: scope.effectiveTrustTiers,
      tagAllowlist: scope.tagAllowlist,
      includeSystem: false,
    });
    for (const chunk of entityChunks) {
      const key = formatOramaEntityKey(chunk.entityType, chunk.entityId);
      const list = chunksByEntityKey.get(key) ?? [];
      list.push(chunk);
      chunksByEntityKey.set(key, list);
    }
  }

  const ftsEntries: FtsChunkEntry[] = [];
  const seenChunkKeys = new Set<string>();
  for (const hit of eligibleHits) {
    const entityKey = formatOramaEntityKey(hit.entityType, hit.entityId);
    const entityChunks = chunksByEntityKey.get(entityKey) ?? [];
    const matchedChunk =
      (hit.nodeId
        ? entityChunks.find(
            (c) => c.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode && c.entityId === hit.nodeId,
          )
        : undefined) ?? entityChunks[0];
    if (!matchedChunk || seenChunkKeys.has(matchedChunk.id)) continue;
    seenChunkKeys.add(matchedChunk.id);
    ftsEntries.push({
      key: matchedChunk.id,
      chunkHit: {
        chunkId: matchedChunk.id,
        entityType: hit.entityType,
        entityId: hit.entityId,
        scopeRootType: matchedChunk.scopeRootType,
        scopeRootId: matchedChunk.scopeRootId,
        documentId: hit.documentId,
        projectId: hit.projectId ?? null,
        spaceId: hit.spaceId,
        kind: hit.kind ?? null,
        trustTier: hit.trustTier ?? matchedChunk.trustTier,
        title: hit.title,
        headingPath: matchedChunk.headingPath,
        nodeId:
          hit.nodeId ??
          (matchedChunk.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode
            ? asOutlineNodeId(matchedChunk.entityId)
            : null),
        snippet: hit.snippet || matchedChunk.snippet || hit.title,
        contentText: matchedChunk.contentText,
        tags: hit.tags,
        score: hit.score,
        keywordScore: hit.score,
        matchSource: "keyword",
        updatedAt: hit.updatedAt,
      },
    });
  }
  return ftsEntries;
}

export function extractAuthorizedKeysFromVectors(
  rows: readonly EntityChunkVectorRow[],
): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    seen.add(formatOramaEntityKey(row.entityType, row.entityId));
  }
  return [...seen];
}
