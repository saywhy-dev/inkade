import { describe, expect, test } from "bun:test";
import { asProjectId, asSpaceId, asTaskId, buildEmbeddingModelKey } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import { computeLocalTextEmbedding } from "../../lib/rag.ts";
import { CompactVectorIndex, formatVectorEntityKey } from "./compact-vector-index.ts";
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
