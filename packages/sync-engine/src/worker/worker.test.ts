import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import type { SyncSearchDocInput } from "../types/index.ts";
import {
  attachSearchWorkerHost,
  createInProcessSearchIndex,
  MiniSearchSyncIndex,
  SearchWorkerClient,
  splitUtf8SafeStringChunks,
  tokenizeSyncText,
  type SearchWorkerMessageEvent,
  type SearchWorkerPortLike,
} from "../worker.ts";

const utf8Encoder = new TextEncoder();

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function createLinkedWorkerPorts(): {
  readonly clientPort: SearchWorkerPortLike;
  readonly hostPort: SearchWorkerPortLike;
  readonly sentToHost: unknown[];
} {
  const clientListeners = new Set<(event: SearchWorkerMessageEvent) => void>();
  const hostListeners = new Set<(event: SearchWorkerMessageEvent) => void>();
  const sentToHost: unknown[] = [];

  const hostPort: SearchWorkerPortLike = {
    postMessage(message) {
      queueMicrotask(() => {
        for (const listener of clientListeners) {
          listener({ data: message });
        }
      });
    },
    addEventListener(_type, listener) {
      hostListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      hostListeners.delete(listener);
    },
  };

  const clientPort: SearchWorkerPortLike = {
    postMessage(message) {
      sentToHost.push(message);
      queueMicrotask(() => {
        for (const listener of hostListeners) {
          listener({ data: message });
        }
      });
    },
    addEventListener(_type, listener) {
      clientListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      clientListeners.delete(listener);
    },
    terminate() {
      clientListeners.clear();
      hostListeners.clear();
    },
  };

  return { clientPort, hostPort, sentToHost };
}

describe("tokenizeSyncText hybrid tokenizer", () => {
  test("splits camelCase, PascalCase, snake_case, kebab-case, and dot/slash paths while preserving full token", () => {
    const camel = tokenizeSyncText("useDocumentDraft");
    expect(camel).toContain("use");
    expect(camel).toContain("document");
    expect(camel).toContain("draft");
    expect(camel).toContain("usedocumentdraft");

    const pascal = tokenizeSyncText("HTTPServerError");
    expect(pascal).toContain("http");
    expect(pascal).toContain("server");
    expect(pascal).toContain("error");
    expect(pascal).toContain("httpservererror");

    const snake = tokenizeSyncText("sync_changelog");
    expect(snake).toContain("sync");
    expect(snake).toContain("changelog");
    expect(snake).toContain("sync_changelog");

    const kebab = tokenizeSyncText("offline-sync");
    expect(kebab).toContain("offline");
    expect(kebab).toContain("sync");
    expect(kebab).toContain("offline-sync");

    const pathTokens = tokenizeSyncText("packages/sync-engine/src/worker.ts");
    expect(pathTokens).toContain("packages");
    expect(pathTokens).toContain("sync");
    expect(pathTokens).toContain("engine");
    expect(pathTokens).toContain("src");
    expect(pathTokens).toContain("worker");
    expect(pathTokens).toContain("ts");
    expect(pathTokens).toContain("packages/sync-engine/src/worker.ts");
  });

  test("splits Latin/digit and CJK boundaries without merging across scripts", () => {
    const tokens = tokenizeSyncText("离线同步Engine2026");
    expect(tokens).toContain("离线");
    expect(tokens).toContain("同步");
    expect(tokens).toContain("engine");
    expect(tokens).toContain("2026");
    expect(tokens).toContain("engine2026");
  });

  test("emits >=3-char CJK overlapping 2-grams without emitting single-char unigrams on multi-char body text", () => {
    const bodyThreePlus = tokenizeSyncText("中华人民共和国", { isTitleOrTag: false });
    expect(bodyThreePlus).toContain("共和国");
    expect(bodyThreePlus).toContain("共和");
    expect(bodyThreePlus).toContain("和国");
    for (const tok of bodyThreePlus) {
      expect(Array.from(tok).length).toBeGreaterThanOrEqual(2);
    }

    const bodyWithParticles = tokenizeSyncText("我们的离线冲突", { isTitleOrTag: false });
    expect(bodyWithParticles).toContain("我们");
    expect(bodyWithParticles).toContain("离线");
    expect(bodyWithParticles).toContain("冲突");
    expect(bodyWithParticles).not.toContain("的");
    expect(bodyWithParticles).not.toContain("离");
    expect(bodyWithParticles).not.toContain("线");

    // Isolated single CJK character is preserved
    expect(tokenizeSyncText("A知B", { isTitleOrTag: false })).toEqual(["a", "知", "b"]);
  });

  test("emits overlapping 2-grams across multi-char CJK runs for titles and tags", () => {
    const titleTokens = tokenizeSyncText("人工智能助手", { isTitleOrTag: true });
    expect(titleTokens).toContain("人工");
    expect(titleTokens).toContain("工智");
    expect(titleTokens).toContain("智能");
    expect(titleTokens).toContain("能助");
    expect(titleTokens).toContain("助手");
    expect(titleTokens).toContain("人工智能助手");
  });

  test("falls back cleanly to pure overlapping CJK 2-gram sliding window when Intl.Segmenter is disabled", () => {
    const shortRun = tokenizeSyncText("离线同步", { disableIntlSegmenter: true });
    expect(shortRun).toEqual(["离线同步", "离线", "线同", "同步"]);

    const longRun = tokenizeSyncText("分布式同步引擎架构", { disableIntlSegmenter: true });
    expect(longRun).not.toContain("分布式同步引擎架构");
    expect(longRun).toContain("分布");
    expect(longRun).toContain("布式");
    expect(longRun).toContain("同步");
    expect(longRun).toContain("引擎");
    expect(longRun).toContain("架构");

    expect(tokenizeSyncText("知", { disableIntlSegmenter: true })).toEqual(["知"]);
  });

  test("deduplicates tokens per call while preserving first-seen order", () => {
    const tokens = tokenizeSyncText("sync sync_changelog sync");
    expect(tokens).toEqual(["sync", "changelog", "sync_changelog"]);
  });
});

