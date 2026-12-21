import {
  buildEmbeddingModelKey,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  SEMANTIC_SEARCH_MODES,
  type EntityRef,
  type WorkspaceId,
} from "@inkade/core";
import type { ServerLogger } from "../../logger.ts";
import type { Principal } from "../../types.ts";
import type { OramaIndexService } from "../orama-index-service.ts";
import { embedTextsWithFallback, type LocalEmbeddingProvider } from "./embedding-providers.ts";
import { hydrateOramaFromEntityChunks } from "./index-helpers.ts";
import {
  deduplicateChunksToEntityHits,
  runSemanticOrHybridChunkSearch,
  searchKeywordWithFallback,
} from "./search-exec.ts";
import { formatOramaEntityKey } from "./orama-schema.ts";
import {
  collectFtsChunkHits,
  resolveSearchScopePushdown,
} from "./search-helpers.ts";
import type { ChunkSearchHit, EmbeddingProvider, SearchChunksInput, SemanticSearchKernel } from "./types.ts";

export { deduplicateChunksToEntityHits };

const MAX_INLINE_REQUESTED_ENTITY_INDEX = 10;
const VECTOR_SCAN_PAGE_SIZE = 512;

async function collectAuthorizedVectorKeys(
  kernel: SemanticSearchKernel,
  workspaceId: WorkspaceId,
  filter: Parameters<SemanticSearchKernel["searchRag"]["listEntityChunkVectors"]>[1],
): Promise<{ readonly keys: string[]; readonly dimensions: number | null }> {
  const keySet = new Set<string>();
  let dimensions: number | null = null;
  let afterChunkId: string | undefined;
  for (;;) {
    const page = await kernel.searchRag.listEntityChunkVectors(workspaceId, {
      ...filter,
      limit: VECTOR_SCAN_PAGE_SIZE,
      ...(afterChunkId !== undefined ? { afterChunkId } : {}),
    });
    if (page.length === 0) break;
    for (const row of page) {
      if (dimensions === null) dimensions = row.dimensions;
      keySet.add(formatOramaEntityKey(row.entityType, row.entityId));
    }
    if (page.length < VECTOR_SCAN_PAGE_SIZE) break;
    afterChunkId = page[page.length - 1]?.chunkId;
  }
  return { keys: [...keySet], dimensions };
}

/**
 * Executes fail-closed chunk search via SQL-pushed `searchRag.listEntityChunkVectors` (keyset-paged)
 * and `searchRag.searchFts`, hydrating Orama lazily only for vector/hybrid legs.
 */
export async function executeSqlPushdownChunkSearch(params: {
  readonly kernel: SemanticSearchKernel;
  readonly oramaIndex: OramaIndexService;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly principal: Principal;
  readonly input: SearchChunksInput;
  readonly indexEntity: (wsId: WorkspaceId, target: EntityRef) => Promise<unknown>;
  readonly logger?: ServerLogger | undefined;
}): Promise<readonly ChunkSearchHit[]> {
  const { kernel, oramaIndex, embedder, fallbackProvider, principal, input, indexEntity, logger } = params;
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

  let authScan = await collectAuthorizedVectorKeys(kernel, principal.workspaceId, {
    ...scope.vectorFilter,
    modelKey,
  });
  if (authScan.keys.length === 0) {
    const localKey = buildEmbeddingModelKey(fallbackProvider.providerName, fallbackProvider.model);
    if (localKey !== modelKey) {
      const localScan = await collectAuthorizedVectorKeys(kernel, principal.workspaceId, {
        ...scope.vectorFilter,
        modelKey: localKey,
      });
      if (localScan.keys.length > 0) {
        authScan = localScan;
        modelKey = localKey;
      }
    }
  }

  const authorizedEntityKeys = authScan.keys;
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
    oramaIndex.getActiveDimensionsForModel(principal.workspaceId, modelKey) ??
    DEFAULT_LOCAL_EMBEDDING_DIMENSIONS;

  if (!oramaIndex.isBucketHydrated(principal.workspaceId, modelKey, activeDimensions)) {
    await hydrateOramaFromEntityChunks({
      kernel,
      oramaIndex,
      workspaceId: principal.workspaceId,
      effectiveModelKey: modelKey,
      activeDimensions,
    });
  }

  const queryEmbResult = await embedTextsWithFallback({
    embedder,
    fallbackProvider,
    texts: [input.q],
    logger,
  });
  return runSemanticOrHybridChunkSearch({
    kernel,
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
