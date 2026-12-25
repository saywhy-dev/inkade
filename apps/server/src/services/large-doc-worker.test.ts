import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  chunkDocumentContent,
  chunkEntityContent,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  parseDocumentOnce,
  parseDocumentOnceCached,
  tokenizeForFtsIndex,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { computeLocalTextEmbedding } from "../lib/rag.ts";
import type { EmbeddingProvider } from "./semantic-search-service.ts";
import {
  LARGE_DOC_WORKER_THRESHOLD_CHARS,
  LargeDocWorkerService,
  type LargeDocWorkerHandle,
} from "./large-doc-worker.ts";
import type {
  LargeDocWorkerRequest,
  LargeDocWorkerResponse,
} from "./large-doc-worker-entry.ts";
import {
  buildMinimalPdfBytes,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";

registerAutoCleanup();

const activeWorkers: LargeDocWorkerService[] = [];
afterEach(() => {
  while (activeWorkers.length > 0) {
    activeWorkers.pop()?.dispose();
  }
});

describe("LargeDocWorkerService", () => {
  test("parseDocument matches parseDocumentOnce identically for both inline and worker paths", async () => {
    const worker = new LargeDocWorkerService({ thresholdChars: 1_024 });
    activeWorkers.push(worker);

    const smallMd = "# Small Title\n\nBody with #tag1 and [[Other Doc|Alias]].\n";
    expect(await worker.parseDocument(smallMd)).toEqual(parseDocumentOnce(smallMd));
    expect(worker.hasActiveWorker).toBe(false);

    const largeMd = [
      "# Large Heading",
      "",
      "Intro paragraph with #alpha and [[Target Note#Sec|Target]].",
      "",
      ...Array.from({ length: 80 }, (_, idx) => `## Section ${idx}\n\nParagraph ${idx} #beta ${"x".repeat(60)}\n`),
    ].join("\n");
    expect(largeMd.length).toBeGreaterThan(1_024);

    const fromWorker = await worker.parseDocument(largeMd);
    expect(worker.hasActiveWorker).toBe(true);
    expect(fromWorker).toEqual(parseDocumentOnce(largeMd));

    worker.dispose();
    expect(worker.hasActiveWorker).toBe(false);
    let disposedErr: unknown = null;
    try {
      await worker.parseDocument(largeMd);
    } catch (err) {
      disposedErr = err;
    }
    expect(disposedErr).toBeInstanceOf(Error);
    expect((disposedErr as Error).message).toMatch(/disposed/i);
  });

  test("parseDocument takes inline macrotask fast path for oversized plain prose without spawning parseLane worker", async () => {
    const plainWorker = new LargeDocWorkerService({ thresholdChars: 1_024 });
    activeWorkers.push(plainWorker);

    const plainLarge = Array.from(
      { length: 1_200 },
      (_, idx) => `Plain paragraph ${idx} describing local knowledge storage and search quality.`,
    ).join("\n\n");
    expect(plainLarge.length).toBeGreaterThan(65_536);

    const parsedPlain = await plainWorker.parseDocument(plainLarge);
    expect(plainWorker.hasActiveWorker).toBe(false);
    expect(parsedPlain).toEqual(parseDocumentOnce(plainLarge));

    plainWorker.dispose();
    let disposedPlainErr: unknown = null;
    try {
      await plainWorker.parseDocument(plainLarge);
    } catch (err) {
      disposedPlainErr = err;
    }
    expect(disposedPlainErr).toBeInstanceOf(Error);
    expect((disposedPlainErr as Error).message).toMatch(/disposed/i);

    const mdWorker = new LargeDocWorkerService({ thresholdChars: 1_024 });
    activeWorkers.push(mdWorker);
    const structuredLarge = `# Heading\n\n${plainLarge}`;
    expect(structuredLarge.length).toBeGreaterThan(65_536);
    const parsedStructured = await mdWorker.parseDocument(structuredLarge);
    expect(mdWorker.hasActiveWorker).toBe(true);
    expect(parsedStructured).toEqual(parseDocumentOnce(structuredLarge));
  });

  test("parseDocumentCached does not pin multi-hundred-KiB strings in module cache", () => {
    const bigMd = `# Big\n\n${"z".repeat(LARGE_DOC_WORKER_THRESHOLD_CHARS)}`;
    const first = parseDocumentOnceCached(bigMd);
    const second = parseDocumentOnceCached(bigMd);
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });

  test("chunkAndEmbedEntity returns matching drafts and local vectors off-thread and isolates parseLane", async () => {
    const worker = new LargeDocWorkerService({ thresholdChars: 2_048 });
    activeWorkers.push(worker);

    const contentMarkdown = `# Chunk Doc\n\n${Array.from(
      { length: 120 },
      (_, i) => `Paragraph ${i}: Inkade background semantic chunking runs inside a bounded worker lane.`,
    ).join("\n\n")}`;

    const input = {
      entityType: "document" as const,
      entityId: asDocumentId("doc_worker_chunk"),
      scopeRootType: "document" as const,
      scopeRootId: "doc_worker_chunk",
      trustTier: "owner_authored" as const,
      title: "Chunk Doc",
      kind: "article" as const,
      contentMarkdown,
      tags: ["perf"],
    };

    const [chunkRes, parseRes] = await Promise.all([
      worker.chunkAndEmbedEntity(input, {
        embedLocal: true,
        dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
      }),
      worker.parseDocument(contentMarkdown),
    ]);

    expect(chunkRes.ranAsync).toBe(true);
    const expectedDrafts = chunkEntityContent(input, { tokenCounter: "estimate" });
    expect(chunkRes.drafts).toEqual(expectedDrafts);
    expect(chunkRes.localVectors).not.toBeNull();
    expect(chunkRes.localVectors).toHaveLength(expectedDrafts.length);
    expect(chunkRes.localVectors?.[0]).toEqual(
      computeLocalTextEmbedding(expectedDrafts[0]!.contentText, DEFAULT_LOCAL_EMBEDDING_DIMENSIONS),
    );
    expect(parseRes).toEqual(parseDocumentOnce(contentMarkdown));

    const noEmbed = await worker.chunkAndEmbedEntity(input, {
      embedLocal: false,
      dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
    });
    expect(noEmbed.ranAsync).toBe(true);
    expect(noEmbed.localVectors).toBeNull();
  });

  test("large single no-space block chunks consistently across bounded window slicing", () => {
    const noSpace = "v".repeat(160_000);
    const chunks = chunkDocumentContent({
      entityType: "document",
      entityId: "doc_nospace_win",
      title: "NoSpace",
      kind: "article",
      contentMarkdown: noSpace,
    });
    expect(chunks.length).toBeGreaterThan(20);
    expect(chunks.every((c) => c.contentText.length > 0 && c.tokenCount > 0)).toBe(true);
  });

  test("C1 stale async indexing never resurrects a trashed document or leaks worker on shutdown", async () => {
    const { instance } = await createTestApp();
    const principal = makeOwnerPrincipal();
    const bigBody = Array.from(
      { length: 2_500 },
      (_, i) => `c1stale line ${String(i).padStart(4, "0")} ${"m".repeat(52)}`,
    ).join("\n");
    expect(bigBody.length).toBeGreaterThan(LARGE_DOC_WORKER_THRESHOLD_CHARS);

    const created = await instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "C1 Stale Test",
      contentMarkdown: bigBody,
    });
    await instance.services.document.trashDocument(principal, created.id);
    await instance.services.semanticSearch.drainPendingJobs();

    const chunks = await instance.kernel.searchRag.listEntityChunks(principal.workspaceId, {
      entityType: "document",
      entityIds: [created.id],
    });
    expect(chunks).toHaveLength(0);

    const ftsHits = await instance.kernel.searchRag.searchFts(principal.workspaceId, "c1stale");
    expect(ftsHits.filter((h) => h.entityId === created.id)).toHaveLength(0);
    expect(instance.services.largeDocWorker.hasActiveWorker).toBe(true);

    // Also prove crash self-heal: after dropping persisted chunks, startup repair re-schedules indexing
    const restored = await instance.services.document.restoreDocument(principal, created.id);
    await instance.services.semanticSearch.drainPendingJobs();
    await instance.kernel.searchRag.deleteEntityChunks(principal.workspaceId, {
      entityType: "document",
      entityId: restored.id,
    });
    const repaired = await instance.services.semanticSearch.scheduleMissingChunkRepair([
      principal.workspaceId,
    ]);
    expect(repaired).toBeGreaterThanOrEqual(1);
    await instance.services.semanticSearch.drainPendingJobs();
    const repairedChunks = await instance.kernel.searchRag.listEntityChunks(principal.workspaceId, {
      entityType: "document",
      entityIds: [restored.id],
    });
    expect(repairedChunks.length).toBeGreaterThan(0);

    await instance.shutdown();
    expect(instance.services.largeDocWorker.hasActiveWorker).toBe(false);
  });

  test("rejects queue overflow and terminates cleanly on dispose", async () => {
    const worker = new LargeDocWorkerService({ thresholdChars: 16, maxQueueLength: 1 });
    activeWorkers.push(worker);
    const body = "a".repeat(256);
    const p1 = worker.parseDocument(body);
    const p2 = worker.parseDocument(body);
    const p3 = worker.parseDocument(body);
    let overflowErr: unknown = null;
    try {
      await p3;
    } catch (err) {
      overflowErr = err;
    }
    expect(overflowErr).toBeInstanceOf(Error);
    expect((overflowErr as Error).message).toMatch(/queue is full/i);
    await Promise.allSettled([p1, p2]);
  });

  test("enforces exact threshold boundary, auto-terminates idle worker, and handles timeout recovery", async () => {
    const worker = new LargeDocWorkerService({
      thresholdChars: 64,
      idleTerminateMs: 40,
      taskTimeoutMs: 5_000,
    });
    activeWorkers.push(worker);

    // Exactly threshold - 1 runs inline without spawning a worker.
    await worker.parseDocument("a".repeat(63));
    expect(worker.hasActiveWorker).toBe(false);

    // Exactly threshold spawns the parse worker BEFORE any chunk worker runs.
    await worker.parseDocument("b".repeat(64));
    expect(worker.hasActiveWorker).toBe(true);
    await Bun.sleep(100);
    expect(worker.hasActiveWorker).toBe(false);

    const smallChunk = await worker.chunkAndEmbedEntity(
      {
        entityType: "document",
        entityId: "doc_inline_chunk",
        title: "Inline",
        kind: "article",
        contentMarkdown: "x".repeat(63),
      },
      { embedLocal: false, dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS },
    );
    expect(smallChunk.ranAsync).toBe(false);
    expect(worker.hasActiveWorker).toBe(false);

    const exactThresholdChunk = await worker.chunkAndEmbedEntity(
      {
        entityType: "document",
        entityId: "doc_exact_chunk",
        title: "Exact",
        kind: "article",
        contentMarkdown: "x".repeat(64),
      },
      { embedLocal: false, dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS },
    );
    expect(exactThresholdChunk.ranAsync).toBe(true);
    expect(worker.hasActiveWorker).toBe(true);
    await Bun.sleep(100);
    expect(worker.hasActiveWorker).toBe(false);

    // Back-to-back calls separated by less than idleTerminateMs must cancel the idle timer.
    const r1 = await worker.parseDocument("c".repeat(80));
    await Bun.sleep(20);
    const r2 = await worker.parseDocument("d".repeat(80));
    await Bun.sleep(20);
    expect(r1.plainText).toBe("c".repeat(80));
    expect(r2.plainText).toBe("d".repeat(80));
    expect(worker.hasActiveWorker).toBe(true);

    // idleTerminateMs = 0 disables automatic idle termination.
    const sticky = new LargeDocWorkerService({ thresholdChars: 16, idleTerminateMs: 0 });
    activeWorkers.push(sticky);
    await sticky.parseDocument("e".repeat(32));
    await Bun.sleep(60);
    expect(sticky.hasActiveWorker).toBe(true);

    // Timeout resets broken worker cleanly and allows a subsequent call to succeed.
    const flaky = new LargeDocWorkerService({ thresholdChars: 16, taskTimeoutMs: 1 });
    activeWorkers.push(flaky);
    let timedOutErr: unknown = null;
    try {
      await flaky.parseDocument(`# T\n\n${"word ".repeat(20_000)}`);
    } catch (err) {
      timedOutErr = err;
    }
    expect(timedOutErr).toBeInstanceOf(Error);
    expect((timedOutErr as Error).message).toMatch(/timed out/i);
    expect(flaky.hasActiveWorker).toBe(false);
  });

  test("falls back safely to main thread when Worker construction fails", async () => {
    const warnings: string[] = [];
    const logger = {
      warn: (_obj: unknown, msg?: string) => {
        warnings.push(msg ?? "warn");
      },
      info: () => undefined,
      debug: () => undefined,
      error: () => undefined,
      trace: () => undefined,
      fatal: () => undefined,
      child: () => logger,
    };
    const origWorker = globalThis.Worker;
    globalThis.Worker = function ThrowingWorker() {
      throw new Error("Worker unavailable in test runtime");
    } as unknown as typeof Worker;
    try {
      const service = new LargeDocWorkerService({
        thresholdChars: 32,
        logger: logger as unknown as ConstructorParameters<typeof LargeDocWorkerService>[0] extends infer O ? O extends { logger?: infer L } ? L : never : never,
      });
      activeWorkers.push(service);
      const md = `# Fallback\n\n${"hello world ".repeat(10)}`;
      const parsed = await service.parseDocument(md);
      expect(parsed).toEqual(parseDocumentOnce(md));
      expect(service.hasActiveWorker).toBe(false);

      const chunkRes = await service.chunkAndEmbedEntity(
        {
          entityType: "document",
          entityId: "doc_fallback_chunk",
          title: "Fallback",
          kind: "article",
          contentMarkdown: md,
        },
        { embedLocal: true, dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS },
      );
      expect(chunkRes.ranAsync).toBe(true);
      expect(chunkRes.drafts).toEqual(
        chunkEntityContent(
          {
            entityType: "document",
            entityId: "doc_fallback_chunk",
            title: "Fallback",
            kind: "article",
            contentMarkdown: md,
          },
          { tokenCounter: "estimate" },
        ),
      );
      expect(chunkRes.localVectors).toHaveLength(chunkRes.drafts.length);
      expect(warnings.length).toBeGreaterThanOrEqual(1);
    } finally {
      globalThis.Worker = origWorker;
    }
  });

  test("fails fast without waiting for taskTimeoutMs on onmessageerror and unexpected close", async () => {
    const origWorker = globalThis.Worker;
    let mode: "messageerror" | "close" = "messageerror";
    globalThis.Worker = class FakeWorker extends EventTarget {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent) => void) | null = null;
      postMessage(): void {
        queueMicrotask(() => {
          if (mode === "messageerror") {
            this.onmessageerror?.(new MessageEvent("messageerror"));
          } else {
            this.dispatchEvent(new Event("close"));
          }
        });
      }
      terminate(): void {
        // noop
      }
      unref(): void {
        // noop
      }
    };
    try {
      const service = new LargeDocWorkerService({
        thresholdChars: 16,
        taskTimeoutMs: 10_000,
      });
      activeWorkers.push(service);
      const t0 = performance.now();
      let msgErr: unknown = null;
      try {
        await service.parseDocument("x".repeat(64));
      } catch (err) {
        msgErr = err;
      }
      expect(msgErr).toBeInstanceOf(Error);
      expect((msgErr as Error).message).toMatch(/deserialize|message|clone|worker/i);
      expect(performance.now() - t0).toBeLessThan(1_000);
      expect(service.hasActiveWorker).toBe(false);

      mode = "close";
      const t1 = performance.now();
      let closeErr: unknown = null;
      try {
        await service.parseDocument("y".repeat(64));
      } catch (err) {
        closeErr = err;
      }
      expect(closeErr).toBeInstanceOf(Error);
      expect((closeErr as Error).message).toMatch(/closed|exited|worker/i);
      expect(performance.now() - t1).toBeLessThan(1_000);
      expect(service.hasActiveWorker).toBe(false);
    } finally {
      globalThis.Worker = origWorker;
    }
  });

  test("dispose sends graceful shutdown + unref and falls back to terminate if postMessage throws", async () => {
    const origWorker = globalThis.Worker;
    let unrefCalls = 0;
    let terminateCalls = 0;
    let throwOnShutdown = false;
    const posted: unknown[] = [];

    globalThis.Worker = class GracefulShutdownWorker extends EventTarget {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent) => void) | null = null;
      postMessage(msg: unknown): void {
        posted.push(msg);
        if (typeof msg === "object" && msg !== null && "kind" in msg && msg.kind === "shutdown") {
          if (throwOnShutdown) throw new Error("port closed");
          return;
        }
        queueMicrotask(() => {
          const req = msg as { id: number; kind: "parse" };
          this.onmessage?.(
            new MessageEvent("message", {
              data: { id: req.id, kind: "parse", ok: true, result: parseDocumentOnce("ok") },
            }),
          );
        });
      }
      unref(): void {
        unrefCalls += 1;
      }
      terminate(): void {
        terminateCalls += 1;
      }
    };

    try {
      const s1 = new LargeDocWorkerService({ thresholdChars: 4 });
      activeWorkers.push(s1);
      await s1.parseDocument("hello world");
      s1.dispose();
      expect(unrefCalls).toBe(1);
      expect(terminateCalls).toBe(0);
      expect(posted.some((m) => typeof m === "object" && m !== null && "kind" in m && m.kind === "shutdown")).toBe(true);

      throwOnShutdown = true;
      const s2 = new LargeDocWorkerService({ thresholdChars: 4 });
      activeWorkers.push(s2);
      await s2.parseDocument("hello world");
      s2.dispose();
      expect(unrefCalls).toBe(2);
      expect(terminateCalls).toBe(1);
    } finally {
      globalThis.Worker = origWorker;
    }
  });

  test("C1 double re-check prevents hard-delete resurrection during async embedding and retries on same-ms tag change", async () => {
    let releaseEmbed!: () => void;
    let embedEntered!: () => void;
    const embedStarted = new Promise<void>((resolve) => {
      embedEntered = resolve;
    });
    const embedGate = new Promise<void>((resolve) => {
      releaseEmbed = resolve;
    });
    const delayedEmbedder: EmbeddingProvider = {
      providerName: "openai",
      model: "c1-race-mock",
      embed: (text) => Promise.resolve(computeLocalTextEmbedding(text, 16)),
      async embedMany(texts) {
        embedEntered();
        await embedGate;
        return texts.map((t) => computeLocalTextEmbedding(t, 16));
      },
    };
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-c1-race-",
      embeddingProvider: delayedEmbedder,
    });
    const principal = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "C1 Embed Race",
      contentMarkdown: "raceembedneedle content to embed",
      tags: ["public"],
    });
    // Hydrate vector bucket so upsertEntityEntriesIfActive is live during the race.
    await instance.services.vectorIndex.replaceWorkspaceIndex(
      principal.workspaceId,
      "openai:c1-race-mock",
      16,
      [],
    );

    await embedStarted;
    const trashed = await instance.services.document.trashDocument(principal, doc.id);
    const deletePromise = instance.services.document.hardDeleteDocument(
      principal,
      doc.id,
      trashed.trashGeneration!,
    );
    releaseEmbed();
    await deletePromise;
    await instance.services.semanticSearch.drainPendingJobs();

    const hitsAfterDelete = await instance.services.vectorIndex.searchChunks({
      workspaceId: principal.workspaceId,
      modelKey: "openai:c1-race-mock",
      dimensions: 16,
      mode: "semantic",
      queryText: "",
      queryVector: computeLocalTextEmbedding("raceembedneedle content to embed", 16),
      authorizedEntityKeys: [`document:${doc.id}`],
      limit: 5,
    });
    expect(hitsAfterDelete).toHaveLength(0);
    const remainingChunks = await instance.kernel.searchRag.listEntityChunks(principal.workspaceId, {
      entityType: "document",
      entityIds: [doc.id],
    });
    expect(remainingChunks).toHaveLength(0);

    // Same-millisecond tag mutation while direct indexEntity is suspended in embedding must retry with new tags.
    let secondEntered!: () => void;
    let releaseSecond!: () => void;
    let suspendNextEmbed = false;
    const tagRaceEmbedder: EmbeddingProvider = {
      providerName: "openai",
      model: "c1-tag-race",
      embed: (text) => Promise.resolve(computeLocalTextEmbedding(text, 16)),
      async embedMany(texts) {
        if (suspendNextEmbed) {
          suspendNextEmbed = false;
          secondEntered();
          await new Promise<void>((resolve) => {
            releaseSecond = resolve;
          });
        }
        return texts.map((t) => computeLocalTextEmbedding(t, 16));
      },
    };
    const tagHarness = await createTestApp({
      inMemory: true,
      prefix: "inkade-c1-tag-race-",
      embeddingProvider: tagRaceEmbedder,
    });
    const tagDoc = await tagHarness.instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tag Race",
      contentMarkdown: "tagraceneedle body",
      tags: ["open"],
    });
    await tagHarness.instance.services.semanticSearch.drainPendingJobs();
    // Drop cached embeddings so the direct indexEntity enters embedMany cleanly.
    tagHarness.instance.sqlite.query("DELETE FROM chunk_embeddings").run();
    await tagHarness.instance.services.vectorIndex.replaceWorkspaceIndex(
      principal.workspaceId,
      "openai:c1-tag-race",
      16,
      [],
    );
    const firstReady = new Promise<void>((resolve) => {
      secondEntered = resolve;
    });
    suspendNextEmbed = true;
    const directIndexPromise = tagHarness.instance.services.semanticSearch.indexEntity(
      principal.workspaceId,
      { entityType: "document", entityId: tagDoc.id },
    );
    await firstReady;
    // Update tag in place keeping exact same updated_at timestamp to force same-ms collision!
    tagHarness.instance.sqlite
      .query("DELETE FROM entity_tags WHERE entity_type = 'document' AND entity_id = ?")
      .run(tagDoc.id);
    tagHarness.instance.sqlite
      .query(
        "INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at) VALUES (?, ?, ?, 'document', ?, 'secret', ?)",
      )
      .run("etg_c1_secret", principal.workspaceId, DEFAULT_SPACE_IDS.research, tagDoc.id, tagDoc.updatedAt);
    releaseSecond();
    await directIndexPromise;
    await tagHarness.instance.services.semanticSearch.drainPendingJobs();

    const oldTagHits = await tagHarness.instance.services.vectorIndex.searchChunks({
      workspaceId: principal.workspaceId,
      modelKey: "openai:c1-tag-race",
      dimensions: 16,
      mode: "semantic",
      queryText: "",
      queryVector: computeLocalTextEmbedding("tagraceneedle body", 16),
      authorizedEntityKeys: [`document:${tagDoc.id}`],
      tag: "open",
      limit: 5,
    });
    expect(oldTagHits).toHaveLength(0);
    const newTagHits = await tagHarness.instance.services.vectorIndex.searchChunks({
      workspaceId: principal.workspaceId,
      modelKey: "openai:c1-tag-race",
      dimensions: 16,
      mode: "semantic",
      queryText: "",
      queryVector: computeLocalTextEmbedding("tagraceneedle body", 16),
      authorizedEntityKeys: [`document:${tagDoc.id}`],
      tag: "secret",
      limit: 5,
    });
    expect(newTagHits).toHaveLength(1);
  });

  test("tokenizeForFts matches tokenizeForFtsIndex on both inline and worker paths", async () => {
    const worker = new LargeDocWorkerService({ thresholdChars: 1_024 });
    activeWorkers.push(worker);

    const belowThreshold = "a".repeat(1_023);
    expect(await worker.tokenizeForFts(belowThreshold)).toBe(tokenizeForFtsIndex(belowThreshold));
    expect(worker.hasActiveWorker).toBe(false);

    const exactThreshold = "a".repeat(1_024);
    expect(await worker.tokenizeForFts(exactThreshold)).toBe(tokenizeForFtsIndex(exactThreshold));
    expect(worker.hasActiveWorker).toBe(true);

    const largeText = `${"alpha beta gamma 中文分词 ".repeat(100)} TAILTOKEN`;
    expect(largeText.length).toBeGreaterThan(1_024);
    expect(await worker.tokenizeForFts(largeText)).toBe(tokenizeForFtsIndex(largeText));
    expect(worker.hasActiveWorker).toBe(true);
  });

  test("unpacks Float64Array buffers, ignores zero dimensions and mismatched IDs, and handles empty onerror message", async () => {
    const origWorker = globalThis.Worker;
    let mode: "zero-dim" | "stale-id" | "empty-error" = "zero-dim";
    let staleRef: ((event: MessageEvent) => void) | null = null;
    globalThis.Worker = class ProtocolWorker extends EventTarget {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent) => void) | null = null;
      postMessage(msg: unknown): void {
        if (typeof msg === "object" && msg !== null && "kind" in msg && msg.kind === "shutdown") {
          return;
        }
        const req = msg as { id: number; kind: string };
        queueMicrotask(() => {
          if (mode === "zero-dim") {
            this.onmessage?.(
              new MessageEvent("message", {
                data: {
                  id: req.id,
                  kind: "chunk_and_embed",
                  ok: true,
                  result: {
                    drafts: [],
                    localVectors: [[1, 2]],
                    localVectorsBuffer: new Float64Array(0),
                    localVectorDimensions: 0,
                  },
                },
              }),
            );
            return;
          }
          if (mode === "stale-id") {
            this.onmessage?.(
              new MessageEvent("message", {
                data: {
                  id: req.id + 999,
                  kind: "chunk_and_embed",
                  ok: true,
                  result: { drafts: [], localVectors: [[9, 9]] },
                },
              }),
            );
            this.onmessage?.(
              new MessageEvent("message", {
                data: {
                  id: req.id,
                  kind: "chunk_and_embed",
                  ok: true,
                  result: {
                    drafts: [],
                    localVectors: null,
                    localVectorsBuffer: new Float64Array([1, 2, 3, 4]),
                    localVectorDimensions: 2,
                  },
                },
              }),
            );
            return;
          }
          staleRef = this.onmessage;
          this.onerror?.(new ErrorEvent("error", { message: "" }));
        });
      }
      terminate(): void {
        // noop
      }
      unref(): void {
        // noop
      }
    };
    try {
      const svc = new LargeDocWorkerService({ thresholdChars: 4, taskTimeoutMs: 5_000 });
      activeWorkers.push(svc);
      const chunkInput = {
        entityType: "document" as const,
        entityId: "doc_proto_test",
        title: "Proto",
        kind: "article" as const,
        contentMarkdown: "hello world",
      };

      const zeroDim = await svc.chunkAndEmbedEntity(chunkInput, { embedLocal: true, dimensions: 0 });
      expect(zeroDim.localVectors).toEqual([[1, 2]]);

      mode = "stale-id";
      const unpacked = await svc.chunkAndEmbedEntity(chunkInput, { embedLocal: true, dimensions: 2 });
      expect(unpacked.localVectors).toEqual([[1, 2], [3, 4]]);

      const parseSvc = new LargeDocWorkerService({ thresholdChars: 4, taskTimeoutMs: 5_000 });
      activeWorkers.push(parseSvc);
      let crashedWorker: { onmessage: ((event: MessageEvent) => void) | null } | null = null;
      mode = "empty-error";
      let crashErr: unknown = null;
      try {
        await parseSvc.parseDocument("hello world");
      } catch (err) {
        crashErr = err;
      }
      crashedWorker = { onmessage: staleRef };
      expect(crashErr).toBeInstanceOf(Error);
      expect((crashErr as Error).message).toMatch(/crashed/i);
      expect(typeof crashedWorker.onmessage).toBe("function");
      expect(parseSvc.hasActiveWorker).toBe(false);
    } finally {
      globalThis.Worker = origWorker;
    }
  });

  test("direct indexEntity with >=64 chunks survives concurrent hardDelete during yield and embedding without FK errors", async () => {
    let releaseEmbed!: () => void;
    let embedEntered!: () => void;
    let shouldPauseEmbed = false;
    const embedStarted = new Promise<void>((resolve) => {
      embedEntered = resolve;
    });
    const embedGate = new Promise<void>((resolve) => {
      releaseEmbed = resolve;
    });
    const origEmbedMany = async (texts: readonly string[]): Promise<readonly (readonly number[])[]> => {
      if (shouldPauseEmbed) {
        shouldPauseEmbed = false;
        embedEntered();
        await embedGate;
      }
      return texts.map((t) => computeLocalTextEmbedding(t, 8));
    };
    const embedder: EmbeddingProvider = {
      providerName: "openai",
      model: "yield-fk-race-mock",
      embed: (text) => Promise.resolve(computeLocalTextEmbedding(text, 8)),
      embedMany: origEmbedMany,
    };
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-yield-fk-race-",
      embeddingProvider: embedder,
    });
    const principal = makeOwnerPrincipal();
    const longSections = Array.from(
      { length: 72 },
      (_, idx) => `## Section ${idx}\n\n${`Detailed paragraph content for section ${idx}. `.repeat(30)}`,
    ).join("\n\n");
    const doc = await instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Large Yield FK Race",
      contentMarkdown: longSections,
    });
    await instance.services.semanticSearch.drainPendingJobs();

    // Case 1: hard delete lands during the >=64-chunk setTimeout(0) yield -> post-yield guard aborts before embedMany.
    const activeChunks = await instance.kernel.searchRag.listEntityChunks(principal.workspaceId, {
      entityType: "document",
      entityIds: [doc.id],
    });
    expect(activeChunks.length).toBeGreaterThanOrEqual(64);
    instance.sqlite.query("DELETE FROM chunk_embeddings").run();

    const docYield = await instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Large Yield Abort",
      contentMarkdown: longSections,
    });
    await instance.services.semanticSearch.drainPendingJobs();
    instance.sqlite.query("DELETE FROM chunk_embeddings").run();
    let embedCalledDuringYieldCase = false;
    embedder.embedMany = (texts) => {
      embedCalledDuringYieldCase = true;
      return origEmbedMany(texts);
    };
    const origReplaceEntityChunks = instance.kernel.searchRag.replaceEntityChunks.bind(
      instance.kernel.searchRag,
    );
    let injectedYieldDelete = false;
    let resolveYieldDelete!: () => void;
    let rejectYieldDelete!: (err: unknown) => void;
    const yieldDeleteDone = new Promise<void>((resolve, reject) => {
      resolveYieldDelete = resolve;
      rejectYieldDelete = reject;
    });
    instance.kernel.searchRag.replaceEntityChunks = async (...args) => {
      const res = await origReplaceEntityChunks(...args);
      if (!injectedYieldDelete && args[2].entityId === docYield.id && res.length >= 64) {
        injectedYieldDelete = true;
        // Run trash + hard-delete in a microtask so the DB purge executes before setTimeout(0)
        // resumes, without blocking opTails ahead of hardDeleteDocument's post-commit eviction.
        queueMicrotask(() => {
          void (async () => {
            try {
              const t = await instance.services.document.trashDocument(principal, docYield.id);
              await instance.services.document.hardDeleteDocument(
                principal,
                docYield.id,
                t.trashGeneration!,
              );
              resolveYieldDelete();
            } catch (err) {
              rejectYieldDelete(err);
            }
          })();
        });
      }
      return res;
    };
    try {
      const yieldRes = await instance.services.semanticSearch.indexEntity(principal.workspaceId, {
        entityType: "document",
        entityId: docYield.id,
      });
      await yieldDeleteDone;
      expect(injectedYieldDelete).toBe(true);
      expect(embedCalledDuringYieldCase).toBe(false);
      expect(yieldRes).toEqual({ skipped: true, chunksCount: 0 });
    } finally {
      instance.kernel.searchRag.replaceEntityChunks = origReplaceEntityChunks;
      embedder.embedMany = origEmbedMany;
    }

    // Case 2: hard delete lands while embedMany is suspended -> upsertChunkEmbeddings skips deleted chunks cleanly.
    shouldPauseEmbed = true;
    const directIndexPromise = instance.services.semanticSearch.indexEntity(principal.workspaceId, {
      entityType: "document",
      entityId: doc.id,
    });
    await embedStarted;
    const trashed = await instance.services.document.trashDocument(principal, doc.id);
    const deletePromise = instance.services.document.hardDeleteDocument(
      principal,
      doc.id,
      trashed.trashGeneration!,
    );
    releaseEmbed();
    const [directRes] = await Promise.all([directIndexPromise, deletePromise]);
    expect(directRes).toEqual({ skipped: true, chunksCount: 0 });

    const remainingChunks = await instance.kernel.searchRag.listEntityChunks(principal.workspaceId, {
      entityType: "document",
      entityIds: [doc.id],
    });
    expect(remainingChunks).toHaveLength(0);
    const remainingEmbeddings = instance.sqlite
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM chunk_embeddings")
      .get();
    expect(remainingEmbeddings?.count ?? 0).toBe(0);
  });
});

