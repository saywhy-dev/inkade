import { describe, expect, test } from "bun:test";
import { asProjectId, asSpaceId, asTaskId, buildEmbeddingModelKey } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import { computeLocalTextEmbedding } from "../../lib/rag.ts";
import { formatOramaEntityKey } from "./orama-schema.ts";
import { runSemanticOrHybridChunkSearch } from "./search-exec.ts";

registerAutoCleanup();

describe("search-exec metadata hydration filtering", () => {
  test("drops trashed tasks and archived projects from semantic and hybrid Orama hits instead of leaking entityId titles", async () => {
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

    // Hydrate the Orama bucket while all entities are active so stale hits survive deletion/archival.
    await instance.services.semanticSearch.hybridSearch(owner, {
      q: queryText,
      mode: "semantic",
      limit: 20,
    });

    // Trash task and archive project directly, then simulate the concurrent race / stale `objects.trashed_at`
    // state where `getEntityChunksByIds` still returns their chunks while `loadMetadataForOramaHits` omits them.
    await instance.kernel.work.updateTask(owner.workspaceId, asTaskId(trashedTask.id), {
      trashed: true,
    });
    await instance.kernel.work.archiveProject(owner.workspaceId, asProjectId(archivedProject.id));
    instance.sqlite
      .query("UPDATE objects SET trashed_at = NULL WHERE id IN (?, ?)")
      .run(trashedTask.id, archivedProject.id);

    const authorizedEntityKeys = targets.map((t) => formatOramaEntityKey(t.entityType, t.entityId));

    for (const mode of ["semantic", "hybrid"] as const) {
      const hits = await runSemanticOrHybridChunkSearch({
        kernel: instance.kernel,
        oramaIndex: instance.services.semanticSearch.oramaIndex,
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
});
