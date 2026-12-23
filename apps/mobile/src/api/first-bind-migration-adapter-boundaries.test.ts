import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENTITY_TYPE_MANIFEST_HASH, SYNC_MAX_PROTOCOL_VERSION, asUserId } from "@inkade/core";
import * as migStoreModule from "../storage/first-bind-migration-store.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import { FIRST_BIND_TRANSPORT_VERSION, readDeferredLifecycleProgress, writeDeferredLifecycleProgress } from "./first-bind-migration-helpers.ts";
import {
  buildMigrationBindingTuple,
  executeFirstBindMigrationAdapter,
  isFirstBindMigrationResumablePhase,
  probeFirstBindMigrationTarget,
} from "./first-bind-migration-adapter.ts";
import {
  createSyncV4MockFetch,
  EMPTY_TARGET_PREFLIGHT,
  openTempVaultFixture,
  patchStoredEntityData,
  resolveRequestUrl,
  SAMPLE_WHOAMI,
} from "./first-bind-migration-test-helpers.ts";

const NOOP_BACKUP = { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) };

function makeFetch(handler: (url: URL, method: string, init?: RequestInit) => Response | Promise<Response>): typeof globalThis.fetch {
  return Object.assign((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(new URL(resolveRequestUrl(input)), init?.method ?? "GET", init)), { preconnect: () => undefined });
}

