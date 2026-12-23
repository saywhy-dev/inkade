import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  buildSyncMigrationMutationId,
  buildSyncMutationEnvelope,
  buildSyncPushIdempotencyKey,
  buildSyncPushRequest,
  decodeSyncPushRequest,
  encodeSyncPushRequest,
  ENTITY_TYPE_MANIFEST_HASH,
  packSyncPushBatches,
  remapSyncEntityReferences,
  resolveSyncPushConflictRemap,
  rewriteSyncAttachmentTokens,
  SYNC_LOCAL_INBOX_SPACE_ID,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MUTATION_ID_MAX_LENGTH,
  syncPushRequestSchema,
  utf8ByteLength,
  validateSyncPushResponseCompatibility,
  type SyncMutationEnvelope,
} from "../index.ts";

const SPC_MAIN = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const DOC_A = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const DOC_B = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB2");
const DOC_C = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FC3");
const CLIENT_ID = "mig_client_test_01";
const NOW = "2026-12-24T00:00:00.000Z";

function makeDocEnvelope(
  seq: number,
  docId: ReturnType<typeof asDocumentId>,
  markdown = "hello",
  groupId?: string,
): SyncMutationEnvelope {
  return buildSyncMutationEnvelope({
    mutationId: buildSyncMigrationMutationId({
      runId: "run1",
      entityType: "document",
      entityId: docId,
      action: "create",
      batchIndex: seq,
    }),
    clientId: CLIENT_ID,
    clientSeq: seq,
    createdAt: NOW,
    ...(groupId !== undefined ? { groupId } : {}),
    op: {
      op: "object.upsert",
      entityType: "document",
      entityId: docId,
      payload: {
        spaceId: SPC_MAIN,
        kind: "article",
        title: `Doc ${seq}`,
        contentMarkdown: markdown,
      },
    },
  });
}

