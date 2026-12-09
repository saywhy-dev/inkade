import {
  buildEmbeddingModelKey,
  chunkDocumentContent,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  isSystemInternalDocument,
  type ChunkEmbeddingRecord,
  type DocumentChunkId,
  type DocumentChunkRecord,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type OutlineNode,
  type WorkspaceId,
} from "@inkade/core";
import { averageVectors } from "../../lib/rag.ts";
import type { ServerLogger } from "../../logger.ts";
import type { OramaChunkEntry, OramaIndexService } from "../orama-index-service.ts";
import type { CentroidLruCache } from "./centroid-cache.ts";
import { embedTextsWithFallback, type LocalEmbeddingProvider } from "./embedding-providers.ts";
import type { EmbeddingProvider, SemanticSearchRepos } from "./types.ts";

async function resolveMissingChunkEmbeddings(params: {
  readonly repos: SemanticSearchRepos;
  readonly doc: DocumentRecord;
  readonly persistedChunks: readonly DocumentChunkRecord[];
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly preferredModelKey: string;
  readonly logger?: ServerLogger | undefined;
}): Promise<{
  readonly effectiveModelKey: string;
  readonly changedEmbeddings: boolean;
  readonly embByChunkId: Map<DocumentChunkId, ChunkEmbeddingRecord>;
}> {
  const { repos, doc, persistedChunks, embedder, fallbackProvider, preferredModelKey, logger } = params;
  const existingChunkEmbeddings = await repos.ragIndexRepo.listChunkEmbeddings(
    doc.workspaceId,
    preferredModelKey,
    { docIds: [doc.id] },
  );
  const embByChunkId = new Map<DocumentChunkId, ChunkEmbeddingRecord>(
    existingChunkEmbeddings.map((e) => [e.chunkId, e]),
  );

  const missingChunks = persistedChunks.filter((c) => {
    const existing = embByChunkId.get(c.id);
    return !existing || existing.vector.length === 0;
  });
  if (missingChunks.length === 0) {
    return { effectiveModelKey: preferredModelKey, changedEmbeddings: false, embByChunkId };
  }

  const embedded = await embedTextsWithFallback({
    embedder,
    fallbackProvider,
    texts: missingChunks.map((c) => c.contentText),
    logger,
  });
  const effectiveModelKey = embedded.modelKey;

  const toStore = missingChunks.map((chunk, idx) => {
    const vector = embedded.vectors[idx] ?? [];
    return { chunkId: chunk.id, modelKey: effectiveModelKey, dimensions: vector.length, vector };
  });
  await repos.ragIndexRepo.upsertChunkEmbeddings(doc.workspaceId, toStore);

  if (effectiveModelKey === preferredModelKey) {
    for (const item of toStore) {
      embByChunkId.set(item.chunkId, {
        ...item,
        workspaceId: doc.workspaceId,
        updatedAt: doc.updatedAt,
      });
    }
    return { effectiveModelKey, changedEmbeddings: true, embByChunkId };
  }

  const fallbackList = await repos.ragIndexRepo.listChunkEmbeddings(
    doc.workspaceId,
    effectiveModelKey,
    { docIds: [doc.id] },
  );
  embByChunkId.clear();
  for (const item of fallbackList) {
    embByChunkId.set(item.chunkId, item);
  }

  const missingUnderFallback = persistedChunks.filter((c) => !embByChunkId.has(c.id));
  if (missingUnderFallback.length > 0) {
    const fallbackVecs = await fallbackProvider.embedMany(
      missingUnderFallback.map((c) => c.contentText),
    );
    const extraStore = missingUnderFallback.map((c, idx) => ({
      chunkId: c.id,
      modelKey: effectiveModelKey,
      dimensions: (fallbackVecs[idx] ?? []).length,
      vector: fallbackVecs[idx] ?? [],
    }));
    await repos.ragIndexRepo.upsertChunkEmbeddings(doc.workspaceId, extraStore);
    for (const item of extraStore) {
      embByChunkId.set(item.chunkId, {
        ...item,
        workspaceId: doc.workspaceId,
        updatedAt: doc.updatedAt,
      });
    }
  }

  return { effectiveModelKey, changedEmbeddings: true, embByChunkId };
}

