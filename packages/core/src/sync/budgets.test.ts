import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asEntityAttachmentId,
  asEntityPropertySchemaId,
  asDocumentId,
  asDocumentAssetId,
  asPdfAnnotationId,
  asEntityTagId,
  asTaskId,
  asOutlineNodeId,
  asSpaceId,
  batchOutlineNodesInputSchema,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES,
  encodeUtf8,
  OUTLINE_BATCH_MAX_OPS,
  SYNC_BLOB_MAX_BLOBS_PER_PRINCIPAL,
  SYNC_BLOB_MAX_BYTES_PER_PRINCIPAL,
  SYNC_JSON_BODY_MAX_BYTES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_GROUP_PREPARED_STAGED_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_OVERSIZE_ENTITY_BYTES,
  SYNC_PLACEHOLDER_SHA256,
  SYNC_WIRE_PROTOCOL_VERSION,
  assertDocumentContentMarkdownBudget,
  assertValidSyncGroupId,
  classifyPushBatchAcks,
  evaluateStagedUploadBudget,
  evaluateSyncPushRequestBudget,
  formatDocumentMarkdownBudgetError,
  measureSyncPushHeaderBaseBytes,
  measureSyncPushRequestUtf8Bytes,
  projectSyncOpForWire,
  resolveLocalFirstMutationSettlement,
  SYNC_GROUP_ID_MAX_LENGTH,
  syncMutationOpSchema,
  utf8ByteLength,
  validateDocumentContentMarkdownBudget,
  type SyncMutationOp,
} from "../index.ts";

const SPC = asSpaceId("spc_budget_test");
const DOC = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");

