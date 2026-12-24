import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildEmbeddingModelKey,
  chunkDocumentContent,
  extractExcerpt,
  extractInlineTags,
  extractWikilinks,
  markdownToPlainText,
  parseDocumentOnce,
  type DocumentId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp, type InkadeAppInstance } from "./app.ts";
import { computeLocalTextEmbedding } from "./lib/rag.ts";
import { makeOwnerPrincipal, waitForCondition } from "./test/harness.ts";

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function summarizeLatencies(samples: readonly number[]): {
  readonly minMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
} {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    minMs: Number((sorted[0] ?? 0).toFixed(2)),
    p50Ms: Number(percentile(sorted, 50).toFixed(2)),
    p95Ms: Number(percentile(sorted, 95).toFixed(2)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
  };
}

function buildDiverseMarkdown(index: number, repeatSections = 3): string {
  const topic = index % 5 === 0 ? "vector-graph" : index % 3 === 0 ? "context-pack" : "garden-notes";
  const blocks: string[] = [
    "---",
    `title: Document ${index}`,
    `topic: ${topic}`,
    "---",
    "",
    `# Architecture Note ${index}`,
    "",
    `Summary for doc ${index} covering [[Architecture Note ${(index + 1) % 50}|Peer ${index + 1}]] and #perf/${topic} #sz14.`,
    "",
    "> [!TIP]",
    `> Inline math $O(N \\log N)$ and callout body for ${topic} benchmark item ${index}.`,
  ];

  for (let s = 0; s < repeatSections; s++) {
    blocks.push(
      "",
      `## Section ${s + 1}: ${topic} pipeline`,
      "",
      `Detailed analysis paragraph ${index}-${s}: SQLite FTS5 indexing, semantic centroid vectors, and lazy token-budget packing reduce event loop blocking by an order of magnitude.`,
      `Cross-reference [[Architecture Note ${(index + s + 3) % 100}#Section 1]] in prose while keeping \`#ignored-inline-code\` safe.`,
      "",
      "```ts",
      `export const metric_${index}_${s} = ${index * 10 + s};`,
      "```",
    );
  }
  return blocks.join("\n");
}

