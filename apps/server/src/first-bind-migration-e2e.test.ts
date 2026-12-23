import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { CORE_ENTITY_TYPES, sha256Hex } from "@inkade/core";
import { SYNC_LOCAL_INBOX_SPACE_ID } from "@inkade/core/pure";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { registerAutoCleanup, startTestServer } from "./test/harness.ts";

registerAutoCleanup();

const MOBILE_SRC_DIR = resolve(import.meta.dir, "../../mobile/src");
const loadMobile = <T>(rel: string): Promise<T> => import(pathToFileURL(join(MOBILE_SRC_DIR, rel)).href) as Promise<T>;

type SqlBindings = Parameters<ReturnType<InstanceType<typeof Database>["prepare"]>["run"]>;
const makeExecutor = (db: InstanceType<typeof Database>) => ({
  exec: (sql: string) => { db.exec(sql); return Promise.resolve(); },
  run: (sql: string, params: readonly unknown[] = []) => { const r = db.prepare(sql).run(...(params as SqlBindings)); return Promise.resolve({ changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) }); },
  get: <T>(sql: string, params: readonly unknown[] = []) => Promise.resolve((db.prepare(sql).get(...(params as SqlBindings)) as T | undefined) ?? null),
  all: <T>(sql: string, params: readonly unknown[] = []) => Promise.resolve(db.prepare(sql).all(...(params as SqlBindings)) as T[]),
});

function createMemoryFs(): Record<string, unknown> {
  const files = new Map<string, Uint8Array>();
  return {
    ensureDir: () => Promise.resolve(),
    writeBytes: (rel: string, b: Uint8Array) => { files.set(rel, b.slice()); return Promise.resolve(); },
    readBytes: (rel: string) => Promise.resolve(files.get(rel)?.slice() ?? null),
    getSize: (rel: string) => Promise.resolve(files.get(rel)?.byteLength ?? null),
    exists: (rel: string) => Promise.resolve(files.has(rel)),
    rename: (f: string, t: string) => { const h = files.get(f); if (!h) return Promise.reject(new Error(`ENOENT:${f}`)); files.set(t, h); files.delete(f); return Promise.resolve(); },
    deleteFile: (rel: string) => { files.delete(rel); return Promise.resolve(); },
    listFiles: () => Promise.resolve([]),
  };
}

