import { describe, expect, spyOn, test } from "bun:test";
import { asProjectId, asSpaceId, asTaskId, buildEmbeddingModelKey } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import { computeLocalTextEmbedding } from "../../lib/rag.ts";
import { SemanticSearchService } from "../semantic-search-service.ts";
import {
  CompactVectorIndex,
  formatVectorEntityKey,
  type VectorChunkEntry,
} from "./compact-vector-index.ts";
import { hydrateVectorIndexFromEntityChunks } from "./index-helpers.ts";
import { runSemanticOrHybridChunkSearch } from "./search-exec.ts";

registerAutoCleanup();

describe("search-exec metadata hydration filtering", () => {
  test("drops trashed tasks and archived projects from semantic and hybrid vector hits instead of leaking entityId titles", async () => {
    const queryText = "quantum lattice roadmap";
    const vec = computeLocalTextEmbedding(queryText, 8);
    const providerName = "openai";
    const model = "test-meta-filter";
    const modelKey = buildEmbeddingModelKey(providerName, model);

    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-search-exec-meta-",
      embeddingProvider: {
        providerName,
        model,
        embed: () => Promise.resolve(vec),
        embedMany: (texts) => Promise.resolve(texts.map(() => vec)),
      },
    });
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

    const activeDoc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Active Quantum Doc",
      contentMarkdown: "quantum lattice roadmap details",
    });
    const activeTask = await instance.services.task.createTask(owner, {
      spaceId,
      title: "Active Quantum Task",
      descriptionMarkdown: "quantum lattice roadmap task",
    });
    const trashedTask = await instance.services.task.createTask(owner, {
      spaceId,
      title: "Trashed Quantum Task",
      descriptionMarkdown: "quantum lattice roadmap secret trashed",
    });
    const activeProject = await instance.services.project.createProject(owner, {
      spaceId,
      name: "Active Quantum Project",
      keyPrefix: "ACT",
      summary: "quantum lattice roadmap active project",
    });
    const archivedProject = await instance.services.project.createProject(owner, {
      spaceId,
      name: "Archived Quantum Project",
      keyPrefix: "ARC",
      summary: "quantum lattice roadmap archived project",
    });
    const targets = [
      { entityType: "document" as const, entityId: activeDoc.id },
      { entityType: "task" as const, entityId: activeTask.id },
      { entityType: "task" as const, entityId: trashedTask.id },
      { entityType: "project" as const, entityId: activeProject.id },
      { entityType: "project" as const, entityId: archivedProject.id },
    ];
    for (const target of targets) {
      const idxRes = await instance.services.semanticSearch.indexEntity(owner.workspaceId, target);
      expect(idxRes.chunksCount).toBeGreaterThan(0);
    }

    // Hydrate the vector bucket while all entities are active so stale hits survive deletion/archival.
    await instance.services.semanticSearch.hybridSearch(owner, {
      q: queryText,
      mode: "semantic",
      limit: 20,
    });

    // Trash task and archive project directly, then simulate the concurrent race / stale `objects.trashed_at`
    // state where `getEntityChunksByIds` still returns their chunks while `loadMetadataForVectorHits` omits them.
    await instance.kernel.work.updateTask(owner.workspaceId, asTaskId(trashedTask.id), {
      trashed: true,
    });
    await instance.kernel.work.archiveProject(owner.workspaceId, asProjectId(archivedProject.id));
    instance.sqlite
      .query("UPDATE objects SET trashed_at = NULL WHERE id IN (?, ?)")
      .run(trashedTask.id, archivedProject.id);

    const authorizedEntityKeys = targets.map((t) => formatVectorEntityKey(t.entityType, t.entityId));

    for (const mode of ["semantic", "hybrid"] as const) {
      const hits = await runSemanticOrHybridChunkSearch({
        kernel: instance.kernel,
        vectorIndex: instance.services.semanticSearch.vectorIndex,
        principal: owner,
        input: { q: queryText, mode, limit: 20 },
        modelKey,
        dimensions: 8,
        authorizedEntityKeys,
        searchSpaceIds: [spaceId],
        ftsEntries: [],
        queryVector: vec,
        queryModelKey: modelKey,
      });

      const returnedIds = new Set(hits.map((hit) => hit.entityId));
      expect(returnedIds.has(activeTask.id)).toBe(true);
      expect(returnedIds.has(activeProject.id)).toBe(true);
      expect(returnedIds.has(trashedTask.id)).toBe(false);
      expect(returnedIds.has(archivedProject.id)).toBe(false);
      for (const hit of hits) {
        expect(hit.title).not.toBe(hit.entityId);
      }
    }
  });

  test("hydrateVectorIndexFromEntityChunks skips trashed tasks, archived projects, and missing docs symmetrically", async () => {
    const queryText = "stellar hydration parity";
    const vec = computeLocalTextEmbedding(queryText, 8);
    const providerName = "openai";
    const model = "test-hydrate-filter";
    const modelKey = buildEmbeddingModelKey(providerName, model);

    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-hydrate-meta-",
      embeddingProvider: {
        providerName,
        model,
        embed: () => Promise.resolve(vec),
        embedMany: (texts) => Promise.resolve(texts.map(() => vec)),
      },
    });
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

    const activeDoc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "Active Hydrate Doc",
      contentMarkdown: "stellar hydration parity doc",
    });
    const activeTask = await instance.services.task.createTask(owner, {
      spaceId,
      title: "Active Hydrate Task",
      descriptionMarkdown: "stellar hydration parity task",
    });
    const trashedTask = await instance.services.task.createTask(owner, {
      spaceId,
      title: "Trashed Hydrate Task",
      descriptionMarkdown: "stellar hydration parity trashed task",
    });
    const activeProject = await instance.services.project.createProject(owner, {
      spaceId,
      name: "Active Hydrate Project",
      keyPrefix: "HYA",
      summary: "stellar hydration parity active project",
    });
    const archivedProject = await instance.services.project.createProject(owner, {
      spaceId,
      name: "Archived Hydrate Project",
      keyPrefix: "HYR",
      summary: "stellar hydration parity archived project",
    });
    const targets = [
      { entityType: "document" as const, entityId: activeDoc.id },
      { entityType: "task" as const, entityId: activeTask.id },
      { entityType: "task" as const, entityId: trashedTask.id },
      { entityType: "project" as const, entityId: activeProject.id },
      { entityType: "project" as const, entityId: archivedProject.id },
    ];
    for (const target of targets) {
      const idxRes = await instance.services.semanticSearch.indexEntity(owner.workspaceId, target);
      expect(idxRes.chunksCount).toBeGreaterThan(0);
    }

    // Trash task & archive project while keeping stale `objects.trashed_at = NULL` so `listEntityChunks`
    // still returns their chunks and `hydrateVectorIndexFromEntityChunks` must filter via `!meta`.
    await instance.kernel.work.updateTask(owner.workspaceId, asTaskId(trashedTask.id), {
      trashed: true,
    });
    await instance.kernel.work.archiveProject(owner.workspaceId, asProjectId(archivedProject.id));
    instance.sqlite
      .query("UPDATE objects SET trashed_at = NULL WHERE id IN (?, ?)")
      .run(trashedTask.id, archivedProject.id);

    // Verify stale entity_chunks rows for trashed task & archived project are present so the test is non-vacuous.
    const existingChunks = await instance.kernel.searchRag.listEntityChunks(owner.workspaceId, {
      includeSystem: false,
      limit: 50,
    });
    const chunkEntityIds = new Set(existingChunks.map((c) => c.entityId));
    expect(chunkEntityIds.has(activeDoc.id)).toBe(true);
    expect(chunkEntityIds.has(activeTask.id)).toBe(true);
    expect(chunkEntityIds.has(trashedTask.id)).toBe(true);
    expect(chunkEntityIds.has(activeProject.id)).toBe(true);
    expect(chunkEntityIds.has(archivedProject.id)).toBe(true);

    // Use a dedicated CompactVectorIndex so background post-commit indexing cannot race mid-upsert.
    const freshVectorIndex = new CompactVectorIndex();
    await hydrateVectorIndexFromEntityChunks({
      kernel: instance.kernel,
      vectorIndex: freshVectorIndex,
      workspaceId: owner.workspaceId,
      effectiveModelKey: modelKey,
      activeDimensions: 8,
    });

    const hits = await freshVectorIndex.searchChunks({
      workspaceId: owner.workspaceId,
      modelKey,
      dimensions: 8,
      mode: "semantic",
      queryText,
      queryVector: vec,
      limit: 20,
      authorizedEntityKeys: targets.map((t) => formatVectorEntityKey(t.entityType, t.entityId)),
    });
    const hydratedIds = new Set(hits.map((h) => h.entityId));
    expect(hydratedIds.has(activeDoc.id)).toBe(true);
    expect(hydratedIds.has(activeTask.id)).toBe(true);
    expect(hydratedIds.has(activeProject.id)).toBe(true);
    expect(hydratedIds.has(trashedTask.id)).toBe(false);
    expect(hydratedIds.has(archivedProject.id)).toBe(false);
  });
});

