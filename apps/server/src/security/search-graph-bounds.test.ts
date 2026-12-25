import { afterEach, describe, expect, test } from "bun:test";
import { asDocumentId, asWorkspaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { CompactVectorIndex } from "../services/semantic/compact-vector-index.ts";
import { createEmbeddingProviderFromEnv } from "../services/semantic/embedding-providers.ts";

const MAX_INLINE_REQUESTED_ENTITY_INDEX = 10;
import {
  cleanupAllTestServers,
  makeOwnerPrincipal,
  startTestServer,
  waitForCondition,
} from "../test/harness.ts";

afterEach(cleanupAllTestServers);

const startServer = () => startTestServer({ prefix: "inkade-w1-bounds-" });

function buildBody(seed: number): string {
  return [
    `# Document ${seed}`,
    "",
    "Distributed consensus raft state machine replication entries and safety proofs.",
    "Attention head scaling laws for retrieval augmented language model pipelines.",
    `Unique marker term vector${seed} appears once in this document body.`,
    "Additional filler prose so the chunker always produces at least one chunk.",
  ].join("\n\n");
}

describe("W1 S07-P1-6: semantic search bounds inline indexing instead of the whole library", () => {
  test("one search indexes at most the inline budget and queues the rest in the background", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });
    const principal = makeOwnerPrincipal();

    const docCount = MAX_INLINE_REQUESTED_ENTITY_INDEX + 5;
    const createdIds: string[] = [];
    for (let i = 0; i < docCount; i += 1) {
      const created = await ownerSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Bounds Doc ${i}`,
        contentMarkdown: buildBody(i),
      });
      createdIds.push(created.id);
    }

    const semanticSearch = instance.services.semanticSearch;
    // Model a provider/model switch: the freshly created documents are indexed by the background
    // job queue, so drop their chunks to force the "needs indexing" state a search would meet.
    await waitForCondition(
      async () => (await semanticSearch.getIndexStatus(principal)).pendingJobs === 0,
      { timeoutMs: 10_000, label: "initial background indexing settled" },
    );
    const workspaceDocs = await instance.kernel.proseTree.listDocumentSummaries(
      DEFAULT_WORKSPACE_ID,
      { limit: null },
    );
    for (const document of workspaceDocs) {
      await instance.kernel.searchRag.deleteEntityChunks(DEFAULT_WORKSPACE_ID, {
        entityType: "document",
        entityId: asDocumentId(document.id),
      });
    }

    let inlineIndexCalls = 0;
    let scheduledIndexCalls = 0;
    const originalIndexDocument = semanticSearch.indexDocument.bind(semanticSearch);
    const originalSchedule = semanticSearch.scheduleIndexDocument.bind(semanticSearch);
    semanticSearch.indexDocument = async (doc, nodes) => {
      inlineIndexCalls += 1;
      return originalIndexDocument(doc, nodes);
    };
    semanticSearch.scheduleIndexDocument = (workspaceId, documentId) => {
      scheduledIndexCalls += 1;
      originalSchedule(workspaceId, documentId);
    };

    try {
      await semanticSearch.searchChunks(principal, {
        q: "raft consensus",
        mode: "hybrid",
        entityType: "document",
        entityIds: createdIds,
        limit: 20,
      });
      expect(inlineIndexCalls).toBeLessThanOrEqual(MAX_INLINE_REQUESTED_ENTITY_INDEX);
      expect(scheduledIndexCalls).toBe(0);

      const createdIdSet = new Set(createdIds);
      const chunkedDocIds = new Set(
        (
          await instance.kernel.searchRag.listEntityChunks(DEFAULT_WORKSPACE_ID, {
            entityType: "document",
          })
        )
          .map((chunk) => chunk.entityId)
          .filter((entityId) => createdIdSet.has(entityId)),
      );
      expect(chunkedDocIds.size).toBe(MAX_INLINE_REQUESTED_ENTITY_INDEX);
      expect(inlineIndexCalls).toBeLessThanOrEqual(MAX_INLINE_REQUESTED_ENTITY_INDEX);
    } finally {
      semanticSearch.indexDocument = originalIndexDocument;
      semanticSearch.scheduleIndexDocument = originalSchedule;
    }
  });
});

describe("W1 S07-P2-6: vector index slots are bounded and superseded models are evicted", () => {
  test("keeps the newest buckets, evicts cold workspaces, and drops old model keys", async () => {
    const vectorIndex = new CompactVectorIndex();
    const totalWorkspaces = 20;
    const workspaceId = (index: number) => asWorkspaceId(`ws_${index}`);

    for (let i = 0; i < totalWorkspaces; i += 1) {
      await vectorIndex.replaceWorkspaceIndex(workspaceId(i), "model_a", 4, []);
    }

    expect(vectorIndex.isBucketHydrated(workspaceId(0), "model_a", 4)).toBe(false);
    expect(vectorIndex.isBucketHydrated(workspaceId(totalWorkspaces - 1), "model_a", 4)).toBe(true);

    // A provider switch hydrates a new model key and drops the superseded bucket for that workspace.
    await vectorIndex.replaceWorkspaceIndex(workspaceId(1), "model_b", 4, []);
    expect(vectorIndex.isBucketHydrated(workspaceId(1), "model_b", 4)).toBe(true);
    expect(vectorIndex.hasAnyHydratedForModel(workspaceId(1), "model_a")).toBe(false);
    vectorIndex.clearAll();
  });
});

describe("W1 S07-P2-9: embedding provider calls carry an explicit timeout", () => {
  test("aiEmbed is invoked with an AbortSignal.timeout budget", async () => {
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    const recordedBudgets: number[] = [];
    AbortSignal.timeout = (ms: number) => {
      recordedBudgets.push(ms);
      return originalTimeout(ms);
    };

    const envBefore = {
      provider: process.env.INKADE_EMBEDDING_PROVIDER,
      baseUrl: process.env.INKADE_EMBEDDING_BASE_URL,
      apiKey: process.env.INKADE_EMBEDDING_API_KEY,
    };
    process.env.INKADE_EMBEDDING_PROVIDER = "openai-compatible";
    process.env.INKADE_EMBEDDING_BASE_URL = "https://embeddings.example.com/v1";
    process.env.INKADE_EMBEDDING_API_KEY = "sk-test-key";
    const provider = createEmbeddingProviderFromEnv(() =>
      Promise.resolve(
        new Response(
        JSON.stringify({
          data: [{ embedding: [0.1, 0.2, 0.3], index: 0 }],
          model: "test",
          usage: { prompt_tokens: 3, total_tokens: 3 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    try {
      const vector = await provider.embed("hello world");
      expect(vector.length).toBeGreaterThan(0);
      expect(recordedBudgets).toContain(30_000);
    } finally {
      AbortSignal.timeout = originalTimeout;
      for (const [key, value] of [
        ["INKADE_EMBEDDING_PROVIDER", envBefore.provider],
        ["INKADE_EMBEDDING_BASE_URL", envBefore.baseUrl],
        ["INKADE_EMBEDDING_API_KEY", envBefore.apiKey],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe("W1 S07-P2-4: public garden requests reuse a cheap selection watermark", () => {
  test("a warm public site serves from cache without another full document scan, and still updates", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Garden Watermark Doc",
      contentMarkdown: "# Garden\n\nFirst version body.",
    });
    await ownerSdk.publicSites.create({
      slug: "w1-garden",
      title: "W1 Garden",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      enabled: true,
      enableRss: true,
    });

    const repo = instance.kernel.proseTree;
    const originalList = repo.listDocumentSummaries.bind(repo);
    let fullScans = 0;
    repo.listDocumentSummaries = async (workspaceId, options) => {
      if (options?.limit === null) fullScans += 1;
      return originalList(workspaceId, options);
    };

    try {
      const first = await fetch(`${baseUrl}/api/v1/public/sites/w1-garden`);
      expect(first.status).toBe(200);
      const firstScanCount = fullScans;
      expect(firstScanCount).toBeGreaterThan(0);

      const second = await fetch(`${baseUrl}/api/v1/public/sites/w1-garden`);
      expect(second.status).toBe(200);
      expect(fullScans).toBe(firstScanCount);

      // A real content change must invalidate the cheap watermark and be visible.
      await ownerSdk.documents.update(doc.id, {
        contentMarkdown: "# Garden\n\nSecond version body with new text.",
      });
      const third = await fetch(`${baseUrl}/api/v1/public/sites/w1-garden`);
      expect(third.status).toBe(200);
      const thirdPayload = (await third.json()) as {
        readonly documents: readonly { readonly id: string; readonly excerpt: string }[];
      };
      const visible = thirdPayload.documents.find((entry) => entry.id === doc.id);
      expect(visible?.excerpt ?? "").toContain("Second version");
      expect(fullScans).toBeGreaterThan(firstScanCount);
    } finally {
      repo.listDocumentSummaries = originalList;
    }
  });
});

describe("W1 S07-P2-5: unlinked mentions narrow candidates through FTS", () => {
  test("only FTS-matched documents are hydrated, and results stay bounded", async () => {
    const { baseUrl, instance } = await startServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const target = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Vector Search Spec",
      contentMarkdown: "# Target",
    });
    const mentioning = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Mentions The Target",
      contentMarkdown: "Cross reference: the Vector Search Spec should be linked here.",
    });
    for (let i = 0; i < 30; i += 1) {
      await instance.services.document.createDocument(makeOwnerPrincipal(), {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Unrelated Note ${i}`,
        contentMarkdown: `Completely unrelated body about gardening tips ${i}.`,
      });
    }

    const repo = instance.kernel.proseTree;
    const originalGet = repo.getDocumentById.bind(repo);
    let bodyReads = 0;
    repo.getDocumentById = async (...args) => {
      bodyReads += 1;
      return originalGet(...args);
    };

    try {
      const mentions = await ownerSdk.documents.unlinkedMentions(target.id);
      expect(mentions.some((m) => m.documentId === mentioning.id)).toBe(true);
      expect(mentions.every((m) => m.documentId !== target.id)).toBe(true);
      expect(mentions.length).toBeLessThanOrEqual(50);
      // FTS narrowed the candidate set: no workspace-wide body scan.
      expect(bodyReads).toBeLessThanOrEqual(5);
    } finally {
      repo.getDocumentById = originalGet;
    }
  });
});
