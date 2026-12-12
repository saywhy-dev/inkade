import {
  buildEmbeddingModelKey,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  type EntityChunkRecord,
  type EntityRef,
  type WorkspaceId,
} from "@inkade/core";
import type { ServerLogger } from "../../logger.ts";
import type { Principal } from "../../types.ts";
import type { OramaIndexService } from "../orama-index-service.ts";
import { embedTextsWithFallback, type LocalEmbeddingProvider } from "./embedding-providers.ts";
import { hydrateOramaFromEntityChunks } from "./index-helpers.ts";
import { formatOramaEntityKey } from "./orama-schema.ts";
import {
  deduplicateChunksToEntityHits,
  runSemanticOrHybridChunkSearch,
  searchKeywordWithFallback,
} from "./search-exec.ts";
import {
  collectFtsChunkHits,
  extractAuthorizedKeysFromVectors,
  resolveSearchScopePushdown,
} from "./search-helpers.ts";
import type { ChunkSearchHit, EmbeddingProvider, SearchChunksInput, SemanticSearchRepos } from "./types.ts";

export { deduplicateChunksToEntityHits };

const MAX_INLINE_REQUESTED_ENTITY_INDEX = 10;

/**
 * Executes fail-closed chunk search via SQL-pushed `ragIndexRepo.listEntityChunkVectors` and
 * `SearchFtsRepo.searchFts`, hydrating Orama lazily without materializing full workspace doc IDs.
 */
export async function executeSqlPushdownChunkSearch(params: {
  readonly repos: SemanticSearchRepos;
  readonly oramaIndex: OramaIndexService;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly principal: Principal;
  readonly input: SearchChunksInput;
  readonly indexEntity: (wsId: WorkspaceId, target: EntityRef) => Promise<unknown>;
  readonly logger?: ServerLogger | undefined;
}): Promise<readonly ChunkSearchHit[]> {
  const { repos, oramaIndex, embedder, fallbackProvider, principal, input, indexEntity, logger } = params;
  const scope = await resolveSearchScopePushdown(repos, principal, input);
  if (scope.isEmpty) {
    return [];
  }

  let modelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
  const explicitIds = input.entityIds ?? input.documentIds;
  const explicitType = input.entityType ?? (input.documentIds ? "document" : undefined);
  if (explicitIds && explicitIds.length > 0 && explicitType) {
    const existingChunks = await repos.ragIndexRepo.listEntityChunks(principal.workspaceId, {
      entityType: explicitType,
      entityIds: explicitIds,
      includeSystem: false,
    });
    const existingIds = new Set(existingChunks.map((c) => c.entityId));
    const missingIds = explicitIds.filter((id) => !existingIds.has(id));
    for (const id of missingIds.slice(0, MAX_INLINE_REQUESTED_ENTITY_INDEX)) {
      await indexEntity(principal.workspaceId, { entityType: explicitType, entityId: id });
    }
  }

  let sqlVectors = await repos.ragIndexRepo.listEntityChunkVectors(principal.workspaceId, {
    ...scope.vectorFilter,
    modelKey,
  });
  if (sqlVectors.length === 0) {
    const localKey = buildEmbeddingModelKey(fallbackProvider.providerName, fallbackProvider.model);
    if (localKey !== modelKey) {
      const localVectors = await repos.ragIndexRepo.listEntityChunkVectors(principal.workspaceId, {
        ...scope.vectorFilter,
        modelKey: localKey,
      });
      if (localVectors.length > 0) {
        sqlVectors = localVectors;
        modelKey = localKey;
      }
    }
  }

  const authorizedEntityKeys = extractAuthorizedKeysFromVectors(sqlVectors);
  const activeDimensions =
    sqlVectors[0]?.dimensions ??
    oramaIndex.getActiveDimensionsForModel(principal.workspaceId, modelKey) ??
    DEFAULT_LOCAL_EMBEDDING_DIMENSIONS;

  if (!oramaIndex.isBucketHydrated(principal.workspaceId, modelKey, activeDimensions)) {
    await hydrateOramaFromEntityChunks({
      repos,
      oramaIndex,
      workspaceId: principal.workspaceId,
      effectiveModelKey: modelKey,
      activeDimensions,
    });
  }

  const authorizedEntityKeySet = new Set(authorizedEntityKeys);
  const sqlChunks =
    authorizedEntityKeys.length > 0 && (input.mode === "keyword" || input.mode === "hybrid")
      ? await repos.ragIndexRepo.listEntityChunks(principal.workspaceId, {
          entityType: input.entityType,
          entityIds: explicitIds,
          spaceIds: scope.searchSpaceIds,
          allowedEntityTypes: scope.allowedEntityTypes,
          allowedTrustTiers: scope.effectiveTrustTiers,
          tagAllowlist: scope.tagAllowlist,
          includeSystem: false,
        })
      : [];

  const chunksByEntityKey = new Map<string, EntityChunkRecord[]>();
  for (const c of sqlChunks) {
    const key = formatOramaEntityKey(c.entityType, c.entityId);
    const list = chunksByEntityKey.get(key) ?? [];
    list.push(c);
    chunksByEntityKey.set(key, list);
  }

  const ftsEntries =
    input.mode === "keyword" || input.mode === "hybrid"
      ? await collectFtsChunkHits({
          repos,
          principal,
          input,
          scope,
          authorizedEntityKeys: authorizedEntityKeySet,
          chunksByEntityKey,
        })
      : [];

  if (input.mode === "keyword") {
    return searchKeywordWithFallback({
      oramaIndex,
      principal,
      input,
      modelKey,
      dimensions: activeDimensions,
      authorizedEntityKeys,
      searchSpaceIds: scope.searchSpaceIds,
      ftsEntries,
    });
  }

  if (authorizedEntityKeys.length === 0) {
    return [];
  }

  const queryEmbResult = await embedTextsWithFallback({
    embedder,
    fallbackProvider,
    texts: [input.q],
    logger,
  });
  return runSemanticOrHybridChunkSearch({
    oramaIndex,
    principal,
    input,
    modelKey,
    dimensions: activeDimensions,
    authorizedEntityKeys,
    searchSpaceIds: scope.searchSpaceIds,
    ftsEntries,
    queryVector: queryEmbResult.vectors[0] ?? [],
    queryModelKey: queryEmbResult.modelKey,
  });
}
