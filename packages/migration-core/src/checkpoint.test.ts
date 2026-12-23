import { describe, expect, test } from "bun:test";
import { LOCAL_SYNC_STORAGE_VERSION, SYNC_MAX_PROTOCOL_VERSION } from "@inkade/core/pure";
import {
  advanceCheckpointPhase,
  checkpointToAttachmentMap,
  checkpointToIdMap,
  createInitialCheckpoint,
  InMemoryMigrationCheckpointStore,
  isCheckpointResumable,
  recordCommittedBatch,
  recordUploadedAttachment,
  recordUploadedBlob,
  validateMigrationCheckpoint,
} from "./checkpoint.ts";

describe("migration-core checkpoint", () => {
  test("persists, validates, advances cursor/state, and rejects incompatible versions", async () => {
    const store = new InMemoryMigrationCheckpointStore();
    const initial = createInitialCheckpoint({
      runId: "run_cp_1",
      clientId: "mig_client_1",
      mode: "blank_remote",
      targetWorkspaceId: "ws_remote",
      updatedAt: "2026-12-24T00:00:00.000Z",
    });

    expect(isCheckpointResumable(initial)).toBe(true);
    expect(validateMigrationCheckpoint(initial)).toEqual({ ok: true, checkpoint: initial });

    let cp = advanceCheckpointPhase(initial, "uploading_attachments", "2026-12-24T00:00:01.000Z");
    cp = recordUploadedBlob(cp, "a".repeat(64), "2026-12-24T00:00:02.000Z");
    cp = recordUploadedAttachment(cp, {
      localId: "att_local_1",
      remoteId: "att_remote_1",
      skipped: false,
      updatedAt: "2026-12-24T00:00:03.000Z",
    });
    cp = advanceCheckpointPhase(cp, "pushing_entities", "2026-12-24T00:00:04.000Z");
    cp = recordCommittedBatch(cp, {
      nextClientSeq: 4,
      committedBatchCursor: 1,
      completedMutationIds: ["m1", "m2", "m3"],
      writtenEntityIdsByType: new Map([["document", ["doc_b", "doc_a"]]]),
      idMapUpdates: new Map([["doc_old", "doc_new"]]),
      redirectedUpdates: new Map([["doc_old", "doc_new"]]),
      updatedAt: "2026-12-24T00:00:05.000Z",
    });

    await store.save("run_cp_1", cp);
    const loaded = await store.load("run_cp_1");
    expect(loaded).not.toBeNull();
    expect(loaded!.committedBatchCursor).toBe(1);
    expect(loaded!.nextClientSeq).toBe(4);
    expect(loaded!.completedBlobSha256s).toEqual(["a".repeat(64)]);
    expect(loaded!.completedMutationIds).toEqual(["m1", "m2", "m3"]);
    expect(loaded!.writtenRanges).toEqual([
      { entityType: "document", count: 2, firstId: "doc_a", lastId: "doc_b", ids: ["doc_a", "doc_b"] },
    ]);
    expect(checkpointToIdMap(loaded!).get("doc_old")).toBe("doc_new");
    expect(checkpointToAttachmentMap(loaded!).get("att_local_1")).toBe("att_remote_1");

    const completed = advanceCheckpointPhase(loaded!, "complete", "2026-12-24T00:00:06.000Z");
    expect(isCheckpointResumable(completed)).toBe(false);

    // Reject incompatible versions fail-closed.
    expect(validateMigrationCheckpoint({ ...initial, storageVersion: LOCAL_SYNC_STORAGE_VERSION - 1 })).toMatchObject({
      ok: false,
      code: "STORAGE_MIGRATION_REQUIRED",
    });
    expect(validateMigrationCheckpoint({ ...initial, protocolVersion: SYNC_MAX_PROTOCOL_VERSION - 1 })).toMatchObject({
      ok: false,
      code: "PROTOCOL_MISMATCH",
    });
    expect(validateMigrationCheckpoint({ ...initial, entityTypeManifestHash: "bad" })).toMatchObject({
      ok: false,
      code: "MANIFEST_MISMATCH",
    });
    expect(validateMigrationCheckpoint({ ...initial, schemaVersion: 99 })).toMatchObject({
      ok: false,
      code: "INVALID_CHECKPOINT",
    });
    expect(validateMigrationCheckpoint({ ...initial, committedBatchCursor: -1 })).toMatchObject({
      ok: false,
      code: "INVALID_CHECKPOINT",
    });

    await store.clear("run_cp_1");
    expect(await store.load("run_cp_1")).toBeNull();
  });
});
