import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  asDocumentId,
  asWorkspaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  LOCAL_SYNC_STORAGE_VERSION,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient, type InkadeClient } from "@inkade/sdk";
import { createSdkSyncTransport, SyncEngine } from "@inkade/sync-engine";
import {
  augmentTextForSqliteFts,
  buildSqliteFtsQueryPlan,
  createSqliteSyncAdapters,
  type SqliteExecutor,
} from "@inkade/sync-engine/sqlite-adapter";
import { createInkadeApp } from "../app.ts";
import { syncOutlineSideEffects } from "../services/outline/tx-helpers.ts";
import { pushDocument } from "./helpers.ts";

type ProbeInstance = ReturnType<typeof createInkadeApp>;

const MAX_SNIPPET_LENGTH = 400;
const HEALTH_P95_BUDGET_MS = 100;
const LARGE_SEARCH_P95_BUDGET_MS = 500;
const CONCURRENT_NORMAL_P95_BUDGET_MS = 150;

function p95NearestRank(samples: readonly number[]): number {
  if (samples.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx] ?? Number.POSITIVE_INFINITY;
}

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

async function stageAndPushDoc(
  owner: InkadeClient,
  text: string,
  id: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = sha256Hex(bytes);
  const total = Math.ceil(bytes.length / SYNC_BLOB_CHUNK_MAX_BYTES);
  for (let index = 0; index < total; index += 1) {
    const start = index * SYNC_BLOB_CHUNK_MAX_BYTES;
    const part = bytes.subarray(start, start + SYNC_BLOB_CHUNK_MAX_BYTES);
    const res = await owner.sync.uploadBlobChunk(digest, index, total, part);
    if (!res.complete && index === total - 1) {
      throw new Error("Staged upload did not complete");
    }
  }
  const written = await pushDocument(owner, digest, id);
  if (written.result.status !== SYNC_MUTATION_STATUSES.byKey.Applied) {
    throw new Error(`Push failed for ${id}: ${written.result.status}`);
  }
  return written.documentId;
}

interface SearchApiHit {
  readonly entityId: string;
  readonly snippet: string;
}

async function fetchSearchHits(
  baseUrl: string,
  query: string,
): Promise<{ readonly status: number; readonly elapsedMs: number; readonly hits: readonly SearchApiHit[] }> {
  const t0 = performance.now();
  const res = await fetch(`${baseUrl}/api/v1/search?q=${encodeURIComponent(query)}`);
  const elapsedMs = performance.now() - t0;
  if (res.status !== 200) {
    return { status: res.status, elapsedMs, hits: [] };
  }
  const body = (await res.json()) as { readonly hits: readonly SearchApiHit[] };
  return { status: res.status, elapsedMs, hits: body.hits };
}

async function checkHealthOk(baseUrl: string): Promise<boolean> {
  const res = await fetch(`${baseUrl}/api/v1/health`);
  if (res.status !== 200) {
    await res.text();
    return false;
  }
  const body = (await res.json()) as { readonly ok?: unknown };
  return body?.ok === true;
}

