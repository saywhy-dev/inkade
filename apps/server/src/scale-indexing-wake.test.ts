import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityChunkId,
  asSpaceId,
  InkadeError,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { computeLocalTextEmbedding } from "./lib/rag.ts";
import { OramaIndexService, type OramaChunkEntry } from "./services/orama-index-service.ts";
import { formatOramaEntityKey } from "./services/semantic/orama-schema.ts";
import type { EmbeddingProvider } from "./services/semantic-search-service.ts";
import { buildRecentDateKeys } from "./services/workspace-stats-service.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  seedDocumentsBatch,
  waitForCondition,
} from "./test/harness.ts";

registerAutoCleanup();

function makeOramaEntry(params: {
  readonly chunkId: string;
  readonly docId: string;
  readonly title: string;
  readonly contentText: string;
  readonly vector: readonly number[];
  readonly spaceId?: string | undefined;
}): OramaChunkEntry {
  const now = "2026-12-05T00:00:00.000Z";
  return {
    chunk: {
      id: asEntityChunkId(params.chunkId),
      workspaceId: DEFAULT_WORKSPACE_ID,
      spaceId: asSpaceId(params.spaceId ?? DEFAULT_SPACE_IDS.research),
      scopeRootType: "document",
      scopeRootId: params.docId,
      entityType: "document",
      entityId: params.docId,
      chunkIndex: 0,
      headingPath: null,
      contentText: params.contentText,
      snippet: params.contentText.slice(0, 80),
      tokenCount: 10,
      contentHash: `hash_${params.chunkId}`,
      trustTier: "owner_authored",
      trashedAt: null,
      updatedAt: now,
    },
    title: params.title,
    kind: "article",
    tags: ["scale-index"],
    vector: params.vector,
  };
}