describe("SZ-14 1,000-Document Performance & Regression Suite", () => {
  const TOTAL_DOCS = 1000;
  const INDEXED_DOCS = 400;

  let tempDir = "";
  let app!: InkadeAppInstance;
  let syncEmbedManyCalls = 0;
  const principal = makeOwnerPrincipal();
  const createdDocIds: DocumentId[] = [];

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "inkade-perf-1000-"));
    app = createInkadeApp({
      dbPath: join(tempDir, "inkade.db"),
      dataDir: tempDir,
      localAutoAuth: true,
      authSecret: "test-secret-key-for-inkade-test-suite-32bytes",
      embeddingProvider: {
        providerName: "openai",
        model: "mock-bench-128",
        embed(text: string): Promise<readonly number[]> {
          return Promise.resolve(computeLocalTextEmbedding(text, 128));
        },
        embedMany(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
          syncEmbedManyCalls += 1;
          return Promise.resolve(texts.map((t) => computeLocalTextEmbedding(t, 128)));
        },
      },
    });
    await app.ready;

    // Seed 1,000 diverse Markdown documents in a single transaction to avoid 1,800 separate commits
    const modelKey = buildEmbeddingModelKey("openai", "mock-bench-128");
    await app.kernel.tx.runInTx(async () => {
      for (let i = 0; i < TOTAL_DOCS; i++) {
        const spaceId = i % 2 === 0 ? DEFAULT_SPACE_IDS.research : DEFAULT_SPACE_IDS.projects;
        const md = buildDiverseMarkdown(i, 3);
        const doc = await app.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
          spaceId,
          kind: "article",
          title: `Architecture Note ${i}`,
          contentMarkdown: md,
          tags: [i % 2 === 0 ? "research" : "projects", `bucket-${i % 10}`],
          pinned: i < 2,
        });
        createdDocIds.push(doc.id);

        // Pre-index first 400 docs in SQLite chunk_embeddings; leave remaining 600 unindexed
        if (i < INDEXED_DOCS) {
          const drafts = chunkDocumentContent({
            docId: doc.id,
            title: doc.title,
            kind: doc.kind,
            contentMarkdown: doc.contentMarkdown,
            contentText: doc.contentText,
            tags: doc.tags,
          });
          const persisted = await app.kernel.searchRag.replaceEntityChunks(
            DEFAULT_WORKSPACE_ID,
            doc.spaceId,
            { entityType: "document", entityId: doc.id },
            drafts,
            { trashedAt: doc.trashedAt },
          );
          await app.kernel.searchRag.upsertChunkEmbeddings(
            DEFAULT_WORKSPACE_ID,
            persisted.map((chunk) => {
              const vec = computeLocalTextEmbedding(chunk.contentText, 128);
              return {
                chunkId: chunk.id,
                modelKey,
                dimensions: vec.length,
                vector: vec,
              };
            }),
          );
        }
      }
    });
  }, 30_000);

  afterAll(async () => {
    // Wait deterministically for any background semantic indexing jobs to finish before closing SQLite
    await waitForCondition(
      async () => (await app.services.semanticSearch.getIndexStatus(principal)).pendingJobs === 0,
      { timeoutMs: 2_000, label: "pending semantic jobs settled before close" },
    );
    app.close();
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("1) parseDocumentOnce vs 4 independent remark parses on 500 KB Markdown (>= 2.5x speedup)", () => {
    const bigSection = buildDiverseMarkdown(42, 12);
    const repeatCount = Math.ceil((500 * 1024) / Buffer.byteLength(bigSection, "utf8"));
    const markdown500Kb = Array.from({ length: repeatCount }, (_, idx) =>
      `# Mega Block ${idx}\n\n${bigSection}`,
    ).join("\n\n");
    const sizeBytes = Buffer.byteLength(markdown500Kb, "utf8");
    expect(sizeBytes).toBeGreaterThanOrEqual(480 * 1024);

    // Correctness parity check before timing
    const expectedPlain = markdownToPlainText(markdown500Kb);
    const expectedExcerpt = extractExcerpt(markdown500Kb);
    const expectedTags = extractInlineTags(markdown500Kb);
    const expectedLinks = extractWikilinks(markdown500Kb);
    const actualOnce = parseDocumentOnce(markdown500Kb);
    expect(actualOnce.plainText).toBe(expectedPlain);
    expect(actualOnce.excerpt).toBe(expectedExcerpt);
    expect(actualOnce.inlineTags).toEqual(expectedTags);
    expect(actualOnce.wikilinks).toEqual(expectedLinks);

    // Warmup
    parseDocumentOnce(markdown500Kb);

    const iterations = 4;
    const legacyStart = performance.now();
    for (let i = 0; i < iterations; i++) {
      markdownToPlainText(markdown500Kb);
      extractExcerpt(markdown500Kb);
      extractInlineTags(markdown500Kb);
      extractWikilinks(markdown500Kb);
    }
    const legacyMs = (performance.now() - legacyStart) / iterations;

    const onceStart = performance.now();
    for (let i = 0; i < iterations; i++) {
      parseDocumentOnce(markdown500Kb);
    }
    const onceMs = (performance.now() - onceStart) / iterations;
    const speedup = legacyMs / onceMs;

    console.info(
      `[BENCH-1 parseDocumentOnce] sizeKB=${(sizeBytes / 1024).toFixed(1)} legacy4xMs=${legacyMs.toFixed(2)} onceMs=${onceMs.toFixed(2)} speedup=${speedup.toFixed(2)}x`,
    );
    expect(speedup).toBeGreaterThanOrEqual(2.5);
  }, 20_000);

  test("2) getRelatedDocuments across 1,000 docs (with unindexed docs): 0 sync embedMany + centroid cache", async () => {
    const unindexedTargetId = createdDocIds[TOTAL_DOCS - 1]!;

    syncEmbedManyCalls = 0;
    const unindexedColdStart = performance.now();
    const unindexedRes = await app.services.semanticSearch.getRelatedDocuments(
      principal,
      unindexedTargetId,
      10,
    );
    const unindexedColdMs = performance.now() - unindexedColdStart;
    // Must not call embedMany synchronously during the request
    expect(syncEmbedManyCalls).toBe(0);
    expect(Array.isArray(unindexedRes)).toBe(true);

    // Wait deterministically for background indexing of unindexedTargetId to finish, then benchmark indexed targets
    await waitForCondition(
      async () => {
        const vectors = await app.kernel.searchRag.listEntityChunkVectors(DEFAULT_WORKSPACE_ID, {
          entityTypes: ["document"],
          entityIds: [unindexedTargetId],
        });
        return vectors.length > 0;
      },
      { timeoutMs: 3_000, label: "background indexing of unindexedTargetId" },
    );
    syncEmbedManyCalls = 0;

    // Cold centroid cache pass across indexed targets, then warm cache passes
    const coldT0 = performance.now();
    const firstHits = await app.services.semanticSearch.getRelatedDocuments(
      principal,
      createdDocIds[0]!,
      10,
    );
    const coldMs = performance.now() - coldT0;
    expect(firstHits.length).toBeGreaterThan(0);

    const warmSamples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const targetId = createdDocIds[i % 10]!;
      const t0 = performance.now();
      const hits = await app.services.semanticSearch.getRelatedDocuments(principal, targetId, 10);
      warmSamples.push(performance.now() - t0);
      expect(hits.length).toBeGreaterThan(0);
    }

    expect(syncEmbedManyCalls).toBe(0);

    const stats = summarizeLatencies(warmSamples);
    console.info(
      `[BENCH-2 related-1000] syncEmbedMany=${syncEmbedManyCalls} unindexedMs=${unindexedColdMs.toFixed(2)} coldMs=${coldMs.toFixed(2)} warmP50Ms=${stats.p50Ms} warmP95Ms=${stats.p95Ms}`,
    );
    expect(stats.p95Ms).toBeLessThan(50);
  });

  test("3) getWorkspaceGraph across 1,000 docs: bounded recent-active window + LRU cache hit", async () => {
    const coldT0 = performance.now();
    const coldGraph = await app.services.graph.getWorkspaceGraph(principal, {
      semanticThreshold: 0.45,
      includeSemantic: true,
    });
    const coldMs = performance.now() - coldT0;

    expect(coldGraph.nodes.length).toBeGreaterThanOrEqual(TOTAL_DOCS);
    expect(coldGraph.edges.some((e) => e.kind === "explicit")).toBe(true);

    const warmSamples: number[] = [];
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now();
      const warmGraph = await app.services.graph.getWorkspaceGraph(principal, {
        semanticThreshold: 0.45,
        includeSemantic: true,
      });
      warmSamples.push(performance.now() - t0);
      expect(warmGraph.nodes.length).toBe(coldGraph.nodes.length);
      expect(warmGraph.edges.length).toBe(coldGraph.edges.length);
    }

    const warmStats = summarizeLatencies(warmSamples);
    const graphJsonBytes = Buffer.byteLength(JSON.stringify(coldGraph), "utf8");
    console.info(
      `[BENCH-3 graph-1000] nodes=${coldGraph.nodes.length} edges=${coldGraph.edges.length} jsonBytes=${graphJsonBytes} coldMs=${coldMs.toFixed(2)} warmP50Ms=${warmStats.p50Ms} warmP95Ms=${warmStats.p95Ms}`,
    );
    expect(graphJsonBytes).toBeLessThan(2 * 1024 * 1024);
    expect(warmStats.p50Ms).toBeLessThan(coldMs);
    expect(warmStats.p50Ms).toBeLessThan(40);
    expect(warmStats.p95Ms).toBeLessThan(40);
  });

  test("4) renderPackBySlug across 1,000 docs (8k token budget): lazy getDocumentById <= 40 calls", async () => {
    const oldestDocId = createdDocIds[TOTAL_DOCS - 1]!;
    const pack = await app.services.contextPack.createPack(principal, {
      name: "1k Benchmark Pack",
      slug: "bench-1k-pack",
      maxTokens: 8000,
      rules: {
        pinnedEntities: [{ entityType: "document", entityId: oldestDocId }],
        excludeSystem: true,
      },
    });

    let getDocByIdCalls = 0;
    const origGetById = app.kernel.proseTree.getDocumentById.bind(app.kernel.proseTree);
    app.kernel.proseTree.getDocumentById = (wsId, docId) => {
      getDocByIdCalls += 1;
      return origGetById(wsId, docId);
    };

    try {
      const samples: number[] = [];
      let lastRendered!: Awaited<ReturnType<typeof app.services.contextPack.renderPackBySlug>>;
      const iterations = 8;
      for (let i = 0; i < iterations; i++) {
        getDocByIdCalls = 0;
        const t0 = performance.now();
        lastRendered = await app.services.contextPack.renderPackBySlug(principal, pack.slug, 8000);
        samples.push(performance.now() - t0);
        expect(getDocByIdCalls).toBeLessThanOrEqual(40);
      }

      const stats = summarizeLatencies(samples);
      expect(lastRendered.totalTokens).toBeLessThanOrEqual(8000);
      expect(lastRendered.truncated).toBe(true);
      expect(lastRendered.omittedCount).toBeGreaterThan(900);
      expect(lastRendered.items[0]?.target.entityId).toBe(oldestDocId);

      console.info(
        `[BENCH-4 context-pack-1000] getDocumentByIdCalls=${getDocByIdCalls} items=${lastRendered.items.length} tokens=${lastRendered.totalTokens} omitted=${lastRendered.omittedCount} p50Ms=${stats.p50Ms} p95Ms=${stats.p95Ms}`,
      );
    } finally {
      app.kernel.proseTree.getDocumentById = origGetById;
    }
  });

  test("5) Public Garden LRU cache hit & HTTP ETag / 304 Not Modified", async () => {
    await app.services.publicSite.createPublicSite(principal, {
      slug: "perf-garden-1k",
      title: "1K Performance Garden",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      enabled: true,
    });

    const coldT0 = performance.now();
    const coldRes = await app.fetch(new Request("http://localhost/api/v1/public/sites/perf-garden-1k"));
    const coldMs = performance.now() - coldT0;
    expect(coldRes.status).toBe(200);
    const etag = coldRes.headers.get("etag");
    expect(etag).toBeTruthy();
    const coldJson = (await coldRes.json()) as { documents: unknown[] };
    expect(coldJson.documents.length).toBeGreaterThanOrEqual(500);

    const warm200Samples: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      const warmRes = await app.fetch(new Request("http://localhost/api/v1/public/sites/perf-garden-1k"));
      warm200Samples.push(performance.now() - t0);
      expect(warmRes.status).toBe(200);
      expect(warmRes.headers.get("etag")).toBe(etag);
    }

    const notModifiedSamples: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      const res304 = await app.fetch(
        new Request("http://localhost/api/v1/public/sites/perf-garden-1k", {
          headers: { "if-none-match": etag! },
        }),
      );
      notModifiedSamples.push(performance.now() - t0);
      expect(res304.status).toBe(304);
      expect(res304.headers.get("etag")).toBe(etag);
      expect(await res304.text()).toBe("");
    }

    // Mutating a document in the garden invalidates the cache & changes ETag
    await app.services.document.updateDocument(principal, createdDocIds[0]!, {
      contentMarkdown: buildDiverseMarkdown(0, 3) + "\n\nUpdated garden paragraph.",
    });
    const afterUpdateRes = await app.fetch(
      new Request("http://localhost/api/v1/public/sites/perf-garden-1k", {
        headers: { "if-none-match": etag! },
      }),
    );
    expect(afterUpdateRes.status).toBe(200);
    const nextEtag = afterUpdateRes.headers.get("etag");
    expect(nextEtag).toBeTruthy();
    expect(nextEtag).not.toBe(etag);

    const warmStats = summarizeLatencies(warm200Samples);
    const stats304 = summarizeLatencies(notModifiedSamples);
    console.info(
      `[BENCH-5 public-site-1000] coldMs=${coldMs.toFixed(2)} warm200P50Ms=${warmStats.p50Ms} warm200P95Ms=${warmStats.p95Ms} res304P50Ms=${stats304.p50Ms} res304P95Ms=${stats304.p95Ms}`,
    );
    expect(warmStats.p50Ms).toBeLessThan(coldMs);
  });
});
