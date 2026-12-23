import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openFirstBindMigrationStore } from "../storage/first-bind-migration-store.ts";
import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  isPlainRecord,
} from "@inkade/core";
import { SYNC_LOCAL_INBOX_SPACE_ID } from "@inkade/core/pure";
import {
  buildMigrationBindingTuple,
  executeFirstBindMigrationAdapter,
  readAssignedTaskFields,
} from "./first-bind-migration-adapter.ts";
import {
  resolveMigrationWorkflowState,
  sortEntitiesTopologically,
} from "./first-bind-migration-helpers.ts";
import {
  collectOutlineNodeDeferredPatches,
  extractDocumentCommitId,
  extractTaskAssignedFields,
} from "./first-bind-migration-payloads.ts";
import {
  insertStoredEntity,
  openTempVaultFixture,
  patchStoredEntityData,
  resolveRequestUrl,
  SAMPLE_WHOAMI,
} from "./first-bind-migration-test-helpers.ts";

const EMPTY_PREFLIGHT = {
  workspaceId: "ws_mig_target",
  state: "truly_empty",
  pristineSeedDocuments: [],
  userDocumentCount: 0,
  userTaskCount: 0,
  userProjectCount: 0,
};

function makeMockFetch(
  handler: (url: URL, method: string, body: Record<string, unknown> | null) => Response | Promise<Response>,
): typeof globalThis.fetch {
  return Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(resolveRequestUrl(input));
      const method = init?.method ?? "GET";
      let body: Record<string, unknown> | null = null;
      if (typeof init?.body === "string") {
        const parsed: unknown = JSON.parse(init.body);
        body = isPlainRecord(parsed) ? parsed : null;
      }
      return Promise.resolve(handler(url, method, body));
    },
    { preconnect: () => undefined },
  );
}

const NOOP_BACKUP = {
  writeBackup: () => Promise.resolve(),
  readBackupSha256: () => Promise.resolve(null),
};

