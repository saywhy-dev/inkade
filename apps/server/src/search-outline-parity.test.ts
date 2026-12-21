import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  LOCAL_SYNC_STORAGE_VERSION,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createSdkSyncTransport, SyncEngine } from "@inkade/sync-engine";
import {
  createSqliteSyncAdapters,
  type SqliteExecutor,
} from "@inkade/sync-engine/sqlite-adapter";
import { syncOutlineSideEffects } from "./services/outline/tx-helpers.ts";
import {
  cleanupAllTestServers,
  makeOwnerPrincipal,
  startTestServer,
} from "./test/harness.ts";

afterEach(cleanupAllTestServers);

function createBunExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
  };
}

function makeReplicaHarness(db: Database, baseUrl: string) {
  const executor = createBunExecutor(db);
  const adapters = createSqliteSyncAdapters(executor, "ns_r7_parity");
  const baseTransport = createSdkSyncTransport(createInkadeClient({ baseUrl }));
  let splitSingleEntryPages = false;
  let pullPages = 0;
  let bufferedResponse: Awaited<ReturnType<typeof baseTransport.pull>> | null = null;
  let bufferCursor = 0;
  const engine = new SyncEngine({
    namespace: "ns_r7_parity",
    replicaStore: adapters.replica,
    outboxStore: adapters.outbox,
    searchIndex: adapters.search,
    namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    initialOnline: true,
    fallbackPullIntervalMs: 0,
    checksumCooldownMs: 60 * 60 * 1000,
    transport: {
      ...baseTransport,
      async pull(req, options) {
        pullPages += 1;
        if (!splitSingleEntryPages) {
          return baseTransport.pull(req, options);
        }
        // Serve one real server entry per pull page so SyncEngine applies parent/node/del/rename across separate pages.
        if (!bufferedResponse) {
          const full = await baseTransport.pull({ ...req, cursor: null }, options);
          if (full.entries.length <= 1) return full;
          bufferedResponse = full;
          bufferCursor = 0;
        }
        const entry = bufferedResponse.entries[bufferCursor];
        bufferCursor += 1;
        const done = bufferCursor >= bufferedResponse.entries.length;
        const base = bufferedResponse;
        if (done) {
          bufferedResponse = null;
          bufferCursor = 0;
        }
        return {
          ...base,
          entries: entry ? [entry] : [],
          hasMore: done ? base.hasMore : true,
          nextCursor: done ? base.nextCursor : `split-page-${bufferCursor}`,
          appliedSeq: done ? base.appliedSeq : (entry?.syncSeq ?? base.appliedSeq),
        };
      },
    },
  });
  return {
    engine,
    searchIndex: adapters.search,
    setSplitSingleEntryPages(enabled: boolean) {
      splitSingleEntryPages = enabled;
      bufferedResponse = null;
      bufferCursor = 0;
    },
    getPullPages: () => pullPages,
    resetPullPages: () => {
      pullPages = 0;
    },
  };
}