describe("search-exec oversampled hydration truncation regression", () => {
  test("semantic and hybrid fill to limit from oversampled candidates when top vector hits are trashed or out of scope", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-search-exec-fill-",
    });
    const owner = makeOwnerPrincipal();
    const scopedPrincipal = makeScopedPrincipal({
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
    });
    const research = asSpaceId(DEFAULT_SPACE_IDS.research);
    const inbox = asSpaceId(DEFAULT_SPACE_IDS.inbox);
    const providerName = "openai";
    const model = "test-fill";
    const modelKey = buildEmbeddingModelKey(providerName, model);
    const dims = 8;
    const queryVector = [1, 0, 0, 0, 0, 0, 0, 0];
    const updatedAt = "2026-12-21T00:00:00.000Z";
    const docSpecs = [
      { key: "d1", spaceId: research, score: 0.99 },
      { key: "d2", spaceId: research, score: 0.98, trashed: true },
      { key: "d3", spaceId: inbox, score: 0.97 },
      { key: "d4", spaceId: research, score: 0.96 },
      { key: "d5", spaceId: research, score: 0.95 },
      { key: "d6", spaceId: research, score: 0.94 },
    ] as const;
    const docsByKey = new Map<
      string,
      { readonly docId: string; readonly entityKey: string; readonly chunkId: string }
    >();
    const entries: VectorChunkEntry[] = [];
    for (const spec of docSpecs) {
      const doc = await instance.kernel.proseTree.createDocument(owner.workspaceId, {
        spaceId: spec.spaceId,
        kind: "article",
        title: `Fill ${spec.key}`,
        contentMarkdown: `fill body ${spec.key}`,
      });
      const chunks = await instance.kernel.searchRag.replaceEntityChunks(
        owner.workspaceId,
        spec.spaceId,
        { entityType: "document", entityId: doc.id },
        [
          {
            entityType: "document",
            entityId: doc.id,
            nodeId: null,
            chunkIndex: 0,
            scopeRootType: "document",
            scopeRootId: doc.id,
            headingPath: null,
            tokenCount: 4,
            snippet: `snippet ${spec.key}`,
            contentText: `fill content ${spec.key}`,
            contentHash: `fill_hash_${spec.key}`,
            trustTier: "owner_authored",
          },
        ],
      );
      const chunk = chunks[0]!;
      const second = Math.sqrt(1 - spec.score * spec.score);
      entries.push({
        chunk: {
          id: chunk.id,
          entityType: "document",
          entityId: doc.id,
          scopeRootType: "document",
          scopeRootId: doc.id,
          spaceId: spec.spaceId,
          trustTier: "owner_authored",
          updatedAt,
        },
        kind: "article",
        projectId: null,
        tags: [],
        vector: [spec.score, second, 0, 0, 0, 0, 0, 0],
      });
      docsByKey.set(spec.key, {
        docId: doc.id,
        entityKey: formatVectorEntityKey("document", doc.id),
        chunkId: chunk.id,
      });
    }
    // Simulate stale documents.trashed_at state while vector/chunk rows still exist.
    instance.sqlite
      .query("UPDATE documents SET trashed_at = ? WHERE id = ?")
      .run(updatedAt, docsByKey.get("d2")!.docId);

    const vectorIndex = new CompactVectorIndex();
    expect(
      await vectorIndex.replaceWorkspaceIndex(owner.workspaceId, modelKey, dims, entries),
    ).toBe(true);
    const authorizedEntityKeys = docSpecs.map((spec) => docsByKey.get(spec.key)!.entityKey);
    const expectedOrder = ["d1", "d4", "d5", "d6"].map(
      (key) => docsByKey.get(key)!.docId,
    );
    for (const mode of ["semantic", "hybrid"] as const) {
      const hits = await runSemanticOrHybridChunkSearch({
        kernel: instance.kernel,
        vectorIndex,
        principal: scopedPrincipal,
        input: { q: "fill", mode, limit: 4 },
        modelKey,
        dimensions: dims,
        authorizedEntityKeys,
        searchSpaceIds: undefined,
        ftsEntries: [],
        queryVector,
        queryModelKey: modelKey,
      });
      expect(hits).toHaveLength(4);
      expect(hits.map((hit) => hit.entityId)).toEqual(expectedOrder);
    }
  });
});