describe("sync budgets & wire projection (core SSOT)", () => {
  test("utf8ByteLength and encodeUtf8 match TextEncoder across all UTF-8 code-unit boundaries", () => {
    const encoder = new TextEncoder();
    const samples = [
      "",
      "plain ascii",
      String.fromCharCode(0x00, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xe000, 0xffff),
      "病历\n\"\\🎈",
      "界".repeat(1024),
      String.fromCharCode(0xd800, 0xdc00),
      String.fromCharCode(0xdbff, 0xdfff),
      String.fromCharCode(0xd800, 0xdbff),
      String.fromCharCode(0xd800, 0xe000),
      String.fromCharCode(0xd800),
      String.fromCharCode(0xdc00),
      String.fromCharCode(0xdfff),
    ];
    for (const sample of samples) {
      const expected = encoder.encode(sample);
      expect(utf8ByteLength(sample)).toBe(expected.byteLength);
      expect([...encodeUtf8(sample)]).toEqual([...expected]);
    }
  });

  test("document Markdown budget enforces 2,097,152 UTF-16 units and 6 MiB UTF-8 without penalizing CJK or emoji", () => {
    expect(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH).toBe(2 * 1024 * 1024);
    expect(DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES).toBe(6 * 1024 * 1024);

    const asciiExact = "a".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH);
    expect(validateDocumentContentMarkdownBudget(asciiExact)).toMatchObject({
      ok: true,
      utf16Length: DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
      utf8Bytes: DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
    });
    expect(() => assertDocumentContentMarkdownBudget(asciiExact)).not.toThrow();

    const asciiOver = asciiExact + "!";
    const overCheck = validateDocumentContentMarkdownBudget(asciiOver);
    expect(overCheck).toMatchObject({
      ok: false,
      reason: "utf16_length_exceeded",
    });
    expect(overCheck.ok).toBe(false);
    if (!overCheck.ok) {
      expect(overCheck.utf8Bytes).toBeUndefined();
      expect(formatDocumentMarkdownBudgetError(overCheck)).toContain("UTF-16");
    }
    expect(() => assertDocumentContentMarkdownBudget(asciiOver)).toThrow(/UTF-16/);

    expect(assertValidSyncGroupId(undefined)).toBeUndefined();
    expect(assertValidSyncGroupId("g".repeat(SYNC_GROUP_ID_MAX_LENGTH))).toHaveLength(
      SYNC_GROUP_ID_MAX_LENGTH,
    );
    for (const bad of ["", " grp", "grp ", "g".repeat(SYNC_GROUP_ID_MAX_LENGTH + 1), 123, null]) {
      expect(() => assertValidSyncGroupId(bad)).toThrow();
    }

    const cjkExact = "界".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH);
    expect(validateDocumentContentMarkdownBudget(cjkExact)).toMatchObject({
      ok: true,
      utf16Length: DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
      utf8Bytes: DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES,
    });

    const emojiExact = "🎈".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH / 2);
    expect(validateDocumentContentMarkdownBudget(emojiExact)).toMatchObject({
      ok: true,
      utf16Length: DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
      utf8Bytes: 4 * 1024 * 1024,
    });
  });

  test("request header incremental math matches JSON.stringify oracle for solo 3 MiB, multi 512 KiB, and 100/101 items", () => {
    const encoder = new TextEncoder();
    for (const clientId of ["c", "账".repeat(40) + "\n\"🎈"]) {
      for (const protocolVersion of [SYNC_WIRE_PROTOCOL_VERSION, undefined]) {
        const mutations = [
          { id: "m1", text: "你好\n\"\\" },
          { id: "m2", text: "🎈" },
        ];
        const req =
          protocolVersion !== undefined
            ? { clientId, protocolVersion, mutations }
            : { clientId, mutations };
        const base = measureSyncPushHeaderBaseBytes(clientId, protocolVersion);
        const itemSizes = mutations.map((m) => encoder.encode(JSON.stringify(m)).byteLength);
        const computed = base + itemSizes.reduce((s, n) => s + n, 0) + (mutations.length - 1);
        expect(computed).toBe(measureSyncPushRequestUtf8Bytes(req));
        expect(computed).toBe(encoder.encode(JSON.stringify(req)).byteLength);
      }
    }

    expect(evaluateSyncPushRequestBudget({ mutationCount: 1, wireBytes: SYNC_JSON_BODY_MAX_BYTES }).ok).toBe(true);
    expect(evaluateSyncPushRequestBudget({ mutationCount: 1, wireBytes: SYNC_JSON_BODY_MAX_BYTES + 1 })).toMatchObject({
      ok: false,
      reason: "too_many_bytes",
    });
    expect(evaluateSyncPushRequestBudget({ mutationCount: 2, wireBytes: SYNC_MAX_BATCH_BYTES }).ok).toBe(true);
    expect(evaluateSyncPushRequestBudget({ mutationCount: 2, wireBytes: SYNC_MAX_BATCH_BYTES + 1 })).toMatchObject({
      ok: false,
      reason: "too_many_bytes",
    });
    expect(evaluateSyncPushRequestBudget({ mutationCount: SYNC_MAX_PUSH_BATCH_SIZE, wireBytes: 100 }).ok).toBe(true);
    expect(evaluateSyncPushRequestBudget({ mutationCount: SYNC_MAX_PUSH_BATCH_SIZE + 1, wireBytes: 100 })).toMatchObject({
      ok: false,
      reason: "too_many_items",
    });
  });

  test("projectSyncOpForWire stages strictly >400 KiB UTF-8 document bodies without mutating input", () => {
    const exact = "a".repeat(SYNC_OVERSIZE_ENTITY_BYTES);
    const over = "a".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 1);
    const upsertExact: SyncMutationOp = {
      op: "object.upsert",
      entityType: "document",
      entityId: DOC,
      payload: { spaceId: SPC, kind: "article", title: "T", contentMarkdown: exact },
    };
    const upsertOver: SyncMutationOp = {
      op: "object.upsert",
      entityType: "document",
      entityId: DOC,
      payload: { spaceId: SPC, kind: "article", title: "T", contentMarkdown: over },
    };
    const patchOver: SyncMutationOp = {
      op: "prose.patch",
      documentId: DOC,
      baseVersion: 1,
      baseContentSha256: "0".repeat(64),
      contentMarkdown: over,
      referencedAttachmentIds: [],
    };

    const patchExact: SyncMutationOp = {
      op: "prose.patch",
      documentId: DOC,
      baseVersion: 1,
      baseContentSha256: "0".repeat(64),
      contentMarkdown: exact,
      referencedAttachmentIds: [],
    };
    const patchBlob: SyncMutationOp = {
      op: "prose.patch",
      documentId: DOC,
      baseVersion: 1,
      baseContentSha256: "0".repeat(64),
      contentBlobSha256: "a".repeat(64),
      referencedAttachmentIds: [],
    };
    expect(projectSyncOpForWire(upsertExact).stagedMarkdown).toBeNull();
    expect(projectSyncOpForWire(patchExact).stagedMarkdown).toBeNull();
    expect(projectSyncOpForWire(patchBlob).stagedMarkdown).toBeNull();
    const projectedUpsert = projectSyncOpForWire(upsertOver);
    expect(projectedUpsert.stagedUtf8Bytes).toBe(SYNC_OVERSIZE_ENTITY_BYTES + 1);
    expect(
      projectedUpsert.op.op === "object.upsert" &&
        projectedUpsert.op.entityType === "document" &&
        projectedUpsert.op.payload.contentBlobSha256 === SYNC_PLACEHOLDER_SHA256 &&
        !("contentMarkdown" in projectedUpsert.op.payload),
    ).toBe(true);
    expect(upsertOver.op === "object.upsert" && upsertOver.entityType === "document" && upsertOver.payload.contentMarkdown === over).toBe(true);

    const projectedPatch = projectSyncOpForWire(patchOver, () => "f".repeat(64));
    expect(projectedPatch.op.op === "prose.patch" && projectedPatch.op.contentBlobSha256 === "f".repeat(64)).toBe(true);
    expect(projectedPatch.op.op === "prose.patch" && projectedPatch.op.contentSha256 === "f".repeat(64)).toBe(true);
    expect(projectedPatch.op.op === "prose.patch" && !("contentMarkdown" in projectedPatch.op)).toBe(true);
    expect(patchOver.contentMarkdown).toBe(over);
  });

  test("evaluateStagedUploadBudget separates distinct principal slots/bytes from atomic-group expansion", () => {
    const slots64 = Array.from({ length: SYNC_BLOB_MAX_BLOBS_PER_PRINCIPAL }, (_, i) => ({
      sha256: i.toString(16).padStart(64, "0"),
      byteLength: 1024,
    }));
    expect(evaluateStagedUploadBudget({ items: slots64, isAtomicGroup: false }).ok).toBe(true);
    expect(
      evaluateStagedUploadBudget({
        items: [...slots64, { sha256: "f".repeat(64), byteLength: 1024 }],
        isAtomicGroup: false,
      }),
    ).toMatchObject({ ok: false, reason: "too_many_staged_blobs" });

    expect(
      evaluateStagedUploadBudget({
        items: [{ sha256: "e".repeat(64), byteLength: 0 }],
        isAtomicGroup: false,
      }),
    ).toMatchObject({
      ok: true,
      usage: { distinctBlobCount: 0, distinctTotalBytes: 0, expandedGroupBytes: 0 },
    });

    const exactPrincipalBytes = Array.from({ length: 4 }, (_, i) => ({
      sha256: i.toString(16).padStart(64, "c"),
      byteLength: SYNC_BLOB_MAX_BYTES_PER_PRINCIPAL / 4,
    }));
    expect(evaluateStagedUploadBudget({ items: exactPrincipalBytes, isAtomicGroup: false })).toMatchObject({
      ok: true,
      usage: { distinctBlobCount: 4, distinctTotalBytes: SYNC_BLOB_MAX_BYTES_PER_PRINCIPAL },
    });

    const overPrincipalBytes = Array.from({ length: 5 }, (_, i) => ({
      sha256: i.toString(16).padStart(64, "a"),
      byteLength: Math.floor(SYNC_BLOB_MAX_BYTES_PER_PRINCIPAL / 4),
    }));
    expect(evaluateStagedUploadBudget({ items: overPrincipalBytes, isAtomicGroup: false })).toMatchObject({
      ok: false,
      reason: "principal_staged_bytes_exceeded",
    });

    const fourMiB = 4 * 1024 * 1024;
    const sameSha8 = Array.from({ length: 8 }, () => ({ sha256: "b".repeat(64), byteLength: fourMiB }));
    expect(evaluateStagedUploadBudget({ items: sameSha8, isAtomicGroup: true })).toMatchObject({
      ok: true,
      usage: {
        distinctBlobCount: 1,
        distinctTotalBytes: fourMiB,
        expandedGroupBytes: SYNC_MAX_GROUP_PREPARED_STAGED_BYTES,
      },
    });
    expect(
      evaluateStagedUploadBudget({
        items: [...sameSha8, { sha256: "b".repeat(64), byteLength: fourMiB }],
        isAtomicGroup: true,
      }),
    ).toMatchObject({ ok: false, reason: "group_expanded_bytes_exceeded" });
    // Non-atomic batch deduplicates distinct uploads cleanly.
    expect(
      evaluateStagedUploadBudget({
        items: [...sameSha8, { sha256: "b".repeat(64), byteLength: fourMiB }],
        isAtomicGroup: false,
      }).ok,
    ).toBe(true);

    // Separate legal groups in one POST are budgeted independently per non-empty groupId.
    const twoLegalGroups = [
      ...Array.from({ length: 5 }, () => ({ sha256: "c".repeat(64), byteLength: fourMiB, groupId: "grp_a" })),
      ...Array.from({ length: 5 }, () => ({ sha256: "d".repeat(64), byteLength: fourMiB, groupId: "grp_b" })),
    ];
    expect(evaluateStagedUploadBudget({ items: twoLegalGroups, isAtomicGroup: false }).ok).toBe(true);
    expect(evaluateStagedUploadBudget({ items: twoLegalGroups, isAtomicGroup: true }).ok).toBe(true);
    expect(
      evaluateStagedUploadBudget({
        items: [
          ...twoLegalGroups,
          ...Array.from({ length: 4 }, () => ({ sha256: "c".repeat(64), byteLength: fourMiB, groupId: "grp_a" })),
        ],
        isAtomicGroup: true,
      }),
    ).toMatchObject({ ok: false, reason: "group_expanded_bytes_exceeded" });
  });

  test("OUTLINE_BATCH_MAX_OPS (500) is shared identically between ordinary REST and Sync V3 schemas", () => {
    const ops = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        op: "create" as const,
        id: asOutlineNodeId(`nod_limit_${i}`),
        parentNodeId: null,
        contentMarkdown: `n${i}`,
      }));
    expect(OUTLINE_BATCH_MAX_OPS).toBe(500);
    expect(batchOutlineNodesInputSchema.safeParse({ documentId: DOC, operations: ops(500) }).success).toBe(true);
    expect(batchOutlineNodesInputSchema.safeParse({ documentId: DOC, operations: ops(501) }).success).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({ op: "outline.batch", entityId: DOC, operations: ops(500) }).success,
    ).toBe(true);
    expect(
      syncMutationOpSchema.safeParse({ op: "outline.batch", entityId: DOC, operations: ops(501) }).success,
    ).toBe(false);
  });

  test("ACK identity follows legal canonical targets, not an unrelated nested entity", () => {
    const tag = { op: "object.upsert", entityType: "workspace_tag", entityId: "old", payload: { renameTo: "new" } } as const;
    const asset = {
      op: "object.upsert", entityType: "document_asset", entityId: asDocumentAssetId("ast_1"),
      payload: { documentId: DOC, annotationId: asPdfAnnotationId("ann_1"), page: 1, quote: "q", rects: [{ x: 0, y: 0, width: 0.2, height: 0.1 }] },
    } satisfies SyncMutationOp;
    const relation = { op: "relation.mutate", relation: "entity_tag", action: "attach", entityId: asEntityTagId("etg_temp"), targetType: "document", targetId: DOC, tagKey: "#Ink" } as const;
    const task = { op: "object.upsert", entityType: "task", entityId: asTaskId("tsk_here"), payload: { spaceId: SPC, title: "to do" } } as const;
    const rows = [
      { mutationId: "rename", op: tag },
      { mutationId: "annotation", op: asset },
      { mutationId: "wrong_pdf", op: asset },
      { mutationId: "binding", op: relation },
      { mutationId: "wrong_target", op: relation },
      { mutationId: "nested", op: task },
      { mutationId: "spoof", op: task },
    ];
    const binding = { id: "etg_server", entityType: "document", entityId: DOC, tagKey: "ink" };
    const classified = classifyPushBatchAcks(rows, [
      { mutationId: "rename", status: "applied", entityId: "old", canonicalEntityId: "new", entity: { tagKey: "new" } },
      { mutationId: "annotation", status: "applied", canonicalEntityId: "ast_1", entity: { id: "ann_1", assetId: "ast_1" } },
      { mutationId: "wrong_pdf", status: "applied", canonicalEntityId: "ast_1", entity: { id: "ann_2", assetId: "ast_1" } },
      { mutationId: "binding", status: "applied", entityId: "etg_temp", canonicalEntityId: binding.id, entity: binding },
      { mutationId: "wrong_target", status: "applied", entityId: "etg_temp", canonicalEntityId: binding.id, entity: { ...binding, entityId: "doc_other" } },
      { mutationId: "nested", status: "applied", entityId: task.entityId, entity: { id: "tsk_foreign" } },
      { mutationId: "spoof", status: "redirected", entityId: task.entityId, canonicalEntityId: "tsk_other" },
    ]);
    expect(classified.settled.map(({ mutation }) => mutation.mutationId)).toEqual(["rename", "annotation", "binding"]);
    expect(classified.mismatchedTargetMutationIds).toEqual(["wrong_pdf", "wrong_target", "nested", "spoof"]);
  });

  test("natural-key reuses are scoped to the requested object, attachment, role, source and property scope", () => {
    const bind = {
      op: "relation.mutate", relation: "object_blob", action: "bind", targetType: "document", targetId: DOC,
      entityId: asEntityAttachmentId("eatt_local"), blobId: asAttachmentId("att_a"), role: "inline",
    } as const;
    const binding = {
      id: "eatt_saved", objectType: "document", objectId: "doc_canonical", blobId: "att_a",
      role: "inline", source: "explicit", sourceRefId: "",
    };
    const schema = {
      op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityType: "task",
      entityId: asEntityPropertySchemaId("eps_local"), scopeType: "workspace", fields: [],
    } as const;
    const saved = { id: "eps_saved", entityType: "task", scopeType: "workspace", scopeId: null };
    const aliases = new Map([["document:" + DOC, "doc_canonical"]]);
    function canSettle(op: typeof bind | typeof schema, entity: Record<string, unknown>) {
      const canonicalEntityId = op.relation === "object_blob" ? binding.id : saved.id;
      const outcome = classifyPushBatchAcks([{ mutationId: "r", op }], [{
        mutationId: "r", status: "applied", entityId: op.entityId, canonicalEntityId, entity,
      }], aliases);
      return outcome.settled.length === 1;
    }
    expect(canSettle(bind, binding)).toBe(true);
    expect(canSettle(schema, saved)).toBe(true);
    for (const key of Object.keys(binding)) expect(canSettle(bind, { ...binding, [key]: "foreign" })).toBe(false);
    for (const key of Object.keys(saved)) expect(canSettle(schema, { ...saved, [key]: "foreign" })).toBe(false);
    const unbind = { ...bind, action: "unbind" } as const;
    const unbound = classifyPushBatchAcks([{ mutationId: "u", op: unbind }], [{
      mutationId: "u", status: "applied", entityId: unbind.entityId, canonicalEntityId: binding.id,
    }]);
    expect(unbound.settled).toHaveLength(1);
  });

  const taskPatch = (id: string): SyncMutationOp => ({
    op: "object.patch", entityType: "task", entityId: asTaskId(id), patch: { title: "edited" },
  });
  const dailyCreate = {
    op: "object.upsert", entityType: "document", entityId: asDocumentId("doc_local_d"),
    payload: { spaceId: SPC, title: "daily", kind: "article", dailyDate: "2026-12-20", contentMarkdown: "a" },
  } satisfies SyncMutationOp;

  test("a task redirect needs both original coordinates and a matching canonical entity", () => {
    const op = { op: "object.upsert", entityType: "task", entityId: asTaskId("tsk_local"), payload: { spaceId: SPC, title: "T" } } as const;
    const ack = {
      mutationId: "create", status: "redirected", entityType: "task", entityId: op.entityId,
      canonicalEntityId: "tsk_server", entity: { id: "tsk_server" },
    } as const;
    const follow = { mutationId: "edit", op: taskPatch(op.entityId) };
    const batch = [{ mutationId: "create", op }, follow];
    const applied = { mutationId: "edit", status: "applied", entityId: "tsk_server" } as const;
    expect(classifyPushBatchAcks(batch, [applied, ack]).settled).toHaveLength(2);
    for (const invalid of [
      { ...ack, entity: undefined }, { ...ack, entityType: undefined }, { ...ack, entityId: undefined },
      { ...ack, entity: { id: "tsk_other" } }, { ...ack, entityId: "tsk_other" },
      Object.assign({}, ack, { canonicalEntityId: undefined }), { ...ack, entityType: "document" as const },
    ]) {
      expect(classifyPushBatchAcks(batch, [invalid, applied]).settled).toHaveLength(0);
    }
  });

  test("only trusted daily aliases in committed execution units can authorize sibling ACKs", () => {
    const create = { mutationId: "d1", groupId: "daily", op: dailyCreate };
    const patch = {
      mutationId: "d2", op: { op: "object.patch", entityType: "document", entityId: dailyCreate.entityId, patch: { title: "day" } },
    } as const;
    const sibling = { mutationId: "s1", groupId: "daily", op: taskPatch("tsk_s") };
    const redirect = { mutationId: "d1", status: "redirected", entityId: dailyCreate.entityId, canonicalEntityId: "doc_real" } as const;
    const applied = { mutationId: "d2", status: "applied", entityId: "doc_real", entity: { id: "doc_real" } } as const;
    const ok = { mutationId: "s1", status: "applied", entityId: "tsk_s" } as const;
    const frozen = [create, patch, sibling];
    const known = new Map<string, string>();
    const trusted = classifyPushBatchAcks(frozen, [ok, applied, redirect], known);
    expect(trusted.settled.map(({ mutation }) => mutation.mutationId)).toEqual(["d1", "s1", "d2"]);
    expect(known.size).toBe(0);
    for (const invalid of [[redirect, applied], [redirect, redirect, applied, ok],
      [{ ...redirect, entity: { id: "doc_other" } }, applied, ok]]) {
      const result = classifyPushBatchAcks(frozen, invalid, known);
      expect(result.settled).toHaveLength(0);
      expect(result.deferred).toHaveLength(3);
      expect(result.mismatchedTargetMutationIds).toContain("d2");
    }
    expect(classifyPushBatchAcks([patch, create], [redirect, applied]).deferred).toEqual([patch]);
  });

  test("classifyPushBatchAcks and resolveLocalFirstMutationSettlement stay strictly conservative", () => {
    const frozen = [
      { op: taskPatch("tsk_1"), mutationId: "g1", groupId: "grp_1" },
      { op: taskPatch("tsk_1"), mutationId: "g2", groupId: "grp_1" },
      { op: taskPatch("tsk_1"), mutationId: "s_ok" },
      { op: taskPatch("tsk_1"), mutationId: "s_empty_grp", groupId: "" },
      { op: taskPatch("tsk_1"), mutationId: "s_dup" },
      { op: taskPatch("tsk_1"), mutationId: "s_miss" },
    ];
    const classified = classifyPushBatchAcks(frozen, [
      { mutationId: "unknown_x", status: "applied", newVersion: 9 },
      { mutationId: "s_ok", status: "applied", newVersion: 3 },
      { mutationId: "s_empty_grp", status: "applied", newVersion: 6 },
      { mutationId: "g1", status: "applied", newVersion: 2 },
      // g2 missing -> whole grp_1 must defer!
      { mutationId: "s_dup", status: "applied", newVersion: 4 },
      { mutationId: "s_dup", status: "applied", newVersion: 4 },
    ]);
    expect(classified.settled.map((e) => e.mutation.mutationId)).toEqual(["s_ok", "s_empty_grp"]);
    expect(classified.deferred.map((m) => m.mutationId).toSorted()).toEqual(["g1", "g2", "s_dup", "s_miss"]);
    expect(classified.missingMutationIds).toEqual(["g2", "s_miss"]);
    expect(classified.duplicateMutationIds).toEqual(["s_dup"]);
    expect(classified.unknownMutationIds).toEqual(["unknown_x"]);

    // Missing ACK on an empty-string groupId item must NOT defer another empty-string groupId item.
    const emptyGroupMix = classifyPushBatchAcks(
      [
        { op: taskPatch("tsk_1"), mutationId: "eg_ok", groupId: "" },
        { op: taskPatch("tsk_1"), mutationId: "eg_miss", groupId: "" },
      ],
      [{ mutationId: "eg_ok", status: "applied", newVersion: 1 }],
    );
    expect(emptyGroupMix.settled.map((e) => e.mutation.mutationId)).toEqual(["eg_ok"]);
    expect(emptyGroupMix.deferred.map((m) => m.mutationId)).toEqual(["eg_miss"]);

    const identity = {
      namespace: "ns_1",
      entityType: "task" as const,
      entityId: "tsk_1",
      mutationId: "mut_1",
    };
    expect(resolveLocalFirstMutationSettlement({ identity })).toEqual({ ...identity, status: "unknown" });
    expect(
      resolveLocalFirstMutationSettlement({
        identity,
        protocolMismatchBlocked: true,
        outboxEntry: { status: "pending" },
      }),
    ).toMatchObject({ status: "blocked", blockedByProtocolMismatch: true });
    expect(
      resolveLocalFirstMutationSettlement({
        identity,
        protocolMismatchBlocked: true,
        outboxEntry: { status: "in_flight" },
      }),
    ).toMatchObject({ status: "blocked", blockedByProtocolMismatch: true });
    expect(
      resolveLocalFirstMutationSettlement({
        identity,
        protocolMismatchBlocked: true,
        outboxEntry: { status: "conflict", conflict: { reason: "r", baseVersion: 1, serverVersion: 2 } },
      }),
    ).toEqual({ ...identity, status: "conflict", reason: "r", baseVersion: 1, serverVersion: 2 });
    expect(
      resolveLocalFirstMutationSettlement({
        identity,
        outboxEntry: { status: "conflict" },
      }),
    ).toEqual({ ...identity, status: "conflict" });
    expect(
      resolveLocalFirstMutationSettlement({
        identity,
        deadLetterEntry: { errorCode: "BAD", errorMessage: "nope", retryable: false },
      }),
    ).toEqual({ ...identity, status: "rejected", errorCode: "BAD", errorMessage: "nope", retryable: false });
    expect(
      resolveLocalFirstMutationSettlement({
        identity,
        deadLetterEntry: {},
      }),
    ).toEqual({ ...identity, status: "rejected" });
    expect(
      resolveLocalFirstMutationSettlement({
        identity,
        appliedObservation: { ...identity, namespace: "ns_other", outcome: "applied", serverVersion: 2 },
      }),
    ).toEqual({ ...identity, status: "unknown" });
    expect(
      resolveLocalFirstMutationSettlement({
        identity,
        appliedObservation: { ...identity, outcome: "redirected", canonicalEntityId: "doc_real" },
      }),
    ).toMatchObject({ status: "applied", outcome: "redirected", canonicalEntityId: "doc_real" });

    // ACK target checks: foreign entityType/entityId/canonicalEntityId defer (and whole group),
    // while omitted optional fields, entityType-scoped aliases, daily redirects, and daily.append pass.
    const targetCheck = classifyPushBatchAcks(
      [
        { mutationId: "t_alias", op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_tmp"), patch: { title: "edited" } } },
        { mutationId: "t_daily_redir", op: dailyCreate },
        { mutationId: "t_daily_app", op: { op: "daily.append", date: "2026-12-20", entityId: asDocumentId("doc_day"), nodeId: asOutlineNodeId("nod_day"), input: { contentMarkdown: "hi" } } },
        { mutationId: "t_legacy", op: taskPatch("tsk_leg") },
        { mutationId: "t_bad_type", groupId: "grp_bad", op: taskPatch("tsk_a") },
        { mutationId: "t_grp_peer", groupId: "grp_bad", op: taskPatch("tsk_b") },
        { mutationId: "t_bad_canon", op: taskPatch("tsk_c") },
      ],
      [
        { mutationId: "t_alias", status: "applied", entityType: "document", entityId: "doc_canon", canonicalEntityId: "doc_canon" },
        { mutationId: "t_daily_redir", status: "redirected", entityType: "document", entityId: "doc_local_d", canonicalEntityId: "doc_srv_daily" },
        { mutationId: "t_daily_app", status: "applied", entityType: "document", entityId: "nod_day", canonicalEntityId: "doc_srv_daily" },
        { mutationId: "t_legacy", status: "applied", newVersion: 2 },
        { mutationId: "t_bad_type", status: "applied", entityType: "document", entityId: "tsk_a" },
        { mutationId: "t_grp_peer", status: "applied", entityType: "task", entityId: "tsk_b" },
        { mutationId: "t_bad_canon", status: "applied", entityType: "task", entityId: "tsk_c", canonicalEntityId: "tsk_evil" },
      ],
      new Map([["document:doc_tmp", "doc_canon"], ["task:doc_tmp", "tsk_wrong_type"]]),
    );
    expect(targetCheck.settled.map((s) => s.mutation.mutationId)).toEqual([
      "t_alias",
      "t_daily_redir",
      "t_daily_app",
      "t_legacy",
    ]);
    expect(targetCheck.deferred.map((d) => d.mutationId).toSorted()).toEqual([
      "t_bad_canon",
      "t_bad_type",
      "t_grp_peer",
    ]);
    expect(targetCheck.mismatchedTargetMutationIds).toEqual(["t_bad_type", "t_bad_canon"]);
  });
});