export async function verifySearchFreeze16(dir: string) {
  // Isolate #16 in its own server instance so earlier upload-limit probes' 13k+ chunks do not dominate GC latency.
  const dataDir = join(dir, "isolated-search16-app");
  mkdirSync(dataDir, { recursive: false, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"),
    dataDir,
    localAutoAuth: true,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  await instance.ready;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req, http) => instance.fetch(req, http),
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  const owner = createInkadeClient({ baseUrl });
  try {
    const everyLineBody = Array.from(
      { length: 16_384 },
      (_, i) => `probe16hot line ${String(i).padStart(5, "0")} ${"x".repeat(105)}\n`,
    ).join("");
    const tailLineBody = `${Array.from(
      { length: 16_383 },
      (_, i) => `probe16fill line ${String(i).padStart(5, "0")} ${"y".repeat(104)}\n`,
    ).join("")}probe16tailend unique ${"z".repeat(101)}\n`;
    const noSpaceBody = "v".repeat(2_097_152);

    const everyDocId = await stageAndPushDoc(owner, everyLineBody, "p16_every");
    const tailDocId = await stageAndPushDoc(owner, tailLineBody, "p16_tail");
    const noSpaceDocId = await stageAndPushDoc(owner, noSpaceBody, "p16_nospace");
    const normalIds = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        owner.documents.create({
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `Probe16 Normal ${i}`,
          contentMarkdown: `probe16normal token item ${i}`,
        }).then((doc) => doc.id),
      ),
    );
    await instance.services.semanticSearch.drainPendingJobs();
    // Single warmup pass settles SQLite page cache and post-indexing GC before steady-state P95 sampling.
    await Promise.all([
      checkHealthOk(baseUrl),
      fetchSearchHits(baseUrl, "probe16hot"),
      fetchSearchHits(baseUrl, "v".repeat(250)),
    ]);

    const healthSamples: number[] = [];
    let healthOk = true;
    const freqLatencies: number[] = [];
    const noSpaceLatencies: number[] = [];
    let freqHitOk = false;
    let noSpaceHitOk = false;

    for (let round = 0; round < 6; round += 1) {
      const searchBatch = Promise.all([
        fetchSearchHits(baseUrl, "probe16hot"),
        fetchSearchHits(baseUrl, "v".repeat(250)),
      ]);
      for (let h = 0; h < 2; h += 1) {
        const h0 = performance.now();
        const ok = await checkHealthOk(baseUrl);
        healthSamples.push(performance.now() - h0);
        if (!ok) healthOk = false;
      }
      const [freqRes, nsRes] = await searchBatch;
      freqLatencies.push(freqRes.elapsedMs);
      noSpaceLatencies.push(nsRes.elapsedMs);
      const freqHit = freqRes.hits.find((hit) => hit.entityId === everyDocId);
      const nsHit = nsRes.hits.find((hit) => hit.entityId === noSpaceDocId);
      freqHitOk =
        freqRes.status === 200 &&
        Boolean(freqHit) &&
        (freqHit?.snippet.length ?? Number.POSITIVE_INFINITY) <= MAX_SNIPPET_LENGTH &&
        (freqHit?.snippet.toLowerCase().includes("probe16hot") ?? false);
      noSpaceHitOk =
        nsRes.status === 200 &&
        Boolean(nsHit) &&
        (nsHit?.snippet.length ?? Number.POSITIVE_INFINITY) <= MAX_SNIPPET_LENGTH;
    }

    const tailRes = await fetchSearchHits(baseUrl, "probe16tailend");
    const tailHit = tailRes.hits.find((hit) => hit.entityId === tailDocId);
    const tailMatchRelevant =
      tailRes.status === 200 &&
      Boolean(tailHit) &&
      (tailHit?.snippet.length ?? Number.POSITIVE_INFINITY) <= MAX_SNIPPET_LENGTH &&
      (tailHit?.snippet.includes("probe16tailend") ?? false);

    const concurrentResults = await Promise.all(
      Array.from({ length: 8 }, () => fetchSearchHits(baseUrl, "probe16normal")),
    );
    const concurrentLatencies = concurrentResults.map((r) => r.elapsedMs);
    const concurrentNormalSearch =
      normalIds.length === 8 &&
      concurrentResults.every((r) => r.status === 200 && r.hits.length >= 8) &&
      p95NearestRank(concurrentLatencies) < CONCURRENT_NORMAL_P95_BUDGET_MS;

    const healthP95Ms = p95NearestRank(healthSamples);
    const freqP95Ms = p95NearestRank(freqLatencies);
    const noSpaceP95Ms = p95NearestRank(noSpaceLatencies);

    return {
      control: true,
      surface: "server-http",
      checks: {
        healthResponsiveDuringSearch: healthOk && healthP95Ms < HEALTH_P95_BUDGET_MS,
        frequentTermBounded: freqHitOk && freqP95Ms < LARGE_SEARCH_P95_BUDGET_MS,
        tailMatchRelevant,
        noSpaceWordBounded: noSpaceHitOk && noSpaceP95Ms < LARGE_SEARCH_P95_BUDGET_MS,
        concurrentNormalSearch,
      },
      metrics: {
        healthP95Ms: Number(healthP95Ms.toFixed(2)),
        freqP95Ms: Number(freqP95Ms.toFixed(2)),
        noSpaceP95Ms: Number(noSpaceP95Ms.toFixed(2)),
        concurrentNormalP95Ms: Number(p95NearestRank(concurrentLatencies).toFixed(2)),
      },
    };
  } finally {
    await server.stop(true);
    await instance.shutdown();
  }
}

function checkRowidDeleteContract(instance: ProbeInstance): boolean {
  const ftsHelperPath = resolve(
    import.meta.dirname,
    "../../../../packages/db/src/repositories/sqlite/helpers/fts.ts",
  );
  const source = readFileSync(ftsHelperPath, "utf8");
  if (/DELETE\s+FROM\s+search_fts\s+WHERE\s+(?!rowid\b)/i.test(source)) {
    return false;
  }
  const eqpStmt = instance.kernel.sqlite.prepare<{ detail: string }, [number]>(
    "EXPLAIN QUERY PLAN DELETE FROM search_fts WHERE rowid = ?",
  );
  try {
    const eqp = eqpStmt.all(1);
    return eqp.some((row) => row.detail.includes("INDEX 0:="));
  } finally {
    eqpStmt.finalize();
  }
}