describe("Slice 4.2c-3 real server Sync V4 Push first-bind migration E2E", () => {
  let tmpDir: string;
  let resetCache: (() => void) | null = null;

  beforeEach(() => { tmpDir = mkdtempSync(join(tmpdir(), "inkade-42c3-srv-")); resetCache?.(); });
  afterEach(() => { resetCache?.(); rmSync(tmpDir, { recursive: true, force: true }); });

  test("batches multi-entity migration over /api/v1/sync/push with 4.2c-1 fidelity, Daily redirect, short-ID remap, tags, outline 4 fields, and attest+guidance", async () => {
    const [adapterMod, blobsMod, migStoreMod, vaultIdMod, registryMod, storeMod] = await Promise.all([
      loadMobile<{
        probeFirstBindMigrationTarget: (o: { baseUrl: string; authHeaders: Record<string, string>; fetchImpl: typeof globalThis.fetch }) => Promise<{ binding: unknown }>;
        executeFirstBindMigrationAdapter: (m: "start" | "resume", o: Record<string, unknown>) => Promise<{ phase: string; errorCode?: string; errorMessage?: string }>;
        readAssignedTaskFields: (runId: string, readKey: (k: string) => string | null) => Record<string, { sequenceNumber: number | null; taskKey: string | null }>;
      }>("api/first-bind-migration-adapter.ts"),
      loadMobile<{ LocalVaultBlobStore: new (o: { handle: unknown; fs: Record<string, unknown> }) => { putBlob(i: Record<string, unknown>): Promise<unknown> } }>("storage/local-vault-blobs.ts"),
      loadMobile<{ openFirstBindMigrationStore: (id: string, o: { executor: unknown }) => Promise<{ close(): Promise<void> }> }>("storage/first-bind-migration-store.ts"),
      loadMobile<{ createLocalVaultId: () => string }>("storage/local-vault-id.ts"),
      loadMobile<{ registerLocalVault: (id: string, o: { readKey: (k: string) => string | null; writeKey: (k: string, v: string) => void }) => void }>("storage/local-vault-registry.ts"),
      loadMobile<{
        LocalVaultWriter: new (o: { handle: unknown }) => {
          upsertSpace(i: Record<string, unknown>): Promise<void>;
          upsertDocument(i: Record<string, unknown>): Promise<void>;
          patchOutlineNodes(d: string, ops: readonly Record<string, unknown>[]): Promise<void>;
          upsertProject(i: Record<string, unknown>): Promise<void>;
          upsertTask(i: Record<string, unknown>): Promise<void>;
          upsertEntityLink(i: Record<string, unknown>): Promise<void>;
        };
        openLocalVaultStore: (id: string, o: { executor: unknown }) => Promise<{ close(): Promise<void> }>;
        resetLocalVaultHandleCacheForTesting: () => void;
      }>("storage/local-vault-store.ts"),
    ]);
    resetCache = storeMod.resetLocalVaultHandleCacheForTesting;
    resetCache();

    const server = await startTestServer({ prefix: "inkade-42c3-e2e-", inMemory: true });
    let syncPushRequests = 0;
    let totalHttpRequests = 0;
    let restEntityCreates = 0;
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const p = new URL(url).pathname;
        const m = init?.method ?? "GET";
        totalHttpRequests += 1;
        if (m === "POST" && p === "/api/v1/sync/push") syncPushRequests += 1;
        if (m === "POST" && ["/api/v1/spaces", "/api/v1/documents", "/api/v1/outline-nodes", "/api/v1/projects", "/api/v1/tasks", "/api/v1/entity-links", "/api/v1/objects"].includes(p)) {
          restEntityCreates += 1;
        }
        return server.instance.app.request(url, init);
      },
      { preconnect: () => undefined },
    );

    const vaultId = vaultIdMod.createLocalVaultId();
    const vaultDb = new Database(join(tmpDir, "vault.db"));
    const migDb = new Database(join(tmpDir, "mig.db"));
    const kv = new Map<string, string>();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => { kv.set(k, v); };
    registryMod.registerLocalVault(vaultId, { readKey, writeKey });
    const handle = await storeMod.openLocalVaultStore(vaultId, { executor: makeExecutor(vaultDb) });
    const writer = new storeMod.LocalVaultWriter({ handle });
    const blobs = new blobsMod.LocalVaultBlobStore({ handle, fs: createMemoryFs() });
    const migStore = await migStoreMod.openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
    const openSpy = spyOn(migStoreMod, "openFirstBindMigrationStore").mockResolvedValue(migStore);

    try {
      await writer.upsertSpace({ id: SYNC_LOCAL_INBOX_SPACE_ID, slug: "inbox", name: "Inbox" });
      await writer.upsertSpace({ id: "spc_short", slug: "alpha", name: "Alpha Space" });
      await writer.upsertDocument({ id: "doc_guide", spaceId: "spc_short", kind: "article", title: "Guidance Doc", contentMarkdown: "Guide body ![g](inkade-attachment://att_1)" });
      await writer.upsertDocument({ id: "doc_out", spaceId: "spc_short", kind: "outline", title: "Outline 4 Fields", dailyDate: "2026-12-22" });
      await writer.upsertProject({ id: "prj_short", spaceId: "spc_short", name: "Alpha Project", slug: "alpha-proj", keyPrefix: "ALP", tags: ["v5", "sync"], descriptionDocId: "doc_guide" });
      const prjRow = vaultDb.prepare("SELECT data_json FROM local_replica_entities WHERE entity_type='project' AND entity_id='prj_short'").get() as { data_json: string };
      vaultDb.prepare("UPDATE local_replica_entities SET data_json=? WHERE entity_type='project' AND entity_id='prj_short'").run(JSON.stringify({ ...(JSON.parse(prjRow.data_json) as Record<string, unknown>), guidanceDocId: "doc_guide" }));
      await writer.upsertTask({ id: "tsk_short", spaceId: "spc_short", projectId: "prj_short", title: "Embedded #literal", statusId: "todo" });
      await writer.patchOutlineNodes("doc_out", [
        { op: "upsert", node: { id: "nod_src", orderKey: "a0", contentMarkdown: "Source node", collapsed: true, rolledOverToDocId: "doc_guide", embeddedEntity: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: "tsk_short" } } },
        { op: "upsert", node: { id: "nod_mir", orderKey: "a1", contentMarkdown: "Mirror node", mirrorOfNodeId: "nod_src" } },
      ]);
      // Batch 20 docs to prove Sync V4 Push packs multiple entities per HTTP request.
      for (let i = 0; i < 20; i += 1) {
        await writer.upsertDocument({ id: `doc_b${i}`, spaceId: i % 2 === 0 ? "spc_short" : SYNC_LOCAL_INBOX_SPACE_ID, kind: "article", title: `Batch Doc ${i}`, contentMarkdown: `Content ${i}` });
      }
      const bytes = new TextEncoder().encode("slice-42c3-binary");
      await blobs.putBlob({ attachmentId: "att_1", documentId: "doc_guide", filename: "g.txt", mimeType: "text/plain", bytes });

      const probed = await adapterMod.probeFirstBindMigrationTarget({ baseUrl: server.baseUrl, authHeaders: {}, fetchImpl });
      const result = await adapterMod.executeFirstBindMigrationAdapter("start", {
        runId: "run_42c3_real", baseUrl: server.baseUrl, authHeaders: {}, expectedBinding: probed.binding,
        sourceVaultId: vaultId, sourceHandle: handle, blobs, fetchImpl, confirmPurgePristineSeeds: true,
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey, writeKey,
      });

      expect({ phase: result.phase, errorCode: result.errorCode, errorMessage: result.errorMessage }).toEqual({ phase: "completed", errorCode: undefined, errorMessage: undefined });
      expect(restEntityCreates).toBe(0);
      expect(syncPushRequests).toBeGreaterThanOrEqual(1);
      // 28+ entities packed into far fewer HTTP round-trips than 1-per-entity REST!
      expect(syncPushRequests).toBeLessThan(15);
      expect(totalHttpRequests).toBeLessThan(30);

      // Verify project tags, descriptionDocId, guidanceDocId, and task assignedFields.
      const projects = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/projects`)).json()) as { projects: Array<{ id: string; name: string; guidanceDocId: string | null; descriptionDocId: string | null; tags: string[] }> };
      const prj = projects.projects.find((p) => p.name === "Alpha Project");
      expect(prj).toBeDefined();
      expect(prj?.guidanceDocId).not.toBeNull();
      expect(prj?.descriptionDocId).toBe(prj?.guidanceDocId);
      const tagsJson = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/entity-tags?entityType=project&entityId=${encodeURIComponent(prj!.id)}`)).json()) as { tags: Array<{ tagKey: string }> };
      expect(tagsJson.tags.map((t) => t.tagKey).sort()).toEqual(["sync", "v5"]);
      expect(adapterMod.readAssignedTaskFields("run_42c3_real", readKey)["tsk_short"]?.taskKey).toBe("ALP-1");

      // Verify attachment rewritten & bound + all 4 OutlineNode fields preserved on source and mirror.
      const docs = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/documents?limit=50`)).json()) as { documents: Array<{ id: string; title: string }> };
      const guide = docs.documents.find((d) => d.title === "Guidance Doc");
      const outDoc = docs.documents.find((d) => d.title === "Outline 4 Fields");
      const guideFull = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/documents/${guide!.id}`)).json()) as { document: { contentMarkdown: string } };
      expect(guideFull.document.contentMarkdown).not.toContain("att_1");
      const atts = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/attachments?entityType=document&entityId=${guide!.id}`)).json()) as { attachments: Array<{ id: string; sha256: string }> };
      expect(atts.attachments[0]?.sha256).toBe(sha256Hex(bytes));
      expect(guideFull.document.contentMarkdown).toContain(`inkade-attachment://${atts.attachments[0]!.id}`);

      const nodes = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/documents/${outDoc!.id}/nodes`)).json()) as {
        nodes: Array<{ id: string; contentMarkdown: string; collapsed: boolean; mirrorOfNodeId: string | null; rolledOverToDocId: string | null; embeddedEntity: { entityType: string; entityId: string } | null }>;
      };
      const srcNode = nodes.nodes.find((n) => n.mirrorOfNodeId === null);
      const mirNode = nodes.nodes.find((n) => n.mirrorOfNodeId !== null);
      expect(srcNode?.contentMarkdown).toBe("Source node");
      expect(srcNode?.collapsed).toBe(true);
      expect(srcNode?.rolledOverToDocId).toBe(guide!.id);
      expect(srcNode?.embeddedEntity?.entityType).toBe("task");
      expect(mirNode?.mirrorOfNodeId).toBe(srcNode!.id);
      expect(mirNode?.embeddedEntity?.entityId).toBe(srcNode!.embeddedEntity!.entityId);
      console.log(`[4.2c-3 server E2E] entities=28 syncPushRequests=${syncPushRequests} restEntityCreates=${restEntityCreates} totalHttpRequests=${totalHttpRequests}`);
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await handle.close();
      vaultDb.close();
      migDb.close();
    }
  });

  test("Review #12 P1-2 real server E2E: redirect_rewrite patches doc_article_ref contentMarkdown and properties to doc_daily_remote", async () => {
    const [adapterMod, blobsMod, migStoreMod, vaultIdMod, registryMod, storeMod] = await Promise.all([
      loadMobile<{
        probeFirstBindMigrationTarget: (o: { baseUrl: string; authHeaders: Record<string, string>; fetchImpl: typeof globalThis.fetch }) => Promise<{ binding: unknown }>;
        executeFirstBindMigrationAdapter: (m: "start" | "resume", o: Record<string, unknown>) => Promise<{ phase: string; errorCode?: string; errorMessage?: string }>;
      }>("api/first-bind-migration-adapter.ts"),
      loadMobile<{ LocalVaultBlobStore: new (o: { handle: unknown; fs: Record<string, unknown> }) => { putBlob(i: Record<string, unknown>): Promise<unknown> } }>("storage/local-vault-blobs.ts"),
      loadMobile<{ openFirstBindMigrationStore: (id: string, o: { executor: unknown }) => Promise<{ close(): Promise<void> }> }>("storage/first-bind-migration-store.ts"),
      loadMobile<{ createLocalVaultId: () => string }>("storage/local-vault-id.ts"),
      loadMobile<{ registerLocalVault: (id: string, o: { readKey: (k: string) => string | null; writeKey: (k: string, v: string) => void }) => void }>("storage/local-vault-registry.ts"),
      loadMobile<{
        LocalVaultWriter: new (o: { handle: unknown }) => {
          upsertSpace(i: Record<string, unknown>): Promise<void>;
          upsertDocument(i: Record<string, unknown>): Promise<void>;
        };
        openLocalVaultStore: (id: string, o: { executor: unknown }) => Promise<{ close(): Promise<void> }>;
        resetLocalVaultHandleCacheForTesting: () => void;
      }>("storage/local-vault-store.ts"),
    ]);
    resetCache = storeMod.resetLocalVaultHandleCacheForTesting;
    resetCache();

    const server = await startTestServer({ prefix: "inkade-r12-p12-", inMemory: true });
    let remoteDailyDocId = "";
    let createdRemoteDaily = false;
    const pushedDocOps: Array<{ readonly op: string; readonly entityId: string }> = [];
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = new URL(url);
        const method = init?.method ?? "GET";
        if (method === "POST" && parsed.pathname === "/api/v1/sync/pull" && !createdRemoteDaily) {
          createdRemoteDaily = true;
          const createRes = await server.instance.app.request(`${server.baseUrl}/api/v1/documents`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              spaceId: "spc_daily",
              kind: "article",
              title: "2026-04-20",
              dailyDate: "2026-04-20",
              contentMarkdown: "Remote daily body",
            }),
          });
          expect(createRes.status).toBe(201);
          const createdJson = (await createRes.json()) as { document: { id: string } };
          remoteDailyDocId = createdJson.document.id;
        }
        if (method === "POST" && parsed.pathname === "/api/v1/sync/push" && typeof init?.body === "string") {
          const payload = JSON.parse(init.body) as { mutations: Array<{ op: { op: string; entityType?: string; entityId?: string; documentId?: string } }> };
          for (const m of payload.mutations) {
            if (m.op.op === "prose.patch" && m.op.documentId) pushedDocOps.push({ op: "prose.patch", entityId: m.op.documentId });
            else if (m.op.entityType === "document" && m.op.entityId) pushedDocOps.push({ op: m.op.op, entityId: m.op.entityId });
          }
        }
        return server.instance.app.request(url, init);
      },
      { preconnect: () => undefined },
    );

    const vaultId = vaultIdMod.createLocalVaultId();
    const vaultDb = new Database(join(tmpDir, "p12-vault.db"));
    const migDb = new Database(join(tmpDir, "p12-mig.db"));
    const kv = new Map<string, string>();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => { kv.set(k, v); };
    registryMod.registerLocalVault(vaultId, { readKey, writeKey });
    const handle = await storeMod.openLocalVaultStore(vaultId, { executor: makeExecutor(vaultDb) });
    const writer = new storeMod.LocalVaultWriter({ handle });
    const blobs = new blobsMod.LocalVaultBlobStore({ handle, fs: createMemoryFs() });
    const migStore = await migStoreMod.openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
    const openSpy = spyOn(migStoreMod, "openFirstBindMigrationStore").mockResolvedValue(migStore);

    try {
      await writer.upsertSpace({ id: "spc_r12_ref", slug: "r12-ref", name: "R12 Ref" });
      await writer.upsertDocument({
        id: "doc_article_ref",
        spaceId: "spc_r12_ref",
        kind: "article",
        title: "Article Referencing Daily",
        contentMarkdown: "See inkade://doc/doc_daily_local",
      });
      const artRow = vaultDb.prepare("SELECT data_json FROM local_replica_entities WHERE entity_type='document' AND entity_id='doc_article_ref'").get() as { data_json: string };
      vaultDb.prepare("UPDATE local_replica_entities SET data_json=? WHERE entity_type='document' AND entity_id='doc_article_ref'").run(
        JSON.stringify({ ...(JSON.parse(artRow.data_json) as Record<string, unknown>), properties: { relatedDailyId: "doc_daily_local" } }),
      );
      await writer.upsertDocument({
        id: "doc_daily_local",
        spaceId: "spc_r12_ref",
        kind: "article",
        title: "2026-04-20",
        dailyDate: "2026-04-20",
        contentMarkdown: "Local daily body",
      });

      const probed = await adapterMod.probeFirstBindMigrationTarget({ baseUrl: server.baseUrl, authHeaders: {}, fetchImpl });
      const result = await adapterMod.executeFirstBindMigrationAdapter("start", {
        runId: "run_r12_p12_real", baseUrl: server.baseUrl, authHeaders: {}, expectedBinding: probed.binding,
        sourceVaultId: vaultId, sourceHandle: handle, blobs, fetchImpl, confirmPurgePristineSeeds: true,
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey, writeKey,
      });

      expect({ phase: result.phase, errorCode: result.errorCode, errorMessage: result.errorMessage }).toEqual({
        phase: "completed", errorCode: undefined, errorMessage: undefined,
      });
      expect(remoteDailyDocId).not.toBe("");

      const docs = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/documents?limit=50`)).json()) as {
        documents: Array<{ id: string; title: string }>;
      };
      const articleMeta = docs.documents.find((d) => d.title === "Article Referencing Daily");
      expect(articleMeta).toBeDefined();
      const articleFull = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/documents/${articleMeta!.id}`)).json()) as {
        document: { contentMarkdown: string; properties: Record<string, unknown> };
      };
      expect(articleFull.document.contentMarkdown).toContain(remoteDailyDocId);
      expect(articleFull.document.contentMarkdown).not.toContain("doc_daily_local");
      expect(JSON.stringify(articleFull.document.properties)).toContain(remoteDailyDocId);
      expect(JSON.stringify(articleFull.document.properties)).not.toContain("doc_daily_local");
      expect(pushedDocOps.filter((o) => o.entityId === articleMeta!.id && o.op === "object.upsert")).toHaveLength(1);
      expect(pushedDocOps.some((o) => o.entityId === articleMeta!.id && o.op === "prose.patch")).toBe(true);
      expect(pushedDocOps.some((o) => o.entityId === articleMeta!.id && o.op === "object.patch")).toBe(true);
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await handle.close();
      vaultDb.close();
      migDb.close();
    }
  });

  test("Review #12 P1-4 real server E2E: resume after commit never duplicates active inline_ref object_blobs row", async () => {
    const [adapterMod, blobsMod, migStoreMod, vaultIdMod, registryMod, storeMod] = await Promise.all([
      loadMobile<{
        probeFirstBindMigrationTarget: (o: { baseUrl: string; authHeaders: Record<string, string>; fetchImpl: typeof globalThis.fetch }) => Promise<{ binding: unknown }>;
        executeFirstBindMigrationAdapter: (m: "start" | "resume", o: Record<string, unknown>) => Promise<{ phase: string; errorCode?: string; errorMessage?: string }>;
      }>("api/first-bind-migration-adapter.ts"),
      loadMobile<{ LocalVaultBlobStore: new (o: { handle: unknown; fs: Record<string, unknown> }) => { putBlob(i: Record<string, unknown>): Promise<unknown> } }>("storage/local-vault-blobs.ts"),
      loadMobile<{ openFirstBindMigrationStore: (id: string, o: { executor: unknown }) => Promise<{ close(): Promise<void> }> }>("storage/first-bind-migration-store.ts"),
      loadMobile<{ createLocalVaultId: () => string }>("storage/local-vault-id.ts"),
      loadMobile<{ registerLocalVault: (id: string, o: { readKey: (k: string) => string | null; writeKey: (k: string, v: string) => void }) => void }>("storage/local-vault-registry.ts"),
      loadMobile<{
        LocalVaultWriter: new (o: { handle: unknown }) => {
          upsertSpace(i: Record<string, unknown>): Promise<void>;
          upsertDocument(i: Record<string, unknown>): Promise<void>;
        };
        openLocalVaultStore: (id: string, o: { executor: unknown }) => Promise<{ close(): Promise<void> }>;
        resetLocalVaultHandleCacheForTesting: () => void;
      }>("storage/local-vault-store.ts"),
    ]);
    resetCache = storeMod.resetLocalVaultHandleCacheForTesting;
    resetCache();

    const server = await startTestServer({ prefix: "inkade-r12-p14-", inMemory: true });
    let failFirstBoundQuery = true;
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = new URL(url);
        if ((init?.method ?? "GET") === "GET" && parsed.pathname === "/api/v1/attachments" && parsed.searchParams.get("entityType") === "document" && failFirstBoundQuery) {
          failFirstBoundQuery = false;
          return new Response(JSON.stringify({ error: { code: "TEMP_DOWN", message: "simulated interruption before bindBlob" } }), { status: 503 });
        }
        return server.instance.app.request(url, init);
      },
      { preconnect: () => undefined },
    );

    const vaultId = vaultIdMod.createLocalVaultId();
    const vaultDb = new Database(join(tmpDir, "p14-vault.db"));
    const migDb = new Database(join(tmpDir, "p14-mig.db"));
    const kv = new Map<string, string>();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => { kv.set(k, v); };
    registryMod.registerLocalVault(vaultId, { readKey, writeKey });
    const handle = await storeMod.openLocalVaultStore(vaultId, { executor: makeExecutor(vaultDb) });
    const writer = new storeMod.LocalVaultWriter({ handle });
    const blobs = new blobsMod.LocalVaultBlobStore({ handle, fs: createMemoryFs() });
    const migStore = await migStoreMod.openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
    const openSpy = spyOn(migStoreMod, "openFirstBindMigrationStore").mockResolvedValue(migStore);

    try {
      await writer.upsertSpace({ id: "spc_r12_p14", slug: "r12-p14", name: "R12 P14" });
      await writer.upsertDocument({
        id: "doc_inline_resume",
        spaceId: "spc_r12_p14",
        kind: "article",
        title: "Inline Attachment Resume Doc",
        contentMarkdown: "Embedded ![p](inkade-attachment://att_r12_inline)",
      });
      const dRow = vaultDb.prepare("SELECT data_json FROM local_replica_entities WHERE entity_type='document' AND entity_id='doc_inline_resume'").get() as { data_json: string };
      vaultDb.prepare("UPDATE local_replica_entities SET data_json=? WHERE entity_type='document' AND entity_id='doc_inline_resume'").run(
        JSON.stringify({ ...(JSON.parse(dRow.data_json) as Record<string, unknown>), referencedAttachmentIds: ["att_r12_inline"] }),
      );
      await blobs.putBlob({
        attachmentId: "att_r12_inline",
        documentId: "doc_inline_resume",
        filename: "inline.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("r12-p14-inline-bytes"),
      });

      const probed = await adapterMod.probeFirstBindMigrationTarget({ baseUrl: server.baseUrl, authHeaders: {}, fetchImpl });
      const opts = {
        runId: "run_r12_p14_real", baseUrl: server.baseUrl, authHeaders: {}, expectedBinding: probed.binding,
        sourceVaultId: vaultId, sourceHandle: handle, blobs, fetchImpl, confirmPurgePristineSeeds: true,
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey, writeKey,
      };
      const first = await adapterMod.executeFirstBindMigrationAdapter("start", opts);
      expect(first.phase).toBe("paused_retryable");

      const resumed = await adapterMod.executeFirstBindMigrationAdapter("resume", opts);
      expect({ phase: resumed.phase, errorCode: resumed.errorCode, errorMessage: resumed.errorMessage }).toEqual({
        phase: "completed", errorCode: undefined, errorMessage: undefined,
      });

      const docs = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/documents?limit=50`)).json()) as {
        documents: Array<{ id: string; title: string }>;
      };
      const doc = docs.documents.find((d) => d.title === "Inline Attachment Resume Doc");
      expect(doc).toBeDefined();
      const bindings = await server.instance.kernel.blob.listObjectBlobs(DEFAULT_WORKSPACE_ID, "document", doc!.id);
      const activeBindings = bindings.filter((b) => b.deletedAt === null);
      expect(activeBindings).toHaveLength(1);
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await handle.close();
      vaultDb.close();
      migDb.close();
    }
  });

  test("Review #12-R2 R2-2 real server E2E: wikilinks derive lnk_w_* entity_links without triggering READBACK_MISMATCH and rewrite [[doc_daily_local]]", async () => {
    const [adapterMod, blobsMod, migStoreMod, vaultIdMod, registryMod, storeMod] = await Promise.all([
      loadMobile<{
        probeFirstBindMigrationTarget: (o: { baseUrl: string; authHeaders: Record<string, string>; fetchImpl: typeof globalThis.fetch }) => Promise<{ binding: unknown }>;
        executeFirstBindMigrationAdapter: (m: "start" | "resume", o: Record<string, unknown>) => Promise<{ phase: string; errorCode?: string; errorMessage?: string }>;
      }>("api/first-bind-migration-adapter.ts"),
      loadMobile<{ LocalVaultBlobStore: new (o: { handle: unknown; fs: Record<string, unknown> }) => { putBlob(i: Record<string, unknown>): Promise<unknown> } }>("storage/local-vault-blobs.ts"),
      loadMobile<{ openFirstBindMigrationStore: (id: string, o: { executor: unknown }) => Promise<{ close(): Promise<void> }> }>("storage/first-bind-migration-store.ts"),
      loadMobile<{ createLocalVaultId: () => string }>("storage/local-vault-id.ts"),
      loadMobile<{ registerLocalVault: (id: string, o: { readKey: (k: string) => string | null; writeKey: (k: string, v: string) => void }) => void }>("storage/local-vault-registry.ts"),
      loadMobile<{
        LocalVaultWriter: new (o: { handle: unknown }) => {
          upsertSpace(i: Record<string, unknown>): Promise<void>;
          upsertDocument(i: Record<string, unknown>): Promise<void>;
        };
        openLocalVaultStore: (id: string, o: { executor: unknown }) => Promise<{ close(): Promise<void> }>;
        resetLocalVaultHandleCacheForTesting: () => void;
      }>("storage/local-vault-store.ts"),
    ]);
    resetCache = storeMod.resetLocalVaultHandleCacheForTesting;
    resetCache();

    const server = await startTestServer({ prefix: "inkade-r22-wikilink-", inMemory: true });
    let remoteDailyDocId = "";
    let createdRemoteDaily = false;
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = new URL(url);
        if ((init?.method ?? "GET") === "POST" && parsed.pathname === "/api/v1/sync/pull" && !createdRemoteDaily) {
          createdRemoteDaily = true;
          const createRes = await server.instance.app.request(`${server.baseUrl}/api/v1/documents`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              spaceId: "spc_daily",
              kind: "article",
              title: "2026-04-20",
              dailyDate: "2026-04-20",
              contentMarkdown: "Remote daily body",
            }),
          });
          expect(createRes.status).toBe(201);
          const createdJson = (await createRes.json()) as { document: { id: string } };
          remoteDailyDocId = createdJson.document.id;
        }
        return server.instance.app.request(url, init);
      },
      { preconnect: () => undefined },
    );

    const vaultId = vaultIdMod.createLocalVaultId();
    const vaultDb = new Database(join(tmpDir, "r22-vault.db"));
    const migDb = new Database(join(tmpDir, "r22-mig.db"));
    const kv = new Map<string, string>();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => { kv.set(k, v); };
    registryMod.registerLocalVault(vaultId, { readKey, writeKey });
    const handle = await storeMod.openLocalVaultStore(vaultId, { executor: makeExecutor(vaultDb) });
    const writer = new storeMod.LocalVaultWriter({ handle });
    const blobs = new blobsMod.LocalVaultBlobStore({ handle, fs: createMemoryFs() });
    const migStore = await migStoreMod.openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
    const openSpy = spyOn(migStoreMod, "openFirstBindMigrationStore").mockResolvedValue(migStore);

    try {
      await writer.upsertSpace({ id: "spc_r22_wiki", slug: "r22-wiki", name: "R22 Wiki" });
      await writer.upsertDocument({
        id: "doc_article_wiki",
        spaceId: "spc_r22_wiki",
        kind: "article",
        title: "Article With Wikilinks",
        contentMarkdown: "Links to [[doc_daily_local]] and [[Some Note]].",
      });
      await writer.upsertDocument({
        id: "doc_daily_local",
        spaceId: "spc_r22_wiki",
        kind: "article",
        title: "2026-04-20",
        dailyDate: "2026-04-20",
        contentMarkdown: "Local daily body",
      });

      const probed = await adapterMod.probeFirstBindMigrationTarget({ baseUrl: server.baseUrl, authHeaders: {}, fetchImpl });
      const result = await adapterMod.executeFirstBindMigrationAdapter("start", {
        runId: "run_r22_wikilink_e2e", baseUrl: server.baseUrl, authHeaders: {}, expectedBinding: probed.binding,
        sourceVaultId: vaultId, sourceHandle: handle, blobs, fetchImpl, confirmPurgePristineSeeds: true,
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey, writeKey,
      });

      expect({ phase: result.phase, errorCode: result.errorCode, errorMessage: result.errorMessage }).toEqual({
        phase: "completed", errorCode: undefined, errorMessage: undefined,
      });
      expect(remoteDailyDocId).not.toBe("");

      const docs = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/documents?limit=50`)).json()) as {
        documents: Array<{ id: string; title: string }>;
      };
      const articleMeta = docs.documents.find((d) => d.title === "Article With Wikilinks");
      expect(articleMeta).toBeDefined();
      const articleFull = (await (await server.instance.app.request(`${server.baseUrl}/api/v1/documents/${articleMeta!.id}`)).json()) as {
        document: { contentMarkdown: string };
      };
      expect(articleFull.document.contentMarkdown).toContain(`[[${remoteDailyDocId}]]`);
      expect(articleFull.document.contentMarkdown).toContain("[[Some Note]]");
      expect(articleFull.document.contentMarkdown).not.toContain("doc_daily_local");

      const derivedLinks = await server.instance.kernel.object.listLinks(DEFAULT_WORKSPACE_ID, {
        srcType: "document",
        srcId: articleMeta!.id,
      });
      expect(derivedLinks.length).toBeGreaterThanOrEqual(2);
      expect(derivedLinks.every((l) => l.id.startsWith("lnk_w_"))).toBe(true);
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await handle.close();
      vaultDb.close();
      migDb.close();
    }
  });
});