export async function indexSingleDocument(params: {
  readonly repos: SemanticSearchRepos;
  readonly oramaIndex: OramaIndexService;
  readonly centroidCache: CentroidLruCache;
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly doc: DocumentRecord;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly logger?: ServerLogger | undefined;
}): Promise<{ readonly skipped: boolean; readonly chunksCount: number }> {
  const { repos, oramaIndex, centroidCache, embedder, fallbackProvider, doc, outlineNodes, logger } = params;
  if (doc.trashedAt !== null || isSystemInternalDocument(doc)) {
    await repos.ragIndexRepo.deleteDocumentChunks(doc.workspaceId, doc.id);
    await oramaIndex.removeDocument(doc.workspaceId, doc.id);
    centroidCache.evictDocument(doc.workspaceId, doc.id);
    return { skipped: true, chunksCount: 0 };
  }

  const preferredModelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
  const nodes =
    outlineNodes ??
    (doc.kind === "outline" ? await repos.outlineRepo.listOutlineNodes(doc.id) : undefined);
  const pdfAsset = repos.attachmentRepo
    ? await repos.attachmentRepo.getDocumentAssetByDocumentId(doc.workspaceId, doc.id)
    : null;

  const drafts = chunkDocumentContent({
    docId: doc.id,
    title: doc.title,
    kind: doc.kind,
    contentMarkdown: doc.contentMarkdown,
    contentText: doc.contentText,
    tags: doc.tags,
    outlineNodes: nodes,
    pdfPages: pdfAsset?.assetKind === "pdf" ? pdfAsset.extractedPages : undefined,
  });

  const persistedChunks = await repos.ragIndexRepo.replaceDocumentChunks(
    doc.workspaceId,
    doc.id,
    drafts,
  );
  const { effectiveModelKey, changedEmbeddings, embByChunkId } =
    await resolveMissingChunkEmbeddings({
      repos,
      doc,
      persistedChunks,
      embedder,
      fallbackProvider,
      preferredModelKey,
      logger,
    });

  const oramaEntries: OramaChunkEntry[] = [];
  for (const chunk of persistedChunks) {
    const emb = embByChunkId.get(chunk.id);
    if (!emb || emb.vector.length === 0) continue;
    oramaEntries.push({
      chunk,
      title: doc.title,
      spaceId: doc.spaceId,
      kind: doc.kind,
      tags: doc.tags,
      vector: emb.vector,
    });
  }

  const dimensions = oramaEntries[0]?.vector.length ?? DEFAULT_LOCAL_EMBEDDING_DIMENSIONS;
  if (oramaEntries.length > 0) {
    await oramaIndex.upsertDocumentEntries(
      doc.workspaceId,
      effectiveModelKey,
      dimensions,
      doc.id,
      oramaEntries,
    );
    const centroid = averageVectors(oramaEntries.map((entry) => entry.vector));
    centroidCache.updateEntry(doc.workspaceId, effectiveModelKey, doc.id, {
      updatedAt: doc.updatedAt,
      vector: centroid.length > 0 ? centroid : null,
    });
  } else {
    await oramaIndex.removeDocument(doc.workspaceId, doc.id);
    centroidCache.evictDocument(doc.workspaceId, doc.id);
  }

  return {
    skipped: !changedEmbeddings && persistedChunks.length > 0,
    chunksCount: persistedChunks.length,
  };
}

function groupChunksByDoc(
  chunks: readonly DocumentChunkRecord[],
): Map<DocumentId, DocumentChunkRecord[]> {
  const byDoc = new Map<DocumentId, DocumentChunkRecord[]>();
  for (const c of chunks) {
    const list = byDoc.get(c.docId) ?? [];
    list.push(c);
    byDoc.set(c.docId, list);
  }
  return byDoc;
}

function findDocsNeedingIndex(
  authorizedDocs: readonly DocumentSummary[],
  chunks: readonly DocumentChunkRecord[],
  embeddings: readonly ChunkEmbeddingRecord[],
): DocumentSummary[] {
  const chunksByDoc = groupChunksByDoc(chunks);
  const embByChunk = new Map<DocumentChunkId, ChunkEmbeddingRecord>(
    embeddings.map((e) => [e.chunkId, e]),
  );

  const missing: DocumentSummary[] = [];
  for (const doc of authorizedDocs) {
    const docChunks = chunksByDoc.get(doc.id);
    if (!docChunks || docChunks.length === 0) {
      missing.push(doc);
      continue;
    }
    if (
      docChunks.some((c) => {
        const emb = embByChunk.get(c.id);
        return !emb || emb.vector.length === 0;
      })
    ) {
      missing.push(doc);
    }
  }
  return missing;
}

async function hydrateOramaWorkspaceIndex(params: {
  readonly repos: SemanticSearchRepos;
  readonly oramaIndex: OramaIndexService;
  readonly workspaceId: WorkspaceId;
  readonly effectiveModelKey: string;
  readonly activeDimensions: number;
  readonly docMap: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly embByChunk: ReadonlyMap<DocumentChunkId, ChunkEmbeddingRecord>;
}): Promise<void> {
  const { repos, oramaIndex, workspaceId, effectiveModelKey, activeDimensions, docMap, embByChunk } = params;
  const allWorkspaceDocs = await repos.documentRepo.listDocumentSummaries(workspaceId, {
    includeTrashed: false,
    includeSystem: false,
    limit: null,
  });
  const allDocMap = new Map(
    allWorkspaceDocs.filter((d) => !isSystemInternalDocument(d)).map((d) => [d.id, d]),
  );
  const allChunks = await repos.ragIndexRepo.listDocumentChunks(workspaceId);
  const allEmbs = await repos.ragIndexRepo.listChunkEmbeddings(workspaceId, effectiveModelKey);
  const allEmbMap = new Map(allEmbs.map((e) => [e.chunkId, e]));

  const entries: OramaChunkEntry[] = [];
  for (const c of allChunks) {
    const d = allDocMap.get(c.docId) ?? docMap.get(c.docId);
    const emb = allEmbMap.get(c.id) ?? embByChunk.get(c.id);
    if (!d || !emb || emb.vector.length !== activeDimensions) continue;
    entries.push({
      chunk: c,
      title: d.title,
      spaceId: d.spaceId,
      kind: d.kind,
      tags: d.tags,
      vector: emb.vector,
    });
  }
  await oramaIndex.replaceWorkspaceIndex(workspaceId, effectiveModelKey, activeDimensions, entries);
}

