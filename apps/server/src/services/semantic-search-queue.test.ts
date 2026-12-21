import { describe, expect, test } from "bun:test";
import { asDocumentId, type DocumentRecord } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../test/harness.ts";
import { computeLocalTextEmbedding } from "../lib/rag.ts";
import type { EmbeddingProvider } from "./semantic-search-service.ts";

registerAutoCleanup();

describe("SemanticSearchService bounded FIFO background queue (RC-6)", () => {
  test("serializes background indexing to concurrency=1, coalesces dirty entities, isolates errors, and drains cleanly", async () => {
    let activeCalls = 0;
    let maxConcurrency = 0;
    let failFirstDoc = true;
    const processedDocs: string[] = [];
    const docCallCounts = new Map<string, number>();

    const embedder: EmbeddingProvider = {
      providerName: "openai",
      model: "rc6-serial-mock",
      embed: (text) => Promise.resolve(computeLocalTextEmbedding(text, 8)),
      async embedMany(texts) {
        activeCalls += 1;
        maxConcurrency = Math.max(maxConcurrency, activeCalls);
        try {
          const joined = texts.join(" ");
          const match = /SERIALDOC_(\d+)/.exec(joined);
          const tag = match?.[1] ?? "x";
          processedDocs.push(tag);
          docCallCounts.set(tag, (docCallCounts.get(tag) ?? 0) + 1);
          await Bun.sleep(10);
          if (failFirstDoc && tag === "0") {
            failFirstDoc = false;
            throw new Error("simulated transient embedder failure");
          }
          return texts.map((t) => computeLocalTextEmbedding(t, 8));
        } finally {
          activeCalls -= 1;
        }
      },
    };

    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-rc6-queue-",
      embeddingProvider: embedder,
    });
    const principal = makeOwnerPrincipal();

    const docs: DocumentRecord[] = [];
    for (let i = 0; i < 5; i += 1) {
      const doc = await instance.services.document.createDocument(principal, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Serial ${i}`,
        contentMarkdown: `Body for SERIALDOC_${i} with enough words to embed.`,
      });
      docs.push(doc);
    }
    await instance.services.semanticSearch.drainPendingJobs();

    // Reset tracking for an explicit concurrent burst of scheduleIndexDocument calls.
    processedDocs.length = 0;
    docCallCounts.clear();
    activeCalls = 0;
    maxConcurrency = 0;
    failFirstDoc = true;
    instance.sqlite.query("DELETE FROM chunk_embeddings").run();

    for (let i = 0; i < 5; i += 1) {
      instance.services.semanticSearch.scheduleIndexDocument(principal.workspaceId, docs[i]!.id);
    }
    // Duplicate schedule for queued doc 2 should coalesce into a single queued slot.
    instance.services.semanticSearch.scheduleIndexDocument(principal.workspaceId, docs[2]!.id);

    const statusDuring = await instance.services.semanticSearch.getIndexStatus(principal);
    expect(statusDuring.pendingJobs).toBe(5);

    // Wait briefly so doc 0 enters embedMany, then reschedule doc 0 while active (dirty re-run).
    await Bun.sleep(3);
    instance.services.semanticSearch.scheduleIndexDocument(principal.workspaceId, docs[0]!.id);

    await instance.services.semanticSearch.drainPendingJobs();
    const statusAfter = await instance.services.semanticSearch.getIndexStatus(principal);
    expect(statusAfter.pendingJobs).toBe(0);
    expect(maxConcurrency).toBe(1);
    // Doc 0 failed once and was re-queued dirty so it ran twice; doc 2 ran only once (coalesced).
    expect(docCallCounts.get("0")).toBe(2);
    expect(docCallCounts.get("2")).toBe(1);
    for (const id of ["1", "2", "3", "4"]) {
      expect(docCallCounts.get(id)).toBe(1);
    }

    // beginShutdown stops accepting new jobs while draining already-queued jobs cleanly.
    docCallCounts.clear();
    instance.sqlite.query("DELETE FROM chunk_embeddings").run();
    instance.services.semanticSearch.scheduleIndexDocument(principal.workspaceId, docs[3]!.id);
    instance.services.semanticSearch.scheduleIndexDocument(principal.workspaceId, docs[4]!.id);
    instance.services.semanticSearch.beginShutdown();
    instance.services.semanticSearch.scheduleIndexDocument(
      principal.workspaceId,
      asDocumentId(docs[1]!.id),
    );
    await instance.services.semanticSearch.drainPendingJobs();
    expect(docCallCounts.get("3")).toBe(1);
    expect(docCallCounts.get("4")).toBe(1);
    expect(docCallCounts.get("1")).toBeUndefined();
  });
});