/** Deterministic stand-in worker: replies to FTS tokenization instantly, holds PDF extraction. */
class FakeLaneWorker implements LargeDocWorkerHandle {
  onmessage: ((event: MessageEvent<LargeDocWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  private readonly closeListeners = new Set<() => void>();
  private pendingPdf: { readonly id: number } | null = null;

  get pendingPdfCount(): number {
    return this.pendingPdf === null ? 0 : 1;
  }

  postMessage(message: LargeDocWorkerRequest, _transfer?: Transferable[]): void {
    if (message.kind === "extract_pdf") {
      this.pendingPdf = { id: message.id };
      return;
    }
    if (message.kind === "tokenize_fts") {
      const result = tokenizeForFtsIndex(message.text);
      queueMicrotask(() => {
        this.emit({ id: message.id, kind: "tokenize_fts", ok: true, result });
      });
      return;
    }
    if (message.kind === "parse") {
      this.emit({ id: message.id, kind: "parse", ok: true, result: parseDocumentOnce(message.markdown) });
      return;
    }
    for (const listener of [...this.closeListeners]) listener();
  }

  addEventListener(type: string, listener: () => void): void {
    if (type === "close") this.closeListeners.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    if (type === "close") this.closeListeners.delete(listener);
  }

  terminate(): void {
    // noop
  }

  unref(): void {
    // noop
  }

  /** Completes the parked PDF extraction with a validated `ready` result. */
  resolvePdf(): void {
    const request = this.pendingPdf;
    if (request === null) return;
    this.pendingPdf = null;
    const pagesPayload = JSON.stringify({
      totalPages: 1,
      pages: [{ page: 1, text: "fake lane" }],
    });
    const metadataPayload = JSON.stringify({ pageCount: 1 });
    const textPayload = JSON.stringify("fake lane");
    this.emit({
      id: request.id,
      kind: "extract_pdf",
      ok: true,
      result: {
        status: "ready",
        derivatives: [
          { kind: "pdf_pages", payloadJson: pagesPayload, byteSize: Buffer.byteLength(pagesPayload, "utf8") },
          { kind: "metadata", payloadJson: metadataPayload, byteSize: Buffer.byteLength(metadataPayload, "utf8") },
          { kind: "extracted_text", payloadJson: textPayload, byteSize: Buffer.byteLength(textPayload, "utf8") },
        ],
        indexText: "fake lane",
      },
    });
  }

  private emit(response: LargeDocWorkerResponse): void {
    this.onmessage?.(new MessageEvent("message", { data: response }));
  }
}

describe("LargeDocWorkerService pdfLane", () => {
  test("extractPdf rejects when the worker is unavailable instead of parsing on the main thread", async () => {
    const service = new LargeDocWorkerService({
      thresholdChars: 32,
      workerFactory: () => {
        throw new Error("worker unavailable in test runtime");
      },
    });
    activeWorkers.push(service);
    let pdfErr: unknown = null;
    try {
      await service.extractPdf(buildMinimalPdfBytes("worker-down"));
    } catch (err) {
      pdfErr = err;
    }
    expect(pdfErr).toBeInstanceOf(Error);
    expect((pdfErr as Error).name).toBe("WorkerUnavailableError");
    expect((pdfErr as Error).message).toMatch(/unavailable/);
    expect(service.hasActiveWorker).toBe(false);

    // Parse/index lanes keep their documented main-thread fallback: only PDF refuses to do so.
    const markdown = `# Fallback\n\n${"hello world ".repeat(10)}`;
    expect(await service.parseDocument(markdown)).toEqual(parseDocumentOnce(markdown));
    expect(await service.tokenizeForFts("z".repeat(64))).toBe(tokenizeForFtsIndex("z".repeat(64)));
  });

  test("a busy pdfLane never head-blocks indexLane FTS tokenization", async () => {
    const lanes: FakeLaneWorker[] = [];
    const service = new LargeDocWorkerService({
      thresholdChars: 16,
      workerFactory: () => {
        const lane = new FakeLaneWorker();
        lanes.push(lane);
        return lane;
      },
    });
    activeWorkers.push(service);

    const pdfPromise = service.extractPdf(buildMinimalPdfBytes("lane independence"));
    const text = "q".repeat(256);
    const tokenized = await service.tokenizeForFts(text);
    expect(tokenized).toBe(tokenizeForFtsIndex(text));
    // The PDF task is still parked on the pdf lane: tokenization did not wait behind it.
    expect(lanes.some((lane) => lane.pendingPdfCount > 0)).toBe(true);

    for (const lane of lanes) lane.resolvePdf();
    const pdf = await pdfPromise;
    expect(pdf.status).toBe("ready");
    expect(pdf.derivatives.map((entry) => entry.kind)).toEqual([
      "pdf_pages",
      "metadata",
      "extracted_text",
    ]);
  });
});
