import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asSpaceId, asWorkspaceId, CORE_ENTITY_TYPES } from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { openFirstBindMigrationStore } from "../storage/first-bind-migration-store.ts";
import { LocalVaultBlobStore, type LocalVaultFileSystem } from "../storage/local-vault-blobs.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { registerLocalVault, writeFirstBindMigrationCheckpoint } from "../storage/local-vault-registry.ts";
import { LocalVaultWriter, openLocalVaultStore } from "../storage/local-vault-store.ts";
import {
  buildMigrationBindingTuple,
  encodeBytesToBase64,
  executeFirstBindMigrationAdapter,
  formatMigrationBlobIdempotencyKey,
  formatMigrationEntityIdempotencyKey,
  inspectPendingFirstBindMigration,
  isFirstBindMigrationResumablePhase,
  probeFirstBindMigrationTarget,
} from "./first-bind-migration-adapter.ts";

const SAMPLE_WHOAMI: WhoAmIScopeResponse = {
  workspaceId: asWorkspaceId("ws_mig_target"),
  principalKind: "token",
  tokenId: "tok_mig_1" as WhoAmIScopeResponse["tokenId"],
  tokenName: "Migration Token",
  userId: null,
  serverInstanceId: "srv_mig_1",
  scope: {
    permission: "write",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: false,
  },
  effectiveSummary: {
    permission: "write",
    allowedSpaceIds: "*",
    includeDescendants: true,
    tagAllowlist: null,
    allowedEntityTypes: null,
    allowedTrustTiers: null,
    denyHardDelete: false,
  },
  visibleSpaces: [
    {
      id: asSpaceId("spc_1"),
      workspaceId: asWorkspaceId("ws_mig_target"),
      parentId: null,
      slug: "notes",
      name: "Notes",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    },
  ],
};

