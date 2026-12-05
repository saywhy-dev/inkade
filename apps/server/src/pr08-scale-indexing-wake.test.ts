import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asDocumentId,
  asSpaceId,
  asUserId,
  todayLocalDateString,
  type DocumentChunkId,
  type DocumentId,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { computeLocalTextEmbedding } from "./lib/rag.ts";
import { OramaIndexService, type OramaChunkEntry } from "./services/orama-index-service.ts";
import type { EmbeddingProvider } from "./services/semantic-search-service.ts";
import { buildRecentDateKeys } from "./services/workspace-stats-service.ts";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";
import type { Principal } from "./types.ts";

afterEach(cleanupAllTestServers);

function makeOwnerPrincipal(): Principal {
  return {
    kind: "user",
    userId: asUserId("usr_local_owner"),
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope: {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
      allowGovernanceMutation: true,
    },
    actorType: "human",
    actorId: asUserId("usr_local_owner"),
  };
}

async function waitFor<T>(
  predicate: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  timeoutMs = 5000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await predicate();
    if (val) return val;
    await Bun.sleep(15);
  }
  throw new Error("Timed out waiting for condition");
}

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
      id: params.chunkId as DocumentChunkId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      docId: asDocumentId(params.docId),
      chunkIndex: 0,
      headingPath: null,
      nodeId: null,
      contentText: params.contentText,
      snippet: params.contentText.slice(0, 80),
      tokenCount: 10,
      contentHash: `hash_${params.chunkId}`,
      updatedAt: now,
    },
    title: params.title,
    spaceId: asSpaceId(params.spaceId ?? DEFAULT_SPACE_IDS.research),
    kind: "article",
    tags: ["pr08"],
    vector: params.vector,
  };
}

