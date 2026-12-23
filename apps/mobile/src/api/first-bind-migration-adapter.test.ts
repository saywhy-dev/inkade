import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromByteArray } from "base64-js";
import { CORE_ENTITY_TYPES, ENTITY_TYPE_MANIFEST_HASH, SYNC_MAX_PROTOCOL_VERSION, asSpaceId } from "@inkade/core";
import * as migStoreModule from "../storage/first-bind-migration-store.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { writeFirstBindMigrationCheckpoint } from "../storage/local-vault-registry.ts";
import {
  buildMigrationBindingTuple, detectLossyFirstBindFields, executeFirstBindMigrationAdapter,
  formatMigrationBlobIdempotencyKey, formatMigrationEntityIdempotencyKey, inspectPendingFirstBindMigration,
  isFirstBindMigrationResumablePhase, probeFirstBindMigrationTarget, readAssignedTaskFields,
  type FirstBindPreflightDiagnostics,
} from "./first-bind-migration-adapter.ts";
import { LEGACY_V1_CHECKPOINT_ERROR_CODE } from "./first-bind-migration-helpers.ts";
import {
  buildFirstBindSyncMutationOps,
  collectDeferredLifecycleActions,
  rewriteBlobReferences,
} from "./first-bind-migration-payloads.ts";
import {
  createSyncV4MockFetch,
  insertStoredEntity,
  openTempVaultFixture,
  patchStoredEntityData,
  resolveRequestUrl,
  SAMPLE_WHOAMI,
} from "./first-bind-migration-test-helpers.ts";

const NOOP_BACKUP = { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) };

