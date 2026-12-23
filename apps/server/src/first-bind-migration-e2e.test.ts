import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { CORE_ENTITY_TYPES, sha256Hex } from "@inkade/core";
import { SYNC_LOCAL_INBOX_SPACE_ID } from "@inkade/core/pure";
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
});