describe("MiniSearchSyncIndex", () => {
  test("never stores title, tags, or contentText in storeFields", async () => {
    const index = new MiniSearchSyncIndex();
    const docId = asDocumentId("doc_01JTESTSTOREFIELDS0001");
    await index.upsertDocuments([
      {
        id: docId,
        spaceId: asSpaceId("spc_alpha"),
        title: "Secret Title",
        contentText: "Very long secret body text that must never be stored in MiniSearch storedFields",
        tags: ["private", "sync"],
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ]);

    const stored = index.getStoredFieldsForDebug(docId);
    expect(stored).toEqual({
      id: docId,
      spaceId: "spc_alpha",
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    expect(stored?.["contentText"]).toBeUndefined();
    expect(stored?.["title"]).toBeUndefined();
    expect(stored?.["tagsText"]).toBeUndefined();

    const chunks = await index.exportChunks();
    const parsed = JSON.parse(chunks.join("")) as {
      readonly storedFields: Record<string, Record<string, unknown>>;
    };
    const firstStored = Object.values(parsed.storedFields)[0];
    expect(firstStored).toBeDefined();
    expect(Object.keys(firstStored ?? {}).sort()).toEqual(["id", "spaceId", "updatedAt"]);
  });

  test("supports upsert replacement, removal, spaceIds filtering, limit, fuzzy, and AbortSignal", async () => {
    const index = createInProcessSearchIndex();
    const doc1 = asDocumentId("doc_01JTEST1");
    const doc2 = asDocumentId("doc_01JTEST2");
    const doc3 = asDocumentId("doc_01JTEST3");

    await index.upsertDocuments([
      {
        id: doc1,
        spaceId: asSpaceId("spc_a"),
        title: "Offline Architecture",
        contentText: "Using useDocumentDraft hook and sqlite_fts5 engine",
        tags: ["sync"],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: doc2,
        spaceId: asSpaceId("spc_b"),
        title: "useDocumentDraft Guide",
        contentText: "Another space note on offline-sync",
        tags: ["guide"],
        updatedAt: "2026-12-02T00:00:00.000Z",
      },
      {
        id: doc3,
        spaceId: asSpaceId("spc_a"),
        title: "Old Draft",
        contentText: "obsolete content token",
        tags: [],
        updatedAt: "2026-12-03T00:00:00.000Z",
      },
    ]);

    // Title boost ranks doc2 above doc1 when unfiltered
    const allHits = await index.search("useDocumentDraft");
    expect(allHits.map((h) => h.id)).toEqual([doc2, doc1]);

    // spaceIds filter restricts to spc_a
    const filteredHits = await index.search("useDocumentDraft", {
      spaceIds: [asSpaceId("spc_a")],
    });
    expect(filteredHits.map((h) => h.id)).toEqual([doc1]);

    // Empty spaceIds short-circuits
    expect(await index.search("useDocumentDraft", { spaceIds: [] })).toEqual([]);

    // Fuzzy typo on >=4 char Latin identifier
    const fuzzyHits = await index.search("useDocumntDraft");
    expect(fuzzyHits.length).toBeGreaterThanOrEqual(1);

    // Upsert update replaces doc3 cleanly
    await index.upsertDocuments([
      {
        id: doc3,
        spaceId: asSpaceId("spc_a"),
        title: "Updated Replacement",
        contentText: "fresh replacement token",
        tags: [],
        updatedAt: "2026-12-04T00:00:00.000Z",
      },
    ]);
    expect(await index.search("obsolete")).toEqual([]);
    expect((await index.search("fresh")).map((h) => h.id)).toEqual([doc3]);

    // Remove and limit
    await index.removeDocuments([doc3]);
    expect(await index.search("fresh")).toEqual([]);
    expect((await index.search("useDocumentDraft", { limit: 1 })).length).toBe(1);

    // Pre-aborted AbortSignal throws AbortError
    const controller = new AbortController();
    controller.abort();
    let preAbortErr: unknown = null;
    try {
      await index.search("useDocumentDraft", { signal: controller.signal });
    } catch (err) {
      preAbortErr = err;
    }
    expect(preAbortErr).toBeInstanceOf(Error);
    expect((preAbortErr as Error).name).toBe("AbortError");
  });

  test("exports UTF-8 safe chunks (including surrogate pairs) and roundtrips via loadJSONAsync", async () => {
    const original = createInProcessSearchIndex();
    await original.replaceAll([
      {
        id: asDocumentId("doc_utf8_1"),
        spaceId: asSpaceId("spc_utf8"),
        title: "🚀 离线同步引擎与人工智能",
        contentText: "支持 useDocumentDraft、emoji 🧪🔍 以及 CJK 混合分词检索。",
        tags: ["同步", "离线"],
        updatedAt: "2026-12-05T00:00:00.000Z",
      },
      {
        id: asDocumentId("doc_utf8_2"),
        spaceId: asSpaceId("spc_utf8"),
        title: "SQLite FTS5 Adapter",
        contentText: "Dual-zone schema sqlite_fts5 with monotonic guards.",
        tags: ["sqlite"],
        updatedAt: "2026-12-05T01:00:00.000Z",
      },
    ]);

    const maxBytes = 128;
    const chunks = await original.exportChunks(maxBytes);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(utf8Encoder.encode(chunk).byteLength).toBeLessThanOrEqual(maxBytes);
      // Verify no broken UTF-16 surrogates inside any chunk
      expect(hasLoneSurrogate(chunk)).toBe(false);
    }

    const restored = createInProcessSearchIndex();
    await restored.importChunks(chunks);
    expect((await restored.getStats()).docCount).toBe(2);
    expect((await restored.search("离线同步")).map((h) => h.id)).toEqual([
      asDocumentId("doc_utf8_1"),
    ]);
    expect((await restored.search("sqlite_fts")).map((h) => h.id)).toEqual([
      asDocumentId("doc_utf8_2"),
    ]);

    // Verify splitUtf8SafeStringChunks handles dense emoji strings without cutting surrogate pairs
    const emojiStr = "🚀🧪🔍离线同步".repeat(25);
    const emojiChunks = splitUtf8SafeStringChunks(emojiStr, 17);
    expect(emojiChunks.join("")).toBe(emojiStr);
    for (const chunk of emojiChunks) {
      expect(utf8Encoder.encode(chunk).byteLength).toBeLessThanOrEqual(17);
      expect(hasLoneSurrogate(chunk)).toBe(false);
    }
  });
});

describe("Worker RPC host and SearchWorkerClient", () => {
  test("executes RPC lifecycle and forwards AbortSignal cancellation as cancel message", async () => {
    const { clientPort, hostPort, sentToHost } = createLinkedWorkerPorts();
    const detachHost = attachSearchWorkerHost(hostPort);
    const client = new SearchWorkerClient(clientPort);

    try {
      await client.upsertDocuments([
        {
          id: asDocumentId("doc_rpc_1"),
          spaceId: asSpaceId("spc_rpc"),
          title: "Worker RPC Doc",
          contentText: "useDocumentDraft 离线冲突",
          tags: ["worker"],
          updatedAt: "2026-12-06T00:00:00.000Z",
        },
      ]);

      const hits = await client.search("useDocumentDraft");
      expect(hits.map((h) => h.id)).toEqual([asDocumentId("doc_rpc_1")]);

      const stats = await client.getStats();
      expect(stats.docCount).toBe(1);
      expect(stats.estimatedBytes).toBeGreaterThan(0);

      // Abort mid-flight: rejects immediately and sends { type: "cancel", requestId }
      const abortController = new AbortController();
      const pendingSearch = client.search("离线冲突", { signal: abortController.signal });
      abortController.abort();
      let rpcAbortErr: unknown = null;
      try {
        await pendingSearch;
      } catch (err) {
        rpcAbortErr = err;
      }
      expect(rpcAbortErr).toBeInstanceOf(Error);
      expect((rpcAbortErr as Error).name).toBe("AbortError");

      const cancelMsg = sentToHost.find(
        (m): m is { readonly type: string; readonly requestId: string } =>
          typeof m === "object" &&
          m !== null &&
          (m as Record<string, unknown>)["type"] === "cancel",
      );
      expect(cancelMsg).toBeDefined();
      expect(typeof cancelMsg?.requestId).toBe("string");

      const chunks = await client.exportChunks();
      await client.clear();
      expect((await client.getStats()).docCount).toBe(0);
      await client.importChunks(chunks);
      expect((await client.getStats()).docCount).toBe(1);
    } finally {
      client.dispose();
      detachHost();
    }
  });
});

describe("20,000-Document MiniSearch Hybrid Benchmark", () => {
  test("indexes 20,000 mixed CJK + English + camelCase docs with <15ms median/avg search and body-free storeFields", async () => {
    const index = createInProcessSearchIndex();
    const topics = [
      "本地优先架构",
      "增量同步协议",
      "知识图谱视图",
      "双端模板幂等",
      "移动端原生壳",
      "客户端分片缓存",
      "语义检索索引",
      "协作批注锚点",
    ] as const;
    const codeTerms = [
      "OutboxCompactor",
      "AttachmentResolver",
      "HTTPServerError",
      "offline-sync",
      "sync_changelog",
      "Engine2026",
      "MergeOverlay",
      "ChecksumsRepo",
    ] as const;

    const docs: SyncSearchDocInput[] = [];
    for (let i = 0; i < 20_000; i += 1) {
      const topic = topics[i % topics.length] ?? "本地优先架构";
      const code = codeTerms[i % codeTerms.length] ?? "OutboxCompactor";
      const extraSpecial =
        i % 400 === 0
          ? " useDocumentDraft 同步引擎 离线冲突 sqlite_fts5 "
          : "";
      docs.push({
        id: asDocumentId(`doc_bench_${i}`),
        spaceId: asSpaceId(`spc_${i % 12}`),
        title: `${topic} 文档 ${i % 500} (${code})`,
        tags: [i % 2 === 0 ? "离线" : "在线", `bucket-${i % 40}`],
        contentText: `第 ${i % 1000} 条记录探讨 ${topic} 与 ${code} 的工程细节，包括中华人民共和国规范与互联网架构。${extraSpecial}`,
        updatedAt: "2026-12-06T00:00:00.000Z",
      });
    }

    const indexStart = performance.now();
    await index.replaceAll(docs);
    const indexMs = performance.now() - indexStart;

    const stats = await index.getStats();
    expect(stats.docCount).toBe(20_000);

    // Verify storeFields omits title/body/tags on indexed docs
    const sampleStored = index.getStoredFieldsForDebug("doc_bench_0");
    expect(sampleStored).toEqual({
      id: "doc_bench_0",
      spaceId: "spc_0",
      updatedAt: "2026-12-06T00:00:00.000Z",
    });

    const queryList = [
      "useDocumentDraft",
      "同步引擎",
      "离线冲突",
      "sqlite_fts",
      "OutboxCompactor",
      "AttachmentResolver",
      "HTTPServerError",
      "offline-sync",
      "sync_changelog",
      "Engine2026",
      "本地优先",
      "增量同步",
      "知识图谱",
      "双端模板",
      "移动端",
      "分片缓存",
      "语义检索",
      "协作批注",
      "共和国",
      "互联网",
    ];

    const latenciesMs: number[] = [];
    for (const q of queryList) {
      const t0 = performance.now();
      const hits = await index.search(q, { limit: 20 });
      const elapsed = performance.now() - t0;
      latenciesMs.push(elapsed);
      expect(hits.length).toBeGreaterThan(0);
    }

    const sorted = [...latenciesMs].sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)] ?? 0;
    const averageMs = latenciesMs.reduce((sum, v) => sum + v, 0) / latenciesMs.length;

    console.info(
      `[20k-benchmark] indexMs=${indexMs.toFixed(1)} medianMs=${medianMs.toFixed(2)} avgMs=${averageMs.toFixed(2)}`,
    );

    expect(medianMs).toBeLessThan(15);
    expect(averageMs).toBeLessThan(15);

    // Verify 2MB snapshot chunk export bounds and async restore roundtrip
    const twoMb = 2 * 1024 * 1024;
    const chunks = await index.exportChunks(twoMb);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    for (const chunk of chunks) {
      expect(utf8Encoder.encode(chunk).byteLength).toBeLessThanOrEqual(twoMb);
    }

    const restored = createInProcessSearchIndex();
    await restored.importChunks(chunks);
    expect((await restored.getStats()).docCount).toBe(20_000);
    const restoredHits = await restored.search("useDocumentDraft");
    expect(restoredHits.length).toBeGreaterThan(0);
  }, 30_000);
});