describe("first-bind-migration-adapter", () => {
  test("formats deterministic Idempotency-Key headers and encodes binary payloads", () => {
    expect(formatMigrationEntityIdempotencyKey("run_1", "document", "doc_local_1")).toBe("mig:run_1:document:doc_local_1");
    expect(formatMigrationBlobIdempotencyKey("run_1", "abc123")).toBe("mig:run_1:blob:abc123");
    expect(fromByteArray(new TextEncoder().encode("inkade"))).toBe("aW5rYWRl");
  });

  test("probes /api/v1/whoami and /api/v1/migration/target-preflight to compute binding tuple", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = resolveRequestUrl(input);
        calls.push(url);
        expect((init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer tok_mig_1");
        if (url.endsWith("/api/v1/whoami")) return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
        return Promise.resolve(
          new Response(JSON.stringify({
            workspaceId: "ws_mig_target",
            state: "pristine_seeded_only",
            pristineSeedDocuments: [{ documentId: "doc_seed_1", seedKey: "welcome", seedVersion: 1, title: "Welcome" }],
            userDocumentCount: 0, userTaskCount: 0, userProjectCount: 0,
          }), { status: 200 }),
        );
      },
      { preconnect: () => undefined },
    );
    const probed = await probeFirstBindMigrationTarget({ baseUrl: "https://inkade.example.com/", authHeaders: { Authorization: "Bearer tok_mig_1" }, fetchImpl });
    expect(calls).toEqual(["https://inkade.example.com/api/v1/whoami", "https://inkade.example.com/api/v1/migration/target-preflight"]);
    expect(probed.canWrite).toBe(true);
    expect(probed.preflight.state).toBe("pristine_seeded_only");
    expect(probed.binding).toEqual(buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI));
  });

  test("identifies resumable migration checkpoints and ignores completed/aborted runs", () => {
    const kv = new Map<string, string>();
    const vaultId = createLocalVaultId();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => { kv.set(k, v); };
    expect(isFirstBindMigrationResumablePhase("paused_retryable")).toBe(true);
    expect(isFirstBindMigrationResumablePhase("blocked_non_empty")).toBe(true);
    expect(isFirstBindMigrationResumablePhase("completed")).toBe(false);
    expect(isFirstBindMigrationResumablePhase("aborted")).toBe(false);
    writeFirstBindMigrationCheckpoint({
      version: 1, runId: "run_resume_1", sourceVaultId: vaultId, phase: "paused_retryable",
      resumeFromPhase: "commit_entities", binding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
      updatedAt: "2026-12-23T00:00:00.000Z",
    }, writeKey, readKey);
    expect(inspectPendingFirstBindMigration(vaultId, readKey)?.runId).toBe("run_resume_1");
    expect(inspectPendingFirstBindMigration(createLocalVaultId(), readKey)).toBeNull();
  });

  test("pushes all 7 entity classes via Sync V4 Push with deterministic Idempotency-Key, short-ID remap, tags, and pristine seed purge", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-s43b-adapter-"));
    const fx = await openTempVaultFixture(tmpDir);
    await fx.writer.upsertSpace({ id: "spc_loc_1", slug: "notes", name: "Notes" });
    await fx.writer.upsertDocument({ id: "doc_loc_1", spaceId: "spc_loc_1", kind: "outline", title: "Hello", contentMarkdown: "Body" });
    await fx.writer.patchOutlineNodes("doc_loc_1", [{ op: "upsert", node: { id: "nod_loc_1", orderKey: "a0", contentMarkdown: "First node" } }]);
    await fx.writer.upsertProject({ id: "prj_loc_1", spaceId: "spc_loc_1", title: "Proj", tags: ["alpha"] });
    await fx.writer.upsertTask({ id: "tsk_loc_1", spaceId: "spc_loc_1", title: "Task", projectId: "prj_loc_1", statusId: "todo" });
    await fx.writer.upsertEntityLink({
      id: "lnk_loc_1", srcType: CORE_ENTITY_TYPES.byKey.Document, srcId: "doc_loc_1", srcSpaceId: "spc_loc_1",
      dstType: CORE_ENTITY_TYPES.byKey.Task, dstId: "tsk_loc_1", dstSpaceId: "spc_loc_1", relationKind: "relates_to",
    });
    await insertStoredEntity(fx.handle, {
      entityType: "custom:note", entityId: "cus_loc_1", spaceId: "spc_loc_1",
      data: { title: "Custom Note", data: { k: "v" }, tags: ["custom-tag"] },
    });
    const blobRec = await fx.blobs.putBlob({
      attachmentId: "att_loc_1", documentId: "doc_loc_1", filename: "note.txt", mimeType: "text/plain",
      bytes: new TextEncoder().encode("hello blob"),
    });
    const { fetchImpl, state } = createSyncV4MockFetch({
      preflight: {
        workspaceId: "ws_mig_target", state: "pristine_seeded_only",
        pristineSeedDocuments: [{ documentId: "doc_seed_1", seedKey: "welcome", seedVersion: 1, title: "Welcome" }],
        userDocumentCount: 0, userTaskCount: 0, userProjectCount: 0,
      },
      onPushMutation: (env, st) => {
        if (env.op.op === "object.upsert" && env.op.entityType === "task") {
          st.entities.set(`task:${env.op.entityId}`, { entityType: "task", entityId: env.op.entityId, data: env.op.payload });
          return {
            mutationId: env.mutationId, status: "applied", canonicalEntityId: env.op.entityId,
            assignedFields: { sequenceNumber: 9, taskKey: "PRJ-9" },
          };
        }
        return null;
      },
    });
    const migStore = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
    const spy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
    const assigned: Array<{ localTaskId: string; remoteTaskId: string; sequenceNumber: number | null; taskKey: string | null }> = [];
    try {
      let switched = false;
      const res = await executeFirstBindMigrationAdapter("start", {
        runId: "run_adapter_1", baseUrl: "https://inkade.example.com", authHeaders: { Authorization: "Bearer tok_mig_1" },
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs, fetchImpl,
        confirmPurgePristineSeeds: true, backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey,
        onAtomicSwitch: () => { switched = true; return Promise.resolve(); },
        onTaskAssignedFields: (entry) => assigned.push(entry),
      });
      expect({ phase: res.phase, errorCode: res.errorCode, errorMessage: res.errorMessage }).toEqual({ phase: "completed", errorCode: undefined, errorMessage: undefined });
      expect(switched).toBe(true);
      expect(state.purgedIds).toEqual(["doc_seed_1"]);
      expect(state.pushHeaders.every((h) => typeof h === "string" && h.startsWith("mig:"))).toBe(true);
      expect(state.attachments.get("att_rem_1")?.["contentBase64"]).toBe(fromByteArray(new TextEncoder().encode("hello blob")));
      expect(state.attachments.get("att_rem_1")?.["sha256"]).toBe(blobRec.sha256);
      // Short local IDs are deterministically remapped to valid prefixed ULIDs.
      const spaceOp = state.pushedOps.find((e) => e.op.op === "object.upsert" && e.op.entityType === "space");
      expect(spaceOp?.op.op === "object.upsert" && spaceOp.op.entityId).toMatch(/^spc_[0-9A-HJKMNP-TV-Z]{26}$/);
      // Project.tags are NEVER inlined into project upsert; they use relation.mutate(entity_tag:attach).
      const prjOp = state.pushedOps.find((e) => e.op.op === "object.upsert" && e.op.entityType === "project");
      expect(prjOp?.op.op === "object.upsert" && "tags" in (prjOp.op.payload as unknown as Record<string, unknown>)).toBe(false);
      const tagOps = state.pushedOps.filter((e) => e.op.op === "relation.mutate" && e.op.relation === "entity_tag" && e.op.action === "attach");
      expect(tagOps.map((e) => (e.op.op === "relation.mutate" && e.op.relation === "entity_tag" ? e.op.tagKey : "")).sort()).toEqual(["alpha", "custom-tag"]);
      // Task assignedFields captured and persisted.
      expect(assigned).toHaveLength(1);
      expect(assigned[0]?.taskKey).toBe("PRJ-9");
      expect(readAssignedTaskFields("run_adapter_1", fx.readKey)).toEqual({ tsk_loc_1: { sequenceNumber: 9, taskKey: "PRJ-9" } });
      // Explicit attachment bind went over Sync V4 Push object_blob:bind.
      expect(state.pushedOps.some((e) => e.op.op === "relation.mutate" && e.op.relation === "object_blob" && e.op.action === "bind")).toBe(true);
    } finally {
      spy.mockRestore();
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("fails closed on unfinished legacy v1 REST checkpoint without touching backup ZIP or frozen vault", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-legacy-v1-"));
    const fx = await openTempVaultFixture(tmpDir);
    const migStore = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
    const spy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValueOnce(migStore);
    try {
      const binding = buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI);
      await migStore.upsertRun({
        runId: "run_v1_legacy", sourceVaultId: fx.vaultId, binding, phase: "paused_retryable",
        resumeFromPhase: "commit_entities", backupZipPath: "backups/run_v1_legacy.zip",
        backupSha256: "abc123", nonEmptyDecision: null, errorCode: "NETWORK", errorMessage: "dropped",
        updatedAt: "2026-12-20T00:00:00.000Z",
      });
      await migStore.upsertEntityMap({
        runId: "run_v1_legacy", entityType: "space", localId: "spc_1", remoteId: "spc_r1",
        idempotencyKey: "mig:run_v1_legacy:space:spc_1", status: "committed",
      });
      fx.handle.setFrozen(true);
      const { fetchImpl, state } = createSyncV4MockFetch();
      const res = await executeFirstBindMigrationAdapter("resume", {
        runId: "run_v1_legacy", baseUrl: "https://inkade.example.com", authHeaders: {},
        expectedBinding: binding, sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs,
        fetchImpl, backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey,
      });
      expect(res.phase).toBe("paused_retryable");
      expect(res.errorCode).toBe(LEGACY_V1_CHECKPOINT_ERROR_CODE);
      expect(res.backupZipPath).toBe("backups/run_v1_legacy.zip");
      expect(res.backupSha256).toBe("abc123");
      expect(res.migratedEntities).toBe(1);
      expect(fx.handle.isFrozen()).toBe(true);
      expect(state.calls).toEqual([]);
    } finally {
      spy.mockRestore();
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("rewrites attachment URLs and inkade-attachment URIs outside fenced code blocks via migration-core", () => {
    const md = [
      "![a](/api/v1/attachments/att_1/download)",
      "![b](/api/v1/attachments/att_10/download)",
      "[c](inkade-attachment://att_1)",
      "```md",
      "![keep](/api/v1/attachments/att_1/download)",
      "[keep](inkade-attachment://att_10)",
      "```",
    ].join("\n");
    const out = rewriteBlobReferences(md, new Map([["att_1", "att_r1"], ["att_10", "att_r10"]]));
    expect(out).toContain("![a](/api/v1/attachments/att_r1/download)");
    expect(out).toContain("![b](/api/v1/attachments/att_r10/download)");
    expect(out).toContain("[c](inkade-attachment://att_r1)");
    expect(out).toContain("![keep](/api/v1/attachments/att_1/download)");
    expect(out).toContain("[keep](inkade-attachment://att_10)");
  });

  test("detects all 6 lossy first-bind fields without silently dropping them", () => {
    const findings = detectLossyFirstBindFields([
      {
        key: "document:d1", entityType: "document", entityId: "d1", spaceId: asSpaceId("spc_1"),
        scopeRootType: "document", scopeRootId: "d1", syncSeq: 1, version: 1, updatedAt: "2026-01-01T00:00:00.000Z",
        data: { aliases: ["a"], visibility: "system_hidden", archivedAt: "2026-01-02T00:00:00.000Z", trashedAt: "2026-01-03T00:00:00.000Z" },
      },
      {
        key: "task:t1", entityType: "task", entityId: "t1", spaceId: asSpaceId("spc_1"),
        scopeRootType: "task", scopeRootId: "t1", syncSeq: 2, version: 1, updatedAt: "2026-01-01T00:00:00.000Z",
        data: { canceledAt: "2026-01-04T00:00:00.000Z", completedAt: "2026-01-05T00:00:00.000Z" },
      },
    ]);
    expect(findings.map((f) => f.field).sort()).toEqual(["aliases", "archivedAt", "canceledAt", "completedAt", "trashedAt", "visibility"]);
  });

  test("preserves full C2 fields, buildFirstBindSyncMutationOps noteMarkdown rewrite, and deferred lifecycle resume idempotency", async () => {
    const ops = buildFirstBindSyncMutationOps({
      entity: {
        key: "outline_node:nod_01", entityType: "outline_node", entityId: "nod_01", spaceId: asSpaceId("spc_1"),
        scopeRootType: "document", scopeRootId: "doc_1", syncSeq: 1, version: 1, updatedAt: "2026-01-01T00:00:00.000Z",
        data: { documentId: "doc_1", contentMarkdown: "Top", noteMarkdown: "See ![n](/api/v1/attachments/att_1/download)\n```md\n![k](/api/v1/attachments/att_1/download)\n```", collapsed: true },
      },
      context: {
        mode: "merge_existing", targetWorkspaceId: "ws_1", mappedEntityId: "nod_0123456789ABCDEFGHJKLMNP",
        idMap: new Map([["att_1", "att_r1"], ["doc_1", "doc_0123456789ABCDEFGHJKLMNP"]]),
        attachmentMap: new Map([["att_1", "att_r1"]]), rewrittenMarkdown: "Top", remappedData: undefined,
        slugOverride: undefined, keyPrefixOverride: undefined,
      },
      blobIdMap: new Map([["att_1", "att_r1"]]), workflowStates: [], targetInboxSpaceId: null,
    });
    const outlineOp = "op" in ops ? ops : ops[0]!;
    expect(outlineOp.op).toBe("outline.batch");
    if (outlineOp.op === "outline.batch" && outlineOp.operations[0]?.op === "create") {
      expect(outlineOp.operations[0].noteMarkdown).toContain("/api/v1/attachments/att_r1/download");
      expect(outlineOp.operations[0].noteMarkdown).toContain("![k](/api/v1/attachments/att_1/download)");
      expect(outlineOp.operations[0].collapsed).toBe(true);
    }

    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-ext34-35-"));
    const fx = await openTempVaultFixture(tmpDir);
    const migStore = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
    const spy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(migStore);
    const diagnostics: FirstBindPreflightDiagnostics[] = [];
    try {
      await fx.writer.upsertSpace({ id: "spc_1", slug: "s1", name: "S1" });
      await patchStoredEntityData(fx.handle, "space", "spc_1", { guidanceDocId: "doc_guide" });
      await fx.writer.upsertDocument({ id: "doc_guide", spaceId: "spc_1", kind: "article", title: "Guide" });
      await fx.writer.upsertDocument({ id: "doc_tr_out", spaceId: "spc_1", kind: "outline", title: "Trashed Outline", trashedAt: "2026-12-01T00:00:00.000Z" });
      await fx.writer.patchOutlineNodes("doc_tr_out", [{ op: "upsert", node: { id: "nod_tr", orderKey: "a0", contentMarkdown: "Node" } }]);
      await fx.writer.upsertTask({ id: "tsk_tr", spaceId: "spc_1", title: "Trashed Task", trashedAt: "2026-12-02T00:00:00.000Z", completedAt: "2026-12-01T00:00:00.000Z" });
      await fx.blobs.putBlob({ attachmentId: "att_tsk", filename: "t.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("t") });
      await fx.blobs.bindBlobToEntity("att_tsk", "task", "tsk_tr");

      let failLifecycleOnce = true;
      const { fetchImpl, state } = createSyncV4MockFetch({
        onPushMutation: (env) => {
          if (env.op.op === "object.lifecycle" && env.op.entityType === "document" && failLifecycleOnce) {
            failLifecycleOnce = false;
            return { mutationId: env.mutationId, status: "rejected", errorCode: "INTERNAL", errorMessage: "retry trash" };
          }
          return null;
        },
      });
      const opts = {
        runId: "run_ext34_35_resume", baseUrl: "https://inkade.example.com", authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs, fetchImpl,
        backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey,
        onPreflightDiagnostics: (d: FirstBindPreflightDiagnostics) => diagnostics.push(d),
      };
      const first = await executeFirstBindMigrationAdapter("start", opts);
      expect(first.phase).toBe("paused_retryable");
      expect(diagnostics[0]?.lossyFields.length).toBeGreaterThanOrEqual(2);
      const taskTrashCountAfterFirst = state.pushedOps.filter((e) => e.op.op === "object.lifecycle" && e.op.entityType === "task").length;
      expect(taskTrashCountAfterFirst).toBe(1);

      const resumed = await executeFirstBindMigrationAdapter("resume", opts);
      expect({ phase: resumed.phase, errorCode: resumed.errorCode }).toEqual({ phase: "completed", errorCode: undefined });
      // Already-completed trash_task was skipped on resume!
      expect(state.pushedOps.filter((e) => e.op.op === "object.lifecycle" && e.op.entityType === "task")).toHaveLength(1);
      // attest ran strictly before space guidance PATCH.
      expect(state.calls.indexOf("POST /api/v1/documents/" + state.attestedDocIds[0] + "/attest"))
        .toBeLessThan(state.calls.findIndex((c) => c.startsWith("PATCH /api/v1/spaces/")));
      expect(state.pushedOps.some((e) => e.op.op === "relation.mutate" && e.op.relation === "object_blob" && e.op.targetType === "task")).toBe(true);
    } finally {
      spy.mockRestore();
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("rejects protocol/manifest mismatch and malformed push/pull responses", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-sync-proto-"));
    const fx = await openTempVaultFixture(tmpDir);
    const migStore = await migStoreModule.openFirstBindMigrationStore(fx.vaultId, { executor: fx.makeExecutor(fx.migDb) });
    const spy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(migStore);
    try {
      await fx.writer.upsertSpace({ id: "spc_p", slug: "p", name: "P" });
      const { fetchImpl } = createSyncV4MockFetch({
        onRequest: (url, method) => {
          if (method === "POST" && url.pathname === "/api/v1/sync/push") {
            return new Response(JSON.stringify({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION - 1,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1, syncEpoch: "e", serverCurrentSeq: 0, results: [],
            }), { status: 200 });
          }
          return null;
        },
      });
      const res = await executeFirstBindMigrationAdapter("start", {
        runId: "run_proto_mismatch", baseUrl: "https://inkade.example.com", authHeaders: {},
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        sourceVaultId: fx.vaultId, sourceHandle: fx.handle, blobs: fx.blobs,
        fetchImpl, backupStorage: NOOP_BACKUP, readKey: fx.readKey, writeKey: fx.writeKey,
      });
      expect(res.phase).toBe("paused_retryable");
      expect(res.errorCode).toBe("PROTOCOL_VERSION_MISMATCH");
    } finally {
      spy.mockRestore();
      await fx.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("EXT-44: collectDeferredLifecycleActions orders trash_task strictly child before parent", () => {
    const actions = collectDeferredLifecycleActions([
      { key: "task:t_a", entityType: "task", entityId: "t_a", spaceId: asSpaceId("spc_1"), scopeRootType: "task", scopeRootId: "t_a", syncSeq: 1, version: 1, updatedAt: "2026-01-01T00:00:00.000Z", data: { trashedAt: "2026-01-01T00:00:00.000Z" } },
      { key: "task:t_b", entityType: "task", entityId: "t_b", spaceId: asSpaceId("spc_1"), scopeRootType: "task", scopeRootId: "t_b", syncSeq: 2, version: 1, updatedAt: "2026-01-01T00:00:00.000Z", data: { parentTaskId: "t_a", trashedAt: "2026-01-01T00:00:00.000Z" } },
      { key: "task:t_c", entityType: "task", entityId: "t_c", spaceId: asSpaceId("spc_1"), scopeRootType: "task", scopeRootId: "t_c", syncSeq: 3, version: 1, updatedAt: "2026-01-01T00:00:00.000Z", data: { parentTaskId: "t_b", trashedAt: "2026-01-01T00:00:00.000Z" } },
    ], new Map([["task:t_a", "rem_a"], ["task:t_b", "rem_b"], ["task:t_c", "rem_c"]]));
    expect(actions.map((a) => a.remoteId)).toEqual(["rem_c", "rem_b", "rem_a"]);
  });
});
