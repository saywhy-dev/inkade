import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORE_ENTITY_TYPES, asSpaceId } from "@inkade/core";
import { SYNC_LOCAL_INBOX_SPACE_ID } from "@inkade/core/pure";
import * as migStoreModule from "../storage/first-bind-migration-store.ts";
import {
  buildMigrationBindingTuple,
  executeFirstBindMigrationAdapter,
  readAssignedTaskFields,
} from "./first-bind-migration-adapter.ts";
import { resolveMigrationWorkflowState, sortEntitiesTopologically } from "./first-bind-migration-helpers.ts";
import {
  collectDeferredGuidancePlan,
  collectOutlineNodeDeferredPatches,
  extractDocumentCommitId,
  extractTaskAssignedFields,
} from "./first-bind-migration-payloads.ts";
import {
  createSyncV4MockFetch,
  insertStoredEntity,
  openTempVaultFixture,
  patchStoredEntityData,
  SAMPLE_WHOAMI,
} from "./first-bind-migration-test-helpers.ts";

const NOOP_BACKUP = { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) };

describe("first-bind-migration-adapter C2 diagnostics", () => {
  test("records explicit diagnostic when space guidanceDocId patch fails", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-c2-guidance-fail-"));
    const fx = await openTempVaultFixture(tmpDir);
    try {
      await fx.writer.upsertSpace({ id: "spc_g", slug: "space-g", name: "Space G" });
      await patchStoredEntityData(fx.handle, "space", "spc_g", { guidanceDocId: "doc_g" });
      await fx.writer.upsertDocument({ id: "doc_g", spaceId: "spc_g", kind: "article", title: "Guide", contentMarkdown: "Body" });
      const { fetchImpl } = createSyncV4MockFetch({
        onRequest: (url, method) => {
          if (method === "PATCH" && url.pathname.startsWith("/api/v1/spaces/")) {
            return new Response(JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }), { status: 500 });
          }
          return null;
        },
      });
      const migStore = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const spy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
      try {
        const res = await executeFirstBindMigrationAdapter("start", {
          runId: "run_c2_guidance_fail", baseUrl: "https://inkade.example.com", authHeaders: { Authorization: "Bearer tok_mig_1" },
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs, fetchImpl,
          backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey,
        });
        expect(res.phase).toBe("paused_retryable");
        expect(res.errorCode).toBe("SPACE_GUIDANCE_PATCH_FAILED");
        expect(res.errorMessage).toContain("guidanceDocId");
      } finally {
        spy.mockRestore();
      }
    } finally {
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("4.2c-1: remaps spc_local_inbox via whoami/spaces fallback and skips archiving canonical inbox", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-42c1-inbox-"));
    const fx = await openTempVaultFixture(tmpDir);
    try {
      await fx.writer.upsertSpace({ id: SYNC_LOCAL_INBOX_SPACE_ID, slug: "inbox", name: "Inbox" });
      await patchStoredEntityData(fx.handle, "space", SYNC_LOCAL_INBOX_SPACE_ID, { archivedAt: "2026-12-01T00:00:00.000Z" });
      await fx.writer.upsertDocument({ id: "doc_inb", spaceId: SYNC_LOCAL_INBOX_SPACE_ID, kind: "article", title: "Inbox Doc", properties: { originSpaceId: SYNC_LOCAL_INBOX_SPACE_ID } });
      await fx.writer.upsertProject({ id: "prj_inb", spaceId: SYNC_LOCAL_INBOX_SPACE_ID, name: "Inbox Project" });
      await fx.writer.upsertTask({ id: "tsk_inb", spaceId: SYNC_LOCAL_INBOX_SPACE_ID, projectId: "prj_inb", title: "Inbox Task" });
      await insertStoredEntity(fx.handle, { entityType: "custom:note", entityId: "cus_inb", spaceId: SYNC_LOCAL_INBOX_SPACE_ID, data: { title: "Custom", data: { refSpace: SYNC_LOCAL_INBOX_SPACE_ID } } });
      await fx.writer.upsertEntityLink({
        id: "lnk_inb", srcType: CORE_ENTITY_TYPES.byKey.Space, srcId: SYNC_LOCAL_INBOX_SPACE_ID, srcSpaceId: SYNC_LOCAL_INBOX_SPACE_ID,
        dstType: CORE_ENTITY_TYPES.byKey.Document, dstId: "doc_inb", dstSpaceId: SYNC_LOCAL_INBOX_SPACE_ID, relationKind: "relates_to",
      });

      const { fetchImpl, state } = createSyncV4MockFetch({
        spaces: [{ id: "spc_remote_inbox", slug: "inbox" }],
        initialRemoteEntities: [{ entityType: "space", entityId: "spc_remote_inbox", data: { slug: "inbox" } }],
      });
      const mig1 = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const sp1 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(mig1);
      const res1 = await executeFirstBindMigrationAdapter("start", {
        runId: "run_inb_fallback", baseUrl: "https://inkade.example.com", authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs, fetchImpl,
        backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey,
      });
      sp1.mockRestore();
      expect(res1.phase).toBe("completed");
      expect(state.pushedOps.some((e) => e.op.op === "object.upsert" && e.op.entityType === "space")).toBe(false);
      expect(state.pushedOps.some((e) => e.op.op === "object.lifecycle" && e.op.entityType === "space")).toBe(false);
      const docOp = state.pushedOps.find((e) => e.op.op === "object.upsert" && e.op.entityType === "document");
      expect(docOp?.op.op === "object.upsert" && (docOp.op.payload as unknown as Record<string, unknown>)["spaceId"]).toBe("spc_remote_inbox");
      expect(docOp?.op.op === "object.upsert" && (docOp.op.payload as unknown as Record<string, unknown>)["properties"]).toEqual({ originSpaceId: "spc_remote_inbox" });
      const lnkOp = state.pushedOps.find((e) => e.op.op === "relation.mutate" && e.op.relation === "entity_link");
      expect(lnkOp?.op.op === "relation.mutate" && lnkOp.op.relation === "entity_link" && lnkOp.op.action === "create" && lnkOp.op.input.srcId).toBe("spc_remote_inbox");

      // Remaps directly from whoami.visibleSpaces (spc_inbox) with zero extra GET /api/v1/spaces.
      const tmpDir2 = mkdtempSync(join(tmpdir(), "inkade-42c1-inb-whoami-"));
      const fx2 = await openTempVaultFixture(tmpDir2);
      try {
        await fx2.writer.upsertDocument({ id: "doc_only_inb", spaceId: SYNC_LOCAL_INBOX_SPACE_ID, kind: "article", title: "Doc Without Local Space Row" });
        const whoamiWithInbox = { ...SAMPLE_WHOAMI, visibleSpaces: [{ ...SAMPLE_WHOAMI.visibleSpaces[0]!, id: asSpaceId("spc_inbox"), slug: "inbox", name: "Inbox" }] };
        const mock2 = createSyncV4MockFetch({ whoami: whoamiWithInbox, initialRemoteEntities: [{ entityType: "space", entityId: "spc_inbox", data: { slug: "inbox" } }] });
        const mig2 = await migStoreModule.openFirstBindMigrationStore(fx2.vaultId, { executor: fx2.makeExecutor(fx2.migDb) });
        const sp2 = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(mig2);
        const res2 = await executeFirstBindMigrationAdapter("start", {
          runId: "run_inb_whoami", baseUrl: "https://inkade.example.com", authHeaders: {},
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", whoamiWithInbox),
          sourceVaultId: fx2.vaultId, sourceHandle: fx2.handle, blobs: fx2.blobs, fetchImpl: mock2.fetchImpl,
          backupStorage: NOOP_BACKUP, readKey: fx2.readKey, writeKey: fx2.writeKey,
        });
        sp2.mockRestore();
        expect(res2.phase).toBe("completed");
        expect(mock2.state.calls.filter((c) => c.startsWith("GET /api/v1/spaces"))).toEqual([]);
        const dOp2 = mock2.state.pushedOps.find((e) => e.op.op === "object.upsert" && e.op.entityType === "document");
        expect(dOp2?.op.op === "object.upsert" && (dOp2.op.payload as unknown as Record<string, unknown>)["spaceId"]).toBe("spc_inbox");
      } finally {
        await fx2.close();
        rmSync(tmpDir2, { recursive: true, force: true });
      }
    } finally {
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("4.2c-1: handles Daily redirect propagation, assignedFields, scoped workflow states, attest eligibility, tags, and referencedAttachmentIds dedup", async () => {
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
      { id: "wst_done" as const, name: "Done", category: "completed" as const },
    ] as unknown as Parameters<typeof resolveMigrationWorkflowState>[0];
    expect(resolveMigrationWorkflowState(scopedStates, "todo", undefined, undefined, { spaceId: "spc_r", projectId: "prj_r" })?.id).toBe("wst_pr" as never);
    expect(resolveMigrationWorkflowState(scopedStates, "Blocked", undefined, undefined, { spaceId: "spc_r", projectId: "prj_r" })).toBeUndefined();
    expect(resolveMigrationWorkflowState(scopedStates, "wst_other_proj", undefined, undefined, { spaceId: "spc_r", projectId: "prj_r" })).toBeUndefined();
    expect(resolveMigrationWorkflowState(scopedStates, "Reviewing", undefined, undefined, { spaceId: "spc_r", projectId: "prj_r" })).toBeUndefined();

    // Mirror cycle detection via @inkade/migration-core
    expect(() =>
      sortEntitiesTopologically([
        { key: "outline_node:a", entityType: "outline_node", entityId: "a", spaceId: asSpaceId("spc_1"), scopeRootType: "document", scopeRootId: "doc_1", syncSeq: 1, version: 1, updatedAt: "2026-01-01T00:00:00.000Z", data: { documentId: "doc_1", mirrorOfNodeId: "b" } },
        { key: "outline_node:b", entityType: "outline_node", entityId: "b", spaceId: asSpaceId("spc_1"), scopeRootType: "document", scopeRootId: "doc_1", syncSeq: 2, version: 1, updatedAt: "2026-01-01T00:00:00.000Z", data: { documentId: "doc_1", mirrorOfNodeId: "a" } },
      ]),
    ).toThrow(/Cyclic parent dependency/);

    // Invalid embeddedEntity payload fails closed
    expect(() =>
      collectOutlineNodeDeferredPatches(
        [{ key: "outline_node:n_bad", entityType: "outline_node", entityId: "n_bad", spaceId: asSpaceId("spc_1"), scopeRootType: "document", scopeRootId: "doc_1", syncSeq: 1, version: 1, updatedAt: "2026-01-01T00:00:00.000Z", data: { embeddedEntity: { entityType: "task" } } }],
        new Map([["outline_node:n_bad", "n_rem"], ["document:doc_1", "doc_rem"]]),
      ),
    ).toThrow(/invalid embeddedEntity/);

    // Attest eligibility strictly requires kind=article && visibility=user && trashedAt=null
    const gPlan = collectDeferredGuidancePlan(
      [
        { key: "document:d_ok", entityType: "document", entityId: "d_ok", spaceId: asSpaceId("spc_1"), scopeRootType: "document", scopeRootId: "d_ok", syncSeq: 1, version: 1, updatedAt: "2026-01-01T00:00:00.000Z", data: { kind: "article", visibility: "user", ownerAttestedAt: "2026-01-01T00:00:00.000Z" } },
        { key: "document:d_hid", entityType: "document", entityId: "d_hid", spaceId: asSpaceId("spc_1"), scopeRootType: "document", scopeRootId: "d_hid", syncSeq: 2, version: 1, updatedAt: "2026-01-01T00:00:00.000Z", data: { kind: "article", visibility: "system_hidden", ownerAttestedAt: "2026-01-01T00:00:00.000Z" } },
        { key: "document:d_tr", entityType: "document", entityId: "d_tr", spaceId: asSpaceId("spc_1"), scopeRootType: "document", scopeRootId: "d_tr", syncSeq: 3, version: 1, updatedAt: "2026-01-01T00:00:00.000Z", data: { kind: "article", visibility: "user", trashedAt: "2026-01-02T00:00:00.000Z", ownerAttestedAt: "2026-01-01T00:00:00.000Z" } },
      ],
      new Map([["document:d_ok", "r_ok"], ["document:d_hid", "r_hid"], ["document:d_tr", "r_tr"]]),
    );
    expect(gPlan.docTargetsToAttest).toEqual([{ localId: "d_ok", remoteId: "r_ok" }]);

    // Full Sync V4 Push run: Daily redirect -> outline node targets canonical ID, deferred patch retry, assignedFields, tags, attest before PATCH
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-42c1-full-"));
    const fx = await openTempVaultFixture(tmpDir);
    try {
      await fx.writer.upsertSpace({ id: "spc_d", slug: "d", name: "D" });
      await fx.writer.upsertDocument({ id: "doc_att_standalone", spaceId: "spc_d", kind: "article", title: "Attested", contentMarkdown: "See ![hit](/api/v1/attachments/att_inline_hit/download)" });
      await patchStoredEntityData(fx.handle, "document", "doc_att_standalone", { ownerAttestedAt: "2026-12-01T00:00:00.000Z", referencedAttachmentIds: ["att_ref_only", "att_ref_only"] });
      await fx.writer.upsertDocument({ id: "doc_daily_redir", spaceId: "spc_d", kind: "outline", title: "Daily 20", dailyDate: "2026-12-20" });
      await fx.writer.patchOutlineNodes("doc_daily_redir", [{ op: "upsert", node: { id: "nod_d1", orderKey: "a0", contentMarkdown: "Rolled", collapsed: true, rolledOverToDocId: "doc_att_standalone", embeddedEntity: { entityType: "task", entityId: "tsk_seq" } } }]);
      await fx.writer.upsertProject({ id: "prj_d", spaceId: "spc_d", name: "Proj D", tags: ["t1", "t2"] });
      await patchStoredEntityData(fx.handle, "project", "prj_d", { guidanceDocId: "doc_att_standalone" });
      await fx.writer.upsertTask({ id: "tsk_seq", spaceId: "spc_d", projectId: "prj_d", title: "Seq Task", statusId: "todo" });
      await fx.blobs.putBlob({ attachmentId: "att_inline_hit", documentId: "doc_att_standalone", filename: "hit.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("hit") });
      await fx.blobs.putBlob({ attachmentId: "att_ref_only", documentId: null, filename: "ref.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("ref") });

      let failOutlineUpdateOnce = true;
      const assignedEvents: Array<{ localTaskId: string; remoteTaskId: string; sequenceNumber: number | null; taskKey: string | null }> = [];
      const { fetchImpl, state } = createSyncV4MockFetch({
        workflowStates: [{ id: "wst_ws", name: "Todo", category: "unstarted", scopeType: "workspace", scopeId: null }],
        onUploadAttachment: (body) => `att_r_${String(body["filename"]).replace(".txt", "")}`,
        onPushMutation: (env, st) => {
          if (env.op.op === "object.upsert" && env.op.entityType === "document" && (env.op.payload as unknown as Record<string, unknown>)["dailyDate"] === "2026-12-20") {
            st.entities.set("document:doc_canon_20", { entityType: "document", entityId: "doc_canon_20", data: { dailyDate: "2026-12-20" } });
            return { mutationId: env.mutationId, status: "redirected", canonicalEntityId: "doc_canon_20" };
          }
          if (env.op.op === "outline.batch" && env.op.operations[0]?.op === "update" && failOutlineUpdateOnce) {
            failOutlineUpdateOnce = false;
            return { mutationId: env.mutationId, status: "rejected", errorCode: "INTERNAL", errorMessage: "retry" };
          }
          if (env.op.op === "object.upsert" && env.op.entityType === "task") {
            st.entities.set(`task:${env.op.entityId}`, { entityType: "task", entityId: env.op.entityId, data: env.op.payload });
            return { mutationId: env.mutationId, status: "applied", canonicalEntityId: env.op.entityId, assignedFields: { sequenceNumber: 19, taskKey: "PRJD-19" } };
          }
          return null;
        },
      });
      const mig = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const sp = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(mig);
      try {
        const opts = {
          runId: "run_42c1_full", baseUrl: "https://inkade.example.com", authHeaders: {},
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs, fetchImpl,
          backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey,
          onTaskAssignedFields: (entry: { readonly localTaskId: string; readonly remoteTaskId: string; readonly sequenceNumber: number | null; readonly taskKey: string | null }) => assignedEvents.push(entry),
        };
        const first = await executeFirstBindMigrationAdapter("start", opts);
        expect(first.phase).toBe("paused_retryable");
        expect(first.errorCode).toBe("OUTLINE_NODE_PATCH_FAILED");
        const resumed = await executeFirstBindMigrationAdapter("resume", opts);
        expect({ phase: resumed.phase, errorCode: resumed.errorCode }).toEqual({ phase: "completed", errorCode: undefined });
        const outlineCreate = state.pushedOps.find((e) => e.op.op === "outline.batch" && e.op.operations[0]?.op === "create");
        expect(outlineCreate?.op.op === "outline.batch" ? String(outlineCreate.op.entityId) : "").toBe("doc_canon_20");
        expect(assignedEvents[0]?.taskKey).toBe("PRJD-19");
        expect(readAssignedTaskFields("run_42c1_full", fx.readKey)["tsk_seq"]).toEqual({ sequenceNumber: 19, taskKey: "PRJD-19" });
        // att_ref_only was deduped into object.upsert.referencedAttachmentIds as att_r_ref and already bound server-side,
        // so applyDeferredLifecycle must NOT emit a duplicate object_blob:bind.
        const attestedUpsert = state.pushedOps.find(
          (e) => e.op.op === "object.upsert" && e.op.entityType === "document" && (e.op.payload as unknown as Record<string, unknown>)["title"] === "Attested",
        );
        expect(attestedUpsert?.op.op === "object.upsert" && (attestedUpsert.op.payload as unknown as Record<string, unknown>)["referencedAttachmentIds"]).toEqual(["att_r_ref"]);
        const attestedRemoteId = attestedUpsert?.op.op === "object.upsert" ? attestedUpsert.op.entityId : "";
        expect(state.boundAtts.get(`document:${attestedRemoteId}`)?.has("att_r_ref")).toBe(true);
        const refBinds = state.pushedOps.filter((e) => e.op.op === "relation.mutate" && e.op.relation === "object_blob" && e.op.blobId === "att_r_ref");
        expect(refBinds).toHaveLength(0);
        expect(state.attestedDocIds).toHaveLength(1);
        expect(state.projectPatches).toHaveLength(1);
      } finally {
        sp.mockRestore();
      }
    } finally {
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("4.2c-1 negative: unmapped task statusId fails closed with UNMAPPED_WORKFLOW_STATE", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-42c1-neg-"));
    const fx = await openTempVaultFixture(tmpDir);
    try {
      await fx.writer.upsertSpace({ id: "spc_n", slug: "n", name: "N" });
      await fx.writer.upsertTask({ id: "tsk_bad_st", spaceId: "spc_n", title: "Bad Status", statusId: "in_review" });
      const { fetchImpl } = createSyncV4MockFetch({ workflowStates: [{ id: "wst_u", name: "Todo", category: "unstarted" }] });
      const mig = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
      const sp = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(mig);
      const wfRes = await executeFirstBindMigrationAdapter("start", {
        runId: "run_42c1_wf", baseUrl: "https://inkade.example.com", authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs, fetchImpl,
        backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey,
      });
      sp.mockRestore();
      expect(wfRes.errorCode).toBe("UNMAPPED_WORKFLOW_STATE");
    } finally {
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
