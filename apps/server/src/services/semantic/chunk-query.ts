import {
  buildEmbeddingModelKey,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  SEMANTIC_SEARCH_MODES,
  type EntityRef,
  type WorkspaceId,
} from "@inkade/core";
import type { ServerLogger } from "../../logger.ts";
import type { Principal } from "../../types.ts";
import type { CompactVectorIndex } from "./compact-vector-index.ts";
import { embedTextsWithFallback, type LocalEmbeddingProvider } from "./embedding-providers.ts";
import { hydrateVectorIndexFromEntityChunks } from "./index-helpers.ts";
import {
  deduplicateChunksToEntityHits,
  runSemanticOrHybridChunkSearch,
  searchKeywordWithFallback,
} from "./search-exec.ts";
import {
  collectFtsChunkHits,
  resolveSearchScopePushdown,
} from "./search-helpers.ts";
import type { ChunkSearchHit, EmbeddingProvider, SearchChunksInput, SemanticSearchKernel } from "./types.ts";

export { deduplicateChunksToEntityHits };

const MAX_INLINE_REQUESTED_ENTITY_INDEX = 10;

/**
 * Executes fail-closed chunk search via SQL-pushed `searchRag.listAuthorizedVectorEntityKeys`
 * (zero `vector_blob` decoding) and `searchRag.searchFts`, hydrating `CompactVectorIndex` lazily
 * or falling back to keyset-paged SQLite `Float32Array` scan when degraded over budget.
 */
export async function executeSqlPushdownChunkSearch(params: {
  readonly kernel: SemanticSearchKernel;
  readonly vectorIndex: CompactVectorIndex;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly principal: Principal;
  readonly input: SearchChunksInput;
  readonly indexEntity: (wsId: WorkspaceId, target: EntityRef) => Promise<unknown>;
  readonly logger?: ServerLogger | undefined;
}): Promise<readonly ChunkSearchHit[]> {
  const { kernel, vectorIndex, embedder, fallbackProvider, principal, input, indexEntity, logger } = params;
  const scope = await resolveSearchScopePushdown(kernel, principal, input);
  if (scope.isEmpty) {
    return [];
  }

  let modelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
  const explicitIds = input.entityIds ?? input.documentIds;
  const explicitType = input.entityType ?? (input.documentIds ? "document" : undefined);
  if (explicitIds && explicitIds.length > 0 && explicitType) {
    const existingChunks = await kernel.searchRag.listEntityChunks(principal.workspaceId, {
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

  let authScan = await kernel.searchRag.listAuthorizedVectorEntityKeys(principal.workspaceId, {
    ...scope.vectorFilter,
    ...(scope.kind !== undefined ? { kind: scope.kind } : {}),
    modelKey,
  });
  if (authScan.entityKeys.length === 0) {
    const localKey = buildEmbeddingModelKey(fallbackProvider.providerName, fallbackProvider.model);
    if (localKey !== modelKey) {
      const localScan = await kernel.searchRag.listAuthorizedVectorEntityKeys(principal.workspaceId, {
        ...scope.vectorFilter,
        ...(scope.kind !== undefined ? { kind: scope.kind } : {}),
        modelKey: localKey,
      });
      if (localScan.entityKeys.length > 0) {
        authScan = localScan;
        modelKey = localKey;
      }
    }
  }

  const authorizedEntityKeys = authScan.entityKeys;
  const authorizedEntityKeySet = new Set(authorizedEntityKeys);
  const ftsEntries =
    input.mode === SEMANTIC_SEARCH_MODES.byKey.Keyword || input.mode === SEMANTIC_SEARCH_MODES.byKey.Hybrid
      ? await collectFtsChunkHits({
          kernel,
          principal,
          input,
          scope,
          authorizedEntityKeys: authorizedEntityKeySet,
        })
      : [];

  if (input.mode === SEMANTIC_SEARCH_MODES.byKey.Keyword) {
    return searchKeywordWithFallback({
      input,
      ftsEntries,
    });
  }

  if (authorizedEntityKeys.length === 0) {
    return [];
  }

  const activeDimensions =
    authScan.dimensions ??
    vectorIndex.getActiveDimensionsForModel(principal.workspaceId, modelKey) ??
    DEFAULT_LOCAL_EMBEDDING_DIMENSIONS;

  let useSqliteFallback = vectorIndex.isOverBudgetDegraded(
    principal.workspaceId,
    modelKey,
    activeDimensions,
  );
  if (!useSqliteFallback && !vectorIndex.isBucketHydrated(principal.workspaceId, modelKey, activeDimensions)) {
    const hydrated = await hydrateVectorIndexFromEntityChunks({
      kernel,
      vectorIndex,
      workspaceId: principal.workspaceId,
      effectiveModelKey: modelKey,
      activeDimensions,
    });
    if (!hydrated) {
      useSqliteFallback = true;
    }
  }

  const queryEmbResult = await embedTextsWithFallback({
    embedder,
    fallbackProvider,
    texts: [input.q],
    logger,
  });
  return runSemanticOrHybridChunkSearch({
    kernel,
    vectorIndex,
    principal,
    input,
    modelKey,
    dimensions: activeDimensions,
    authorizedEntityKeys,
    searchSpaceIds: scope.searchSpaceIds,
    vectorFilter: scope.vectorFilter,
    ftsEntries,
    queryVector: queryEmbResult.vectors[0] ?? [],
    queryModelKey: queryEmbResult.modelKey,
    useSqliteFallback,
  });
}