describe("PR-08: Semantic dirty queue, Orama rebuild safety, bounded pagination, local stats, atomic wake handoff", () => {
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

    const { instance } = await startTestServer({
      prefix: "inkade-pr08-semantic-dirty-",
      embeddingProvider: delayedProvider,
    });
    const principal = makeOwnerPrincipal();

    const doc = await instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Dirty Queue Doc",
      contentMarkdown: "alpha initial baseline content",
    });

    // Wait until the background index pass is actively blocked inside embedMany on v1
    await firstPassStarted;

    // Update the document twice while pass 1 is still in flight
    await instance.services.document.updateDocument(principal, doc.id, {
      contentMarkdown: "intermediate beta mutation",
    });
    await instance.services.document.updateDocument(principal, doc.id, {
      contentMarkdown: "omega final committed revision",
    });

    // Release pass 1 and wait for the dirty re-run pass to finish cleanly
    blockFirstPass();
    await waitFor(async () => {
      const status = await instance.services.semanticSearch.getIndexStatus(principal);
      return status.pendingJobs === 0;
    });

    const chunks = await instance.repos.ragIndex.listDocumentChunks(DEFAULT_WORKSPACE_ID, {
      docIds: [doc.id],
    });
    expect(chunks.some((c) => c.contentText.includes("omega final committed revision"))).toBe(true);
    expect(chunks.some((c) => c.contentText.includes("alpha initial baseline content"))).toBe(false);

    const searchRes = await instance.services.semanticSearch.hybridSearch(principal, {
      q: "omega final committed revision",
      mode: "hybrid",
      limit: 5,
    });
    expect(searchRes.hits.some((h) => h.documentId === doc.id)).toBe(true);

    // Concurrent reindexWorkspace calls serialize/coalesce cleanly without throwing or dropping edits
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

    const authorizedIds = [
      preDocId,
      deleteDocId,
      concurrentDocId,
      ...bulkEntries.map((e) => e.chunk.docId),
    ];

    // Kick off bulk rebuild (insertMultiple chunks at 250) and race reads + writes mid-rebuild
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
      authorizedDocIds: authorizedIds,
      limit: 5,
    });
    expect(midSearchPre.some((h) => h.docId === preDocId)).toBe(true);

    // Concurrent upsert and concurrent removal during rebuild
    await orama.upsertDocumentEntries(
      DEFAULT_WORKSPACE_ID,
      modelKey,
      dim,
      concurrentDocId,
      [concurrentEntry],
    );
    await orama.removeDocument(DEFAULT_WORKSPACE_ID, deleteDocId);

    await rebuildPromise;

    // Concurrent upsert MUST survive the atomic swap
    const afterUpsertHits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "zebra",
      queryVector: [],
      authorizedDocIds: [concurrentDocId],
      limit: 5,
    });
    expect(afterUpsertHits.map((h) => h.docId)).toEqual([concurrentDocId]);

    // Concurrent removal MUST NOT reappear after the swap
    const afterDeleteHits = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "ephemeral deleted",
      queryVector: [],
      authorizedDocIds: [deleteDocId],
      limit: 5,
    });
    expect(afterDeleteHits).toHaveLength(0);

    // Bulk entries are present and hydrated
    const bulkHit = await orama.searchChunks({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelKey,
      dimensions: dim,
      mode: "keyword",
      queryText: "bulk rebuild item 599",
      queryVector: [],
      authorizedDocIds: [asDocumentId("doc_bulk_599")],
      limit: 5,
    });
    expect(bulkHit.map((h) => h.docId)).toEqual([asDocumentId("doc_bulk_599")]);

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
      authorizedDocIds: [asDocumentId("doc_bulk_599")],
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
      authorizedDocIds: [concurrentDocId],
      limit: 5,
    });
    expect(coldAfterHits.map((h) => h.docId)).toEqual([concurrentDocId]);
  });

  test("3) Bounded SQL batch pagination across viewQuery/stats/contextPack/graph/share/bindings never passes limit: null and populates hasMore", async () => {
    const { instance } = await startTestServer({
      prefix: "inkade-pr08-bounded-pagination-",
    });
    const principal = makeOwnerPrincipal();

    // Seed 260 docs in a single tx so every paginated scanner crosses multiple SQL batches (batch size 200)
    const seededIds: DocumentId[] = [];
    await instance.repos.tx.runInTx(async () => {
      for (let i = 0; i < 260; i += 1) {
        const doc = await instance.repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `Paginated View Doc ${i}`,
          contentMarkdown: `Content ${i}`,
          tags: ["pr08-page"],
          properties: { rank: i },
        });
        seededIds.push(doc.id);
      }
    });

    const hostDoc = await instance.repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Embedded View Host",
      contentMarkdown:
        "```inkade-view\nmode: table\ntag: pr08-page\nlimit: 10\n```\n",
    });
    const hostShare = await instance.services.share.createShareLink(principal, {
      documentId: hostDoc.id,
    });
    await instance.services.share.createShareLink(principal, {
      documentId: seededIds[0]!,
    });

    await instance.services.threadBinding.upsertBinding(principal, {
      documentId: seededIds[0]!,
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
    const origListSummaries = instance.repos.document.listDocumentSummaries.bind(
      instance.repos.document,
    );
    instance.repos.document.listDocumentSummaries = (wsId, options) => {
      observedLimits.push(options?.limit);
      return origListSummaries(wsId, options);
    };

    try {
      // View pagination + hasMore
      const page1 = await instance.services.viewQuery.queryView(principal, {
        tag: "pr08-page",
        limit: 20,
        offset: 0,
      });
      expect(page1.totalCount).toBe(260);
      expect(page1.documents).toHaveLength(20);
      expect(page1.hasMore).toBe(true);

      const pageLast = await instance.services.viewQuery.queryView(principal, {
        tag: "pr08-page",
        limit: 20,
        offset: 250,
      });
      expect(pageLast.totalCount).toBe(260);
      expect(pageLast.documents).toHaveLength(10);
      expect(pageLast.hasMore).toBe(false);

      // Scoped storage buckets
      const scopedPrincipal: Principal = {
        kind: "token",
        tokenId: asApiTokenId("tok_scoped_test"),
        tokenName: "scoped-reader",
        workspaceId: DEFAULT_WORKSPACE_ID,
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
        actorType: "agent",
        actorId: asApiTokenId("tok_scoped_test"),
      };
      const buckets = await instance.services.workspaceStats.getStorageBuckets(scopedPrincipal);
      expect(buckets.articleCount).toBeGreaterThanOrEqual(261);

      // Context pack, graph, share, and thread bindings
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
      expect(bindings[0]?.documentTitle).toBe("Paginated View Doc 0");

      // Zero calls used limit: null
      expect(observedLimits.length).toBeGreaterThan(0);
      expect(observedLimits.every((lim) => lim !== null && typeof lim === "number")).toBe(true);
    } finally {
      instance.repos.document.listDocumentSummaries = origListSummaries;
    }
  });

  test("4) WorkspaceStatsService aligns daily activity keys with local calendar dates around UTC midnight", async () => {
    const prevTz = process.env.TZ;
    const prevResolvedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    process.env.TZ = "Asia/Shanghai";
    try {
      // 2026-12-04T16:30:00.000Z is 2026-12-05 00:30:00 in Asia/Shanghai (UTC+8)
      const localMidnightPlus30 = new Date("2026-12-04T16:30:00.000Z");
      const expectedLocalToday = todayLocalDateString(localMidnightPlus30);
      expect(expectedLocalToday).toBe("2026-12-05");

      const keys = buildRecentDateKeys(7, localMidnightPlus30);
      expect(keys).toEqual([
        "2026-11-29",
        "2026-11-30",
        "2026-12-01",
        "2026-12-02",
        "2026-12-03",
        "2026-12-04",
        "2026-12-05",
      ]);

      const { instance } = await startTestServer({
        prefix: "inkade-pr08-local-stats-",
      });
      const principal = makeOwnerPrincipal();

      const { document: dailyDoc } = await instance.repos.document.getOrCreateDailyOutline(
        DEFAULT_WORKSPACE_ID,
        DEFAULT_SPACE_IDS.daily,
        expectedLocalToday,
        `Daily ${expectedLocalToday}`,
      );
      await instance.services.outline.createNode(principal, {
        documentId: dailyDoc.id,
        contentMarkdown: "- [ ] Local midnight task",
      });

      const summary = await instance.services.workspaceStats.getSummary(
        principal,
        localMidnightPlus30,
      );
      const todayBucket = summary.dailyActivity[summary.dailyActivity.length - 1];
      expect(todayBucket?.date).toBe("2026-12-05");
      expect(todayBucket?.documentId).toBe(dailyDoc.id);
      expect(todayBucket?.nodeCount).toBeGreaterThanOrEqual(1);
    } finally {
      if (prevTz === undefined) {
        // Deleting process.env.TZ reverts JSC to the OS timezone (e.g. Asia/Shanghai)
        // instead of Bun test runner's startup UTC, polluting subsequent test files.
        process.env.TZ = prevResolvedTz;
      } else {
        process.env.TZ = prevTz;
      }
    }
  });

  test("5) ThreadBindingService.claimBinding + wake handoff is atomic under rollback and concurrent pollers", async () => {
    const { instance } = await startTestServer({
      prefix: "inkade-pr08-atomic-claim-",
    });
    const principal = makeOwnerPrincipal();

    const doc = await instance.services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Atomic Claim Target",
      contentMarkdown: "# Atomic",
    });

    const pendingBinding = await instance.services.threadBinding.upsertBinding(principal, {
      documentId: doc.id,
      adeKind: "codex",
      externalThreadId: "thr_pending_atomic_1",
      title: "Pending Thread",
      status: "queued",
    });

    const unownedWake = await instance.services.wake.enqueueWake(principal, {
      documentId: doc.id,
      reason: "comment_sent",
      summary: "Unowned wake waiting for claim",
      messageText: "Please handle this comment",
    });
    expect(unownedWake.bindingId).toBeNull();

    const emittedEvents: InkadeEvent[] = [];
    const unsubscribe = instance.sseHub.subscribe({
      id: "sub_pr08_atomic_claim",
      workspaceId: DEFAULT_WORKSPACE_ID,
      resolveScope: () => Promise.resolve(principal.scope),
      send: (ev) => {
        emittedEvents.push(ev);
      },
    });

    try {
      // Case A: Failure during wake transfer rolls back claimThreadBinding atomically & emits no SSE
      const origClaimUnowned = instance.repos.wake.claimUnownedWakeEvents.bind(instance.repos.wake);
      instance.repos.wake.claimUnownedWakeEvents = () => {
        return Promise.reject(new Error("Simulated wake transfer failure"));
      };

      let threw = false;
      try {
        await instance.services.threadBinding.claimBinding(principal, pendingBinding.id, {
          externalThreadId: "thr_should_rollback",
          adeKind: "codex",
        });
      } catch {
        threw = true;
      } finally {
        instance.repos.wake.claimUnownedWakeEvents = origClaimUnowned;
      }

      expect(threw).toBe(true);
      const afterRollbackBinding = await instance.repos.threadBinding.getThreadBindingById(
        DEFAULT_WORKSPACE_ID,
        pendingBinding.id,
      );
      expect(afterRollbackBinding?.externalThreadId).toBe("thr_pending_atomic_1");

      const afterRollbackWake = await instance.repos.wake.getWakeEventById(
        DEFAULT_WORKSPACE_ID,
        unownedWake.id,
      );
      expect(afterRollbackWake?.bindingId).toBeNull();
      expect(afterRollbackWake?.deliveryStatus).toBe("pending");
      expect(emittedEvents).toHaveLength(0);

      // Case B: Pause inside claimBinding right after claimThreadBinding to verify a concurrent poller
      // cannot observe the claimed binding before wake ownership is transferred or steal unowned wakes.
      const origHasUnowned = instance.repos.wake.hasPendingUnownedWakeEvents.bind(
        instance.repos.wake,
      );
      let enteredTransferCheck!: () => void;
      let releaseTransferCheck!: () => void;
      const transferCheckReached = new Promise<void>((resolve) => {
        enteredTransferCheck = resolve;
      });
      const transferCheckGate = new Promise<void>((resolve) => {
        releaseTransferCheck = resolve;
      });

      instance.repos.wake.hasPendingUnownedWakeEvents = async (wsId, docId) => {
        enteredTransferCheck();
        await transferCheckGate;
        return origHasUnowned(wsId, docId);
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

      // Concurrent poller for a DIFFERENT externalThreadId + competing claimBinding while claim is mid-flight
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

      // Let concurrent callers queue on the TransactionRunner mutex, then release the transfer check
      await Bun.sleep(20);
      instance.repos.wake.hasPendingUnownedWakeEvents = origHasUnowned;
      releaseTransferCheck();

      const [claimed, otherPolled, competingResult] = await Promise.all([
        claimPromise,
        concurrentPollPromise,
        competingClaimPromise,
      ]);

      expect(claimed.externalThreadId).toBe("thr_atomic_winner");
      expect(otherPolled).toHaveLength(0);
      expect(competingResult.ok).toBe(false);
      expect(emittedEvents.some((e) => e.type === "entity.changed")).toBe(true);
      expect(emittedEvents.some((e) => e.type === "wake.enqueued")).toBe(true);

      // Winner's session receives the transferred wake cleanly
      const winnerPolled = await instance.services.wake.pollWakeEvents(principal, {
        adeKind: "codex",
        externalThreadId: "thr_atomic_winner",
      });
      expect(winnerPolled).toHaveLength(1);
      expect(winnerPolled[0]?.id).toBe(unownedWake.id);
      expect(winnerPolled[0]?.bindingId).toBe(pendingBinding.id);
      expect(winnerPolled[0]?.targetExternalThreadId).toBe("thr_atomic_winner");
    } finally {
      unsubscribe();
    }
  });
});