describe("first-bind-migration-adapter C2 diagnostics", () => {
  test("records explicit diagnostic when space guidanceDocId patch fails", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-c2-guidance-fail-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    try {
      await writer.upsertSpace({ id: "spc_g", slug: "space-g", name: "Space G" });
      await patchStoredEntityData(handle, "space", "spc_g", { guidanceDocId: "doc_g" });
      await writer.upsertDocument({
        id: "doc_g",
        spaceId: "spc_g",
        kind: "article",
        title: "Guide",
        contentMarkdown: "Body",
      });
      const fetchImpl: typeof globalThis.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(resolveRequestUrl(input));
          const method = init?.method ?? "GET";
          if (method === "GET" && url.pathname === "/api/v1/whoami") {
            return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/migration/target-preflight") {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  workspaceId: "ws_mig_target",
                  state: "truly_empty",
                  pristineSeedDocuments: [],
                  userDocumentCount: 0,
                  userTaskCount: 0,
                  userProjectCount: 0,
                }),
                { status: 200 },
              ),
            );
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces") {
            return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_rg" } }), { status: 201 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") {
            return Promise.resolve(new Response(JSON.stringify({ document: { id: "doc_rg" } }), { status: 201 }));
          }
          if (method === "PATCH" && url.pathname === "/api/v1/spaces/spc_rg") {
            return Promise.resolve(
              new Response(JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }), { status: 500 }),
            );
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
        { preconnect: () => undefined },
      );
      const migStore = await openFirstBindMigrationStore(vaultId, {
        executor: makeExecutor(migDb),
      });
      const bunTest = await import("bun:test");
      const spy = bunTest
        .spyOn(await import("../storage/first-bind-migration-store.ts"), "openFirstBindMigrationStore")
        .mockResolvedValueOnce(migStore);
      try {
        const res = await executeFirstBindMigrationAdapter("start", {
          runId: "run_c2_guidance_fail",
          baseUrl: "https://inkade.example.com",
          authHeaders: { Authorization: "Bearer tok_mig_1" },
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: vaultId,
          sourceHandle: handle,
          blobs,
          fetchImpl,
          backupStorage: {
            writeBackup: () => Promise.resolve(),
            readBackupSha256: () => Promise.resolve(null),
          },
          readKey,
          writeKey,
        });
        expect(res.phase).toBe("paused_retryable");
        expect(res.errorCode).toBe("SPACE_GUIDANCE_PATCH_FAILED");
        expect(res.errorMessage).toContain("guidanceDocId");
      } finally {
        spy.mockRestore();
      }
    } finally {
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("4.2c-1: remaps spc_local_inbox via whoami/spaces fallback, skips archiving canonical inbox, and creates a server space when absent", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-42c1-inbox-"));
    const fx = await openTempVaultFixture(tmpDir);
    const openStoreMod = await import("../storage/first-bind-migration-store.ts");
    const bunTest = await import("bun:test");
    try {
      await fx.writer.upsertSpace({
        id: SYNC_LOCAL_INBOX_SPACE_ID,
        slug: "inbox",
        name: "Inbox",
      });
      await patchStoredEntityData(fx.handle, "space", SYNC_LOCAL_INBOX_SPACE_ID, {
        archivedAt: "2026-12-01T00:00:00.000Z",
      });
      await fx.writer.upsertDocument({
        id: "doc_inb",
        spaceId: SYNC_LOCAL_INBOX_SPACE_ID,
        kind: "article",
        title: "Inbox Doc",
        properties: { originSpaceId: SYNC_LOCAL_INBOX_SPACE_ID },
      });
      await fx.writer.upsertProject({
        id: "prj_inb",
        spaceId: SYNC_LOCAL_INBOX_SPACE_ID,
        name: "Inbox Project",
      });
      await fx.writer.upsertTask({
        id: "tsk_inb",
        spaceId: SYNC_LOCAL_INBOX_SPACE_ID,
        projectId: "prj_inb",
        title: "Inbox Task",
      });
      await insertStoredEntity(fx.handle, {
        entityType: "custom:note",
        entityId: "cus_inb",
        spaceId: SYNC_LOCAL_INBOX_SPACE_ID,
        data: { title: "Custom", data: { refSpace: SYNC_LOCAL_INBOX_SPACE_ID } },
      });
      await fx.writer.upsertEntityLink({
        id: "lnk_inb",
        srcType: CORE_ENTITY_TYPES.byKey.Space,
        srcId: SYNC_LOCAL_INBOX_SPACE_ID,
        srcSpaceId: SYNC_LOCAL_INBOX_SPACE_ID,
        dstType: CORE_ENTITY_TYPES.byKey.Document,
        dstId: "doc_inb",
        dstSpaceId: SYNC_LOCAL_INBOX_SPACE_ID,
        relationKind: "relates_to",
      });

      // 1) Remaps via GET /api/v1/spaces?includeArchived=true fallback (whoami lacks inbox)
      const calls1: string[] = [];
      const createdPayloads1: Array<{ path: string; body: Record<string, unknown> | null }> = [];
      const mig1 = await openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const sp1 = bunTest.spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(mig1);
      const res1 = await executeFirstBindMigrationAdapter("start", {
        runId: "run_inb_fallback",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: fx.vaultId,
        sourceHandle: fx.handle,
        blobs: fx.blobs,
        fetchImpl: makeMockFetch((url, method, body) => {
          calls1.push(`${method} ${url.pathname}${url.search}`);
          if (method === "POST") createdPayloads1.push({ path: url.pathname, body });
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(EMPTY_PREFLIGHT));
          if (url.pathname === "/api/v1/spaces" && method === "GET") {
            return new Response(
              JSON.stringify({
                spaces: [null, { id: 123 }, { id: "spc_remote_inbox", slug: "inbox" }],
              }),
            );
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ document: { id: "doc_ri" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ project: { id: "prj_ri" } }), { status: 201 });
          if (method === "GET" && url.pathname === "/api/v1/workflow-states") return new Response(JSON.stringify({ states: [{ id: "wst_u", name: "Todo", category: "unstarted" }] }));
          if (method === "POST" && url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ task: { id: "tsk_ri" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ object: { id: "cus_ri" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ link: { id: "lnk_ri" } }), { status: 201 });
          if (url.pathname === "/api/v1/documents" && method === "GET") return new Response(JSON.stringify({ documents: [], total: 1 }));
          if (url.pathname === "/api/v1/projects" && method === "GET") return new Response(JSON.stringify({ projects: [], total: 1 }));
          if (url.pathname === "/api/v1/tasks" && method === "GET") return new Response(JSON.stringify({ tasks: [], total: 1 }));
          if (url.pathname === "/api/v1/objects" && method === "GET") return new Response(JSON.stringify({ objects: [{ id: "cus_ri" }], total: 1 }));
          if (url.pathname === "/api/v1/entity-links" && method === "GET") return new Response(JSON.stringify({ links: [{ id: "lnk_ri" }], total: 1 }));
          if (url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachments: [] }));
          return new Response("{}");
        }),
        backupStorage: NOOP_BACKUP,
        readKey: fx.readKey,
        writeKey: fx.writeKey,
      });
      sp1.mockRestore();
      expect(res1.phase).toBe("completed");
      expect(calls1).not.toContain("POST /api/v1/spaces");
      expect(calls1).not.toContain("POST /api/v1/spaces/spc_remote_inbox/archive");
      expect(calls1).toContain("GET /api/v1/spaces?includeArchived=true");
      expect(createdPayloads1.find((p) => p.path === "/api/v1/documents")?.body?.["spaceId"]).toBe("spc_remote_inbox");
      expect(createdPayloads1.find((p) => p.path === "/api/v1/documents")?.body?.["properties"]).toEqual({ originSpaceId: "spc_remote_inbox" });
      expect(createdPayloads1.find((p) => p.path === "/api/v1/projects")?.body?.["spaceId"]).toBe("spc_remote_inbox");
      expect(createdPayloads1.find((p) => p.path === "/api/v1/tasks")?.body?.["spaceId"]).toBe("spc_remote_inbox");
      expect(createdPayloads1.find((p) => p.path === "/api/v1/objects")?.body?.["data"]).toEqual({ refSpace: "spc_remote_inbox" });
      expect(createdPayloads1.find((p) => p.path === "/api/v1/entity-links")?.body?.["srcId"]).toBe("spc_remote_inbox");

      // 2) Remaps directly from whoami.visibleSpaces (spc_inbox) when no space row exists locally
      const tmpDir2 = mkdtempSync(join(tmpdir(), "inkade-42c1-inb-whoami-"));
      const fx2 = await openTempVaultFixture(tmpDir2);
      try {
        await fx2.writer.upsertDocument({
          id: "doc_only_inb",
          spaceId: SYNC_LOCAL_INBOX_SPACE_ID,
          kind: "article",
          title: "Doc Without Local Space Row",
        });
        const whoamiWithInbox = {
          ...SAMPLE_WHOAMI,
          visibleSpaces: [{ ...SAMPLE_WHOAMI.visibleSpaces[0]!, id: asSpaceId("spc_inbox"), slug: "inbox", name: "Inbox" }],
        };
        const captured2: { docBody: Record<string, unknown> | null; spacesGetCount: number } = {
          docBody: null,
          spacesGetCount: 0,
        };
        const mig2 = await openFirstBindMigrationStore(fx2.vaultId, { executor: fx2.makeExecutor(fx2.migDb) });
        const sp2 = bunTest.spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(mig2);
        const res2 = await executeFirstBindMigrationAdapter("start", {
          runId: "run_inb_whoami",
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", whoamiWithInbox),
          sourceVaultId: fx2.vaultId,
          sourceHandle: fx2.handle,
          blobs: fx2.blobs,
          fetchImpl: makeMockFetch((url, method, body) => {
            if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(whoamiWithInbox));
            if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(EMPTY_PREFLIGHT));
            if (url.pathname === "/api/v1/spaces" && method === "GET") {
              captured2.spacesGetCount += 1;
              return new Response(JSON.stringify({ spaces: [{ id: "spc_inbox", slug: "inbox" }] }));
            }
            if (method === "POST" && url.pathname === "/api/v1/documents") {
              captured2.docBody = body;
              return new Response(JSON.stringify({ document: { id: "doc_w1" } }), { status: 201 });
            }
            if (url.pathname === "/api/v1/documents" && method === "GET") return new Response(JSON.stringify({ documents: [], total: 1 }));
            if (url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ projects: [], total: 0 }));
            if (url.pathname === "/api/v1/tasks") return new Response(JSON.stringify({ tasks: [], total: 0 }));
            if (url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ objects: [], nextCursor: null }));
            if (url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ links: [] }));
            if (url.pathname === "/api/v1/attachments") return new Response(JSON.stringify({ attachments: [] }));
            return new Response("{}");
          }),
          backupStorage: NOOP_BACKUP,
          readKey: fx2.readKey,
          writeKey: fx2.writeKey,
        });
        sp2.mockRestore();
        expect(res2.phase).toBe("completed");
        expect(captured2.docBody?.["spaceId"]).toBe("spc_inbox");
        // Only the readback GET /api/v1/spaces occurred — no extra lookup GET.
        expect(captured2.spacesGetCount).toBe(1);
      } finally {
        await fx2.close();
        rmSync(tmpDir2, { recursive: true, force: true });
      }
    } finally {
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("4.2c-1: handles Daily redirected/409 fallback, non-daily 409 fail-closed, assignedFields reconciliation, scoped workflow state mapping, and referencedAttachmentIds dedup", async () => {
    // Pure helper unit assertions
    expect(extractDocumentCommitId({ status: "redirected", canonicalEntityId: "doc_canon_1" }, "doc_loc")).toBe("doc_canon_1");
    expect(extractDocumentCommitId({ canonicalDocumentId: "doc_canon_2" }, "doc_loc")).toBe("doc_canon_2");
    expect(extractTaskAssignedFields({ assignedFields: { sequenceNumber: 42, taskKey: "PRJ-42" } })).toEqual({ sequenceNumber: 42, taskKey: "PRJ-42" });
    expect(extractTaskAssignedFields({ task: { id: "tsk_1", sequenceNumber: 7, taskKey: "INB-7" } })).toEqual({ sequenceNumber: 7, taskKey: "INB-7" });
    expect(extractTaskAssignedFields({ task: { id: "tsk_1" } })).toBeNull();

    const scopedStates = [
      { id: "wst_ws" as const, name: "Backlog", category: "unstarted" as const, scopeType: "workspace", scopeId: null },
      { id: "wst_sp" as const, name: "Space Todo", category: "unstarted" as const, scopeType: "space", scopeId: "spc_r" },
      { id: "wst_pr" as const, name: "Project Todo", category: "unstarted" as const, scopeType: "project", scopeId: "prj_r" },
      { id: "wst_other_proj" as const, name: "Blocked", category: "started" as const, scopeType: "project", scopeId: "prj_other" },
      { id: "wst_other_space" as const, name: "Reviewing", category: "started" as const, scopeType: "space", scopeId: "spc_other" },
      { id: "wst_tri" as const, name: "Triage", category: "triage" as const },
      { id: "wst_ip" as const, name: "Doing", category: "started" as const },
      { id: "wst_done" as const, name: "Done", category: "completed" as const },
      { id: "wst_can" as const, name: "Canceled", category: "canceled" as const },
    ] as unknown as Parameters<typeof resolveMigrationWorkflowState>[0];
    expect(resolveMigrationWorkflowState(scopedStates, "todo", undefined, undefined, { spaceId: "spc_r", projectId: "prj_r" })?.id).toBe("wst_pr" as never);
    expect(resolveMigrationWorkflowState(scopedStates, "todo", undefined, undefined, { spaceId: "spc_r" })?.id).toBe("wst_sp" as never);
    expect(resolveMigrationWorkflowState(scopedStates, "triage", undefined, undefined)?.id).toBe("wst_tri" as never);
    expect(resolveMigrationWorkflowState(scopedStates, "in-progress", undefined, undefined)?.id).toBe("wst_ip" as never);
    expect(resolveMigrationWorkflowState(scopedStates, "complete", undefined, undefined)?.id).toBe("wst_done" as never);
    expect(resolveMigrationWorkflowState(scopedStates, "cancelled", undefined, undefined)?.id).toBe("wst_can" as never);
    expect(resolveMigrationWorkflowState(scopedStates, "in_review", undefined, undefined)).toBeUndefined();
    // Review #10 P1-4: Foreign project/space workflow states must NEVER cross-bind by name or id.
    expect(resolveMigrationWorkflowState(scopedStates, "Blocked", undefined, undefined, { spaceId: "spc_r", projectId: "prj_r" })).toBeUndefined();
    expect(resolveMigrationWorkflowState(scopedStates, "wst_other_proj", undefined, undefined, { spaceId: "spc_r", projectId: "prj_r" })).toBeUndefined();
    expect(resolveMigrationWorkflowState(scopedStates, "Reviewing", undefined, undefined, { spaceId: "spc_r", projectId: "prj_r" })).toBeUndefined();
    expect(resolveMigrationWorkflowState(scopedStates, "Blocked", undefined, undefined, { spaceId: "spc_r", projectId: "prj_other" })?.id).toBe("wst_other_proj" as never);

    // Mirror cycle detection in topological sort
    expect(() =>
      sortEntitiesTopologically([
        {
          key: "outline_node:a",
          entityType: "outline_node",
          entityId: "a",
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "document",
          scopeRootId: "doc_1",
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-01-01T00:00:00.000Z",
          data: { documentId: "doc_1", mirrorOfNodeId: "b" },
        },
        {
          key: "outline_node:b",
          entityType: "outline_node",
          entityId: "b",
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "document",
          scopeRootId: "doc_1",
          syncSeq: 2,
          version: 1,
          updatedAt: "2026-01-01T00:00:00.000Z",
          data: { documentId: "doc_1", mirrorOfNodeId: "a" },
        },
      ]),
    ).toThrow(/Cyclic parent dependency/);

    // Invalid embeddedEntity payload fails closed
    expect(() =>
      collectOutlineNodeDeferredPatches(
        [
          {
            key: "outline_node:n_bad",
            entityType: "outline_node",
            entityId: "n_bad",
            spaceId: asSpaceId("spc_1"),
            scopeRootType: "document",
            scopeRootId: "doc_1",
            syncSeq: 1,
            version: 1,
            updatedAt: "2026-01-01T00:00:00.000Z",
            data: { embeddedEntity: { entityType: "task" } },
          },
        ],
        new Map([["outline_node:n_bad", "n_rem"]]),
      ),
    ).toThrow(/invalid embeddedEntity/);

    // Full adapter run covering Daily redirect + 409 fallback, assignedFields, scoped workflow states,
    // referencedAttachmentIds mutual dedup, outline patches, project tags, attestOwner, and resume idempotency
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-42c1-full-"));
    const fx = await openTempVaultFixture(tmpDir);
    const openStoreMod = await import("../storage/first-bind-migration-store.ts");
    const bunTest = await import("bun:test");
    try {
      await fx.writer.upsertSpace({ id: "spc_d", slug: "d", name: "D" });
      await fx.writer.upsertDocument({
        id: "doc_att_standalone",
        spaceId: "spc_d",
        kind: "article",
        title: "Attested",
        contentMarkdown: "See ![hit](/api/v1/attachments/att_inline_hit/download) and ![miss](/api/v1/attachments/att_inline_miss/download)",
      });
      await patchStoredEntityData(fx.handle, "document", "doc_att_standalone", {
        ownerAttestedAt: "2026-12-01T00:00:00.000Z",
        referencedAttachmentIds: ["att_dup", "att_ref_only", "att_ref_only"],
      });
      await fx.writer.upsertDocument({
        id: "doc_daily_redir",
        spaceId: "spc_d",
        kind: "outline",
        title: "Daily 20",
        dailyDate: "2026-12-20",
      });
      await fx.writer.upsertDocument({
        id: "doc_daily_409",
        spaceId: "spc_d",
        kind: "outline",
        title: "Daily 21",
        dailyDate: "2026-12-21",
      });
      await fx.writer.patchOutlineNodes("doc_daily_409", [
        {
          op: "upsert",
          node: {
            id: "nod_d1",
            orderKey: "a0",
            contentMarkdown: "Rolled",
            collapsed: true,
            rolledOverToDocId: "doc_daily_redir",
            embeddedEntity: { entityType: "task", entityId: "tsk_seq" },
          },
        },
      ]);
      await fx.writer.upsertProject({ id: "prj_d", spaceId: "spc_d", name: "Proj D", tags: ["t1", "t2"] });
      await patchStoredEntityData(fx.handle, "project", "prj_d", { guidanceDocId: "doc_att_standalone" });
      await fx.writer.upsertTask({ id: "tsk_seq", spaceId: "spc_d", projectId: "prj_d", title: "Seq Task", statusId: "todo" });

      await fx.blobs.putBlob({ attachmentId: "att_inline_hit", documentId: "doc_att_standalone", filename: "hit.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("hit") });
      await fx.blobs.putBlob({ attachmentId: "att_inline_miss", documentId: "doc_att_standalone", filename: "miss.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("miss") });
      await fx.blobs.putBlob({ attachmentId: "att_dup", documentId: "doc_att_standalone", filename: "dup.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("dup") });
      await fx.blobs.putBlob({ attachmentId: "att_ref_only", documentId: null, filename: "ref.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("ref") });

      const bindCalls: string[] = [];
      const serverBoundDocAtts = new Set<string>(["att_r_hit"]);
      const events: string[] = [];
      const assignedEvents: Array<{ localTaskId: string; remoteTaskId: string; sequenceNumber: number | null; taskKey: string | null }> = [];
      const observed: {
        daily409NodesParent: string | null;
        outlinePatchBody: Record<string, unknown> | null;
        taskCreateStatusId: unknown;
      } = { daily409NodesParent: null, outlinePatchBody: null, taskCreateStatusId: null };
      let failOutlinePatchOnce = true;
      const mig = await openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const sp = bunTest.spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValue(mig);
      try {
        const opts = {
          runId: "run_42c1_full",
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: fx.vaultId,
          sourceHandle: fx.handle,
          blobs: fx.blobs,
          fetchImpl: makeMockFetch((url, method, body) => {
            events.push(`${method} ${url.pathname}`);
            if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
            if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(EMPTY_PREFLIGHT));
            if (method === "POST" && url.pathname === "/api/v1/attachments") {
              const fn = typeof body?.["filename"] === "string" ? body["filename"] : "";
              const id = `att_r_${fn.replace(".txt", "")}`;
              return new Response(JSON.stringify({ attachment: { id } }), { status: 201 });
            }
            if (method === "GET" && url.pathname === "/api/v1/attachments" && url.searchParams.has("entityId")) {
              return new Response(
                JSON.stringify({ attachments: [...serverBoundDocAtts].map((id) => ({ id })) }),
              );
            }
            if (method === "POST" && url.pathname.endsWith("/bind")) {
              bindCalls.push(url.pathname);
              const attId = url.pathname.split("/")[4];
              if (attId) serverBoundDocAtts.add(attId);
              return new Response(JSON.stringify({ binding: { id: "eb" } }));
            }
            if (method === "POST" && url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ space: { id: "spc_rd" } }), { status: 201 });
            if (method === "POST" && url.pathname === "/api/v1/documents") {
              if (body?.["dailyDate"] === "2026-12-20") return new Response(JSON.stringify({ status: "redirected", canonicalEntityId: "doc_canon_20" }), { status: 200 });
              if (body?.["dailyDate"] === "2026-12-21") return new Response(JSON.stringify({ error: { code: "CONFLICT", message: "exists" } }), { status: 409 });
              return new Response(JSON.stringify({ document: { id: "doc_r_att" } }), { status: 201 });
            }
            if (method === "GET" && url.pathname === "/api/v1/documents/daily/2026-12-21") {
              return new Response(JSON.stringify({ document: { id: "doc_canon_21" } }));
            }
            if (method === "POST" && url.pathname === "/api/v1/outline-nodes") {
              observed.daily409NodesParent = typeof body?.["documentId"] === "string" ? body["documentId"] : "";
              expect(body?.["collapsed"]).toBe(true);
              return new Response(JSON.stringify({ node: { id: "nod_rd1" } }), { status: 201 });
            }
            if (method === "PATCH" && url.pathname === "/api/v1/outline-nodes/nod_rd1") {
              if (failOutlinePatchOnce) {
                failOutlinePatchOnce = false;
                return new Response(JSON.stringify({ error: { code: "INTERNAL", message: "retry" } }), { status: 500 });
              }
              observed.outlinePatchBody = body;
              return new Response(JSON.stringify({ node: { id: "nod_rd1" } }));
            }
            if (method === "POST" && url.pathname === "/api/v1/projects") return new Response(JSON.stringify({ project: { id: "prj_rd" } }), { status: 201 });
            if (method === "PUT" && url.pathname === "/api/v1/entity-tags/replace") return new Response(JSON.stringify({ tags: [] }));
            if (method === "POST" && url.pathname === "/api/v1/documents/doc_r_att/attest") return new Response(JSON.stringify({ document: { id: "doc_r_att" } }));
            if (method === "PATCH" && url.pathname === "/api/v1/projects/prj_rd") return new Response(JSON.stringify({ project: { id: "prj_rd" } }));
            if (method === "GET" && url.pathname === "/api/v1/workflow-states") {
              return new Response(
                JSON.stringify({
                  states: [
                    { id: "wst_ws", name: "Todo", category: "unstarted", scopeType: "workspace", scopeId: null },
                    { id: "wst_prj_todo", name: "Todo", category: "unstarted", scopeType: "project", scopeId: "prj_rd" },
                  ],
                }),
              );
            }
            if (method === "POST" && url.pathname === "/api/v1/tasks") {
              observed.taskCreateStatusId = body?.["statusId"];
              return new Response(JSON.stringify({ task: { id: "tsk_rd" }, assignedFields: { sequenceNumber: 19, taskKey: "PRJD-19" } }), { status: 201 });
            }
            if (url.pathname === "/api/v1/documents/doc_canon_21/nodes") return new Response(JSON.stringify({ nodes: [{ id: "nod_rd1" }] }));
            if (url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ spaces: [{ id: "spc_rd" }] }));
            if (url.pathname === "/api/v1/documents" && method === "GET") return new Response(JSON.stringify({ documents: [], total: 3 }));
            if (url.pathname === "/api/v1/projects" && method === "GET") return new Response(JSON.stringify({ projects: [], total: 1 }));
            if (url.pathname === "/api/v1/tasks" && method === "GET") return new Response(JSON.stringify({ tasks: [], total: 1 }));
            if (url.pathname === "/api/v1/objects") return new Response(JSON.stringify({ objects: [], nextCursor: null }));
            if (url.pathname === "/api/v1/entity-links") return new Response(JSON.stringify({ links: [] }));
            if (url.pathname === "/api/v1/attachments" && method === "GET") {
              return new Response(JSON.stringify({ attachments: [{ id: "att_r_hit" }, { id: "att_r_miss" }, { id: "att_r_dup" }, { id: "att_r_ref" }] }));
            }
            return new Response("{}");
          }),
          backupStorage: NOOP_BACKUP,
          readKey: fx.readKey,
          writeKey: fx.writeKey,
          onTaskAssignedFields: (entry: { readonly localTaskId: string; readonly remoteTaskId: string; readonly sequenceNumber: number | null; readonly taskKey: string | null }) => assignedEvents.push(entry),
        };
        const first = await executeFirstBindMigrationAdapter("start", opts);
        expect(first.phase).toBe("paused_retryable");
        expect(first.errorCode).toBe("OUTLINE_NODE_PATCH_FAILED");

        const resumed = await executeFirstBindMigrationAdapter("resume", opts);
        expect({ phase: resumed.phase, errorCode: resumed.errorCode, errorMessage: resumed.errorMessage }).toEqual({ phase: "completed", errorCode: undefined, errorMessage: undefined });
        expect(observed.daily409NodesParent).toBe("doc_canon_21");
        expect(observed.taskCreateStatusId).toBe("wst_prj_todo");
        expect(observed.outlinePatchBody).toEqual({
          rolledOverToDocId: "doc_canon_20",
          embeddedEntity: { entityType: "task", entityId: "tsk_rd" },
        });
        expect(assignedEvents).toEqual([{ localTaskId: "tsk_seq", remoteTaskId: "tsk_rd", sequenceNumber: 19, taskKey: "PRJD-19" }]);
        expect(readAssignedTaskFields("run_42c1_full", fx.readKey)).toEqual({
          tsk_seq: { sequenceNumber: 19, taskKey: "PRJD-19" },
        });
        // att_r_hit was already bound inline -> NOT POSTed; att_r_miss, att_r_dup, att_r_ref each POSTed strictly once!
        expect(bindCalls.sort()).toEqual([
          "/api/v1/attachments/att_r_dup/bind",
          "/api/v1/attachments/att_r_miss/bind",
          "/api/v1/attachments/att_r_ref/bind",
        ]);
        expect(events).toContain("PUT /api/v1/entity-tags/replace");
        expect(events).toContain("POST /api/v1/documents/doc_r_att/attest");
        expect(events.indexOf("POST /api/v1/documents/doc_r_att/attest")).toBeLessThan(events.indexOf("PATCH /api/v1/projects/prj_rd"));
      } finally {
        sp.mockRestore();
      }
    } finally {
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("4.2c-1 negative: non-daily 409 propagates without /daily/ lookup and unmapped task statusId fails closed", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-42c1-neg-"));
    const fx = await openTempVaultFixture(tmpDir);
    const openStoreMod = await import("../storage/first-bind-migration-store.ts");
    const bunTest = await import("bun:test");
    try {
      await fx.writer.upsertSpace({ id: "spc_n", slug: "n", name: "N" });
      await fx.writer.upsertDocument({ id: "doc_n", spaceId: "spc_n", kind: "article", title: "Slug Conflict" });
      let dailyCalled = false;
      const mig1 = await openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const sp1 = bunTest.spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(mig1);
      const conflictRes = await executeFirstBindMigrationAdapter("start", {
        runId: "run_42c1_409",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: fx.vaultId,
        sourceHandle: fx.handle,
        blobs: fx.blobs,
        fetchImpl: makeMockFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(EMPTY_PREFLIGHT));
          if (method === "POST" && url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ space: { id: "spc_rn" } }), { status: 201 });
          if (url.pathname.startsWith("/api/v1/documents/daily/")) dailyCalled = true;
          if (method === "POST" && url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ error: { code: "CONFLICT", message: "slug exists" } }), { status: 409 });
          return new Response("{}");
        }),
        backupStorage: NOOP_BACKUP,
        readKey: fx.readKey,
        writeKey: fx.writeKey,
      });
      sp1.mockRestore();
      expect(conflictRes.errorCode).toBe("CONFLICT");
      expect(dailyCalled).toBe(false);

      // Unmapped task statusId fails closed with UNMAPPED_WORKFLOW_STATE
      fx.handle.setFrozen(false);
      await fx.writer.upsertTask({ id: "tsk_bad_st", spaceId: "spc_n", title: "Bad Status", statusId: "in_review" });
      const mig2 = await openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const sp2 = bunTest.spyOn(openStoreMod, "openFirstBindMigrationStore").mockResolvedValueOnce(mig2);
      const wfRes = await executeFirstBindMigrationAdapter("start", {
        runId: "run_42c1_wf",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: fx.vaultId,
        sourceHandle: fx.handle,
        blobs: fx.blobs,
        fetchImpl: makeMockFetch((url, method) => {
          if (url.pathname === "/api/v1/whoami") return new Response(JSON.stringify(SAMPLE_WHOAMI));
          if (url.pathname === "/api/v1/migration/target-preflight") return new Response(JSON.stringify(EMPTY_PREFLIGHT));
          if (method === "POST" && url.pathname === "/api/v1/spaces") return new Response(JSON.stringify({ space: { id: "spc_rn2" } }), { status: 201 });
          if (method === "POST" && url.pathname === "/api/v1/documents") return new Response(JSON.stringify({ document: { id: "doc_rn2" } }), { status: 201 });
          if (url.pathname === "/api/v1/workflow-states") return new Response(JSON.stringify({ states: [{ id: "wst_u", name: "Todo", category: "unstarted" }] }));
          return new Response("{}");
        }),
        backupStorage: NOOP_BACKUP,
        readKey: fx.readKey,
        writeKey: fx.writeKey,
      });
      sp2.mockRestore();
      expect(wfRes.errorCode).toBe("UNMAPPED_WORKFLOW_STATE");
    } finally {
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