describe("push-protocol-primitives (core single source)", () => {
  test("buildSyncPushIdempotencyKey and buildSyncMigrationMutationId are deterministic and bounded", () => {
    const k1 = buildSyncPushIdempotencyKey({ runId: "run_1", entityType: "document", localId: "doc_1" });
    const k2 = buildSyncPushIdempotencyKey({ runId: "run_1", entityType: "document", localId: "doc_1" });
    expect(k1).toBe("mig:run_1:document:doc_1");
    expect(k1).toBe(k2);

    const kAction = buildSyncPushIdempotencyKey({
      runId: "run_1",
      entityType: "blob",
      localId: "a".repeat(64),
      action: "upload",
    });
    expect(kAction).toBe(`mig:run_1:blob:upload:${"a".repeat(64)}`);

    const kColon = buildSyncPushIdempotencyKey({
      runId: "run:1",
      entityType: "custom:note",
      localId: "obj_1",
    });
    const kColonOther = buildSyncPushIdempotencyKey({
      runId: "run",
      entityType: "1:custom:note",
      localId: "obj_1",
    });
    expect(kColon).not.toBe(kColonOther);
    expect(kColon.startsWith("mig:h_")).toBe(true);

    const m1 = buildSyncMigrationMutationId({ entityType: "document", entityId: "doc_1", action: "create" });
    const m2 = buildSyncMigrationMutationId({ entityType: "document", entityId: "doc_1", action: "create" });
    expect(m1).toBe("mig_document_create_doc_1");
    expect(m1).toBe(m2);

    const mLong = buildSyncMigrationMutationId({
      runId: "run_with_very_long_name",
      entityType: "custom:knowledge_entry",
      entityId: `obj_${"x".repeat(140)}`,
    });
    expect(mLong.length).toBeLessThanOrEqual(SYNC_MUTATION_ID_MAX_LENGTH);
    expect(mLong).toBe(
      buildSyncMigrationMutationId({
        runId: "run_with_very_long_name",
        entityType: "custom:knowledge_entry",
        entityId: `obj_${"x".repeat(140)}`,
      }),
    );
  });

  test("buildSyncMutationEnvelope, buildSyncPushRequest, encode/decode align with syncPushRequestSchema", () => {
    const env = makeDocEnvelope(1, DOC_A, "body content");
    expect(env.partitionKey).toBe(`doc:${DOC_A}`);

    const req = buildSyncPushRequest({ clientId: CLIENT_ID, mutations: [env] });
    expect(req.protocolVersion).toBe(SYNC_MAX_PROTOCOL_VERSION);
    expect(req.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
    expect(req.clientSeq).toBe(1);
    expect(req.mutations).toHaveLength(1);

    // Must align with the authoritative Zod schema.
    const zodResult = syncPushRequestSchema.safeParse(req);
    expect(zodResult.success).toBe(true);
    if (zodResult.success) {
      expect(zodResult.data.clientId).toBe(CLIENT_ID);
      expect(zodResult.data.protocolVersion).toBe(SYNC_MAX_PROTOCOL_VERSION);
      expect(zodResult.data.mutations).toHaveLength(1);
    }

    const encoded = encodeSyncPushRequest(req);
    const decoded = decodeSyncPushRequest(encoded);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.wireBytes).toBe(utf8ByteLength(encoded));
      expect(decoded.request).toEqual(req);
    }

    expect(decodeSyncPushRequest("{bad").ok).toBe(false);
    expect(decodeSyncPushRequest({ ...req, protocolVersion: 2 })).toMatchObject({
      ok: false,
      reason: "protocol_version_mismatch",
    });
    expect(decodeSyncPushRequest({ ...req, entityTypeManifestHash: "wrong" })).toMatchObject({
      ok: false,
      reason: "manifest_hash_mismatch",
    });

    expect(
      validateSyncPushResponseCompatibility({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
      }),
    ).toEqual({ ok: true, workspaceSchemaVersion: 4 });
    expect(
      validateSyncPushResponseCompatibility({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION - 1,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
      }),
    ).toMatchObject({ ok: false, reason: "protocol_version_mismatch" });
    expect(
      validateSyncPushResponseCompatibility({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: "mismatch",
        workspaceSchemaVersion: 4,
      }),
    ).toMatchObject({ ok: false, reason: "manifest_hash_mismatch" });
    expect(
      validateSyncPushResponseCompatibility({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: -1,
      }),
    ).toMatchObject({ ok: false, reason: "invalid_workspace_schema_version" });
  });

  test("packSyncPushBatches keeps exact UTF-8 byte counts, isolates solo >512KiB items, and never splits atomic groups", () => {
    expect(packSyncPushBatches({ clientId: CLIENT_ID, envelopes: [] })).toEqual([]);

    // Atomic group interleaved with unrelated solo mutations must remain intact in one batch.
    const small1 = makeDocEnvelope(1, DOC_A, "a".repeat(220_000));
    const g1 = makeDocEnvelope(2, DOC_B, "b".repeat(160_000), "grp_tx_1");
    const small2 = makeDocEnvelope(3, DOC_C, "c".repeat(220_000));
    const g2 = makeDocEnvelope(
      4,
      asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD4"),
      "d".repeat(160_000),
      "grp_tx_1",
    );

    const batches = packSyncPushBatches({
      clientId: CLIENT_ID,
      envelopes: [small1, g1, small2, g2],
    });
    expect(batches).toHaveLength(3);
    expect(batches[0]!.request.mutations.map((m) => m.mutationId)).toEqual([small1.mutationId]);
    expect(batches[1]!.request.mutations.map((m) => m.mutationId)).toEqual([g1.mutationId, g2.mutationId]);
    expect(batches[1]!.groupIds).toEqual(["grp_tx_1"]);
    expect(batches[2]!.request.mutations.map((m) => m.mutationId)).toEqual([small2.mutationId]);

    for (const batch of batches) {
      expect(batch.wireBytes).toBe(utf8ByteLength(JSON.stringify(batch.request)));
      expect(batch.wireBytes).toBeLessThanOrEqual(SYNC_MAX_BATCH_BYTES);
      expect(syncPushRequestSchema.safeParse(batch.request).success).toBe(true);
    }

    // Single mutation between 512 KiB and 3 MiB rides in its own solo batch.
    const bigSolo = makeDocEnvelope(10, DOC_A, "中".repeat(200_000)); // ~600 KiB UTF-8
    const normal = makeDocEnvelope(11, DOC_B, "tiny");
    const soloBatches = packSyncPushBatches({
      clientId: CLIENT_ID,
      envelopes: [normal, bigSolo],
    });
    expect(soloBatches).toHaveLength(2);
    expect(soloBatches[0]!.mutationCount).toBe(1);
    expect(soloBatches[1]!.mutationCount).toBe(1);
    expect(soloBatches[1]!.wireBytes).toBeGreaterThan(SYNC_MAX_BATCH_BYTES);
    expect(soloBatches[1]!.wireBytes).toBe(utf8ByteLength(JSON.stringify(soloBatches[1]!.request)));

    // Oversized atomic group fails deterministically instead of splitting.
    const overGroupA = makeDocEnvelope(20, DOC_A, "x".repeat(300_000), "grp_too_big");
    const overGroupB = makeDocEnvelope(21, DOC_B, "y".repeat(300_000), "grp_too_big");
    expect(() =>
      packSyncPushBatches({
        clientId: CLIENT_ID,
        envelopes: [overGroupA, overGroupB],
      }),
    ).toThrow(/grp_too_big/);

    // Oversized single mutation (>3 MiB JSON wire) fails deterministically.
    const overSolo = makeDocEnvelope(30, DOC_A, "中".repeat(1_200_000));
    expect(() =>
      packSyncPushBatches({
        clientId: CLIENT_ID,
        envelopes: [overSolo],
      }),
    ).toThrow(/exceeds Sync V4 push budget/);

    // Item count cap (100) respected across batches and rejected for >100 atomic group.
    const many = Array.from({ length: SYNC_MAX_PUSH_BATCH_SIZE + 5 }, (_, i) =>
      makeDocEnvelope(i + 1, asDocumentId(`doc_01ARZ3NDEKTSV4RRFFQ69G${String(i).padStart(4, "0")}`), "ok"),
    );
    const countBatches = packSyncPushBatches({ clientId: CLIENT_ID, envelopes: many });
    expect(countBatches).toHaveLength(2);
    expect(countBatches[0]!.mutationCount).toBe(SYNC_MAX_PUSH_BATCH_SIZE);
    expect(countBatches[1]!.mutationCount).toBe(5);

    const hugeAtomicGroup = Array.from({ length: SYNC_MAX_PUSH_BATCH_SIZE + 1 }, (_, i) =>
      makeDocEnvelope(
        i + 1,
        asDocumentId(`doc_01ARZ3NDEKTSV4RRFFQ69H${String(i).padStart(4, "0")}`),
        "ok",
        "grp_101",
      ),
    );
    expect(() =>
      packSyncPushBatches({ clientId: CLIENT_ID, envelopes: hugeAtomicGroup }),
    ).toThrow(/grp_101/);
  });

  test("resolveSyncPushConflictRemap and remapSyncEntityReferences handle spc_local_inbox, redirects, chains, cycles, and attachments", () => {
    expect(
      resolveSyncPushConflictRemap({
        entityType: "space",
        localEntityId: SYNC_LOCAL_INBOX_SPACE_ID,
        targetInboxSpaceId: "spc_inbox",
      }),
    ).toEqual({
      localEntityId: SYNC_LOCAL_INBOX_SPACE_ID,
      resolvedEntityId: "spc_inbox",
      remapped: true,
      reason: "local_inbox_space",
    });

    expect(
      resolveSyncPushConflictRemap({
        entityType: "space",
        localEntityId: "spc__system_meta",
        targetSystemSpaceId: "_system",
      }),
    ).toEqual({
      localEntityId: "spc__system_meta",
      resolvedEntityId: "_system",
      remapped: true,
      reason: "system_space",
    });

    expect(
      resolveSyncPushConflictRemap({
        entityType: "document",
        localEntityId: "doc_local",
        pushStatus: "redirected",
        canonicalEntityId: "doc_canonical",
        idMap: new Map([["doc_local", "doc_stale"]]),
      }),
    ).toEqual({
      localEntityId: "doc_local",
      resolvedEntityId: "doc_canonical",
      remapped: true,
      reason: "canonical_redirect",
    });

    const chainMap = new Map([
      ["doc_1", "doc_2"],
      ["doc_2", "doc_3"],
    ]);
    expect(
      resolveSyncPushConflictRemap({
        entityType: "document",
        localEntityId: "doc_1",
        idMap: chainMap,
      }),
    ).toEqual({
      localEntityId: "doc_1",
      resolvedEntityId: "doc_3",
      remapped: true,
      reason: "id_map",
    });

    const cycleMap = new Map([
      ["doc_a", "doc_b"],
      ["doc_b", "doc_a"],
    ]);
    expect(() =>
      resolveSyncPushConflictRemap({
        entityType: "document",
        localEntityId: "doc_a",
        idMap: cycleMap,
      }),
    ).toThrow(/cycle/i);

    const refMap = new Map([
      ["doc_old", "doc_new"],
      ["att_old1", "att_new2"],
    ]);
    const original: Record<string, unknown> = {
      spaceId: SYNC_LOCAL_INBOX_SPACE_ID,
      title: "doc_old",
      documentId: "doc_old",
      nested: {
        refs: ["doc_old", "keep"],
        body: "See ![img](/api/v1/attachments/att_old1/download) and attachment:att_old1",
      },
    };
    const remapped = remapSyncEntityReferences(original, refMap, {
      skipKeys: new Set(["title"]),
      fallbackInboxSpaceId: "spc_inbox",
    });
    expect(remapped).toEqual({
      spaceId: "spc_inbox",
      title: "doc_old",
      documentId: "doc_new",
      nested: {
        refs: ["doc_new", "keep"],
        body: "See ![img](/api/v1/attachments/att_new2/download) and attachment:att_new2",
      },
    });
    // Must not mutate input.
    expect(original.documentId).toBe("doc_old");
    expect(rewriteSyncAttachmentTokens("attachment:att_old1", refMap)).toBe("attachment:att_new2");
  });
});