describe("first-bind-migration-adapter boundary coverage", () => {
  test("classifies every resumable and terminal phase and builds user/token binding tuples", () => {
    for (const phase of ["preflight", "local_backup", "upload_blobs", "commit_entities", "verify_readback", "atomic_switch", "paused_retryable", "blocked_non_empty", "blocked_auth"] as const) {
      expect(isFirstBindMigrationResumablePhase(phase)).toBe(true);
    }
    expect(isFirstBindMigrationResumablePhase("completed")).toBe(false);
    expect(isFirstBindMigrationResumablePhase("aborted")).toBe(false);
    expect(buildMigrationBindingTuple("https://inkade.example.com/", { ...SAMPLE_WHOAMI, principalKind: "user", userId: asUserId("usr_42"), tokenId: null }).principalKey).toBe("user:usr_42");
    expect(buildMigrationBindingTuple("https://inkade.example.com/", { ...SAMPLE_WHOAMI, principalKind: "user", userId: null, tokenId: null }).principalKey).toBe("user:unknown");
    expect(buildMigrationBindingTuple("https://inkade.example.com/", { ...SAMPLE_WHOAMI, principalKind: "token", tokenId: null, userId: null }).principalKey).toBe("token:unknown");
  });

  test("probeFirstBindMigrationTarget rejects malformed whoami/preflight payloads, invalid JSON, and reports read-only permissions", async () => {
    expect((await probeFirstBindMigrationTarget({ baseUrl: "https://inkade.example.com", authHeaders: {}, fetchImpl: makeFetch((u) => new Response(JSON.stringify(u.pathname === "/api/v1/whoami" ? { ...SAMPLE_WHOAMI, effectiveSummary: { permission: "read" } } : EMPTY_TARGET_PREFLIGHT))) })).canWrite).toBe(false);
    expect((await probeFirstBindMigrationTarget({ baseUrl: "https://inkade.example.com", authHeaders: {}, fetchImpl: makeFetch((u) => new Response(JSON.stringify(u.pathname === "/api/v1/whoami" ? { ...SAMPLE_WHOAMI, effectiveSummary: { permission: "admin" } } : EMPTY_TARGET_PREFLIGHT))) })).canWrite).toBe(true);
    const capture = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e; } };
    expect(await capture(probeFirstBindMigrationTarget({ baseUrl: "https://inkade.example.com", authHeaders: {}, fetchImpl: makeFetch(() => new Response("plain", { status: 503 })) }))).toMatchObject({ status: 503, code: "HTTP_503" });
    expect(await capture(probeFirstBindMigrationTarget({ baseUrl: "https://inkade.example.com", authHeaders: {}, fetchImpl: makeFetch(() => new Response(JSON.stringify({ error: { code: "TOKEN_EXPIRED", message: "expired" } }), { status: 401 })) }))).toMatchObject({ status: 401, code: "TOKEN_EXPIRED", message: "expired" });
    expect(await capture(probeFirstBindMigrationTarget({ baseUrl: "https://inkade.example.com", authHeaders: {}, fetchImpl: makeFetch(() => new Response("{bad", { status: 200 })) }))).toMatchObject({ status: 502, code: "INVALID_REMOTE_RESPONSE" });
    for (const bad of [null, { ...SAMPLE_WHOAMI, workspaceId: "   " }, { ...SAMPLE_WHOAMI, principalKind: "robot" }, { ...SAMPLE_WHOAMI, tokenId: 123 }, { ...SAMPLE_WHOAMI, userId: 456 }, { ...SAMPLE_WHOAMI, tokenName: 789 }, { ...SAMPLE_WHOAMI, serverInstanceId: 42 }, { ...SAMPLE_WHOAMI, scope: null }, { ...SAMPLE_WHOAMI, visibleSpaces: "x" }, { ...SAMPLE_WHOAMI, effectiveSummary: { permission: "root" } }]) {
      expect(await capture(probeFirstBindMigrationTarget({ baseUrl: "https://inkade.example.com", authHeaders: {}, fetchImpl: makeFetch((u) => new Response(JSON.stringify(u.pathname === "/api/v1/whoami" ? bad : EMPTY_TARGET_PREFLIGHT))) }))).toMatchObject({ code: "INVALID_REMOTE_RESPONSE" });
    }
    for (const bad of ["nope", { ...EMPTY_TARGET_PREFLIGHT, workspaceId: "" }, { ...EMPTY_TARGET_PREFLIGHT, workspaceId: 123 }, { ...EMPTY_TARGET_PREFLIGHT, state: "bogus" }, { ...EMPTY_TARGET_PREFLIGHT, pristineSeedDocuments: [null] }, { ...EMPTY_TARGET_PREFLIGHT, pristineSeedDocuments: [{ documentId: " ", seedKey: "k", seedVersion: 1, title: "T" }] }, { ...EMPTY_TARGET_PREFLIGHT, pristineSeedDocuments: [{ documentId: "doc_1", seedKey: "k", seedVersion: "1", title: "T" }] }, { ...EMPTY_TARGET_PREFLIGHT, userDocumentCount: -1 }, { ...EMPTY_TARGET_PREFLIGHT, userTaskCount: "0" }, { ...EMPTY_TARGET_PREFLIGHT, userProjectCount: -2 }]) {
      expect(await capture(probeFirstBindMigrationTarget({ baseUrl: "https://inkade.example.com", authHeaders: {}, fetchImpl: makeFetch((u) => new Response(JSON.stringify(u.pathname === "/api/v1/whoami" ? SAMPLE_WHOAMI : bad))) }))).toMatchObject({ code: "INVALID_REMOTE_RESPONSE" });
    }
  });

  test("handles malformed workflow states, paginated sync/pull, repeating cursors, pull limit, and error status mapping", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-mig-bounds-"));
    const fx = await openTempVaultFixture(tmpDir);
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await fx.writer.upsertSpace({ id: "spc_b", slug: "space-b", name: "Space B" });
      await fx.writer.upsertDocument({ id: "doc_b", spaceId: "spc_b", kind: "article", title: "Doc B", aliases: ["lossy-alias"] });
      await fx.writer.upsertTask({ id: "tsk_b", spaceId: "spc_b", title: "Task B" });
      await fx.blobs.putBlob({ attachmentId: "att_orphan_b", documentId: null, filename: "orphan.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("orphan") });
      const migStore = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const base = { baseUrl: "https://inkade.example.com", authHeaders: {}, expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI), sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs, backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey };

      // 1. Malformed workflow states (each field tested independently + non-array container) + lossy warning without callback
      for (const [idx, statesBody] of [
        { states: "not-array" },
        null,
        { states: [null] },
        { states: [{ id: 123, name: "A", category: "unstarted" }] },
        { states: [{ id: "   ", name: "A", category: "unstarted" }] },
        { states: [{ id: "w1", name: 123, category: "unstarted" }] },
        { states: [{ id: "w1", name: "A", category: "nope" }] },
      ].entries()) {
        const spWs = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
        const badWs = await executeFirstBindMigrationAdapter("start", {
          ...base, runId: `run_bad_ws_${idx}`,
          fetchImpl: createSyncV4MockFetch({ onRequest: (u, m) => (m === "GET" && u.pathname === "/api/v1/workflow-states" ? new Response(JSON.stringify(statesBody)) : null) }).fetchImpl,
        });
        spWs.mockRestore();
        expect(badWs.phase).toBe("paused_retryable");
        expect(badWs.errorCode).toBe("INVALID_REMOTE_RESPONSE");
      }
      expect(warnSpy).toHaveBeenCalled();

      // 2. Repeating / whitespace / non-string sync/pull cursors fail closed
      let page = 0;
      for (const [idx, nextCursor] of ["same", "   ", 123].entries()) {
        const spCur = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
        const badCur = await executeFirstBindMigrationAdapter("start", {
          ...base, runId: `run_rep_cur_${idx}`,
          fetchImpl: createSyncV4MockFetch({
            onPull: () => { page += 1; return new Response(JSON.stringify({ protocolVersion: SYNC_MAX_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH, entries: [], hasMore: true, nextCursor })); },
          }).fetchImpl,
        });
        spCur.mockRestore();
        expect(badCur.errorCode).toBe("INVALID_REMOTE_RESPONSE");
      }
      expect(page).toBeGreaterThanOrEqual(4);

      // 3. Exceeding MAX_PULL_PAGES fails closed with SYNC_PULL_LIMIT_EXCEEDED
      let uniqueIdx = 0;
      const sp3 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const limit = await executeFirstBindMigrationAdapter("start", {
        ...base, runId: "run_pull_cap",
        fetchImpl: createSyncV4MockFetch({
          onPull: () => { uniqueIdx += 1; return new Response(JSON.stringify({ protocolVersion: SYNC_MAX_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH, entries: [], hasMore: true, nextCursor: `cur_${uniqueIdx}` })); },
        }).fetchImpl,
      });
      sp3.mockRestore();
      expect(limit.errorCode).toBe("SYNC_PULL_LIMIT_EXCEEDED");

      // 4. Push returning UNAUTHORIZED transitions to blocked_auth; missing errorCode stays paused_retryable
      const sp4 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const unauth = await executeFirstBindMigrationAdapter("start", {
        ...base, runId: "run_push_401",
        fetchImpl: createSyncV4MockFetch({
          onPushMutation: (env) => ({ mutationId: env.mutationId, status: "rejected", errorCode: "UNAUTHORIZED", errorMessage: "revoked" }),
        }).fetchImpl,
      });
      sp4.mockRestore();
      expect(unauth.phase).toBe("blocked_auth");
      expect(unauth.errorCode).toBe("UNAUTHORIZED");

      const spNoCode = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const noCode = await executeFirstBindMigrationAdapter("start", {
        ...base, runId: "run_push_nocode",
        fetchImpl: createSyncV4MockFetch({
          onRequest: (u, m, body) => {
            if (m !== "POST" || u.pathname !== "/api/v1/sync/push") return null;
            const muts = Array.isArray(body?.["mutations"]) ? body["mutations"] : [];
            const first = muts[0] as { readonly mutationId?: string } | undefined;
            return new Response(JSON.stringify({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1, syncEpoch: "ep", serverCurrentSeq: 0,
              results: [{ mutationId: first?.mutationId ?? "m1", status: "rejected", errorMessage: "boom" }],
            }));
          },
        }).fetchImpl,
      });
      spNoCode.mockRestore();
      expect(noCode.phase).toBe("paused_retryable");
      expect(noCode.errorCode).toBe("PUSH_REJECTED");

      // 5. Malformed push response envelope
      const sp5 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const badPush = await executeFirstBindMigrationAdapter("start", {
        ...base, runId: "run_bad_push",
        fetchImpl: createSyncV4MockFetch({
          onRequest: (u, m) => (m === "POST" && u.pathname === "/api/v1/sync/push" ? new Response(JSON.stringify({ ok: true })) : null),
        }).fetchImpl,
      });
      sp5.mockRestore();
      expect(badPush.errorCode).toBe("INVALID_REMOTE_RESPONSE");

      // 6. Post-push reconciliation mismatch maps to READBACK_MISMATCH
      const spRec = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const recFail = await executeFirstBindMigrationAdapter("start", {
        ...base, runId: "run_rec_mismatch",
        fetchImpl: createSyncV4MockFetch({
          onPull: (_body, st) => (st.pushedOps.length > 0 ? new Response(JSON.stringify({ protocolVersion: SYNC_MAX_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH, entries: [], hasMore: false, nextCursor: null })) : null),
        }).fetchImpl,
      });
      spRec.mockRestore();
      expect(recFail.errorCode).toBe("READBACK_MISMATCH");

      // 7. Plain pull Error without status/code is unwrapped cleanly by orchestrator
      const spPullErr = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const pullErr = await executeFirstBindMigrationAdapter("start", {
        ...base, runId: "run_pull_raw_err",
        fetchImpl: createSyncV4MockFetch({
          onPull: () => { throw new Error("raw-pull-failure"); },
        }).fetchImpl,
      });
      spPullErr.mockRestore();
      expect(pullErr.phase).toBe("paused_retryable");
      expect(pullErr.errorMessage).toContain("raw-pull-failure");
    } finally {
      warnSpy.mockRestore();
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("enforces non-Error/plain-object guidance failures, zero-lossy silence, Content-Type headers, and multi-page pull completion", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-mig-surv-"));
    const fx = await openTempVaultFixture(tmpDir);
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await fx.writer.upsertSpace({ id: "spc_s", slug: "s", name: "S" });
      await patchStoredEntityData(fx.handle, "space", "spc_s", { guidanceDocId: "doc_s" });
      await fx.writer.upsertDocument({ id: "doc_s", spaceId: "spc_s", kind: "article", title: "Doc S" });
      const migStore = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const base = { baseUrl: "https://inkade.example.com", authHeaders: {}, expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI), sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs, backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey };

      // Zero lossy fields -> silent console.warn; multi-page pull + non-Error guidance patch failure -> SPACE_GUIDANCE_PATCH_FAILED
      const seenContentTypes = new Map<string, string | undefined>();
      let pullPage = 0;
      let patchBehavior: "string" | "status401" | "statusStr" | "null" | "ok" = "string";
      const sharedMock = createSyncV4MockFetch({
        initialRemoteEntities: [{ entityType: "workflow_state", entityId: "wst_srv_only", data: {} }],
        onPull: (_body, st) => {
          pullPage += 1;
          if (pullPage === 1) return new Response(JSON.stringify({ entries: [{ op: "del", entityType: "document", entityId: "x" }], hasMore: true, nextCursor: "p2" }));
          if (pullPage === 2) return new Response(JSON.stringify({ entries: [], hasMore: false, nextCursor: null }));
          const validEntries = [...st.entities.values()].map((e, idx) => ({ entityType: e.entityType, entityId: e.entityId, op: "put", syncSeq: idx + 1, scopeRootType: e.entityType, scopeRootId: e.entityId, data: e.data }));
          return new Response(JSON.stringify({
            entries: [null, { op: "del", entityType: "document", entityId: "doc_del" }, { op: "put", entityType: 123, entityId: "bad_t" }, { op: "put", entityType: "document", entityId: 123 }, ...validEntries],
            hasMore: false, nextCursor: null,
          }));
        },
        onRequest: (u, m) => {
          if (m === "PATCH" && u.pathname.startsWith("/api/v1/spaces/")) {
            const rawReasons: Readonly<Record<string, unknown>> = {
              string: "boom-string",
              status401: { status: 401 },
              statusStr: { status: "401" },
              null: null,
            };
            if (patchBehavior in rawReasons) {
              const reason = rawReasons[patchBehavior] as Error;
              return Promise.reject(reason) as unknown as Response;
            }
          }
          return null;
        },
      });
      const wrappedFetch: typeof globalThis.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(resolveRequestUrl(input));
          const method = init?.method ?? "GET";
          const hdrs = init?.headers as Record<string, string> | undefined;
          seenContentTypes.set(`${method} ${url.pathname}`, hdrs?.["Content-Type"]);
          return sharedMock.fetchImpl(input, init);
        },
        { preconnect: () => undefined },
      );

      const sp1 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const failPatch = await executeFirstBindMigrationAdapter("start", { ...base, runId: "run_non_err_patch", fetchImpl: wrappedFetch });
      sp1.mockRestore();
      expect(failPatch.errorCode).toBe("SPACE_GUIDANCE_PATCH_FAILED");
      expect(failPatch.errorMessage).toContain("boom-string");
      expect(warnSpy).not.toHaveBeenCalled();
      expect(seenContentTypes.get("GET /api/v1/whoami")).toBeUndefined();
      expect(seenContentTypes.get("POST /api/v1/sync/pull")).toBe("application/json");
      expect(sharedMock.state.calls.some((c) => c.includes("pristine-seeds/purge"))).toBe(false);
      expect(sharedMock.state.calls.some((c) => c.includes("/api/v1/workflow-states"))).toBe(false);

      // Plain object { status: 401 } -> blocked_auth; { status: "401" } / null -> paused_retryable
      for (const [mode, expectedPhase] of [["status401", "blocked_auth"], ["statusStr", "paused_retryable"], ["null", "paused_retryable"]] as const) {
        patchBehavior = mode;
        const spMode = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
        const modeRes = await executeFirstBindMigrationAdapter("resume", { ...base, runId: "run_non_err_patch", fetchImpl: wrappedFetch });
        spMode.mockRestore();
        expect(modeRes.phase).toBe(expectedPhase);
      }

      // Resume completes once guidance PATCH succeeds
      patchBehavior = "ok";
      const sp2 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const resumed = await executeFirstBindMigrationAdapter("resume", { ...base, runId: "run_non_err_patch", fetchImpl: wrappedFetch });
      sp2.mockRestore();
      expect(resumed.phase).toBe("completed");
    } finally {
      warnSpy.mockRestore();
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("covers scoped workflow state parsing, markdown rewrites, outline duplicate canon, malformed attachment/space lists, and readback checks", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-mig-deep-"));
    const fx = await openTempVaultFixture(tmpDir);
    try {
      const spcId = "spc_01ARZ3NDEKTSV4RRFFQ69G5FAV";
      const docId = "doc_01ARZ3NDEKTSV4RRFFQ69G5FBV";
      const nodId = "nod_01ARZ3NDEKTSV4RRFFQ69G5FCV";
      const prjId = "prj_01ARZ3NDEKTSV4RRFFQ69G5FDV";
      const tskId = "tsk_01ARZ3NDEKTSV4RRFFQ69G5FEV";
      const lnkId = "lnk_01ARZ3NDEKTSV4RRFFQ69G5FFV";
      await fx.writer.upsertSpace({ id: spcId, slug: "deep-space", name: "Deep" });
      await fx.writer.upsertDocument({ id: docId, spaceId: spcId, kind: "outline", title: "Deep Doc", contentMarkdown: "See [d](inkade-attachment://att_doc_1)" });
      await fx.writer.patchOutlineNodes(docId, [{ op: "upsert", node: { id: nodId, orderKey: "a0", contentMarkdown: "Node [n](inkade-attachment://att_nod_1)" } }]);
      await patchStoredEntityData(fx.handle, "outline_node", nodId, { documentId: "" });
      await fx.writer.upsertProject({ id: prjId, spaceId: spcId, name: "Deep Prj", keyPrefix: "DPX" });
      await fx.writer.upsertTask({ id: tskId, spaceId: spcId, projectId: prjId, title: "Deep Task", statusId: "todo", descriptionMarkdown: "Task [t](inkade-attachment://att_tsk_1)" });
      await fx.writer.upsertEntityLink({
        id: lnkId, srcType: "document", srcId: docId, srcSpaceId: spcId,
        dstType: "task", dstId: tskId, dstSpaceId: spcId, relationKind: "relates_to",
      });
      await fx.blobs.putBlob({ attachmentId: "att_doc_1", documentId: docId, filename: "d.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("d") });
      await fx.blobs.putBlob({ attachmentId: "att_nod_1", documentId: null, filename: "n.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("n") });
      await fx.blobs.putBlob({ attachmentId: "att_tsk_1", documentId: tskId, filename: "t.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("t") });

      const migStore = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const { fetchImpl, state } = createSyncV4MockFetch({
        initialRemoteEntities: [
          { entityType: "space", entityId: "spc_existing_slug", data: { slug: "deep-space" } },
        ],
        workflowStates: [
          { id: "wst_ws", name: "Todo", category: "unstarted", scopeType: "workspace", scopeId: null },
          { id: "wst_other", name: "Todo", category: "unstarted", scopeType: "project", scopeId: "prj_other" },
          { id: "wst_prj", name: "Todo", category: "unstarted", scopeType: "project", scopeId: prjId },
          { id: "wst_bare", name: "Done", category: "completed" },
        ],
        onUploadAttachment: (body) => `att_r_${String(body["filename"]).replace(".txt", "")}`,
        onPushMutation: (env, st) => {
          if (env.op.op === "outline.batch" && env.op.operations[0]?.op === "create") {
            st.entities.set("outline_node:nod_canon_dup", { entityType: "outline_node", entityId: "nod_canon_dup", data: { documentId: env.op.entityId } });
            return { mutationId: env.mutationId, status: "merged", canonicalEntityId: "nod_canon_dup" };
          }
          return null;
        },
        onRequest: (u, m) => {
          if (m === "GET" && u.pathname === "/api/v1/attachments") {
            const entityType = u.searchParams.get("entityType");
            const entityId = u.searchParams.get("entityId");
            if (entityType && entityId) {
              const ids = [...(state.boundAtts.get(`${entityType}:${entityId}`) ?? new Set<string>())];
              return new Response(JSON.stringify({ attachments: [null, { id: 123 }, ...ids.map((id) => ({ id }))] }));
            }
            return new Response(JSON.stringify({ attachments: [null, { id: 123 }, ...state.attachments.values()] }));
          }
          return null;
        },
      });
      const base = { baseUrl: "https://inkade.example.com", authHeaders: {}, expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI), sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs, fetchImpl, backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey };
      const upsertSpy = spyOn(migStore, "upsertEntityMap");
      const sp1 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const res = await executeFirstBindMigrationAdapter("start", { ...base, runId: "run_deep_1" });
      sp1.mockRestore();
      expect({ phase: res.phase, errorCode: res.errorCode, errorMessage: res.errorMessage }).toEqual({ phase: "completed", errorCode: undefined, errorMessage: undefined });
      // Each of the 6 entities gets persisted exactly once via pushBatch (no redundant line-519 rewrite).
      expect(upsertSpy).toHaveBeenCalledTimes(6);
      upsertSpy.mockRestore();

      const spaceOp = state.pushedOps.find((e) => e.op.op === "object.upsert" && e.op.entityType === "space");
      expect(spaceOp?.op.op === "object.upsert" && (spaceOp.op.payload as unknown as Record<string, unknown>)["slug"]).toBe("deep-space-imported-1");
      const prjOp = state.pushedOps.find((e) => e.op.op === "object.upsert" && e.op.entityType === "project");
      expect(prjOp?.op.op === "object.upsert" && (prjOp.op.payload as unknown as Record<string, unknown>)["keyPrefix"]).toBe("DPX");
      const docOp = state.pushedOps.find((e) => e.op.op === "object.upsert" && e.op.entityType === "document");
      expect(docOp?.op.op === "object.upsert" && String((docOp.op.payload as unknown as Record<string, unknown>)["contentMarkdown"])).toContain("att_r_d");
      const taskOp = state.pushedOps.find((e) => e.op.op === "object.upsert" && e.op.entityType === "task");
      expect(taskOp?.op.op === "object.upsert" && (taskOp.op.payload as unknown as Record<string, unknown>)["statusId"]).toBe("wst_prj");
      expect(taskOp?.op.op === "object.upsert" && String((taskOp.op.payload as unknown as Record<string, unknown>)["descriptionMarkdown"])).toContain("att_r_t");
      const outlineOp = state.pushedOps.find((e) => e.op.op === "outline.batch" && e.op.operations[0]?.op === "create");
      expect(outlineOp?.op.op === "outline.batch" && outlineOp.op.operations[0]?.op === "create" ? outlineOp.op.operations[0].contentMarkdown : "").toContain("att_r_n");
      const maps = await migStore.listEntityMaps("run_deep_1");
      expect(maps.find((m) => m.entityType === "outline_node")?.remoteId).toBe("nod_canon_dup");
      expect(maps.find((m) => m.entityType === "entity_link")?.remoteId).toBe(lnkId);
      expect(maps.some((m) => m.entityType === "entity_tag" || m.entityType === "object_blob")).toBe(false);

      // Missing remote blob + 0-local-blob extra remote attachment + malformed node count + verify_readback resume (lastReconciliation === null)
      const tmpDir2 = mkdtempSync(join(tmpdir(), "inkade-mig-rb-"));
      const fx2 = await openTempVaultFixture(tmpDir2);
      try {
        await fx2.writer.upsertSpace({ id: "spc_rb", slug: "rb", name: "RB" });
        await fx2.writer.upsertDocument({ id: "doc_rb_tr", spaceId: "spc_rb", kind: "outline", title: "Tr", trashedAt: "2026-12-01T00:00:00.000Z" });
        await fx2.writer.patchOutlineNodes("doc_rb_tr", [{ op: "upsert", node: { id: "nod_rb", orderKey: "a0", contentMarkdown: "Node" } }]);
        const mig2 = await migStoreModule.openFirstBindMigrationStore(fx2.vaultId, { executor: fx2.makeExecutor(fx2.migDb) });
        const base2 = { baseUrl: "https://inkade.example.com", authHeaders: {}, expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI), sourceVaultId: fx2.vaultId, sourceHandle: fx2.handle, blobs: fx2.blobs, backupStorage: NOOP_BACKUP, readKey: fx2.readKey, writeKey: fx2.writeKey };

        // 0 local blobs vs 1 extra remote attachment -> READBACK_MISMATCH
        const spExtra = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(mig2);
        const extraRes = await executeFirstBindMigrationAdapter("start", {
          ...base2, runId: "run_extra_blob",
          fetchImpl: createSyncV4MockFetch({
            onRequest: (u, m) => (m === "GET" && u.pathname === "/api/v1/attachments" ? new Response(JSON.stringify({ attachments: [null, { id: 123 }, { id: "att_stray" }] })) : null),
          }).fetchImpl,
        });
        spExtra.mockRestore();
        expect(extraRes.errorCode).toBe("READBACK_MISMATCH");

        // Malformed nodes payload records 0 verified nodes without crashing or miscounting string length
        const spNodes = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(mig2);
        const badNodes = await executeFirstBindMigrationAdapter("start", {
          ...base2, runId: "run_bad_nodes",
          fetchImpl: createSyncV4MockFetch({
            onRequest: (u, m) => (m === "GET" && /^\/api\/v1\/documents\/[^/]+\/nodes$/.test(u.pathname) ? new Response(JSON.stringify({ nodes: "bad" })) : null),
          }).fetchImpl,
        });
        spNodes.mockRestore();
        expect(badNodes.phase).toBe("completed");
        expect(readDeferredLifecycleProgress("run_bad_nodes", fx2.readKey).verifiedOutlineNodeCounts["doc_rb_tr"]).toBe(0);
      } finally {
        await fx2.close();
        rmSync(tmpDir2, { recursive: true, force: true });
      }

      // Separate vaults for null-nodes, verify_readback resume (lastReconciliation === null, asymmetric counts), missing-blob, empty-seed purge, partial-fail target extraction, keepLocalOnly, and deferred-trashed unverified blob
      for (const scenario of ["null_nodes", "rb_resume", "miss_blob", "empty_purge", "partial_fail", "trashed_unverified", "keep_local"] as const) {
        const scDir = mkdtempSync(join(tmpdir(), `inkade-mig-${scenario}-`));
        const fxSc = await openTempVaultFixture(scDir);
        try {
          await fxSc.writer.upsertSpace({ id: "spc_sc", slug: "sc", name: "SC" });
          await fxSc.writer.upsertDocument({ id: "doc_sc", spaceId: "spc_sc", kind: "outline", title: "SC", ...(scenario === "null_nodes" || scenario === "trashed_unverified" ? { trashedAt: "2026-12-01T00:00:00.000Z" } : {}) });
          if (scenario === "rb_resume") {
            await fxSc.writer.upsertDocument({ id: "doc_sc_2", spaceId: "spc_sc", kind: "article", title: "SC 2" });
          }
          if (scenario === "null_nodes" || scenario === "partial_fail") {
            await fxSc.writer.patchOutlineNodes("doc_sc", [{ op: "upsert", node: { id: "nod_sc", orderKey: "a0", contentMarkdown: "Node" } }]);
          }
          if (scenario === "partial_fail") {
            await fxSc.writer.upsertDocument({ id: "doc_sc_2", spaceId: "spc_sc", kind: "article", title: "SC 2" });
            await fxSc.writer.upsertEntityLink({ id: "lnk_sc_1", srcType: "document", srcId: "doc_sc", srcSpaceId: "spc_sc", dstType: "document", dstId: "doc_sc_2", dstSpaceId: "spc_sc", relationKind: "relates_to" });
            await fxSc.writer.upsertEntityLink({ id: "lnk_sc_2", srcType: "document", srcId: "doc_sc_2", srcSpaceId: "spc_sc", dstType: "document", dstId: "doc_sc", dstSpaceId: "spc_sc", relationKind: "relates_to" });
          }
          if (scenario === "miss_blob" || scenario === "trashed_unverified") {
            await fxSc.blobs.putBlob({ attachmentId: "att_sc", documentId: "doc_sc", filename: "sc.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("sc") });
          }
          const migSc = await migStoreModule.openFirstBindMigrationStore(fxSc.vaultId, { executor: fxSc.makeExecutor(fxSc.migDb) });
          const binding = buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI);
          const kvWriteCalls: string[] = [];
          const writeKeySpy = (k: string, v: string) => { kvWriteCalls.push(k); fxSc.writeKey(k, v); };
          const baseSc = { baseUrl: "https://inkade.example.com", authHeaders: {}, expectedBinding: binding, sourceVaultId: fxSc.vaultId, sourceHandle: fxSc.handle, blobs: fxSc.blobs, backupStorage: NOOP_BACKUP, readKey: fxSc.readKey, writeKey: writeKeySpy };
          if (scenario === "rb_resume" || scenario === "trashed_unverified") {
            await migSc.upsertRun({
              runId: `run_${scenario}`, sourceVaultId: fxSc.vaultId, binding, phase: "paused_retryable",
              resumeFromPhase: "verify_readback", backupZipPath: "backups/rb.zip", backupSha256: "abc",
              nonEmptyDecision: null, errorCode: "NETWORK", errorMessage: "retry", updatedAt: "2026-12-23T00:00:00.000Z",
            });
            const prog = readDeferredLifecycleProgress(`run_${scenario}`, fxSc.readKey);
            prog.transportVersion = FIRST_BIND_TRANSPORT_VERSION;
            if (scenario === "trashed_unverified") prog.completedActions.push("trash_document:document:doc_sc");
            writeDeferredLifecycleProgress(`run_${scenario}`, prog, fxSc.writeKey);
            if (scenario === "rb_resume") {
              await migSc.upsertBlobMap({ runId: "run_rb_resume", localBlobId: "att_fail", sha256: "x", byteSize: 1, remoteBlobId: "att_r_fail", status: "failed", lastError: "net", boundAt: null, updatedAt: "2026-12-23T00:00:00.000Z" });
            } else {
              await migSc.upsertBlobMap({ runId: "run_trashed_unverified", localBlobId: "att_sc", sha256: "x", byteSize: 1, remoteBlobId: "att_r_sc", status: "uploaded", lastError: null, boundAt: null, updatedAt: "2026-12-23T00:00:00.000Z" });
            }
          }
          const mockSc = createSyncV4MockFetch({
            preflight: scenario === "empty_purge" ? { ...EMPTY_TARGET_PREFLIGHT, state: "pristine_seeded_only", pristineSeedDocuments: [] } : undefined,
            initialRemoteEntities: scenario === "rb_resume"
              ? [{ entityType: "space", entityId: "spc_sc", data: { slug: "sc" } }, { entityType: "document", entityId: "doc_sc", data: { spaceId: "spc_sc" } }, { entityType: "document", entityId: "doc_sc_2", data: { spaceId: "spc_sc" } }]
              : scenario === "trashed_unverified"
                ? [{ entityType: "space", entityId: "spc_sc", data: { slug: "sc" } }, { entityType: "document", entityId: "doc_sc", data: { spaceId: "spc_sc" } }]
                : undefined,
            onPushMutation: scenario === "partial_fail"
              ? (env, st) => (env.op.op === "relation.mutate" && env.op.relation === "entity_link" && env.op.action === "create" && [...st.entities.keys()].some((k) => k.startsWith("entity_link:")) ? { mutationId: env.mutationId, status: "rejected", errorCode: "INTERNAL", errorMessage: "stop-2" } : null)
              : undefined,
            onRequest: (u, m) => {
              if (scenario === "null_nodes" && m === "GET" && /^\/api\/v1\/documents\/[^/]+\/nodes$/.test(u.pathname)) return new Response(JSON.stringify(null));
              if (scenario === "miss_blob" && m === "GET" && u.pathname === "/api/v1/attachments" && !u.searchParams.get("entityId")) return new Response(JSON.stringify({ attachments: [] }));
              if (scenario === "trashed_unverified" && m === "GET" && u.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachments: u.searchParams.get("entityId") ? [] : [{ id: "att_r_sc" }] }));
              return null;
            },
          });
          const spSc = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migSc);
          const scRes = await executeFirstBindMigrationAdapter(scenario === "rb_resume" || scenario === "trashed_unverified" ? "resume" : "start", {
            ...baseSc, runId: `run_${scenario}`, fetchImpl: mockSc.fetchImpl,
            ...(scenario === "empty_purge" ? { confirmPurgePristineSeeds: true } : {}),
            ...(scenario === "keep_local" ? { keepLocalOnly: true } : {}),
          });
          spSc.mockRestore();
          if (scenario === "miss_blob" || scenario === "trashed_unverified") {
            expect(scRes.errorCode).toBe("READBACK_MISMATCH");
          } else if (scenario === "partial_fail") {
            expect(scRes.phase).toBe("paused_retryable");
            const partialMaps = await migSc.listEntityMaps("run_partial_fail");
            expect(partialMaps.some((m) => m.entityType === "outline_node" && m.localId === "nod_sc")).toBe(true);
            expect(partialMaps.filter((m) => m.entityType === "entity_link")).toHaveLength(1);
          } else if (scenario === "keep_local") {
            expect(scRes.phase).toBe("aborted");
          } else {
            expect({ phase: scRes.phase, errorCode: scRes.errorCode }).toEqual({ phase: "completed", errorCode: undefined });
          }
          if (scenario === "empty_purge") {
            expect(mockSc.state.calls.some((c) => c.includes("pristine-seeds/purge"))).toBe(false);
            expect(kvWriteCalls.length).toBeGreaterThanOrEqual(1);
          }
          if (scenario === "null_nodes") {
            expect(readDeferredLifecycleProgress("run_null_nodes", fxSc.readKey).verifiedOutlineNodeCounts["doc_sc"]).toBe(0);
          }
        } finally {
          await fxSc.close();
          rmSync(scDir, { recursive: true, force: true });
        }
      }

      // Spaces fallback skips malformed entries ([null, { id: 123 }])
      const tmpDir3 = mkdtempSync(join(tmpdir(), "inkade-mig-inb-mal-"));
      const fx3 = await openTempVaultFixture(tmpDir3);
      try {
        await fx3.writer.upsertDocument({ id: "doc_inb_m", spaceId: "spc_local_inbox", kind: "article", title: "Inb" });
        const mig3 = await migStoreModule.openFirstBindMigrationStore(fx3.vaultId, { executor: fx3.makeExecutor(fx3.migDb) });
        const spInb = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(mig3);
        const inbRes = await executeFirstBindMigrationAdapter("start", {
          runId: "run_inb_mal", baseUrl: "https://inkade.example.com", authHeaders: {},
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: fx3.vaultId, sourceHandle: fx3.handle, blobs: fx3.blobs,
          backupStorage: NOOP_BACKUP, readKey: fx3.readKey, writeKey: fx3.writeKey,
          fetchImpl: createSyncV4MockFetch({
            initialRemoteEntities: [{ entityType: "space", entityId: "spc_remote_inbox", data: { slug: "inbox" } }],
            onRequest: (u, m) => (m === "GET" && u.pathname === "/api/v1/spaces" ? new Response(JSON.stringify({ spaces: [null, { id: 123 }, { id: "spc_remote_inbox", slug: "inbox" }] })) : null),
          }).fetchImpl,
        });
        spInb.mockRestore();
        expect({ phase: inbRes.phase, errorCode: inbRes.errorCode }).toEqual({ phase: "completed", errorCode: undefined });
      } finally {
        await fx3.close();
        rmSync(tmpDir3, { recursive: true, force: true });
      }
    } finally {
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("exercises default expo-file-system backup storage path normalization and directory creation", async () => {
    await ensureRnModuleMocks();
    const fsMod = await import("expo-file-system");
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-mig-default-backup-"));
    const fx = await openTempVaultFixture(tmpDir);
    let dirExists = false;
    const origExistsDesc = Object.getOwnPropertyDescriptor(fsMod.Directory.prototype, "exists");
    Object.defineProperty(fsMod.Directory.prototype, "exists", { configurable: true, get: () => dirExists });
    const createSpy = spyOn(fsMod.Directory.prototype, "create").mockImplementation(() => { dirExists = true; });
    try {
      await fx.writer.upsertSpace({ id: "spc_bk", slug: "bk", name: "BK" });
      const migStore = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const binding = buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI);
      const sp1 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const res1 = await executeFirstBindMigrationAdapter("start", {
        runId: "run_default_bk_1", baseUrl: "https://inkade.example.com", authHeaders: {},
        expectedBinding: binding, sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs,
        fetchImpl: createSyncV4MockFetch().fetchImpl, readKey: fx.readKey, writeKey: fx.writeKey,
      });
      sp1.mockRestore();
      expect({ phase: res1.phase, errorCode: res1.errorCode }).toEqual({ phase: "completed", errorCode: undefined });
      expect(res1.backupZipPath).toContain("run_default_bk_1");
      expect(res1.backupSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(createSpy).toHaveBeenCalledTimes(1);

      // Existing directory skips create(); dirty relative path is normalized; flat path skips create().
      const tmpDir2 = mkdtempSync(join(tmpdir(), "inkade-mig-default-backup2-"));
      const fx2 = await openTempVaultFixture(tmpDir2);
      const writtenUris: string[] = [];
      const origWriteDesc = Object.getOwnPropertyDescriptor(fsMod.File.prototype, "write");
      type WriteFn = (this: InstanceType<typeof fsMod.File>, bytes: string | Uint8Array<ArrayBuffer>) => Promise<void>;
      const origWrite = origWriteDesc?.value as WriteFn | undefined;
      const writeSpy = spyOn(fsMod.File.prototype, "write").mockImplementation(function (this: InstanceType<typeof fsMod.File>, bytes: string | Uint8Array<ArrayBuffer>) {
        writtenUris.push(this.uri);
        return origWrite ? origWrite.call(this, bytes) : Promise.resolve();
      });
      try {
        await fx2.writer.upsertSpace({ id: "spc_bk2", slug: "bk2", name: "BK2" });
        const migStore2 = await migStoreModule.openFirstBindMigrationStore(fx2.vaultId, { executor: fx2.makeExecutor(fx2.migDb) });
        const sp2 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore2);
        const res2 = await executeFirstBindMigrationAdapter("start", {
          runId: "run_default_bk_2", baseUrl: "https://inkade.example.com", authHeaders: {},
          expectedBinding: binding, sourceVaultId: fx2.vaultId, sourceHandle: fx2.handle, blobs: fx2.blobs,
          fetchImpl: createSyncV4MockFetch().fetchImpl, readKey: fx2.readKey, writeKey: fx2.writeKey,
        });
        sp2.mockRestore();
        expect(res2.phase).toBe("completed");
        expect(createSpy).toHaveBeenCalledTimes(1);

        // Dirty backupZipPath (empty, ".", ".." segments) is stripped to clean path.
        const tmpDir3 = mkdtempSync(join(tmpdir(), "inkade-mig-default-backup3-"));
        const fx3 = await openTempVaultFixture(tmpDir3);
        try {
          await fx3.writer.upsertSpace({ id: "spc_bk3", slug: "bk3", name: "BK3" });
          const migStore3 = await migStoreModule.openFirstBindMigrationStore(fx3.vaultId, { executor: fx3.makeExecutor(fx3.migDb) });
          await migStore3.upsertRun({
            runId: "run_dirty_bk", sourceVaultId: fx3.vaultId, binding, phase: "paused_retryable",
            resumeFromPhase: "local_backup", backupZipPath: "backups/./..//safe.zip", backupSha256: null,
            nonEmptyDecision: null, errorCode: "NETWORK", errorMessage: "retry", updatedAt: "2026-12-23T00:00:00.000Z",
          });
          const prog3 = readDeferredLifecycleProgress("run_dirty_bk", fx3.readKey);
          prog3.transportVersion = FIRST_BIND_TRANSPORT_VERSION;
          writeDeferredLifecycleProgress("run_dirty_bk", prog3, fx3.writeKey);
          writtenUris.length = 0;
          const sp3 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore3);
          const res3 = await executeFirstBindMigrationAdapter("resume", {
            runId: "run_dirty_bk", baseUrl: "https://inkade.example.com", authHeaders: {},
            expectedBinding: binding, sourceVaultId: fx3.vaultId, sourceHandle: fx3.handle, blobs: fx3.blobs,
            fetchImpl: createSyncV4MockFetch().fetchImpl, readKey: fx3.readKey, writeKey: fx3.writeKey,
          });
          sp3.mockRestore();
          expect(res3.phase).toBe("completed");
          expect(writtenUris[0]).toMatch(/\/backups\/safe\.zip$/);
          expect(writtenUris[0]).not.toContain("//safe");
        } finally {
          await fx3.close();
          rmSync(tmpDir3, { recursive: true, force: true });
        }

        // Flat backupZipPath (parentParts.length === 0) must not call Directory.create even when dirExists is false.
        const tmpDir4 = mkdtempSync(join(tmpdir(), "inkade-mig-default-backup4-"));
        const fx4 = await openTempVaultFixture(tmpDir4);
        try {
          await fx4.writer.upsertSpace({ id: "spc_bk4", slug: "bk4", name: "BK4" });
          const migStore4 = await migStoreModule.openFirstBindMigrationStore(fx4.vaultId, { executor: fx4.makeExecutor(fx4.migDb) });
          await migStore4.upsertRun({
            runId: "run_flat_bk", sourceVaultId: fx4.vaultId, binding, phase: "paused_retryable",
            resumeFromPhase: "local_backup", backupZipPath: "flat.zip", backupSha256: null,
            nonEmptyDecision: null, errorCode: "NETWORK", errorMessage: "retry", updatedAt: "2026-12-23T00:00:00.000Z",
          });
          const prog4 = readDeferredLifecycleProgress("run_flat_bk", fx4.readKey);
          prog4.transportVersion = FIRST_BIND_TRANSPORT_VERSION;
          writeDeferredLifecycleProgress("run_flat_bk", prog4, fx4.writeKey);
          dirExists = false;
          createSpy.mockClear();
          const sp4 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore4);
          const res4 = await executeFirstBindMigrationAdapter("resume", {
            runId: "run_flat_bk", baseUrl: "https://inkade.example.com", authHeaders: {},
            expectedBinding: binding, sourceVaultId: fx4.vaultId, sourceHandle: fx4.handle, blobs: fx4.blobs,
            fetchImpl: createSyncV4MockFetch().fetchImpl, readKey: fx4.readKey, writeKey: fx4.writeKey,
          });
          sp4.mockRestore();
          expect(res4.phase).toBe("completed");
          expect(createSpy).not.toHaveBeenCalled();
        } finally {
          await fx4.close();
          rmSync(tmpDir4, { recursive: true, force: true });
        }
      } finally {
        writeSpy.mockRestore();
        await fx2.close();
        rmSync(tmpDir2, { recursive: true, force: true });
      }
    } finally {
      createSpy.mockRestore();
      if (origExistsDesc) Object.defineProperty(fsMod.Directory.prototype, "exists", origExistsDesc);
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