describe("R7 outline 5-state Server SQL vs SQLite Replica search parity", () => {
  test("matches across parent+nodes, parent-only, nodes-only, last-node deleted with stale parent body, and cross-page rehydration", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-r7-parity-" });
    const replicaDb = new Database(":memory:");
    const harness = makeReplicaHarness(replicaDb, baseUrl);
    const { engine, searchIndex } = harness;
    const now = "2026-12-20T00:00:00.000Z";

    const searchServerDocIds = async (query: string) =>
      [
        ...new Set(
          (await instance.kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, query)).map(
            (h) => h.documentId,
          ),
        ),
      ].sort();
    const searchReplicaDocIds = async (query: string) =>
      [...new Set((await searchIndex.searchEnriched(query)).map((h) => h.id))].sort();

    try {
      await engine.start();

      // State 1: parent snapshot + live nodes synced
      const doc1 = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "State1 Synced Outline",
        contentMarkdown: "stateonealpha",
      });
      await instance.kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: doc1.id,
        contentMarkdown: "stateonealpha",
      });
      await engine.syncNow();
      expect(await searchServerDocIds("stateonealpha")).toEqual([doc1.id]);
      expect(await searchReplicaDocIds("stateonealpha")).toEqual([doc1.id]);

      // State 2: parent-only body (zero outline_node rows ever existed)
      const doc2 = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "State Two Label",
        contentMarkdown: "statetwoparentonlybody",
      });
      await engine.syncNow();
      expect(await searchServerDocIds("statetwoparentonlybody")).toEqual(
        await searchReplicaDocIds("statetwoparentonlybody"),
      );
      expect(await searchServerDocIds("statetwoparentonlybody")).toEqual([]);
      expect(await searchServerDocIds("State Two Label")).toEqual([doc2.id]);
      expect(await searchReplicaDocIds("State Two Label")).toEqual([doc2.id]);

      // State 3: nodes-only (empty parent body, live child node)
      const doc3 = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "State3 Nodes Only",
        contentMarkdown: "",
      });
      await instance.kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: doc3.id,
        contentMarkdown: "statethreeonly",
      });
      await engine.syncNow();
      expect(await searchServerDocIds("statethreeonly")).toEqual([doc3.id]);
      expect(await searchReplicaDocIds("statethreeonly")).toEqual([doc3.id]);

      // State 4: last-node deleted while parent doc carries stale contentText — ZERO resurrection!
      const doc4 = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "State4 Last Node Deleted",
        contentMarkdown: "statefourzombie",
      });
      const n4 = await instance.kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: doc4.id,
        contentMarkdown: "statefourzombie",
      });
      await engine.syncNow();
      await instance.kernel.proseTree.softDeleteOutlineNode(DEFAULT_WORKSPACE_ID, doc4.id, n4.id);
      await syncOutlineSideEffects(instance.kernel, doc4, [], now);
      await engine.syncNow();
      expect(await searchServerDocIds("statefourzombie")).toEqual([]);
      expect(await searchReplicaDocIds("statefourzombie")).toEqual([]);

      // State 5: real multi-page cross-page rehydration (limit=1 forces parent/node/delete/rename across separate pull pages)
      const doc5 = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "State5 Cross Page",
        contentMarkdown: "statefivestale",
      });
      const n5Old = await instance.kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: doc5.id,
        contentMarkdown: "statefiveold",
      });
      harness.setSplitSingleEntryPages(true);
      harness.resetPullPages();
      await engine.syncNow();
      expect(harness.getPullPages()).toBeGreaterThan(1);

      await instance.kernel.proseTree.softDeleteOutlineNode(DEFAULT_WORKSPACE_ID, doc5.id, n5Old.id);
      const n5New = await instance.kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: doc5.id,
        contentMarkdown: "statefivenew",
      });
      const doc5Renamed = await instance.kernel.proseTree.updateDocument(
        DEFAULT_WORKSPACE_ID,
        doc5.id,
        { title: "State5 Cross Page Renamed" },
      );
      harness.resetPullPages();
      await engine.syncNow();
      expect(harness.getPullPages()).toBeGreaterThan(1);
      harness.setSplitSingleEntryPages(false);

      // Simulate syncOutlineSideEffects after a partial stale nod row existed (must delete stale nod row & preserve att:* row)
      await instance.kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `nod:${n5Old.id}`,
        workspaceId: DEFAULT_WORKSPACE_ID,
        entityType: "outline_node",
        entitySubtype: "outline",
        entityId: n5Old.id,
        scopeRootId: doc5.id,
        spaceId: DEFAULT_SPACE_IDS.research,
        updatedAt: now,
        title: doc5Renamed.title,
        body: "statefiveold",
      });
      await instance.kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `att:att_keep:${doc5.id}`,
        workspaceId: DEFAULT_WORKSPACE_ID,
        entityType: "document",
        entitySubtype: "pdf",
        entityId: asDocumentId(doc5.id),
        scopeRootId: doc5.id,
        spaceId: DEFAULT_SPACE_IDS.research,
        updatedAt: now,
        title: "Keep Attachment",
        body: "statefivekeepatt",
      });
      await syncOutlineSideEffects(instance.kernel, doc5Renamed, [n5New], now);

      expect(await searchServerDocIds("statefivestale")).toEqual([]);
      expect(await searchReplicaDocIds("statefivestale")).toEqual([]);
      expect(await searchServerDocIds("statefiveold")).toEqual([]);
      expect(await searchReplicaDocIds("statefiveold")).toEqual([]);
      expect(await searchServerDocIds("statefivenew")).toEqual([doc5.id]);
      expect(await searchReplicaDocIds("statefivenew")).toEqual([doc5.id]);
      expect(
        (await instance.kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, "statefivekeepatt")).length,
      ).toBe(1);
    } finally {
      await engine.stop();
      replicaDb.close();
    }
  });

  test("#16 server HTTP search stays bounded and /health stays responsive during 2 MiB searches", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-16-http-" });
    const owner = makeOwnerPrincipal();
    const everyLineBody = Array.from(
      { length: 16_384 },
      (_, i) => `hotterm16 line ${String(i).padStart(5, "0")} ${"x".repeat(106)}\n`,
    ).join("");
    const tailLineBody = `${Array.from(
      { length: 16_383 },
      (_, i) => `coolfiller line ${String(i).padStart(5, "0")} ${"y".repeat(105)}\n`,
    ).join("")}tailneedle16 end ${"z".repeat(106)}\n`;
    const noSpaceBody = "m".repeat(2_097_152);

    const docEvery = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "HTTP Every 2MB",
      contentMarkdown: everyLineBody,
    });
    const docTail = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "HTTP Tail 2MB",
      contentMarkdown: tailLineBody,
    });
    const docNoSpace = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "HTTP NoSpace 2MB",
      contentMarkdown: noSpaceBody,
    });
    // Wait for background semantic and async FTS5 indexing of the 2 MiB fixtures to settle before measuring search latency.
    await Promise.all([
      instance.services.semanticSearch.drainPendingJobs(),
      instance.services.ftsIndexJobRunner.drain(),
    ]);

    const healthLatencies: number[] = [];
    const searchPromises = [
      fetch(`${baseUrl}/api/v1/search?q=hotterm16`),
      fetch(`${baseUrl}/api/v1/search?q=${"m".repeat(250)}`),
      fetch(`${baseUrl}/api/v1/search?q=tailneedle16`),
    ];
    for (let i = 0; i < 4; i += 1) {
      const h0 = performance.now();
      const hRes = await fetch(`${baseUrl}/health`);
      healthLatencies.push(performance.now() - h0);
      expect(hRes.status).toBe(200);
    }

    const [everyRes, nsRes, tailRes] = await Promise.all(searchPromises);
    expect(everyRes!.status).toBe(200);
    expect(nsRes!.status).toBe(200);
    expect(tailRes!.status).toBe(200);

    const everyJson = (await everyRes!.json()) as { hits: Array<{ entityId: string; snippet: string }> };
    const nsJson = (await nsRes!.json()) as { hits: Array<{ entityId: string; snippet: string }> };
    const tailJson = (await tailRes!.json()) as { hits: Array<{ entityId: string; snippet: string }> };

    expect(everyJson.hits.map((h) => h.entityId)).toContain(docEvery.id);
    expect(everyJson.hits[0]!.snippet.length).toBeLessThanOrEqual(400);
    expect(nsJson.hits.map((h) => h.entityId)).toContain(docNoSpace.id);
    expect(nsJson.hits[0]!.snippet.length).toBeLessThanOrEqual(400);
    expect(tailJson.hits.map((h) => h.entityId)).toContain(docTail.id);
    expect(tailJson.hits[0]!.snippet.length).toBeLessThanOrEqual(400);
    expect(tailJson.hits[0]!.snippet).toContain("tailneedle16");
    expect(Math.max(...healthLatencies)).toBeLessThan(150);
  }, 20_000);

  test("Server SQL and SQLite Replica match on camelCase/snake_case identifier queries (useSyncEngine_v3)", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-fts-ident-parity-" });
    const replicaDb = new Database(":memory:");
    const { engine, searchIndex } = makeReplicaHarness(replicaDb, baseUrl);
    try {
      await engine.start();
      const doc = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Identifier Parity Guide",
        contentMarkdown: "Hooks expose useSyncEngine_v3 for local-first reconciliation.",
      });
      await engine.syncNow();

      for (const query of ["sync", "sync_engine", "useSyncEngine_v3"]) {
        const serverIds = [
          ...new Set(
            (await instance.kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, query)).map(
              (h) => h.documentId,
            ),
          ),
        ].sort();
        const replicaIds = [
          ...new Set((await searchIndex.searchEnriched(query)).map((h) => h.id)),
        ].sort();
        expect(serverIds).toEqual([doc.id]);
        expect(replicaIds).toEqual([doc.id]);
      }
    } finally {
      await engine.stop();
      replicaDb.close();
    }
  });
});