/**
 * Upper bound on the documents a single search request may chunk/embed inline. The rest are
 * queued for background indexing so one cold search never blocks on the whole library.
 */
export const MAX_INLINE_INDEX_DOCS_PER_SEARCH = 10;

export async function ensureHydratedAndIndexed(params: {
  readonly repos: SemanticSearchRepos;
  readonly oramaIndex: OramaIndexService;
  readonly workspaceId: WorkspaceId;
  readonly authorizedDocs: readonly DocumentSummary[];
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly indexDoc: (doc: DocumentRecord) => Promise<unknown>;
  readonly scheduleIndex?: ((documentId: DocumentId) => void) | undefined;
}): Promise<{
  readonly modelKey: string;
  readonly provider: string;
  readonly model: string;
  readonly dimensions: number;
  readonly chunksById: ReadonlyMap<DocumentChunkId, DocumentChunkRecord>;
  readonly chunksByDocId: ReadonlyMap<DocumentId, readonly DocumentChunkRecord[]>;
}> {
  const { repos, oramaIndex, workspaceId, authorizedDocs, embedder, fallbackProvider, indexDoc, scheduleIndex } = params;
  const targetModelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
  const docIds = authorizedDocs.map((d) => d.id);
  const docMap = new Map(authorizedDocs.map((d) => [d.id, d]));

  let chunks = await repos.ragIndexRepo.listDocumentChunks(workspaceId, { docIds });
  let embeddings = await repos.ragIndexRepo.listChunkEmbeddings(workspaceId, targetModelKey, {
    docIds,
  });

  const docsNeedingIndex = findDocsNeedingIndex(authorizedDocs, chunks, embeddings);
  let usedProvider = embedder.providerName;
  let usedModel = embedder.model;
  let effectiveModelKey = targetModelKey;

  if (docsNeedingIndex.length > 0) {
    const inlineDocs = docsNeedingIndex.slice(0, MAX_INLINE_INDEX_DOCS_PER_SEARCH);
    const deferredDocs = docsNeedingIndex.slice(MAX_INLINE_INDEX_DOCS_PER_SEARCH);
    for (const docSummary of inlineDocs) {
      const fullDoc = await repos.documentRepo.getDocumentById(workspaceId, docSummary.id);
      if (fullDoc) {
        await indexDoc(fullDoc);
      }
    }
    // Everything past the inline budget is indexed in the background (deduplicated per
    // workspace+document by the indexing service) instead of inside this request.
    for (const docSummary of deferredDocs) {
      scheduleIndex?.(docSummary.id);
    }
    chunks = await repos.ragIndexRepo.listDocumentChunks(workspaceId, { docIds });
    embeddings = await repos.ragIndexRepo.listChunkEmbeddings(workspaceId, targetModelKey, {
      docIds,
    });

    const localKey = buildEmbeddingModelKey(
      fallbackProvider.providerName,
      fallbackProvider.model,
    );
    if (embeddings.length === 0 && targetModelKey !== localKey) {
      const localEmbeddings = await repos.ragIndexRepo.listChunkEmbeddings(workspaceId, localKey, {
        docIds,
      });
      if (localEmbeddings.length > 0) {
        embeddings = localEmbeddings;
        effectiveModelKey = localKey;
        usedProvider = fallbackProvider.providerName;
        usedModel = fallbackProvider.model;
      }
    }
  }

  const chunksById = new Map<DocumentChunkId, DocumentChunkRecord>(chunks.map((c) => [c.id, c]));
  const chunksByDocId = groupChunksByDoc(chunks);
  const embByChunk = new Map<DocumentChunkId, ChunkEmbeddingRecord>(
    embeddings.map((e) => [e.chunkId, e]),
  );
  const activeDimensions =
    embeddings[0]?.dimensions ??
    oramaIndex.getActiveDimensionsForModel(workspaceId, effectiveModelKey) ??
    DEFAULT_LOCAL_EMBEDDING_DIMENSIONS;

  if (!oramaIndex.isBucketHydrated(workspaceId, effectiveModelKey, activeDimensions)) {
    await hydrateOramaWorkspaceIndex({
      repos,
      oramaIndex,
      workspaceId,
      effectiveModelKey,
      activeDimensions,
      docMap,
      embByChunk,
    });
  }

  return {
    modelKey: effectiveModelKey,
    provider: usedProvider,
    model: usedModel,
    dimensions: activeDimensions,
    chunksById,
    chunksByDocId,
  };
}