describe("SemanticSearchService.scheduleMissingChunkRepair startup SQL diff scan", () => {
  test("finds only active user docs missing chunks or active model embeddings without chunk/embedding scans", async () => {
    const vec = computeLocalTextEmbedding("repair startup scan", 8);
    const providerA = {
      providerName: "openai" as const,
      model: "repair-model-a",
      embed: () => Promise.resolve(vec),
      embedMany: (texts: readonly string[]) => Promise.resolve(texts.map(() => vec)),
    };
    const providerB = {
      ...providerA,
      model: "repair-model-b",
    };
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-repair-scan-",
      embeddingProvider: providerA,
    });
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
    const createDoc = (title: string) =>
      instance.services.document.createDocument(owner, {
        spaceId,
        kind: "article",
        title,
        contentMarkdown: `repair body ${title}`,
      });
    const complete = await createDoc("Complete");
    const missingChunks = await createDoc("Missing Chunks");
    const missingEmbedding = await createDoc("Missing Embedding");
    const trashed = await createDoc("Trashed");
    const systemHidden = await createDoc("System Hidden");
    for (const doc of [complete, missingChunks, missingEmbedding, trashed, systemHidden]) {
      const indexed = await instance.services.semanticSearch.indexDocument(doc);
      expect(indexed.chunksCount).toBeGreaterThan(0);
    }
    await instance.services.semanticSearch.drainPendingJobs();

    await instance.kernel.searchRag.deleteEntityChunks(owner.workspaceId, {
      entityType: "document",
      entityId: missingChunks.id,
    });
    instance.sqlite
      .query(
        "DELETE FROM chunk_embeddings WHERE workspace_id = ? AND chunk_id IN (SELECT id FROM entity_chunks WHERE workspace_id = ? AND entity_type = 'document' AND entity_id = ?)",
      )
      .run(owner.workspaceId, owner.workspaceId, missingEmbedding.id);
    const trashedAt = "2026-12-21T00:00:00.000Z";
    instance.sqlite
      .query("UPDATE documents SET trashed_at = ? WHERE id = ?")
      .run(trashedAt, trashed.id);
    instance.sqlite
      .query("UPDATE objects SET trashed_at = ? WHERE type_id = 'document' AND id = ?")
      .run(trashedAt, trashed.id);
    await instance.kernel.searchRag.deleteEntityChunks(owner.workspaceId, {
      entityType: "document",
      entityId: systemHidden.id,
    });
    instance.sqlite
      .query("UPDATE documents SET visibility = 'system_hidden' WHERE id = ?")
      .run(systemHidden.id);
    instance.sqlite
      .query("UPDATE objects SET visibility = 'system_hidden' WHERE type_id = 'document' AND id = ?")
      .run(systemHidden.id);

    const activeUserDocIds = (
      await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
        includeTrashed: false,
        includeSystem: false,
        limit: null,
      })
    ).map((doc) => doc.id);
    for (const id of [complete.id, missingChunks.id, missingEmbedding.id]) {
      expect(activeUserDocIds).toContain(id);
    }
    expect(activeUserDocIds).not.toContain(trashed.id);
    expect(activeUserDocIds).not.toContain(systemHidden.id);

    const listChunksSpy = spyOn(instance.kernel.searchRag, "listEntityChunks");
    const listEmbeddingsSpy = spyOn(instance.kernel.searchRag, "listChunkEmbeddings");
    try {
      const scheduledA: string[] = [];
      const serviceA = new SemanticSearchService(instance.kernel, {
        embeddingProvider: providerA,
      });
      serviceA.scheduleIndexDocument = (_workspaceId, documentId) => {
        scheduledA.push(documentId);
      };
      expect(await serviceA.scheduleMissingChunkRepair([owner.workspaceId])).toBe(2);
      expect(scheduledA.sort()).toEqual([missingChunks.id, missingEmbedding.id].sort());
      expect(listChunksSpy).not.toHaveBeenCalled();
      expect(listEmbeddingsSpy).not.toHaveBeenCalled();

      const scheduledB: string[] = [];
      const serviceB = new SemanticSearchService(instance.kernel, {
        embeddingProvider: providerB,
      });
      serviceB.scheduleIndexDocument = (_workspaceId, documentId) => {
        scheduledB.push(documentId);
      };
      expect(await serviceB.scheduleMissingChunkRepair([owner.workspaceId])).toBe(
        activeUserDocIds.length,
      );
      expect(scheduledB.sort()).toEqual([...activeUserDocIds].sort());
      expect(scheduledB).not.toContain(trashed.id);
      expect(scheduledB).not.toContain(systemHidden.id);
      expect(listChunksSpy).not.toHaveBeenCalled();
      expect(listEmbeddingsSpy).not.toHaveBeenCalled();
    } finally {
      listChunksSpy.mockRestore();
      listEmbeddingsSpy.mockRestore();
    }
  });
});