describe("Scale indexing, bounded pagination, timezone-safe stats & atomic wake handoff", () => {
  test("1) SemanticSearchService re-queues dirty edits arriving mid-indexing and serializes concurrent reindexWorkspace", async () => {
    let blockFirstPass!: () => void;
    let firstPassEntered!: () => void;
    const firstPassStarted = new Promise<void>((resolve) => {
      firstPassEntered = resolve;
    });
    const releaseFirstPass = new Promise<void>((resolve) => {
      blockFirstPass = resolve;
    });

    let embedCalls = 0;
    const delayedProvider: EmbeddingProvider = {
      providerName: "openai",
      model: "mock-dirty-queue",
      embed(text: string): Promise<readonly number[]> {
        return Promise.resolve(computeLocalTextEmbedding(text, 64));
      },
      async embedMany(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
        embedCalls += 1;
        if (embedCalls === 1) {
          firstPassEntered();
          await releaseFirstPass;
        }
        return texts.map((t) => computeLocalTextEmbedding(t, 64));
      },
    };

    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-scale-semantic-dirty-",
      embeddingProvider: delayedProvider,
    });
    const principal = makeOwnerPrincipal({ userId: "usr_local_owner" });

    const doc = await instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Dirty Queue Doc",
      contentMarkdown: "alpha initial baseline content",
    });

    await firstPassStarted;

    // Update twice while pass 1 is still in flight
    await instance.services.document.updateDocument(principal, doc.id, {
      contentMarkdown: "intermediate beta mutation",
    });
    await instance.services.document.updateDocument(principal, doc.id, {
      contentMarkdown: "omega final committed revision",
    });

    blockFirstPass();
    await waitForCondition(
      async () => {
        const status = await instance.services.semanticSearch.getIndexStatus(principal);
        return status.pendingJobs === 0;
      },
      { label: "semantic dirty queue drained" },
    );

    const chunks = await instance.kernel.searchRag.listEntityChunks(DEFAULT_WORKSPACE_ID, {
      entityType: "document",
      entityIds: [doc.id],
    });
    expect(chunks.some((c) => c.contentText.includes("omega final committed revision"))).toBe(true);
    expect(chunks.some((c) => c.contentText.includes("alpha initial baseline content"))).toBe(false);

    const searchRes = await instance.services.semanticSearch.hybridSearch(principal, {
      q: "omega final committed revision",
      mode: "hybrid",
      limit: 5,
    });
    expect(
      searchRes.hits.some((h) => h.entityType === "document" && h.entityId === doc.id),
    ).toBe(true);

    const [r1, r2] = await Promise.all([
      instance.services.semanticSearch.reindexWorkspace(principal),
      instance.services.semanticSearch.reindexWorkspace(principal),
    ]);
    expect(r1.provider).toBe("openai");
    expect(r2.provider).toBe("openai");
  });

  test("2) OramaIndexService rebuild builds off-line, never exposes half-hydrated state, and replays concurrent writes", async () => {
    const orama = new OramaIndexService();
    const modelKey = "local:test-64";
    const dim = 4;

    const preDocId = asDocumentId("doc_pre");
    const preEntry = makeOramaEntry({
      chunkId: "chk_pre",
      docId: preDocId,
      title: "Pre-existing Anchor",
      contentText: "legacy anchor token alpha",
      vector: [1, 0, 0, 0],
    });
    await orama.replaceWorkspaceIndex(DEFAULT_WORKSPACE_ID, modelKey, dim, [preEntry]);
    expect(orama.isBucketHydrated(DEFAULT_WORKSPACE_ID, modelKey, dim)).toBe(true);

    const deleteDocId = asDocumentId("doc_delete_mid_rebuild");
    const bulkEntries: OramaChunkEntry[] = [];
    for (let i = 0; i < 600; i += 1) {
      const targetDocId = i === 0 ? deleteDocId : `doc_bulk_${i}`;
      bulkEntries.push(
        makeOramaEntry({
          chunkId: `chk_bulk_${i}`,
          docId: targetDocId,
          title: i === 0 ? "Ephemeral Deleted Doc" : `Bulk Rebuild Item ${i}`,
          contentText: i === 0 ? "ephemeral deleted body" : `bulk rebuild item ${i} signal`,
          vector: [0.5, 0.5, 0, 0],
        }),
      );
    }

    const concurrentDocId = asDocumentId("doc_concurrent_upsert");
    const concurrentEntry = makeOramaEntry({
      chunkId: "chk_concurrent_1",
      docId: concurrentDocId,
      title: "Concurrent Upsert Title",
      contentText: "concurrently written vector token zebra",
      vector: [0, 1, 0, 0],
    });

    const authorizedEntityKeys = [
      formatOramaEntityKey("document", preDocId),
      formatOramaEntityKey("document", deleteDocId),
      formatOramaEntityKey("document", concurrentDocId),
      ...bulkEntries.map((e) => formatOramaEntityKey(e.chunk.entityType, e.chunk.entityId)),
    ];

    const rebuildPromise = orama.replaceWorkspaceIndex(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      dim,
      bulkEntries,
    );

    const midSearchPre = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "legacy anchor token alpha",
      queryVector: [],
      authorizedEntityKeys,
      limit: 5,
    });
    expect(midSearchPre.some((h) => h.entityId === preDocId)).toBe(true);

    await orama.upsertDocumentEntries(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      dim,
      concurrentDocId,
      [concurrentEntry],
    );
    await orama.removeDocument(DEFAULT_WORKSPACE_ID, deleteDocId);

    await rebuildPromise;

    const afterUpsertHits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "zebra",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", concurrentDocId)],
      limit: 5,
    });
    expect(afterUpsertHits.map((h) => h.entityId)).toEqual([concurrentDocId]);

    const afterDeleteHits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "ephemeral deleted",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", deleteDocId)],
      limit: 5,
    });
    expect(afterDeleteHits).toHaveLength(0);

    const bulkHit = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "bulk rebuild item 599",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", "doc_bulk_599")],
      limit: 5,
    });
    expect(bulkHit.map((h) => h.entityId)).toEqual(["doc_bulk_599"]);

    // Cold-start rebuild: isBucketHydrated stays false until atomic swap, and mid-rebuild upserts survive
    const coldOrama = new OramaIndexService();
    const coldRebuild = coldOrama.replaceWorkspaceIndex(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      dim,
      bulkEntries,
    );
    expect(coldOrama.isBucketHydrated(DEFAULT_WORKSPACE_ID, modelKey, dim)).toBe(false);
    const coldMidHits = await coldOrama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "bulk rebuild item 599",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", "doc_bulk_599")],
      limit: 5,
    });
    expect(coldMidHits).toHaveLength(0);
    await coldOrama.upsertDocumentEntries(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      dim,
      concurrentDocId,
      [concurrentEntry],
    );
    await coldRebuild;
    expect(coldOrama.isBucketHydrated(DEFAULT_WORKSPACE_ID, modelKey, dim)).toBe(true);
    const coldAfterHits = await coldOrama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "zebra",
      queryVector: [],
      authorizedEntityKeys: [formatOramaEntityKey("document", concurrentDocId)],
      limit: 5,
    });
    expect(coldAfterHits.map((h) => h.entityId)).toEqual([concurrentDocId]);
  });

  test("3) Bounded SQL batch pagination across viewQuery/stats/contextPack/graph/share/bindings never passes limit: null and populates hasMore", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-scale-bounded-pagination-",
    });
    const principal = makeOwnerPrincipal({ userId: "usr_local_owner" });

    const seededDocs = await seedDocumentsBatch(
      instance,
      Array.from({ length: 260 }, (_, i) => ({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article" as const,
        title: `Paginated View Doc ${i}`,
        contentMarkdown: `Content ${i}`,
        tags: ["scale-page"],
        properties: { rank: i },
      })),
    );
    const seededIds = seededDocs.map((d) => d.id);

    const hostDoc = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Embedded View Host",
      contentMarkdown: "```inkade-view\nmode: table\ntag: scale-page\nlimit: 10\n```\n",
    });
    const hostShare = await instance.services.share.createShareLink(principal, {
      documentId: hostDoc.id,
    });
    await instance.services.share.createShareLink(principal, {
      documentId: seededIds[0]!,
    });

    await instance.services.threadBinding.upsertBinding(principal, {
      target: { entityType: "document", entityId: seededIds[0]! },
      adeKind: "codex",
      externalThreadId: "thr_bounded_list_test",
      title: "Bounded Binding",
    });

    const pack = await instance.services.contextPack.createPack(principal, {
      name: "Bounded Pack",
      slug: "bounded-pack",
      maxTokens: 1500,
      rules: { excludeSystem: true },
    });

    const observedLimits: Array<number | null | undefined> = [];
    const origListSummaries = instance.kernel.proseTree.listDocumentSummaries.bind(
      instance.kernel.proseTree,
    );
    instance.kernel.proseTree.listDocumentSummaries = (wsId, options) => {
      observedLimits.push(options?.limit);
      return origListSummaries(wsId, options);
    };

    try {
      const page1 = await instance.services.viewQuery.queryView(principal, {
        tag: "scale-page",
        limit: 20,
        offset: 0,
      });
      expect(page1.totalCount).toBe(260);
      expect(page1.documents).toHaveLength(20);
      expect(page1.hasMore).toBe(true);

      const pageLast = await instance.services.viewQuery.queryView(principal, {
        tag: "scale-page",
        limit: 20,
        offset: 250,
      });
      expect(pageLast.totalCount).toBe(260);
      expect(pageLast.documents).toHaveLength(10);
      expect(pageLast.hasMore).toBe(false);

      const scopedPrincipal = makeScopedPrincipal(
        {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
        { tokenId: "tok_scoped_test", tokenName: "scoped-reader" },
      );
      const buckets = await instance.services.workspaceStats.getStorageBuckets(scopedPrincipal);
      expect(buckets.articleCount).toBeGreaterThanOrEqual(261);

      const renderedPack = await instance.services.contextPack.renderPackBySlug(
        principal,
        pack.slug,
      );
      expect(renderedPack.truncated).toBe(true);

      const wsGraph = await instance.services.graph.getWorkspaceGraph(principal, {
        includeSemantic: false,
      });
      expect(wsGraph.nodes.length).toBeGreaterThanOrEqual(261);

      const docGraph = await instance.services.graph.getDocumentGraph(principal, hostDoc.id, 1);
      expect(docGraph.centerDocumentId).toBe(hostDoc.id);

      const publicShare = await instance.services.share.getPublicShare(hostShare.token);
      expect(publicShare.embeddedViews).toBeDefined();

      const bindings = await instance.services.threadBinding.listBindings(principal);
      expect(bindings).toHaveLength(1);
      expect(bindings[0]?.targetTitle).toBe("Paginated View Doc 0");

      expect(observedLimits.length).toBeGreaterThan(0);
      expect(observedLimits.every((lim) => lim !== null && typeof lim === "number")).toBe(true);
    } finally {
      instance.kernel.proseTree.listDocumentSummaries = origListSummaries;
    }
  });

  test("4) WorkspaceStatsService aligns daily activity keys with injected timezone around UTC midnight (no process.env.TZ mutation)", async () => {
    // 2026-12-04T16:30:00.000Z is 2026-12-05 00:30:00 in Asia/Shanghai (UTC+8) and 2026-12-04 11:30:00 in America/New_York (UTC-5)
    const utcInstant = new Date("2026-12-04T16:30:00.000Z");

    const shanghaiKeys = buildRecentDateKeys(7, utcInstant, "Asia/Shanghai");
    expect(shanghaiKeys).toEqual([
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
    ]);

    const nyKeys = buildRecentDateKeys(7, utcInstant, "America/New_York");
    expect(nyKeys[nyKeys.length - 1]).toBe("2026-12-04");

    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-scale-local-stats-",
    });
    const principal = makeOwnerPrincipal({ userId: "usr_local_owner" });

    const { document: dailyDoc } = await instance.kernel.proseTree.getOrCreateDailyOutline(
      DEFAULT_WORKSPACE_ID,
      DEFAULT_SPACE_IDS.daily,
      "2026-12-05",
      "Daily 2026-12-05",
    );
    await instance.services.outline.createNode(principal, {
      documentId: dailyDoc.id,
      contentMarkdown: "- [ ] Local midnight task",
    });

    const summary = await instance.services.workspaceStats.getSummary(
      principal,
      utcInstant,
      "Asia/Shanghai",
    );
    const todayBucket = summary.dailyActivity[summary.dailyActivity.length - 1];
    expect(todayBucket?.date).toBe("2026-12-05");
    expect(todayBucket?.documentId).toBe(dailyDoc.id);
    expect(todayBucket?.nodeCount).toBeGreaterThanOrEqual(1);
  });

  test("5) ThreadBindingService.claimBinding + wake handoff is atomic under rollback and concurrent pollers", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-scale-atomic-claim-",
    });
    const principal = makeOwnerPrincipal({ userId: "usr_local_owner" });

    const doc = await instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Atomic Claim Target",
      contentMarkdown: "# Atomic",
    });

    const pendingBinding = await instance.services.threadBinding.upsertBinding(principal, {
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_pending_atomic_1",
      title: "Pending Thread",
      status: "queued",
    });

    const unownedWake = await instance.services.wake.enqueueWake(principal, {
      target: { entityType: "document", entityId: doc.id },
      reason: "comment_sent",
      summary: "Unowned wake waiting for claim",
      messageText: "Please handle this comment",
    });
    expect(unownedWake).not.toBeNull();
    expect(unownedWake!.bindingId).toBeNull();

    const emittedEvents: InkadeEvent[] = [];
    const unsubscribe = instance.sseHub.subscribe({
      id: "sub_scale_atomic_claim",
      workspaceId: DEFAULT_WORKSPACE_ID,
      resolveScope: () => Promise.resolve(principal.scope),
      send: (ev) => {
        emittedEvents.push(ev);
      },
    });

    try {
      // Case A: Failure during wake transfer rolls back claimThreadBinding atomically & emits no SSE
      const origClaimUnowned = instance.kernel.object.claimUnownedWakeEvents.bind(instance.kernel.object);
      instance.kernel.object.claimUnownedWakeEvents = () =>
        Promise.reject(new Error("Simulated wake transfer failure"));

      try {
        let caughtErr: unknown;
        try {
          await instance.services.threadBinding.claimBinding(principal, pendingBinding.id, {
            externalThreadId: "thr_should_rollback",
            adeKind: "codex",
          });
        } catch (err) {
          caughtErr = err;
        }
        expect(caughtErr).toBeInstanceOf(Error);
        expect((caughtErr as Error).message).toContain("Simulated wake transfer failure");
      } finally {
        instance.kernel.object.claimUnownedWakeEvents = origClaimUnowned;
      }

      const afterRollbackBinding = await instance.kernel.object.getThreadBindingById(
        DEFAULT_WORKSPACE_ID,
        pendingBinding.id,
      );
      expect(afterRollbackBinding?.externalThreadId).toBe("thr_pending_atomic_1");

      const afterRollbackWake = await instance.kernel.object.getWakeEventById(
        DEFAULT_WORKSPACE_ID,
        unownedWake!.id,
      );
      expect(afterRollbackWake?.bindingId).toBeNull();
      expect(afterRollbackWake?.deliveryStatus).toBe("pending");
      expect(emittedEvents).toHaveLength(0);

      // Case B: Pause inside claimBinding right after claimThreadBinding to verify a concurrent poller
      // cannot observe the claimed binding before wake ownership is transferred or steal unowned wakes.
      const origHasUnowned = instance.kernel.object.hasPendingUnownedWakeEvents.bind(
        instance.kernel.object,
      );
      let enteredTransferCheck!: () => void;
      let releaseTransferCheck!: () => void;
      const transferCheckReached = new Promise<void>((resolve) => {
        enteredTransferCheck = resolve;
      });
      const transferCheckGate = new Promise<void>((resolve) => {
        releaseTransferCheck = resolve;
      });

      instance.kernel.object.hasPendingUnownedWakeEvents = async (wsId, target) => {
        enteredTransferCheck();
        await transferCheckGate;
        return origHasUnowned(wsId, target);
      };

      const claimPromise = instance.services.threadBinding.claimBinding(
        principal,
        pendingBinding.id,
        {
          externalThreadId: "thr_atomic_winner",
          adeKind: "codex",
        },
      );

      await transferCheckReached;

      const concurrentPollPromise = instance.services.wake.pollWakeEvents(principal, {
        adeKind: "codex",
        externalThreadId: "thr_other_session",
      });
      const competingClaimPromise = instance.services.threadBinding
        .claimBinding(principal, pendingBinding.id, {
          externalThreadId: "thr_atomic_loser",
          adeKind: "codex",
        })
        .then(
          () => ({ ok: true as const }),
          (err: unknown) => ({ ok: false as const, err }),
        );

      // Yield one event-loop turn so concurrent callers enqueue on TransactionRunner mutex (no fixed sleep)
      await new Promise<void>((resolve) => setImmediate(resolve));
      instance.kernel.object.hasPendingUnownedWakeEvents = origHasUnowned;
      releaseTransferCheck();

      const [claimed, otherPolled, competingResult] = await Promise.all([
        claimPromise,
        concurrentPollPromise,
        competingClaimPromise,
      ]);

      expect(claimed.externalThreadId).toBe("thr_atomic_winner");
      expect(otherPolled).toHaveLength(0);
      expect(competingResult.ok).toBe(false);
      if (!competingResult.ok) {
        expect(competingResult.err).toBeInstanceOf(InkadeError);
        expect((competingResult.err as InkadeError).code).toBe("CONFLICT");
      }
      expect(emittedEvents.some((e) => e.type === "entity.changed")).toBe(true);
      expect(emittedEvents.some((e) => e.type === "wake.enqueued")).toBe(true);

      const winnerPolled = await instance.services.wake.pollWakeEvents(principal, {
        adeKind: "codex",
        externalThreadId: "thr_atomic_winner",
      });
      expect(winnerPolled).toHaveLength(1);
      expect(winnerPolled[0]?.id).toBe(unownedWake!.id);
      expect(winnerPolled[0]?.bindingId).toBe(pendingBinding.id);
      expect(winnerPolled[0]?.targetExternalThreadId).toBe("thr_atomic_winner");
    } finally {
      unsubscribe();
    }
  });
});