async function checkLocalFtsBounds(): Promise<boolean> {
  const repeated = buildSqliteFtsQueryPlan("word ".repeat(2_000));
  const manyDistinct = buildSqliteFtsQueryPlan(
    Array.from({ length: 2_000 }, (_, i) => `term${i}`).join(" "),
  );
  const hugeNoSpace = buildSqliteFtsQueryPlan("a".repeat(100_000));
  const compound = buildSqliteFtsQueryPlan(
    Array.from({ length: 40 }, (_, i) => `alpha${i}_beta${i}_gamma${i}`).join(" "),
  );
  const hugeToken = `alpha_${"x".repeat(100_000)}`;
  const augmented = augmentTextForSqliteFts(hugeToken);
  const parensBalanced =
    ((compound?.matchExpr.match(/\(/g) ?? []).length) ===
    ((compound?.matchExpr.match(/\)/g) ?? []).length);

  if (
    repeated?.matchExpr !== '"word"*' ||
    !manyDistinct ||
    manyDistinct.matchExpr.length > 512 ||
    manyDistinct.matchExpr.split(" AND ").length > 32 ||
    manyDistinct.terms.length > 64 ||
    !hugeNoSpace ||
    hugeNoSpace.matchExpr.length > 512 ||
    !compound ||
    compound.matchExpr.length > 512 ||
    !parensBalanced ||
    augmented.length > hugeToken.length + 128
  ) {
    return false;
  }

  const db = new Database(":memory:");
  try {
    const adapters = createSqliteSyncAdapters(createBunExecutor(db), "ns_r7_probe_bounds");
    const docId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await adapters.search.upsertDocuments([
      {
        id: docId,
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "R7 Local Bounds",
        tags: [],
        contentText: `alpha ${"z".repeat(4_000)}`,
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    ]);
    db.query(
      `INSERT INTO local_replica_entities (entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id, sync_seq, version, updated_at, data_json, kind, title, visibility)
       VALUES (?, 'document', ?, ?, 'document', ?, 1, 1, '2026-12-20T00:00:00.000Z', ?, 'article', 'R7 Local Bounds', 'user')`,
    ).run(
      `document:${docId}`,
      docId,
      DEFAULT_SPACE_IDS.research,
      docId,
      JSON.stringify({ id: docId, spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "R7 Local Bounds", tags: [] }),
    );
    const hits = await adapters.search.searchEnriched("z".repeat(50_000));
    return hits.map((h) => h.id).includes(docId);
  } finally {
    db.close();
  }
}

export async function verifyFtsAndOutlineParityR7(
  instance: ProbeInstance,
  owner: InkadeClient,
) {
  const rowidDeleteNoUnindexedScan = checkRowidDeleteContract(instance);
  const localFtsQueryBounded = await checkLocalFtsBounds();
  const wsId = asWorkspaceId(DEFAULT_WORKSPACE_ID);
  const now = new Date().toISOString();

  const db = new Database(":memory:");
  const adapters = createSqliteSyncAdapters(createBunExecutor(db), "ns_r7_probe_parity");
  const engine = new SyncEngine({
    namespace: "ns_r7_probe_parity",
    outboxStore: adapters.outbox,
    replicaStore: adapters.replica,
    searchIndex: adapters.search,
    transport: createSdkSyncTransport(owner),
    namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    initialOnline: true,
    fallbackPullIntervalMs: 0,
    checksumCooldownMs: 60 * 60 * 1000,
  });

  const serverDocIds = async (q: string) =>
    [...new Set((await instance.kernel.searchRag.searchFts(wsId, q)).map((h) => h.documentId))].sort();
  const replicaDocIds = async (q: string) =>
    [...new Set((await adapters.search.searchEnriched(q)).map((h) => h.id))].sort();

  try {
    await engine.start();
    // State 1: parent + live node synced (use non-underscore tokens disjoint from single-char FTS splits)
    const doc1 = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "R7 State One Synced",
      contentMarkdown: "r7sonealpha",
    });
    await instance.kernel.proseTree.createOutlineNode(wsId, {
      documentId: doc1.id,
      contentMarkdown: "r7sonealpha",
    });
    // State 2: parent-only body (zero outline nodes) — use body token disjoint from title words
    const doc2 = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "R7 State Two Label",
      contentMarkdown: "quartzparentonlybody",
    });
    // State 3: nodes-only
    const doc3 = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "R7 State Three NodesOnly",
      contentMarkdown: "",
    });
    await instance.kernel.proseTree.createOutlineNode(wsId, {
      documentId: doc3.id,
      contentMarkdown: "r7sthreeonly",
    });
    // State 4: last-node deleted with stale parent body
    const doc4 = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "R7 State Four Deleted",
      contentMarkdown: "r7sfourzombie",
    });
    const n4 = await instance.kernel.proseTree.createOutlineNode(wsId, {
      documentId: doc4.id,
      contentMarkdown: "r7sfourzombie",
    });
    await engine.syncNow();
    await instance.kernel.proseTree.softDeleteOutlineNode(wsId, doc4.id, n4.id);
    await syncOutlineSideEffects(instance.kernel, doc4, [], now);
    await engine.syncNow();

    // State 5: cross-page rehydration + stale node cleanup preserving attachment FTS
    const doc5 = await instance.kernel.proseTree.createDocument(wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "R7 State Five CrossPage",
      contentMarkdown: "r7sfivestale",
    });
    const n5Old = await instance.kernel.proseTree.createOutlineNode(wsId, {
      documentId: doc5.id,
      contentMarkdown: "r7sfiveold",
    });
    await engine.syncNow();
    await instance.kernel.proseTree.softDeleteOutlineNode(wsId, doc5.id, n5Old.id);
    const n5New = await instance.kernel.proseTree.createOutlineNode(wsId, {
      documentId: doc5.id,
      contentMarkdown: "r7sfivenew",
    });
    const doc5Renamed = await instance.kernel.proseTree.updateDocument(wsId, doc5.id, {
      title: "R7 State Five Renamed",
    });
    await instance.kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `nod:${n5Old.id}`,
      workspaceId: wsId,
      entityType: "outline_node",
      entitySubtype: "outline",
      entityId: n5Old.id,
      scopeRootId: doc5.id,
      spaceId: DEFAULT_SPACE_IDS.research,
      updatedAt: now,
      title: doc5Renamed.title,
      body: "r7sfiveold",
    });
    await instance.kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `att:att_r7_keep:${doc5.id}`,
      workspaceId: wsId,
      entityType: "document",
      entitySubtype: "pdf",
      entityId: doc5.id,
      scopeRootId: doc5.id,
      spaceId: DEFAULT_SPACE_IDS.research,
      updatedAt: now,
      title: "R7 Keep Att",
      body: "r7sfivekeepatt",
    });
    await syncOutlineSideEffects(instance.kernel, doc5Renamed, [n5New], now);
    await engine.syncNow();

    const s1Ok =
      JSON.stringify(await serverDocIds("r7sonealpha")) === JSON.stringify([doc1.id]) &&
      JSON.stringify(await replicaDocIds("r7sonealpha")) === JSON.stringify([doc1.id]);
    const s2Ok =
      JSON.stringify(await serverDocIds("quartzparentonlybody")) ===
        JSON.stringify(await replicaDocIds("quartzparentonlybody")) &&
      (await serverDocIds("quartzparentonlybody")).length === 0 &&
      JSON.stringify(await serverDocIds("R7 State Two Label")) === JSON.stringify([doc2.id]) &&
      JSON.stringify(await replicaDocIds("R7 State Two Label")) === JSON.stringify([doc2.id]);
    const s3Ok =
      JSON.stringify(await serverDocIds("r7sthreeonly")) === JSON.stringify([doc3.id]) &&
      JSON.stringify(await replicaDocIds("r7sthreeonly")) === JSON.stringify([doc3.id]);
    const lastNodeDeletedNoResurrect =
      (await serverDocIds("r7sfourzombie")).length === 0 &&
      (await replicaDocIds("r7sfourzombie")).length === 0;
    const crossPageRehydrated =
      (await serverDocIds("r7sfivestale")).length === 0 &&
      (await replicaDocIds("r7sfivestale")).length === 0 &&
      (await serverDocIds("r7sfiveold")).length === 0 &&
      (await replicaDocIds("r7sfiveold")).length === 0 &&
      JSON.stringify(await serverDocIds("r7sfivenew")) === JSON.stringify([doc5.id]) &&
      JSON.stringify(await replicaDocIds("r7sfivenew")) === JSON.stringify([doc5.id]) &&
      (await instance.kernel.searchRag.searchFts(wsId, "r7sfivekeepatt")).length === 1;

    // Verify zero ghost rows across search_fts / search_fts_rowid_map after deleting doc4
    await instance.kernel.searchRag.deleteSearchIndexByScopeRoot(doc4.id);
    const ftsCount =
      instance.kernel.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM search_fts").get()?.c ?? -1;
    const mapCount =
      instance.kernel.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM search_fts_rowid_map").get()?.c ?? -2;
    const mapInSync = ftsCount === mapCount;

    return {
      control: true,
      surface: "http + server-sqlite + replica-sqlite",
      checks: {
        rowidDeleteNoUnindexedScan: rowidDeleteNoUnindexedScan && mapInSync,
        localFtsQueryBounded,
        outlineFiveStateParity: s1Ok && s2Ok && s3Ok,
        lastNodeDeletedNoResurrect,
        crossPageRehydrated,
      },
    };
  } finally {
    await engine.stop();
    db.close();
  }
}
