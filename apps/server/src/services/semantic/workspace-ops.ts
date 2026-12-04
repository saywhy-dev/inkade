import {
  buildEmbeddingModelKey,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  EMBEDDING_PROVIDER_DEFAULTS,
  isSystemInternalDocument,
  type DocumentRecord,
  type ReindexSearchResult,
  type SearchIndexStatus,
  type WorkspaceId,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { assertAdminPrincipal, getAllWorkspaceSpaces } from "../scope-guard.ts";
import type {
  EmbeddingProvider,
  ReindexProgressState,
  SemanticSearchRepos,
} from "./types.ts";

export async function getWorkspaceSearchIndexStatus(params: {
  readonly repos: SemanticSearchRepos;
  readonly workspaceId: WorkspaceId;
  readonly embedder: EmbeddingProvider;
  readonly pendingJobsCount: number;
  readonly progress: ReindexProgressState | undefined;
}): Promise<SearchIndexStatus> {
  const { repos, workspaceId, embedder, pendingJobsCount, progress } = params;
  const modelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
  const stats = await repos.ragIndexRepo.getEmbeddingIndexStats(workspaceId, modelKey);
  const allDocs = await repos.documentRepo.listDocumentSummaries(workspaceId, {
    includeTrashed: false,
    includeSystem: false,
    limit: null,
  });

  const fallbackDim =
    embedder.providerName === "local"
      ? DEFAULT_LOCAL_EMBEDDING_DIMENSIONS
      : (EMBEDDING_PROVIDER_DEFAULTS[embedder.providerName]?.dimensions ??
          DEFAULT_LOCAL_EMBEDDING_DIMENSIONS);

  return {
    provider: embedder.providerName,
    model: embedder.model,
    modelKey,
    dimensions: stats.dimensions ?? fallbackDim,
    totalDocuments: allDocs.length,
    indexedDocuments: stats.indexedDocuments,
    totalChunks: stats.totalChunks,
    indexedChunks: stats.indexedChunks,
    pendingJobs: pendingJobsCount,
    lastIndexedAt: stats.lastIndexedAt,
    reindexing: {
      ...(progress ?? {
        active: false,
        processedDocs: 0,
        totalDocs: 0,
        processedChunks: 0,
      }),
    },
  };
}

export async function reindexWorkspaceDocuments(params: {
  readonly repos: SemanticSearchRepos;
  readonly principal: Principal;
  readonly embedder: EmbeddingProvider;
  readonly reindexProgress: Map<WorkspaceId, ReindexProgressState>;
  readonly indexDoc: (
    doc: DocumentRecord,
  ) => Promise<{ readonly skipped: boolean; readonly chunksCount: number }>;
}): Promise<ReindexSearchResult> {
  const { repos, principal, embedder, reindexProgress, indexDoc } = params;
  const allSpaces = await getAllWorkspaceSpaces(repos.spaceRepo, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);

  const docs = await repos.documentRepo.listDocumentSummaries(principal.workspaceId, {
    includeTrashed: false,
    includeSystem: false,
    limit: null,
  });
  const visibleDocs = docs.filter((d) => !isSystemInternalDocument(d));

  const progress: ReindexProgressState = {
    active: true,
    processedDocs: 0,
    totalDocs: visibleDocs.length,
    processedChunks: 0,
  };
  reindexProgress.set(principal.workspaceId, progress);

  let indexedCount = 0;
  let skippedCount = 0;
  try {
    for (const docSummary of visibleDocs) {
      const doc = await repos.documentRepo.getDocumentById(principal.workspaceId, docSummary.id);
      if (!doc) continue;
      const res = await indexDoc(doc);
      if (res.skipped) skippedCount++;
      else indexedCount++;
      progress.processedDocs += 1;
      progress.processedChunks += res.chunksCount;
    }
  } finally {
    progress.active = false;
  }

  return {
    indexedCount,
    skippedCount,
    provider: embedder.providerName,
    model: embedder.model,
  };
}
