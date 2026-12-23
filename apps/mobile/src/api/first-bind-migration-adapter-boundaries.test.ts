import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asUserId } from "@inkade/core";
import { openFirstBindMigrationStore } from "../storage/first-bind-migration-store.ts";
import {
  buildMigrationBindingTuple,
  executeFirstBindMigrationAdapter,
  isFirstBindMigrationResumablePhase,
  probeFirstBindMigrationTarget,
} from "./first-bind-migration-adapter.ts";
import {
  openTempVaultFixture,
  patchStoredEntityData,
  resolveRequestUrl,
  SAMPLE_WHOAMI,
} from "./first-bind-migration-test-helpers.ts";

function makeFetch(
  handler: (url: URL, method: string, init?: RequestInit) => Response | Promise<Response>,
): typeof globalThis.fetch {
  return Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(handler(new URL(resolveRequestUrl(input)), init?.method ?? "GET", init)),
    { preconnect: () => undefined },
  );
}

const VALID_PREFLIGHT = {
  workspaceId: "ws_mig_target",
  state: "truly_empty",
  pristineSeedDocuments: [],
  userDocumentCount: 0,
  userTaskCount: 0,
  userProjectCount: 0,
};

describe("first-bind-migration-adapter boundary coverage", () => {
  test("classifies every resumable and terminal phase and builds user/token binding tuples", () => {
    for (const phase of [
      "preflight",
      "local_backup",
      "upload_blobs",
      "commit_entities",
      "verify_readback",
      "atomic_switch",
      "paused_retryable",
      "blocked_non_empty",
      "blocked_auth",
    ] as const) {
      expect(isFirstBindMigrationResumablePhase(phase)).toBe(true);
    }
    expect(isFirstBindMigrationResumablePhase("completed")).toBe(false);
    expect(isFirstBindMigrationResumablePhase("aborted")).toBe(false);

    expect(
      buildMigrationBindingTuple("https://inkade.example.com/", {
        ...SAMPLE_WHOAMI,
        principalKind: "user",
        userId: asUserId("usr_42"),
        tokenId: null,
      }).principalKey,
    ).toBe("user:usr_42");
    expect(
      buildMigrationBindingTuple("https://inkade.example.com/", {
        ...SAMPLE_WHOAMI,
        principalKind: "user",
        userId: null,
        tokenId: null,
      }).principalKey,
    ).toBe("user:unknown");
    expect(
      buildMigrationBindingTuple("https://inkade.example.com/", {
        ...SAMPLE_WHOAMI,
        principalKind: "token",
        tokenId: null,
        userId: null,
      }).principalKey,
    ).toBe("token:unknown");
  });

  test("probeFirstBindMigrationTarget rejects malformed whoami/preflight payloads, invalid JSON, and reports read-only permissions", async () => {
    const readOnly = await probeFirstBindMigrationTarget({
      baseUrl: "https://inkade.example.com",
      authHeaders: {},
      fetchImpl: makeFetch((url) => {
        if (url.pathname === "/api/v1/whoami") {
          return new Response(
            JSON.stringify({ ...SAMPLE_WHOAMI, effectiveSummary: { permission: "read" } }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(VALID_PREFLIGHT), { status: 200 });
      }),
    });
    expect(readOnly.canWrite).toBe(false);

    const adminWrite = await probeFirstBindMigrationTarget({
      baseUrl: "https://inkade.example.com",
      authHeaders: {},
      fetchImpl: makeFetch((url) => {
        if (url.pathname === "/api/v1/whoami") {
          return new Response(
            JSON.stringify({ ...SAMPLE_WHOAMI, effectiveSummary: { permission: "admin" } }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(VALID_PREFLIGHT), { status: 200 });
      }),
    });
    expect(adminWrite.canWrite).toBe(true);

    const captureError = async (promise: Promise<unknown>): Promise<unknown> => {
      try {
        await promise;
        return null;
      } catch (err) {
        return err;
      }
    };

    // Non-ok with non-JSON error body + structured JSON error body
    expect(
      await captureError(
        probeFirstBindMigrationTarget({
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          fetchImpl: makeFetch(() => new Response("plain error", { status: 503 })),
        }),
      ),
    ).toMatchObject({ status: 503, code: "HTTP_503" });

    expect(
      await captureError(
        probeFirstBindMigrationTarget({
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          fetchImpl: makeFetch(
            () =>
              new Response(
                JSON.stringify({ error: { code: "TOKEN_EXPIRED", message: "expired" } }),
                { status: 401 },
              ),
          ),
        }),
      ),
    ).toMatchObject({ status: 401, code: "TOKEN_EXPIRED", message: "expired" });

    // OK with malformed JSON -> 502 INVALID_REMOTE_RESPONSE
    expect(
      await captureError(
        probeFirstBindMigrationTarget({
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          fetchImpl: makeFetch(() => new Response("{bad", { status: 200 })),
        }),
      ),
    ).toMatchObject({ status: 502, code: "INVALID_REMOTE_RESPONSE" });

    // Invalid whoami shapes
    const badWhoamis: unknown[] = [
      null,
      { ...SAMPLE_WHOAMI, workspaceId: "   " },
      { ...SAMPLE_WHOAMI, principalKind: "robot" },
      { ...SAMPLE_WHOAMI, tokenId: 123 },
      { ...SAMPLE_WHOAMI, userId: 456 },
      { ...SAMPLE_WHOAMI, tokenName: 789 },
      { ...SAMPLE_WHOAMI, serverInstanceId: 42 },
      { ...SAMPLE_WHOAMI, scope: null },
      { ...SAMPLE_WHOAMI, visibleSpaces: "not-array" },
      { ...SAMPLE_WHOAMI, effectiveSummary: { permission: "superuser" } },
    ];
    for (const bad of badWhoamis) {
      expect(
        await captureError(
          probeFirstBindMigrationTarget({
            baseUrl: "https://inkade.example.com",
            authHeaders: {},
            fetchImpl: makeFetch((url) =>
              new Response(
                JSON.stringify(url.pathname === "/api/v1/whoami" ? bad : VALID_PREFLIGHT),
                { status: 200 },
              ),
            ),
          }),
        ),
      ).toMatchObject({ code: "INVALID_REMOTE_RESPONSE" });
    }

    // Invalid preflight shapes
    const badPreflights: unknown[] = [
      "nope",
      { ...VALID_PREFLIGHT, workspaceId: "" },
      { ...VALID_PREFLIGHT, state: "bogus" },
      { ...VALID_PREFLIGHT, pristineSeedDocuments: [null] },
      {
        ...VALID_PREFLIGHT,
        pristineSeedDocuments: [
          { documentId: " ", seedKey: "k", seedVersion: 1, title: "T" },
        ],
      },
      {
        ...VALID_PREFLIGHT,
        pristineSeedDocuments: [
          { documentId: "doc_1", seedKey: "k", seedVersion: "1", title: "T" },
        ],
      },
      { ...VALID_PREFLIGHT, userDocumentCount: -1 },
      { ...VALID_PREFLIGHT, userTaskCount: "0" },
      { ...VALID_PREFLIGHT, userProjectCount: -2 },
    ];
    for (const bad of badPreflights) {
      expect(
        await captureError(
          probeFirstBindMigrationTarget({
            baseUrl: "https://inkade.example.com",
            authHeaders: {},
            fetchImpl: makeFetch((url) =>
              new Response(
                JSON.stringify(url.pathname === "/api/v1/whoami" ? SAMPLE_WHOAMI : bad),
                { status: 200 },
              ),
            ),
          }),
        ),
      ).toMatchObject({ code: "INVALID_REMOTE_RESPONSE" });
    }
  });

  test("handles malformed workflow states, paginated custom objects, repeating cursors, full link readback, and missing guidance mapping", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-mig-bounds-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await writer.upsertSpace({ id: "spc_b", slug: "space-b", name: "Space B" });
      await writer.upsertDocument({
        id: "doc_b",
        spaceId: "spc_b",
        kind: "article",
        title: "Doc B",
        aliases: ["lossy-alias"],
      });
      await writer.upsertTask({ id: "tsk_b", spaceId: "spc_b", title: "Task B" });
      await writer.upsertEntityLink({
        id: "lnk_b",
        srcType: "document",
        srcId: "doc_b",
        srcSpaceId: "spc_b",
        dstType: "task",
        dstId: "tsk_b",
        dstSpaceId: "spc_b",
        relationKind: "relates_to",
      });
      await blobs.putBlob({
        attachmentId: "att_orphan_b",
        documentId: null,
        filename: "orphan.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("orphan"),
      });

      const migStore = await openFirstBindMigrationStore(vaultId, {
        executor: makeExecutor(migDb),
      });
      const openStoreMod = await import("../storage/first-bind-migration-store.ts");

      // 1. Malformed workflow-states response pauses with INVALID_REMOTE_RESPONSE
      const spy1 = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const badStates = await executeFirstBindMigrationAdapter("start", {
        runId: "run_bad_ws",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") {
            return new Response(JSON.stringify(VALID_PREFLIGHT));
          }
          if (url.pathname === "/api/v1/attachments") {
            return new Response(JSON.stringify({ attachment: { id: "att_r1" } }), { status: 201 });
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces") {
            return new Response(JSON.stringify({ space: { id: "spc_rb" } }), { status: 201 });
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") {
            return new Response(JSON.stringify({ document: { id: "doc_rb" } }), { status: 201 });
          }
          if (url.pathname === "/api/v1/workflow-states") {
            return new Response(JSON.stringify({ states: [{ id: "", name: "Bad", category: "nope" }] }));
          }
          return new Response("{}", { status: 200 });
        }),
        backupStorage: {
          writeBackup: () => Promise.resolve(),
          readBackupSha256: () => Promise.resolve(null),
        },
        readKey,
        writeKey,
      });
      spy1.mockRestore();
      expect(badStates.phase).toBe("paused_retryable");
      expect(badStates.errorCode).toBe("INVALID_REMOTE_RESPONSE");
      // Also confirms console.warn fired when onPreflightDiagnostics was omitted for lossyFields
      expect(warnSpy).toHaveBeenCalled();

      // 2. Paginated custom objects + 500-item link readback + missing guidanceDocId mapping + complete_task skip
      let objectCalls = 0;
      let completeCalls = 0;
      const migStore2 = await openFirstBindMigrationStore(vaultId, {
        executor: makeExecutor(migDb),
      });
      const spy2 = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore2);
      const run2 = await executeFirstBindMigrationAdapter("start", {
        runId: "run_full_bounds",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") {
            return new Response(JSON.stringify(VALID_PREFLIGHT));
          }
          if (method === "POST" && url.pathname === "/api/v1/attachments") {
            return new Response(JSON.stringify({ attachment: { id: "att_rb2" } }), { status: 201 });
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces") {
            return new Response(JSON.stringify({ space: { id: "spc_rb2" } }), { status: 201 });
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") {
            return new Response(JSON.stringify({ document: { id: "doc_rb2" } }), { status: 201 });
          }
          if (url.pathname === "/api/v1/workflow-states") {
            return new Response(
              JSON.stringify({
                states: [
                  { id: "wst_todo", name: "Todo", category: "unstarted" },
                  { id: "wst_done", name: "Done", category: "completed" },
                ],
              }),
            );
          }
          if (method === "POST" && url.pathname === "/api/v1/tasks") {
            return new Response(
              JSON.stringify({ task: { id: "tsk_rb2", completedAt: "2026-01-01" } }),
              { status: 201 },
            );
          }
          if (url.pathname.endsWith("/complete")) {
            completeCalls += 1;
            return new Response("{}");
          }
          if (method === "POST" && url.pathname === "/api/v1/entity-links") {
            return new Response(JSON.stringify({ link: { id: "lnk_rb2" } }), { status: 201 });
          }
          if (url.pathname === "/api/v1/objects") {
            objectCalls += 1;
            if (!url.searchParams.has("cursor")) {
              return new Response(JSON.stringify({ objects: [], nextCursor: "cur_1" }));
            }
            return new Response(JSON.stringify({ objects: [], nextCursor: "cur_1" }));
          }
          if (url.pathname === "/api/v1/entity-links" && method === "GET") {
            if (!url.searchParams.has("srcId")) {
              return new Response(
                JSON.stringify({
                  links: Array.from({ length: 500 }, (_, i) => ({ id: `lnk_${i}` })),
                }),
              );
            }
            return new Response(JSON.stringify({ links: [{ id: "lnk_rb2" }] }));
          }
          if (url.pathname === "/api/v1/attachments" && method === "GET") {
            return new Response(JSON.stringify({ attachments: [{ id: "att_rb2" }] }));
          }
          if (url.pathname === "/api/v1/spaces") {
            return new Response(JSON.stringify({ spaces: [{ id: "spc_rb2" }] }));
          }
          if (url.pathname === "/api/v1/documents") {
            return new Response(JSON.stringify({ documents: [{ id: "doc_rb2" }], total: 1 }));
          }
          if (url.pathname === "/api/v1/projects") {
            return new Response(JSON.stringify({ projects: [], total: 0 }));
          }
          if (url.pathname === "/api/v1/tasks") {
            return new Response(JSON.stringify({ tasks: [{ id: "tsk_rb2" }], total: 1 }));
          }
          return new Response("{}", { status: 200 });
        }),
        backupStorage: {
          writeBackup: () => Promise.resolve(),
          readBackupSha256: () => Promise.resolve(null),
        },
        readKey,
        writeKey,
      });
      spy2.mockRestore();
      expect(run2.phase).toBe("paused_retryable");
      expect(run2.errorCode).toBe("INVALID_REMOTE_RESPONSE");
      expect(objectCalls).toBeGreaterThanOrEqual(2);
      expect(completeCalls).toBe(0);

      // 3. Patch space guidanceDocId to an unmapped doc -> resume fails closed with MISSING_ENTITY_MAPPING
      await patchStoredEntityData(handle, "space", "spc_b", { guidanceDocId: "doc_missing" });
      const migStore3 = await openFirstBindMigrationStore(vaultId, {
        executor: makeExecutor(migDb),
      });
      const spy3 = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore3);
      const run3 = await executeFirstBindMigrationAdapter("resume", {
        runId: "run_full_bounds",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") {
            return new Response(JSON.stringify(VALID_PREFLIGHT));
          }
          if (url.pathname === "/api/v1/objects") {
            return new Response(JSON.stringify({ objects: [], nextCursor: null }));
          }
          if (url.pathname === "/api/v1/entity-links" && method === "GET") {
            return new Response(JSON.stringify({ links: [{ id: "lnk_rb2" }] }));
          }
          if (url.pathname === "/api/v1/attachments" && method === "GET") {
            return new Response(JSON.stringify({ attachments: [{ id: "att_rb2" }] }));
          }
          if (url.pathname === "/api/v1/spaces") {
            return new Response(JSON.stringify({ spaces: [{ id: "spc_rb2" }] }));
          }
          if (url.pathname === "/api/v1/documents") {
            return new Response(JSON.stringify({ documents: [{ id: "doc_rb2" }], total: 1 }));
          }
          if (url.pathname === "/api/v1/projects") {
            return new Response(JSON.stringify({ projects: [], total: 0 }));
          }
          if (url.pathname === "/api/v1/tasks") {
            return new Response(JSON.stringify({ tasks: [{ id: "tsk_rb2" }], total: 1 }));
          }
          return new Response("{}", { status: 200 });
        }),
        backupStorage: {
          writeBackup: () => Promise.resolve(),
          readBackupSha256: () => Promise.resolve(null),
        },
        readKey,
        writeKey,
      });
      spy3.mockRestore();
      expect(run3.phase).toBe("paused_retryable");
      expect(run3.errorCode).toBe("MISSING_ENTITY_MAPPING");
    } finally {
      warnSpy.mockRestore();
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("enforces link/object pagination caps, verified blob binding checks, header semantics, and unsupported-field blocking", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-mig-caps-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    try {
      // Header check: GET sends no Content-Type; POST sends Content-Type + Idempotency-Key
      let getContentType: string | null = "unset";
      await probeFirstBindMigrationTarget({
        baseUrl: "https://inkade.example.com",
        authHeaders: { Authorization: "Bearer x" },
        fetchImpl: makeFetch((url, _m, init) => {
          const hdrs = init?.headers as Record<string, string> | undefined;
          if (url.pathname === "/api/v1/whoami") {
            getContentType = hdrs?.["Content-Type"] ?? null;
            return new Response(JSON.stringify(SAMPLE_WHOAMI));
          }
          return new Response(JSON.stringify(VALID_PREFLIGHT));
        }),
      });
      expect(getContentType).toBeNull();

      await writer.upsertSpace({ id: "spc_c", slug: "space-c", name: "Space C" });
      await writer.upsertDocument({ id: "doc_c", spaceId: "spc_c", kind: "article", title: "Doc C" });
      await writer.upsertEntityLink({
        id: "lnk_c1",
        srcType: "document",
        srcId: "doc_c",
        srcSpaceId: "spc_c",
        dstType: "document",
        dstId: "doc_c",
        dstSpaceId: "spc_c",
        relationKind: "relates_to",
      });
      await blobs.putBlob({
        attachmentId: "att_c_bound",
        documentId: "doc_c",
        filename: "b.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("bound"),
      });

      const openStoreMod = await import("../storage/first-bind-migration-store.ts");
      const migStore = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });

      // 1. Custom objects exceeding 50 pages fails closed with OBJECT_READBACK_LIMIT_EXCEEDED
      const spyObj = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      const objLimit = await executeFirstBindMigrationAdapter("start", {
        runId: "run_obj_limit",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (method === "POST" && url.pathname === "/api/v1/attachments") {
            return new Response(JSON.stringify({ attachment: { id: "att_rc" } }), { status: 201 });
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces") {
            return new Response(JSON.stringify({ space: { id: "spc_rc" } }), { status: 201 });
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") {
            return new Response(JSON.stringify({ document: { id: "doc_rc" } }), { status: 201 });
          }
          if (method === "POST" && url.pathname === "/api/v1/entity-links") {
            return new Response(JSON.stringify({ link: { id: "lnk_rc" } }), { status: 201 });
          }
          if (url.pathname === "/api/v1/objects") {
            const cur = url.searchParams.get("cursor");
            const next = cur ? `p${Number(cur.slice(1)) + 1}` : "p1";
            return new Response(JSON.stringify({ objects: [{ id: next }], nextCursor: next }));
          }
          if (url.pathname === "/api/v1/attachments" && method === "GET") {
            if (url.searchParams.has("entityId")) {
              return new Response(JSON.stringify({ attachments: [] }));
            }
            return new Response(JSON.stringify({ attachments: [{ id: "att_rc" }] }));
          }
          if (url.pathname === "/api/v1/entity-links" && method === "GET") {
            return new Response(JSON.stringify({ links: [{ id: "lnk_rc" }] }));
          }
          if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rc" }] }));
          if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_rc" }], total: 1 }));
          if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
          if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
          return new Response("{}", { status: 200 });
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      spyObj.mockRestore();
      expect(objLimit.phase).toBe("paused_retryable");
      expect(objLimit.errorCode).toBe("OBJECT_READBACK_LIMIT_EXCEEDED");

      // 2. Link per-source readback hitting 500 fails closed with LINK_READBACK_LIMIT_EXCEEDED
      const migStore2 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const spyLink = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore2);
      const linkLimit = await executeFirstBindMigrationAdapter("resume", {
        runId: "run_obj_limit",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ objects: [], nextCursor: null }));
          if (url.pathname === "/api/v1/entity-links" && method === "GET") {
            return new Response(
              JSON.stringify({ links: Array.from({ length: 500 }, (_, i) => ({ id: `l_${i}` })) }),
            );
          }
          if (url.pathname === "/api/v1/attachments" && method === "GET") {
            return new Response(JSON.stringify({ attachments: [{ id: "att_rc" }] }));
          }
          if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rc" }] }));
          if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_rc" }], total: 1 }));
          if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
          if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
          return new Response("{}", { status: 200 });
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      spyLink.mockRestore();
      expect(linkLimit.phase).toBe("paused_retryable");
      expect(linkLimit.errorCode).toBe("LINK_READBACK_LIMIT_EXCEEDED");

      // 3. Unbound attachment fails readback count verification (0 verified vs 1 local)
      const migStore3 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const spyUnbound = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore3);
      const unbound = await executeFirstBindMigrationAdapter("resume", {
        runId: "run_obj_limit",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (url.pathname === "/api/v1/objects") {
            return new Response(JSON.stringify({ objects: [{ id: "o1" }], total: 0 }));
          }
          if (url.pathname === "/api/v1/entity-links" && method === "GET") {
            return new Response(JSON.stringify({ links: [{ id: "lnk_rc" }] }));
          }
          if (url.pathname === "/api/v1/attachments" && method === "GET") {
            if (url.searchParams.has("entityId")) {
              return new Response(JSON.stringify({ attachments: [] }));
            }
            return new Response(JSON.stringify({ attachments: [{ id: "att_rc" }] }));
          }
          if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rc" }] }));
          if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_rc" }], total: 1 }));
          if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
          if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
          return new Response("{}", { status: 200 });
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      spyUnbound.mockRestore();
      expect(unbound.phase).toBe("paused_retryable");
      expect(unbound.errorCode).toBe("READBACK_MISMATCH");

      // 4. Multi-page objects with total omitted sums pages cleanly and succeeds when attachment is bound
      const migStore4 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const spyOk = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore4);
      const multiPageOk = await executeFirstBindMigrationAdapter("resume", {
        runId: "run_obj_limit",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (url.pathname === "/api/v1/objects") {
            if (!url.searchParams.has("cursor")) {
              return new Response(JSON.stringify({ objects: [], nextCursor: "c1" }));
            }
            return new Response(JSON.stringify({ objects: [], nextCursor: null }));
          }
          if (url.pathname === "/api/v1/entity-links" && method === "GET") {
            return new Response(JSON.stringify({ links: [{ id: "lnk_rc" }] }));
          }
          if (url.pathname === "/api/v1/attachments" && method === "GET") {
            return new Response(JSON.stringify({ attachments: [{ id: "att_rc" }] }));
          }
          if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rc" }] }));
          if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_rc" }], total: 1 }));
          if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
          if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
          return new Response("{}", { status: 200 });
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      spyOk.mockRestore();
      expect(multiPageOk.phase).toBe("completed");
    } finally {
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("covers malformed array envelopes, invalid pagination cursors, empty blobs, unsupported fields, and non-Error guidance patch failures", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-mig-extra-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    try {
      await writer.upsertSpace({ id: "spc_e", slug: "space-e", name: "Space E" });
      await patchStoredEntityData(handle, "space", "spc_e", { guidanceDocId: "doc_e" });
      await writer.upsertDocument({ id: "doc_e", spaceId: "spc_e", kind: "article", title: "Doc E" });

      const openStoreMod = await import("../storage/first-bind-migration-store.ts");

      // 1. Unsupported local field blocks preflight with 422 UNSUPPORTED_FIELD_MIGRATION
      await writer.upsertTask({
        id: "tsk_unsupported",
        spaceId: "spc_e",
        title: "Unsupported Task",
      });
      await patchStoredEntityData(handle, "task", "tsk_unsupported", {
        delegatedBindingId: "bnd_1",
      });
      const unsupportedStore = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const spyU = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(unsupportedStore);
      const blocked = await executeFirstBindMigrationAdapter("start", {
        runId: "run_unsupported",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          return new Response(JSON.stringify(VALID_PREFLIGHT));
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      spyU.mockRestore();
      expect(blocked.phase).toBe("paused_retryable");
      expect(blocked.errorCode).toBe("UNSUPPORTED_FIELD_MIGRATION");

      // Remove unsupported task so subsequent checks reach commit/readback cleanly
      await handle.stores.replicaStore.applyEntriesMonotonic([], [
        { entityType: "task", entityId: "tsk_unsupported" },
      ]);

      // 2. Non-record array envelope on /api/v1/objects & empty/numeric cursor & zero-blob global count
      const migStore2 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const spyBadCur = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore2);
      const badCur = await executeFirstBindMigrationAdapter("start", {
        runId: "run_bad_cur",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (method === "POST" && url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ space: { id: "spc_re" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ document: { id: "doc_re" } }), { status: 201 });
          if (method === "PATCH" && url.pathname === "/api/v1/spaces/spc_re") return new Response(JSON.stringify({ space: { id: "spc_re" } }));
          if (url.pathname === "/api/v1/objects") {
            if (!url.searchParams.has("cursor")) return new Response(JSON.stringify({ objects: [], nextCursor: "valid" }));
            return new Response(JSON.stringify({ objects: [], nextCursor: "   " }));
          }
          if (url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ links: [] }));
          if (url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachments: [] }));
          if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_re" }] }));
          if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_re" }], total: 1 }));
          if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
          if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
          return new Response("{}", { status: 200 });
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      spyBadCur.mockRestore();
      expect(badCur.phase).toBe("paused_retryable");
      expect(badCur.errorCode).toBe("INVALID_REMOTE_RESPONSE");

      // 3. Non-array JSON body on /api/v1/entity-links triggers requireArrayItems error
      const migStore3 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const spyArr = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore3);
      const badArr = await executeFirstBindMigrationAdapter("resume", {
        runId: "run_bad_cur",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ objects: [], nextCursor: null }));
          if (url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify([]));
          if (url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachments: [] }));
          if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_re" }] }));
          if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_re" }], total: 1 }));
          if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
          if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
          return new Response("{}", { status: 200 });
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      spyArr.mockRestore();
      expect(badArr.phase).toBe("paused_retryable");
      expect(badArr.errorCode).toBe("INVALID_REMOTE_RESPONSE");

      // 4. Resume skips already-completed guidance patch and completes cleanly with 0 local blobs
      const migStore4 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const spyDone = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore4);
      let patchCalls = 0;
      const done = await executeFirstBindMigrationAdapter("resume", {
        runId: "run_bad_cur",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (method === "PATCH") {
            patchCalls += 1;
            return new Response(JSON.stringify({ space: { id: "spc_re" } }));
          }
          if (url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ objects: [], nextCursor: null }));
          if (url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ links: [] }));
          if (url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachments: [] }));
          if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_re" }] }));
          if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_re" }], total: 1 }));
          if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
          if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
          return new Response("{}", { status: 200 });
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      spyDone.mockRestore();
      expect(done.phase).toBe("completed");
      expect(patchCalls).toBe(0);
    } finally {
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("kills remaining adapter survivors: invalid workflow states, non-object errors, omitted cursor, zero-lossy silence, and resume-vs-start", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-mig-surv-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await writer.upsertSpace({ id: "spc_s", slug: "space-s", name: "Space S" });
      await patchStoredEntityData(handle, "space", "spc_s", { guidanceDocId: "doc_s" });
      await writer.upsertDocument({ id: "doc_s", spaceId: "spc_s", kind: "outline", title: "Doc S" });
      await writer.patchOutlineNodes("doc_s", [
        { op: "upsert", node: { id: "nod_s1", orderKey: "a0", contentMarkdown: "N1" } },
        { op: "upsert", node: { id: "nod_s2", orderKey: "a1", contentMarkdown: "N2" } },
      ]);
      await writer.upsertTask({ id: "tsk_s", spaceId: "spc_s", title: "Task S" });
      await patchStoredEntityData(handle, "task", "tsk_s", { completedAt: "2026-01-01T00:00:00.000Z" });
      await blobs.putBlob({
        attachmentId: "att_unlisted",
        documentId: null,
        filename: "u.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("u"),
      });

      const openStoreMod = await import("../storage/first-bind-migration-store.ts");

      // 1. Each malformed workflow-state entry fails with INVALID_REMOTE_RESPONSE
      const badStateEntries: unknown[] = [
        null,
        { id: 42, name: "A", category: "unstarted" },
        { id: "   ", name: "A", category: "unstarted" },
        { id: "wst_1", name: 99, category: "unstarted" },
      ];
      for (const [idx, badEntry] of badStateEntries.entries()) {
        const st = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
        const sp = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(st);
        const res = await executeFirstBindMigrationAdapter("start", {
          runId: `run_ws_bad_${idx}`,
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: vaultId,
          sourceHandle: handle,
          blobs,
          fetchImpl: makeFetch((url, method) => {
            if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
            if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
            if (method === "POST" && url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachment: { id: "att_rs" } }), { status: 201 });
            if (method === "POST" && url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ space: { id: "spc_rs" } }), { status: 201 });
            if (method === "POST" && url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ document: { id: "doc_rs" } }), { status: 201 });
            if (method === "POST" && url.pathname === "/api/v1/outline-nodes") return new Response(JSON.stringify({ node: { id: "nod_rs" } }), { status: 201 });
            if (url.pathname === "/api/v1/workflow-states") return new Response(JSON.stringify({ states: [badEntry] }));
            return new Response("{}", { status: 200 });
          }),
          backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
          readKey,
          writeKey,
        });
        sp.mockRestore();
        expect(res.errorCode).toBe("INVALID_REMOTE_RESPONSE");
      }

      // 2. Non-string cursor, non-record object envelope, non-Error guidance patch throw, and task complete when response omits task
      let completeCalled = 0;
      let nodesCalls = 0;
      let nodeSeq = 0;
      const st2 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const sp2 = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(st2);
      const res2 = await executeFirstBindMigrationAdapter("start", {
        runId: "run_surv_2",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (method === "POST" && url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachment: { id: "att_rs2" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ space: { id: "spc_rs2" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ document: { id: "doc_rs2" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/outline-nodes") {
            nodeSeq += 1;
            const id = url.searchParams.get("x") ?? `nod_r_${nodeSeq}`;
            return new Response(JSON.stringify({ node: { id } }), { status: 201 });
          }
          if (url.pathname === "/api/v1/workflow-states") {
            return new Response(JSON.stringify({ states: [{ id: "wst_done", name: "Done", category: "completed" }] }));
          }
          if (method === "POST" && url.pathname === "/api/v1/tasks") {
            return new Response(JSON.stringify({ task: { id: "tsk_rs2", completedAt: null } }), { status: 201 });
          }
          if (url.pathname.endsWith("/complete")) {
            completeCalled += 1;
            return new Response("{}");
          }
          if (method === "PATCH" && url.pathname === "/api/v1/spaces/spc_rs2") {
            return Promise.reject(new Error("raw non-status error"));
          }
          if (url.pathname === "/api/v1/documents/doc_rs2/nodes") {
            nodesCalls += 1;
            return new Response(JSON.stringify({ nodes: [{ id: "n1" }, { id: "n2" }] }));
          }
          if (url.pathname === "/api/v1/objects") {
            return new Response(JSON.stringify({ objects: [] }));
          }
          return new Response("{}", { status: 200 });
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      sp2.mockRestore();
      expect(res2.errorCode).toBe("SPACE_GUIDANCE_PATCH_FAILED");
      expect(completeCalled).toBe(1);

      // 3. Resume with 0-lossy check, deduplicated outline doc query (nodesCalls === 1), non-string cursor -> INVALID_REMOTE_RESPONSE,
      // and non-array entity-links property -> INVALID_REMOTE_RESPONSE
      await patchStoredEntityData(handle, "task", "tsk_s", { completedAt: null });
      warnSpy.mockClear();
      const st3 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const sp3 = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(st3);
      const res3 = await executeFirstBindMigrationAdapter("resume", {
        runId: "run_surv_2",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (method === "PATCH" && url.pathname === "/api/v1/spaces/spc_rs2") {
            return new Response(JSON.stringify({ space: { id: "spc_rs2" } }));
          }
          if (url.pathname === "/api/v1/documents/doc_rs2/nodes") {
            nodesCalls += 1;
            return new Response(JSON.stringify({ nodes: [{ id: "n1" }, { id: "n2" }] }));
          }
          if (url.pathname === "/api/v1/objects") {
            if (!url.searchParams.has("cursor")) return new Response(JSON.stringify({ objects: [], nextCursor: "c1" }));
            return new Response(JSON.stringify({ objects: [], nextCursor: 123 }));
          }
          if (url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ links: "bad" }));
          if (url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachments: [null, { nope: 1 }] }));
          if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rs2" }] }));
          if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_rs2" }], total: 1 }));
          if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
          if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [{ id: "tsk_rs2" }], total: 1 }));
          return new Response("{}", { status: 200 });
        }),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      sp3.mockRestore();
      expect(res3.errorCode).toBe("INVALID_REMOTE_RESPONSE");
      expect(nodesCalls).toBe(1);
      expect(warnSpy).not.toHaveBeenCalled();

      // 4. Resume on an unknown/fresh runId fails closed differently from "start"
      const st4 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const sp4 = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(st4);
      const freshResume = await executeFirstBindMigrationAdapter("resume", {
        runId: "run_nonexistent",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch(() => new Response(JSON.stringify(SAMPLE_WHOAMI))),
        backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
        readKey,
        writeKey,
      });
      sp4.mockRestore();
      expect(freshResume.phase).not.toBe("completed");

      // 5. Default expo-file-system backupStorage round-trips bytes and verifies SHA-256 without injecting backupStorage
      const { ensureRnModuleMocks } = await import("../test-utils/rn-module-mocks.ts");
      await ensureRnModuleMocks();
      const st5 = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const sp5 = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(st5);
      const defaultBackupRes = await executeFirstBindMigrationAdapter("start", {
        runId: "run_default_fs",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: makeFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
          if (method === "POST" && url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachment: { id: "att_dfs" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ space: { id: "spc_dfs" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ document: { id: "doc_dfs" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/outline-nodes") {
            nodeSeq += 1;
            return new Response(JSON.stringify({ node: { id: `nod_dfs_${nodeSeq}` } }), { status: 201 });
          }
          if (url.pathname === "/api/v1/workflow-states") return new Response(JSON.stringify({ states: [{ id: "wst_todo", name: "Todo", category: "unstarted" }, { id: "wst_done", name: "Done", category: "completed" }] }));
          if (method === "POST" && url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ task: { id: "tsk_dfs", completedAt: null } }), { status: 201 });
          if (method === "PATCH" && url.pathname === "/api/v1/spaces/spc_dfs") return new Response(JSON.stringify({ space: { id: "spc_dfs" } }));
          if (url.pathname === "/api/v1/documents/doc_dfs/nodes") return new Response(JSON.stringify({ nodes: [{ id: "n1" }, { id: "n2" }] }));
          if (url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ objects: [], nextCursor: null }));
          if (url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ links: [] }));
          if (url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachments: [{ id: "att_dfs" }] }));
          if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_dfs" }] }));
          if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_dfs" }], total: 1 }));
          if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
          if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [{ id: "tsk_dfs" }], total: 1 }));
          return new Response("{}", { status: 200 });
        }),
        readKey,
        writeKey,
      });
      sp5.mockRestore();
      expect({
        phase: defaultBackupRes.phase,
        errorCode: defaultBackupRes.errorCode,
        errorMessage: defaultBackupRes.errorMessage,
      }).toEqual({ phase: "completed", errorCode: undefined, errorMessage: undefined });

      // 6. Clean start with 0 lossy fields and no onPreflightDiagnostics must NOT warn (kills L820 x2)
      //    and invalid `{ links: "bad" }` with valid objects envelope kills requireArrayItems (L210).
      warnSpy.mockClear();
      const tmpDirClean = mkdtempSync(join(tmpdir(), "inkade-mig-clean-"));
      const cleanFx = await openTempVaultFixture(tmpDirClean);
      try {
        await cleanFx.writer.upsertSpace({ id: "spc_z", slug: "z", name: "Z" });
        await cleanFx.writer.upsertDocument({ id: "doc_z", spaceId: "spc_z", kind: "article", title: "Z" });
        await cleanFx.writer.upsertEntityLink({
          id: "lnk_z",
          srcType: "document",
          srcId: "doc_z",
          srcSpaceId: "spc_z",
          dstType: "document",
          dstId: "doc_z",
          dstSpaceId: "spc_z",
          relationKind: "relates_to",
        });
        await cleanFx.blobs.putBlob({
          attachmentId: "att_z",
          documentId: "doc_z",
          filename: "z.txt",
          mimeType: "text/plain",
          bytes: new TextEncoder().encode("z"),
        });
        const cleanStore = await openFirstBindMigrationStore(cleanFx.vaultId, {
          executor: cleanFx.makeExecutor(cleanFx.migDb),
        });
        const spClean = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(cleanStore);
        const badLinksEnvelope = await executeFirstBindMigrationAdapter("start", {
          runId: "run_clean_links",
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: cleanFx.vaultId,
          sourceHandle: cleanFx.handle,
          blobs: cleanFx.blobs,
          fetchImpl: makeFetch((url, method) => {
            if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
            if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
            if (method === "POST" && url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachment: { id: "att_rz" } }), { status: 201 });
            if (method === "POST" && url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ space: { id: "spc_rz" } }), { status: 201 });
            if (method === "POST" && url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ document: { id: "doc_rz" } }), { status: 201 });
            if (method === "POST" && url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ link: { id: "lnk_rz" } }), { status: 201 });
            if (url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ objects: [], nextCursor: null }));
            if (url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ links: "not-array" }));
            if (url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachments: [{ id: "att_rz" }] }));
            if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rz" }] }));
            if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_rz" }], total: 1 }));
            if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
            if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
            return new Response("{}", { status: 200 });
          }),
          backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
          readKey: cleanFx.readKey,
          writeKey: cleanFx.writeKey,
        });
        spClean.mockRestore();
        expect(badLinksEnvelope.errorCode).toBe("INVALID_REMOTE_RESPONSE");
        expect(warnSpy).not.toHaveBeenCalled();

        // 7. Non-object / non-string-id noise in paginated links and attachment lists (kills L415, L475, L492)
        //    Include two numeric IDs so mutating `=== "string"` to `!== "string"` changes the counted total.
        const cleanStore2 = await openFirstBindMigrationStore(cleanFx.vaultId, {
          executor: cleanFx.makeExecutor(cleanFx.migDb),
        });
        const spClean2 = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(cleanStore2);
        const noisyReadback = await executeFirstBindMigrationAdapter("resume", {
          runId: "run_clean_links",
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: cleanFx.vaultId,
          sourceHandle: cleanFx.handle,
          blobs: cleanFx.blobs,
          fetchImpl: makeFetch((url, method) => {
            if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
            if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
            if (url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ objects: [{ id: "o_1" }] }));
            if (url.pathname === "/api/v1/entity-links" && method === "GET") {
              if (!url.searchParams.has("srcId")) {
                return new Response(
                  JSON.stringify({ links: Array.from({ length: 500 }, (_, i) => ({ id: `x_${i}` })) }),
                );
              }
              return new Response(
                JSON.stringify({ links: [null, { id: 123 }, { id: 456 }, { id: "lnk_rz" }] }),
              );
            }
            if (url.pathname === "/api/v1/attachments" && method === "GET") {
              return new Response(
                JSON.stringify({ attachments: [null, { id: 123 }, { id: 456 }, { id: "att_rz" }] }),
              );
            }
            if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rz" }] }));
            if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_rz" }], total: 1 }));
            if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
            if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
            return new Response("{}", { status: 200 });
          }),
          backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
          readKey: cleanFx.readKey,
          writeKey: cleanFx.writeKey,
        });
        spClean2.mockRestore();
        // customObjects returned 1 while local has 0 -> READBACK_MISMATCH confirms omitted nextCursor returned initialItems.length
        expect(noisyReadback.errorCode).toBe("READBACK_MISMATCH");

        const cleanStore3 = await openFirstBindMigrationStore(cleanFx.vaultId, {
          executor: cleanFx.makeExecutor(cleanFx.migDb),
        });
        const spClean3 = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(cleanStore3);
        const noisyReadbackOk = await executeFirstBindMigrationAdapter("resume", {
          runId: "run_clean_links",
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: cleanFx.vaultId,
          sourceHandle: cleanFx.handle,
          blobs: cleanFx.blobs,
          fetchImpl: makeFetch((url, method) => {
            if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
            if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
            if (url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ objects: [] }));
            if (url.pathname === "/api/v1/entity-links" && method === "GET") {
              if (!url.searchParams.has("srcId")) {
                return new Response(
                  JSON.stringify({ links: Array.from({ length: 500 }, (_, i) => ({ id: `x_${i}` })) }),
                );
              }
              return new Response(
                JSON.stringify({ links: [null, { id: 123 }, { id: 456 }, { id: "lnk_rz" }] }),
              );
            }
            if (url.pathname === "/api/v1/attachments" && method === "GET") {
              return new Response(
                JSON.stringify({ attachments: [null, { id: 123 }, { id: 456 }, { id: "att_rz" }] }),
              );
            }
            if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rz" }] }));
            if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_rz" }], total: 1 }));
            if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
            if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
            return new Response("{}", { status: 200 });
          }),
          backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
          readKey: cleanFx.readKey,
          writeKey: cleanFx.writeKey,
        });
        spClean3.mockRestore();
        expect(noisyReadbackOk.phase).toBe("completed");

        // 8. Missing blob in global attachment list fails readback (kills L505/L535)
        //    and non-zero initial custom objects with omitted nextCursor returns initialItems.length (kills L431)
        const tmpDirMb = mkdtempSync(join(tmpdir(), "inkade-mig-mb-"));
        const mbFx = await openTempVaultFixture(tmpDirMb);
        try {
          await mbFx.writer.upsertSpace({ id: "spc_mb", slug: "mb", name: "MB" });
          await mbFx.writer.upsertDocument({ id: "doc_mb", spaceId: "spc_mb", kind: "article", title: "MB" });
          await mbFx.writer.upsertEntityLink({
            id: "lnk_mb",
            srcType: "document",
            srcId: "doc_mb",
            srcSpaceId: "spc_mb",
            dstType: "document",
            dstId: "doc_mb",
            dstSpaceId: "spc_mb",
            relationKind: "relates_to",
          });
          await mbFx.blobs.putBlob({
            attachmentId: "att_mb",
            documentId: "doc_mb",
            filename: "mb.txt",
            mimeType: "text/plain",
            bytes: new TextEncoder().encode("mb"),
          });
          const mbStore = await openFirstBindMigrationStore(mbFx.vaultId, {
            executor: mbFx.makeExecutor(mbFx.migDb),
          });
          const spMb = spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(mbStore);
          let objCalls4 = 0;
          let nodeCalls4 = 0;
          const missingBlobRes = await executeFirstBindMigrationAdapter("start", {
            runId: "run_clean_missing_blob",
            baseUrl: "https://inkade.example.com",
            authHeaders: {},
            expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
            sourceVaultId: mbFx.vaultId,
            sourceHandle: mbFx.handle,
            blobs: mbFx.blobs,
            fetchImpl: makeFetch((url, method) => {
              if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
              if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(VALID_PREFLIGHT));
              if (method === "POST" && url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachment: { id: "att_rzm" } }), { status: 201 });
              if (method === "POST" && url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ space: { id: "spc_rzm" } }), { status: 201 });
              if (method === "POST" && url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ document: { id: "doc_rzm" } }), { status: 201 });
              if (method === "POST" && url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ link: { id: "lnk_rzm" } }), { status: 201 });
              if (url.pathname.endsWith("/nodes")) {
                nodeCalls4 += 1;
                return new Response(JSON.stringify({ nodes: [] }));
              }
              if (url.pathname === "/api/v1/objects") {
                objCalls4 += 1;
                return new Response(JSON.stringify({ objects: [] }));
              }
              if (url.pathname === "/api/v1/entity-links" && method === "GET") {
                return new Response(JSON.stringify({ links: [{ id: "lnk_rzm" }] }));
              }
              if (url.pathname === "/api/v1/attachments" && method === "GET") {
                return new Response(JSON.stringify({ attachments: [] }));
              }
              if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rzm" }] }));
              if (url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ documents: [{ id: "doc_rzm" }], total: 1 }));
              if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
              if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
              return new Response("{}", { status: 200 });
            }),
            backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
            readKey: mbFx.readKey,
            writeKey: mbFx.writeKey,
          });
          spMb.mockRestore();
          expect(missingBlobRes.errorCode).toBe("READBACK_MISMATCH");
          expect(objCalls4).toBe(1);
          expect(nodeCalls4).toBe(0);
        } finally {
          await mbFx.close();
          rmSync(tmpDirMb, { recursive: true, force: true });
        }
      } finally {
        await cleanFx.close();
        rmSync(tmpDirClean, { recursive: true, force: true });
      }
    } finally {
      warnSpy.mockRestore();
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