function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("first-bind-migration-adapter", () => {
  test("formats deterministic Idempotency-Key headers and encodes binary payloads", () => {
    expect(formatMigrationEntityIdempotencyKey("run_1", "document", "doc_local_1")).toBe(
      "mig:run_1:document:doc_local_1",
    );
    expect(formatMigrationBlobIdempotencyKey("run_1", "abc123")).toBe("mig:run_1:blob:abc123");
    expect(encodeBytesToBase64(new TextEncoder().encode("inkade"))).toBe("aW5rYWRl");
  });

  test("probes /api/v1/whoami and /api/v1/migration/target-preflight to compute binding tuple", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = resolveRequestUrl(input);
        calls.push(url);
        expect((init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer tok_mig_1");
        if (url.endsWith("/api/v1/whoami")) {
          return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: "ws_mig_target",
              state: "pristine_seeded_only",
              pristineSeedDocuments: [
                { documentId: "doc_seed_1", seedKey: "welcome", seedVersion: 1, title: "Welcome" },
              ],
              userDocumentCount: 0,
              userTaskCount: 0,
              userProjectCount: 0,
            }),
            { status: 200 },
          ),
        );
      },
      { preconnect: () => undefined },
    );

    const probed = await probeFirstBindMigrationTarget({
      baseUrl: "https://inkade.example.com/",
      authHeaders: { Authorization: "Bearer tok_mig_1" },
      fetchImpl,
    });
    expect(calls).toEqual([
      "https://inkade.example.com/api/v1/whoami",
      "https://inkade.example.com/api/v1/migration/target-preflight",
    ]);
    expect(probed.canWrite).toBe(true);
    expect(probed.preflight.state).toBe("pristine_seeded_only");
    expect(probed.binding).toEqual(
      buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
    );
  });

  test("identifies resumable migration checkpoints and ignores completed/aborted runs", () => {
    const kv = new Map<string, string>();
    const vaultId = createLocalVaultId();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => {
      kv.set(k, v);
    };

    expect(isFirstBindMigrationResumablePhase("paused_retryable")).toBe(true);
    expect(isFirstBindMigrationResumablePhase("blocked_non_empty")).toBe(true);
    expect(isFirstBindMigrationResumablePhase("completed")).toBe(false);
    expect(isFirstBindMigrationResumablePhase("aborted")).toBe(false);

    writeFirstBindMigrationCheckpoint(
      {
        version: 1,
        runId: "run_resume_1",
        sourceVaultId: vaultId,
        phase: "paused_retryable",
        resumeFromPhase: "commit_entities",
        binding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        updatedAt: "2026-12-23T00:00:00.000Z",
      },
      writeKey,
      readKey,
    );
    expect(inspectPendingFirstBindMigration(vaultId, readKey)?.runId).toBe("run_resume_1");
    expect(inspectPendingFirstBindMigration(createLocalVaultId(), readKey)).toBeNull();
  });

  test("sends deterministic Idempotency-Key headers across blob upload and entity commits and purges confirmed pristine seeds", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-s43b-adapter-"));
    const vaultId = createLocalVaultId();
    const { Database } = await import("bun:sqlite");
    const sqliteDb = new Database(join(tmpDir, "vault.db"));
    const migDb = new Database(join(tmpDir, "mig.db"));
    type SqlBindings = Parameters<ReturnType<typeof sqliteDb.prepare>["run"]>;
    const makeExecutor = (db: InstanceType<typeof Database>) => ({
      exec: (sql: string) => {
        db.exec(sql);
        return Promise.resolve();
      },
      run: (sql: string, params: readonly unknown[] = []) => {
        const res = db.prepare(sql).run(...(params as SqlBindings));
        return Promise.resolve({ changes: res.changes, lastInsertRowid: Number(res.lastInsertRowid) });
      },
      get: <T>(sql: string, params: readonly unknown[] = []) =>
        Promise.resolve((db.prepare(sql).get(...(params as SqlBindings)) as T | undefined) ?? null),
      all: <T>(sql: string, params: readonly unknown[] = []) =>
        Promise.resolve(db.prepare(sql).all(...(params as SqlBindings)) as T[]),
    });

    const memFiles = new Map<string, Uint8Array>();
    const blobFs: LocalVaultFileSystem = {
      ensureDir: () => Promise.resolve(),
      writeBytes: (p, b) => {
        memFiles.set(p, new Uint8Array(b));
        return Promise.resolve();
      },
      readBytes: (p) => Promise.resolve(memFiles.get(p) ?? null),
      getSize: (p) => Promise.resolve(memFiles.get(p)?.byteLength ?? null),
      exists: (p) => Promise.resolve(memFiles.has(p)),
      rename: (from, to) => {
        const data = memFiles.get(from);
        if (data) {
          memFiles.set(to, data);
          memFiles.delete(from);
        }
        return Promise.resolve();
      },
      deleteFile: (p) => {
        memFiles.delete(p);
        return Promise.resolve();
      },
      listFiles: () => Promise.resolve([]),
    };

    const kv = new Map<string, string>();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => { kv.set(k, v); };
    registerLocalVault(vaultId, { readKey, writeKey });

    const handle = await openLocalVaultStore(vaultId, { executor: makeExecutor(sqliteDb) });
    const writer = new LocalVaultWriter({ handle });
    const blobs = new LocalVaultBlobStore({ handle, fs: blobFs });
    await writer.upsertSpace({ id: "spc_loc_1", slug: "notes", name: "Notes" });
    await writer.upsertDocument({ id: "doc_loc_1", spaceId: "spc_loc_1", kind: "outline", title: "Hello", contentMarkdown: "Body" });
    await writer.patchOutlineNodes("doc_loc_1", [
      { op: "upsert", node: { id: "nod_loc_1", orderKey: "a0", contentMarkdown: "First node" } },
    ]);
    await writer.upsertProject({ id: "prj_loc_1", spaceId: "spc_loc_1", title: "Proj" });
    await writer.upsertTask({ id: "tsk_loc_1", spaceId: "spc_loc_1", title: "Task", projectId: "prj_loc_1" });
    await writer.upsertEntityLink({
      id: "lnk_loc_1",
      srcType: CORE_ENTITY_TYPES.byKey.Document,
      srcId: "doc_loc_1",
      srcSpaceId: "spc_loc_1",
      dstType: CORE_ENTITY_TYPES.byKey.Task,
      dstId: "tsk_loc_1",
      dstSpaceId: "spc_loc_1",
      relationKind: "relates_to",
    });
    const blobRec = await blobs.putBlob({
      attachmentId: "att_loc_1",
      documentId: "doc_loc_1",
      filename: "note.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("hello blob"),
    });

    const idempHeaders = new Map<string, string>();
    const postedBodies = new Map<string, Record<string, unknown>>();
    let purgedIds: string[] = [];
    let readbackOutlineNodesCalled = false;
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(resolveRequestUrl(input));
        const method = init?.method ?? "GET";
        const keyHeader = (init?.headers as Record<string, string>)?.["Idempotency-Key"];
        if (keyHeader) idempHeaders.set(`${method} ${url.pathname}`, keyHeader);
        const bodyText = typeof init?.body === "string" ? init.body : null;
        if (method === "POST" && bodyText) {
          postedBodies.set(url.pathname, JSON.parse(bodyText) as Record<string, unknown>);
        }
        if (method === "GET" && url.pathname === "/api/v1/whoami") {
          return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
        }
        if (method === "GET" && url.pathname === "/api/v1/migration/target-preflight") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                workspaceId: "ws_mig_target",
                state: "pristine_seeded_only",
                pristineSeedDocuments: [
                  { documentId: "doc_seed_1", seedKey: "welcome", seedVersion: 1, title: "Welcome" },
                ],
                userDocumentCount: 0,
                userTaskCount: 0,
                userProjectCount: 0,
              }),
              { status: 200 },
            ),
          );
        }
        if (method === "POST" && url.pathname === "/api/v1/migration/pristine-seeds/purge") {
          const parsed = JSON.parse(bodyText ?? "{}") as { documentIds: string[] };
          purgedIds = parsed.documentIds;
          return Promise.resolve(new Response(JSON.stringify({ purgedDocumentIds: purgedIds }), { status: 200 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/attachments") {
          return Promise.resolve(new Response(JSON.stringify({ attachment: { id: "att_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/spaces") {
          return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/documents") {
          return Promise.resolve(new Response(JSON.stringify({ document: { id: "doc_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/outline-nodes") {
          return Promise.resolve(new Response(JSON.stringify({ node: { id: "nod_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/projects") {
          return Promise.resolve(new Response(JSON.stringify({ project: { id: "prj_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/tasks") {
          return Promise.resolve(new Response(JSON.stringify({ task: { id: "tsk_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/entity-links") {
          return Promise.resolve(new Response(JSON.stringify({ link: { id: "lnk_remote_1" } }), { status: 201 }));
        }
        if (method === "GET" && url.pathname === "/api/v1/documents/doc_remote_1/nodes") {
          readbackOutlineNodesCalled = true;
          return Promise.resolve(new Response(JSON.stringify({ nodes: [{ id: "nod_remote_1" }] }), { status: 200 }));
        }
        if (method === "GET" && url.pathname === "/api/v1/workflow-states") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                states: [
                  { id: "wst_todo", name: "Todo", category: "unstarted" },
                  { id: "wst_done", name: "Done", category: "completed" },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        if (method === "POST" && url.pathname === "/api/v1/attachments/att_remote_1/bind") {
          return Promise.resolve(
            new Response(JSON.stringify({ binding: { id: "eb_1" } }), { status: 200 }),
          );
        }
        if (method === "GET") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                total: 1,
                spaces: [{ id: "spc_remote_1" }],
                projects: [{ id: "prj_remote_1" }],
                links: [{ id: "lnk_remote_1" }],
                attachments: [{ id: "att_remote_1" }],
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response("{}", { status: 200 }));
      },
      { preconnect: () => undefined },
    );

    const migStore = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
    const mockOpen = await import("bun:test");
    const spy = mockOpen.spyOn(
      await import("../storage/first-bind-migration-store.ts"),
      "openFirstBindMigrationStore",
    ).mockResolvedValueOnce(migStore);

    try {
      let switched = false;
      const res = await executeFirstBindMigrationAdapter("start", {
        runId: "run_adapter_1",
        baseUrl: "https://inkade.example.com",
        authHeaders: { Authorization: "Bearer tok_mig_1" },
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl,
        confirmPurgePristineSeeds: true,
        backupStorage: {
          writeBackup: () => Promise.resolve(),
          readBackupSha256: () => Promise.resolve(null),
        },
        readKey,
        writeKey,
        onAtomicSwitch: () => {
          switched = true;
          return Promise.resolve();
        },
      });
      expect({ phase: res.phase, errorCode: res.errorCode, errorMessage: res.errorMessage }).toEqual({
        phase: "completed",
        errorCode: undefined,
        errorMessage: undefined,
      });
      expect(switched).toBe(true);
      expect(readbackOutlineNodesCalled).toBe(true);
      expect(purgedIds).toEqual(["doc_seed_1"]);
      expect(postedBodies.get("/api/v1/attachments")?.["contentBase64"]).toBe(
        encodeBytesToBase64(new TextEncoder().encode("hello blob")),
      );
      expect(postedBodies.get("/api/v1/attachments/att_remote_1/bind")).toEqual({
        entityType: "document",
        entityId: "doc_remote_1",
        role: "inline",
      });
      expect(postedBodies.get("/api/v1/spaces")).not.toHaveProperty("icon");
      expect(postedBodies.get("/api/v1/spaces")).not.toHaveProperty("color");
      expect(postedBodies.get("/api/v1/spaces")).not.toHaveProperty("defaultKind");
      expect(postedBodies.get("/api/v1/projects")?.["name"]).toBe("Proj");
      expect(postedBodies.get("/api/v1/projects")).not.toHaveProperty("title");
      expect(postedBodies.get("/api/v1/tasks")?.["parseQuickSyntax"]).toBe(false);
      expect(postedBodies.get("/api/v1/tasks")?.["statusId"]).toBe("wst_todo");
      expect(postedBodies.get("/api/v1/entity-links")?.["relationKind"]).toBe("relates_to");
      expect(idempHeaders.get("POST /api/v1/attachments")).toBe(`mig:run_adapter_1:blob:${blobRec.sha256}`);
      expect(idempHeaders.get("POST /api/v1/spaces")).toBe("mig:run_adapter_1:space:spc_loc_1");
      expect(idempHeaders.get("POST /api/v1/documents")).toBe("mig:run_adapter_1:document:doc_loc_1");
      expect(idempHeaders.get("POST /api/v1/outline-nodes")).toBe("mig:run_adapter_1:outline_node:nod_loc_1");
      expect(idempHeaders.get("POST /api/v1/projects")).toBe("mig:run_adapter_1:project:prj_loc_1");
      expect(idempHeaders.get("POST /api/v1/tasks")).toBe("mig:run_adapter_1:task:tsk_loc_1");
      expect(idempHeaders.get("POST /api/v1/entity-links")).toBe("mig:run_adapter_1:entity_link:lnk_loc_1");
    } finally {
      spy.mockRestore();
      await handle.close();
      sqliteDb.close();
      migDb.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
