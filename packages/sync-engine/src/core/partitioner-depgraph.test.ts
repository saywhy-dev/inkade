import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asLinkId,
  asObjectId,
  asOutlineNodeId,
  asPdfAnnotationId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asWorkflowStateId,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationOp,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { deriveMutationDependencies } from "./dependency-graph.ts";
import {
  derivePartitionKey,
  findOversizedPushUnit,
  getOpTier,
  packPushBatch,
  toSyncMutationEnvelope,
} from "./partitioner.ts";

const SPC_A = asSpaceId("spc_mut_a");
const SPC_B = asSpaceId("spc_mut_b");
const PRJ_A = asProjectId("prj_mut_a");
const DOC_A = asDocumentId("doc_mut_a");
const DOC_B = asDocumentId("doc_mut_b");
const TSK_A = asTaskId("tsk_mut_a");
const MS_A = asProjectMilestoneId("ms_mut_a");
const WST_A = asWorkflowStateId("wst_mut_a");
const NOD_A = asOutlineNodeId("nod_mut_a");
const CMT_A = asEntityCommentId("cmt_mut_a");
const LNK_A = asLinkId("lnk_mut_a");
const VIEW_A = asSavedViewId("view_mut_a");
const TPL_A = asTemplateId("tpl_mut_a");
const ANN_A = asPdfAnnotationId("ann_mut_a");
const AST_A = asDocumentAssetId("ast_mut_a");

function makeRec(
  mutationId: string,
  clientSeq: number,
  op: SyncMutationOp,
  overrides?: Partial<OutboxMutationRecord>,
): OutboxMutationRecord {
  return {
    mutationId,
    clientId: "cli_mut",
    clientSeq,
    partitionKey: overrides?.partitionKey ?? derivePartitionKey(op),
    dependsOn: overrides?.dependsOn ?? [],
    op,
    status: overrides?.status ?? "pending",
    retryCount: overrides?.retryCount ?? 0,
    nextRetryAt: overrides?.nextRetryAt ?? 0,
    createdAt: "2026-12-11T00:00:00.000Z",
    updatedAt: "2026-12-11T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
    ...(overrides?.groupId !== undefined ? { groupId: overrides.groupId } : {}),
    ...(overrides?.derivedFromMutationId !== undefined
      ? { derivedFromMutationId: overrides.derivedFromMutationId }
      : {}),
  };
}

describe("partitioner.ts boundary & branch coverage", () => {
  test("derivePartitionKey, getOpTier, and toSyncMutationEnvelope handle optional and empty strings cleanly", () => {
    expect(
      derivePartitionKey({
        op: "object.upsert",
        entityType: "document",
        entityId: DOC_A,
        payload: { spaceId: SPC_A, kind: "outline", title: "Blank daily", dailyDate: "", contentMarkdown: "" },
      }),
    ).toBe(`doc:${DOC_A}`);

    expect(
      derivePartitionKey({
        op: "object.upsert",
        entityType: "document",
        entityId: DOC_A,
        payload: { spaceId: SPC_A, kind: "outline", title: "Daily via payload", dailyDate: "2026-12-11", contentMarkdown: "" },
      }),
    ).toBe("daily:2026-12-11");

    expect(
      derivePartitionKey({
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: AST_A,
        transition: "delete",
        transitionParams: { annotationId: ANN_A, documentId: DOC_A },
      }),
    ).toBe(`doc:${DOC_A}`);

    expect(
      derivePartitionKey({
        op: "object.upsert",
        entityType: "project_milestone",
        entityId: MS_A,
        payload: { projectId: PRJ_A, name: "M" },
      }),
    ).toBe(`prj:${PRJ_A}`);

    expect(
      derivePartitionKey({
        op: "relation.mutate",
        relation: "object_blob",
        action: "unbind",
        entityId: asEntityAttachmentId("eatt_1"),
        blobId: asAttachmentId("att_1"),
        targetType: "task",
        targetId: TSK_A,
      }),
    ).toBe(`task:${TSK_A}:att:att_1`);

    expect(getOpTier({ op: "object.lifecycle", entityType: "space", entityId: SPC_A, transition: "archive", transitionParams: { archived: true } })).toBe(1);
    expect(getOpTier({ op: "object.upsert", entityType: "project", entityId: PRJ_A, payload: { spaceId: SPC_A, name: "P" } })).toBe(2);
    expect(getOpTier({ op: "object.upsert", entityType: "task", entityId: TSK_A, payload: { spaceId: SPC_A, title: "T" } })).toBe(3);
    expect(getOpTier({ op: "object.patch", entityType: "user_preferences", entityId: "self", patch: {} })).toBe(4);

    const recEmptyOptionals = makeRec(
      "m_empty",
      1,
      { op: "object.patch", entityType: "user_preferences", entityId: "self", patch: {} },
      { groupId: "", derivedFromMutationId: "", dependsOn: [] },
    );
    const envEmpty = toSyncMutationEnvelope(recEmptyOptionals);
    expect("groupId" in envEmpty).toBe(false);
    expect("derivedFromMutationId" in envEmpty).toBe(false);
    expect("dependsOn" in envEmpty).toBe(false);

    const recWithOptionals = makeRec(
      "m_full",
      2,
      { op: "object.patch", entityType: "user_preferences", entityId: "self", patch: {} },
      { groupId: "grp_1", derivedFromMutationId: "m_0", dependsOn: ["m_prev"] },
    );
    const envFull = toSyncMutationEnvelope(recWithOptionals);
    expect(envFull.groupId).toBe("grp_1");
    expect(envFull.derivedFromMutationId).toBe("m_0");
    expect(envFull.dependsOn).toEqual(["m_prev"]);
  });

  test("packPushBatch handles empty input, maxItems <= 0, retry boundaries, same-tier clientSeq tiebreak, and external deps", () => {
    const t1 = makeRec("m1", 10, { op: "object.patch", entityType: "task", entityId: TSK_A, patch: { title: "B" } }, { dependsOn: ["external_done"] });
    const t2 = makeRec("m2", 2, { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_b"), patch: { title: "A" } });
    expect(packPushBatch([], { now: 100 })).toEqual([]);
    expect(packPushBatch([t1], { now: 100, maxItems: 0 })).toEqual([]);
    expect(packPushBatch([t1], { now: 100, maxItems: -1 })).toEqual([]);

    const packedOrder = packPushBatch([t1, t2], { now: 100 });
    expect(packedOrder.map((r) => r.mutationId)).toEqual(["m2", "m1"]);
    // maxItems: 2 strictly stops at 2 items even when 4 ready items exist (kills < -> <=)
    const m3 = makeRec("m3", 11, { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_c"), patch: { title: "C" } });
    const m4 = makeRec("m4", 12, { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_d"), patch: { title: "D" } });
    expect(packPushBatch([t1, t2, m3, m4], { now: 100, maxItems: 2 }).map((r) => r.mutationId)).toEqual(["m2", "m1"]);

    // Always emits >= 1 item when batch is empty even if serialized item exceeds maxBytes
    const oversizedSingle = packPushBatch([t1, t2], { now: 100, maxBytes: 10 });
    expect(oversizedSingle.map((r) => r.mutationId)).toEqual(["m2"]);

    // Exact byte boundary between 1st and 2nd non-group item using direct JSON.stringify oracle
    const wireSizeOf = (rows: readonly OutboxMutationRecord[]) =>
      new TextEncoder().encode(
        JSON.stringify({
          clientId: rows[0]?.clientId ?? "cli_mut",
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: rows.map(toSyncMutationEnvelope),
        }),
      ).byteLength;
    const exactTwoBytes = wireSizeOf([t2, t1]);
    const exactFit = packPushBatch([t1, t2], { now: 100, maxBytes: exactTwoBytes });
    expect(exactFit.map((r) => r.mutationId)).toEqual(["m2", "m1"]);
    const oneByteShort = packPushBatch([t1, t2], { now: 100, maxBytes: exactTwoBytes - 1 });
    expect(oneByteShort.map((r) => r.mutationId)).toEqual(["m2"]);

    // Pending known dep blocks child until parent included in round 1
    const depChild = makeRec("m_child", 3, { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_c"), patch: { title: "C" } }, { dependsOn: ["m2"] });
    const chained = packPushBatch([depChild, t2], { now: 100 });
    expect(chained.map((r) => r.mutationId)).toEqual(["m2", "m_child"]);

    // Same-partition prose.patch + optimistic-locked document object.patch must split across rounds so rebase precedes push
    const proseFirst = makeRec("doc_prose", 1, {
      op: "prose.patch",
      documentId: DOC_A,
      baseVersion: 1,
      baseContentSha256: "0".repeat(64),
      contentMarkdown: "edited body",
      referencedAttachmentIds: [],
    });
    const docMetaAfterProse = makeRec("doc_meta", 2, {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_A,
      expectedVersion: 1,
      patch: { triagePatch: { archived: true } },
    });
    const unrelatedDocMeta = makeRec("doc_other", 3, {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_B,
      expectedVersion: 1,
      patch: { triagePatch: { archived: true } },
    });
    expect(packPushBatch([proseFirst, docMetaAfterProse, unrelatedDocMeta], { now: 100 }).map((r) => r.mutationId)).toEqual([
      "doc_prose",
      "doc_other",
    ]);
  });

  test("packPushBatch enforces atomic groupId blocking, retryAt boundary, partition HoL, slot/byte caps, and intra-group topo sort", () => {
    const opG1: SyncMutationOp = { op: "object.upsert", entityType: "project", entityId: PRJ_A, payload: { spaceId: SPC_A, name: "P" } };
    const opG2: SyncMutationOp = { op: "object.upsert", entityType: "task", entityId: TSK_A, payload: { spaceId: SPC_A, projectId: PRJ_A, title: "T" } };

    // Group member status != pending blocks unrelated sibling in same group even without dependsOn & nextRetryAt <= now
    const blockedStatus = [
      makeRec("g_bad", 1, opG1, { groupId: "grp_status", status: "blocked_by_dependency", nextRetryAt: 0 }),
      makeRec("g_ok", 2, opG2, { groupId: "grp_status", status: "pending", nextRetryAt: 0 }),
    ];
    expect(packPushBatch(blockedStatus, { now: 1000 })).toEqual([]);

    // Mixed tiers inside group: higher-priority tier 2 (clientSeq=10) must sort BEFORE tier 4 (clientSeq=1),
    // and atomic group is NEVER split when maxItems=1 and batchIsEmpty=true (ships whole group cleanly!).
    const mixedTierLate = makeRec("mt_t4", 1, { op: "object.patch", entityType: "task", entityId: TSK_A, patch: { title: "T4" } }, { groupId: "grp_mix" });
    const mixedTierEarly = makeRec("mt_t2", 10, opG1, { groupId: "grp_mix" });
    expect(packPushBatch([mixedTierLate, mixedTierEarly], { now: 0, maxItems: 1 }).map((r) => r.mutationId)).toEqual([
      "mt_t2",
      "mt_t4",
    ]);

    // nextRetryAt === now is READY (> now blocks, === now must proceed!)
    const retryBoundary = [
      makeRec("g1", 5, opG1, { groupId: "grp_now", nextRetryAt: 1000 }),
      makeRec("g2", 4, opG2, { groupId: "grp_now", nextRetryAt: 1000, dependsOn: ["g1", "acked_ext"] }),
    ];
    expect(packPushBatch(retryBoundary, { now: 1000 }).map((r) => r.mutationId)).toEqual(["g1", "g2"]);
    expect(packPushBatch(retryBoundary, { now: 999 })).toEqual([]);

    // Same-tier reversed clientSeq order inside group must sort ascending by clientSeq
    const sameTierA = makeRec("st_a", 20, { op: "object.patch", entityType: "task", entityId: TSK_A, patch: { title: "20" } }, { groupId: "grp_same" });
    const sameTierB = makeRec(
      "st_b",
      10,
      { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_st_b"), patch: { title: "10" } },
      { groupId: "grp_same" },
    );
    expect(packPushBatch([sameTierA, sameTierB], { now: 0 }).map((r) => r.mutationId)).toEqual(["st_b", "st_a"]);

    // Cyclic dependency inside group returns null and skips group cleanly while packing unrelated item
    const cyc1 = makeRec("c1", 1, opG1, { groupId: "grp_cyc", dependsOn: ["c2"] });
    const cyc2 = makeRec("c2", 2, opG2, { groupId: "grp_cyc", dependsOn: ["c1"] });
    const free = makeRec("free", 3, { op: "object.patch", entityType: "user_preferences", entityId: "self", patch: {} });
    expect(packPushBatch([cyc1, cyc2, free], { now: 0 }).map((r) => r.mutationId)).toEqual(["free"]);

    // Unrelated ungrouped mutation ahead on the SAME partition prevents committing atomic group
    const blockerSamePartition = makeRec(
      "blk",
      1,
      { op: "object.patch", entityType: "task", entityId: TSK_A, patch: { title: "Wait" } },
      { nextRetryAt: 9999 },
    );
    const blockedByPartitionHead = [
      blockerSamePartition,
      makeRec("gp1", 2, opG1, { groupId: "grp_hol" }),
      makeRec("gp2", 3, { op: "object.patch", entityType: "task", entityId: TSK_A, patch: { title: "InGrp" } }, { groupId: "grp_hol" }),
    ];
    expect(packPushBatch(blockedByPartitionHead, { now: 100 })).toEqual([]);

    // Same-partition group siblings skip past groupIds cleanly (group on same partition commits both!)
    const samePartGrp = [
      makeRec("sp1", 1, { op: "object.upsert", entityType: "task", entityId: TSK_A, payload: { spaceId: SPC_A, title: "S1" } }, { groupId: "grp_sp" }),
      makeRec("sp2", 2, { op: "object.patch", entityType: "task", entityId: TSK_A, patch: { title: "S2" } }, { groupId: "grp_sp", dependsOn: ["sp1"] }),
    ];
    expect(packPushBatch(samePartGrp, { now: 100 }).map((r) => r.mutationId)).toEqual(["sp1", "sp2"]);

    // Exact remainingSlots & remainingBytes boundaries when batch is NON-EMPTY (batchIsEmpty = false)
    const tier1Head = makeRec("head1", 1, { op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "S" } });
    const twoItemGrp = [
      makeRec("gm1", 2, opG1, { groupId: "grp_fit" }),
      makeRec("gm2", 3, opG2, { groupId: "grp_fit", dependsOn: ["gm1"] }),
    ];
    const exactAllThreeBytes = new TextEncoder().encode(
      JSON.stringify({
        clientId: tier1Head.clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [tier1Head, ...twoItemGrp].map(toSyncMutationEnvelope),
      }),
    ).byteLength;

    // remainingSlots === 2 matches group size 2 cleanly
    expect(packPushBatch([tier1Head, ...twoItemGrp], { now: 100, maxItems: 3 }).map((r) => r.mutationId)).toEqual([
      "head1",
      "gm1",
      "gm2",
    ]);
    // maxItems: 2 leaves remainingSlots = 1 < 2 -> refuses partial group when batch non-empty
    expect(packPushBatch([tier1Head, ...twoItemGrp], { now: 100, maxItems: 2 }).map((r) => r.mutationId)).toEqual([
      "head1",
    ]);
    // batchIsEmpty = true with maxItems: 1 keeps atomic group intact instead of splitting via .slice()
    expect(packPushBatch(twoItemGrp, { now: 100, maxItems: 1, maxBytes: 1 }).map((r) => r.mutationId)).toEqual([
      "gm1",
      "gm2",
    ]);
    // Exact byte boundary with batchIsEmpty = false
    expect(
      packPushBatch([tier1Head, ...twoItemGrp], { now: 100, maxBytes: exactAllThreeBytes }).map(
        (r) => r.mutationId,
      ),
    ).toEqual(["head1", "gm1", "gm2"]);
    expect(
      packPushBatch([tier1Head, ...twoItemGrp], { now: 100, maxBytes: exactAllThreeBytes - 1 }).map(
        (r) => r.mutationId,
      ),
    ).toEqual(["head1"]);
  });

  test("wire budget measures actual escaped UTF-8 envelope and not a fixed header allowance", () => {
    for (const clientId of ["c", "账".repeat(112)]) {
      const rows = ["a", "b"].map((id, index) => makeRec(
        id, index + 1,
        { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_" + id), patch: { title: '病历\n"🎈' } },
        { dependsOn: ["mut_archived"], derivedFromMutationId: "mut_origin" },
      )).map((row) => ({ ...row, clientId }));
      const exact = new TextEncoder().encode(JSON.stringify({
        clientId, protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations: rows.map(toSyncMutationEnvelope),
      })).byteLength;
      expect(packPushBatch(rows, { now: 0, maxBytes: exact })).toEqual(rows);
      expect(packPushBatch(rows, { now: 0, maxBytes: exact - 1 })).toEqual(rows.slice(0, 1));
    }

    // Sender clientId override MUST supersede stored legacy outbox clientId when budgeting wire bytes.
    const storedRows = ["x", "y"].map((id, index) => makeRec(
      id, index + 1,
      { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_ovr_" + id), patch: { title: "ok" } },
    )).map((row) => ({ ...row, clientId: "s" }));
    const senderClientId = `cli_${"汉".repeat(30)}\n"🎈`;
    const senderExact = new TextEncoder().encode(JSON.stringify({
      clientId: senderClientId, protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations: storedRows.map(toSyncMutationEnvelope),
    })).byteLength;
    expect(packPushBatch(storedRows, { now: 0, maxBytes: senderExact, clientId: senderClientId })).toEqual(storedRows);
    expect(packPushBatch(storedRows, { now: 0, maxBytes: senderExact - 1, clientId: senderClientId })).toEqual(storedRows.slice(0, 1));
  });

  test("staged atomic edits are sized by their effective wire references without replacing outbox content", () => {
    const contentMarkdown = "稿".repeat(160_000);
    const rows = [DOC_A, DOC_B].map((documentId, i) => makeRec(
      "staged_" + i, i + 1,
      {
        op: "prose.patch", documentId, baseVersion: 1, baseContentSha256: "0".repeat(64),
        contentMarkdown, referencedAttachmentIds: [],
      },
      { groupId: "grp_two_drafts" },
    ));
    expect(packPushBatch(rows, { now: 0, maxItems: 1 })).toEqual(rows);
    expect(findOversizedPushUnit(rows, 0)).toBeNull();
    for (const row of rows) expect(row.op).toMatchObject({ contentMarkdown });
  });

  test("P1-2: refuses over-limit atomic groups without splitting and detects oversized groups cleanly", () => {
    // 1. Atomic group at exact SYNC_MAX_PUSH_BATCH_SIZE commits intact; +1 member is refused & flagged oversized
    const exactCapGroup = Array.from({ length: SYNC_MAX_PUSH_BATCH_SIZE }, (_, idx) =>
      makeRec(
        `cap_${idx}`,
        idx + 1,
        { op: "object.patch", entityType: "task", entityId: asTaskId(`tsk_cap_${idx}`), patch: { title: "x" } },
        { groupId: "grp_cap" },
      ),
    );
    expect(packPushBatch(exactCapGroup, { now: 0, maxItems: 1 })).toHaveLength(SYNC_MAX_PUSH_BATCH_SIZE);
    expect(findOversizedPushUnit(exactCapGroup, 0)).toBeNull();

    const overCapGroup = [
      ...exactCapGroup,
      makeRec(
        "cap_overflow",
        SYNC_MAX_PUSH_BATCH_SIZE + 1,
        { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_cap_over"), patch: { title: "x" } },
        { groupId: "grp_cap" },
      ),
    ];
    expect(packPushBatch(overCapGroup, { now: 0, maxItems: 1 })).toEqual([]);
    expect(findOversizedPushUnit(overCapGroup, 0)?.records).toHaveLength(SYNC_MAX_PUSH_BATCH_SIZE + 1);

    // 2. Multi-member group exceeding SYNC_MAX_BATCH_BYTES (512 KB) is refused & flagged oversized (never split!)
    const halfMax = Math.floor(SYNC_MAX_BATCH_BYTES / 2) + 512;
    const hugeA = makeRec(
      "hb_a",
      1,
      {
        op: "prose.patch",
        documentId: DOC_A,
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: "a".repeat(halfMax),
        contentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
      },
      { groupId: "grp_huge" },
    );
    const hugeB = makeRec(
      "hb_b",
      2,
      {
        op: "prose.patch",
        documentId: DOC_B,
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: "b".repeat(halfMax),
        contentSha256: "b".repeat(64),
        referencedAttachmentIds: [],
      },
      { groupId: "grp_huge" },
    );
    expect(packPushBatch([hugeA, hugeB], { now: 0 })).toEqual([]);
    expect(findOversizedPushUnit([hugeA, hugeB], 0)?.records.map((m) => m.mutationId)).toEqual(["hb_a", "hb_b"]);

    // Blocked oversized group is ignored by findOversizedPushUnit until unblocked
    expect(findOversizedPushUnit([{ ...hugeA, status: "blocked_by_dependency" }, hugeB], 0)).toBeNull();

    // Single oversized member group is NOT split or flagged as multi-member group overflow (413 handler handles it)
    expect(packPushBatch([hugeA], { now: 0 })).toHaveLength(1);
    expect(findOversizedPushUnit([hugeA], 0)).toBeNull();

    // Atomic group mutating DOC_A prevents packing a subsequent optimistic-locked doc patch in the same batch
    const docGroup = [
      makeRec(
        "dg_prose",
        1,
        {
          op: "prose.patch",
          documentId: DOC_A,
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: "grouped prose",
          contentSha256: "b".repeat(64),
          referencedAttachmentIds: [],
        },
        { groupId: "grp_doc_ver" },
      ),
      makeRec(
        "dg_task",
        2,
        { op: "object.patch", entityType: "task", entityId: TSK_A, patch: { title: "grouped" } },
        { groupId: "grp_doc_ver" },
      ),
    ];
    const trailingDocPatch = makeRec("dg_meta", 3, {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_A,
      expectedVersion: 1,
      patch: { triagePatch: { archived: true } },
    });
    expect(packPushBatch([...docGroup, trailingDocPatch], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "dg_prose",
      "dg_task",
    ]);

    // Cover every document version-mutating op and non-locked sibling variant in partitioner
    const outlineFirst = makeRec("op_outline", 1, {
      op: "outline.batch",
      entityId: DOC_A,
      operations: [{ op: "create", id: NOD_A, parentNodeId: null, contentMarkdown: "N" }],
    });
    const lockedMetaAfterOutline = makeRec("op_meta_after_outline", 2, {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_A,
      expectedVersion: 1,
      patch: { pinned: true },
    });
    expect(packPushBatch([outlineFirst, lockedMetaAfterOutline], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_outline",
    ]);

    const docPatchFirst = makeRec("op_doc_patch", 1, {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_A,
      expectedVersion: 1,
      patch: { title: "T1" },
    });
    const lockedProseAfterDocPatch = makeRec("op_prose_after_patch", 2, {
      op: "prose.patch",
      documentId: DOC_A,
      baseVersion: 1,
      baseContentSha256: "0".repeat(64),
      contentMarkdown: "body",
      referencedAttachmentIds: [],
    });
    expect(packPushBatch([docPatchFirst, lockedProseAfterDocPatch], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_doc_patch",
    ]);

    const docLifecycleFirst = makeRec("op_doc_restore", 1, {
      op: "object.lifecycle",
      entityType: "document",
      entityId: DOC_A,
      transition: "restore",
    });
    expect(packPushBatch([docLifecycleFirst, lockedMetaAfterOutline], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_doc_restore",
    ]);

    // Optimistic-locked non-document object.patch / object.lifecycle split across rounds; unlocked variants pack together
    const taskPatchA = makeRec("op_task_1", 1, {
      op: "object.patch",
      entityType: "task",
      entityId: TSK_A,
      expectedVersion: 1,
      patch: { title: "A" },
    });
    const taskPatchB = makeRec("op_task_2", 2, {
      op: "object.patch",
      entityType: "task",
      entityId: TSK_A,
      expectedVersion: 1,
      patch: { title: "B" },
    });
    expect(packPushBatch([taskPatchA, taskPatchB], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_task_1",
    ]);
    const taskLifecycleLocked = makeRec("op_task_lc", 2, {
      op: "object.lifecycle",
      entityType: "task",
      entityId: TSK_A,
      expectedVersion: 1,
      transition: "trash",
    });
    expect(packPushBatch([taskPatchA, taskLifecycleLocked], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_task_1",
    ]);
    const customPatchA = makeRec("op_custom_1", 1, {
      op: "object.patch",
      entityType: "custom:note",
      entityId: asObjectId("obj_custom_1"),
      expectedVersion: 1,
      patch: { title: "C1" },
    });
    const customPatchB = makeRec("op_custom_2", 2, {
      op: "object.patch",
      entityType: "custom:note",
      entityId: asObjectId("obj_custom_1"),
      expectedVersion: 1,
      patch: { title: "C2" },
    });
    expect(packPushBatch([customPatchA, customPatchB], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_custom_1",
    ]);
    const unlockedTaskA = makeRec("op_task_u1", 1, {
      op: "object.patch",
      entityType: "task",
      entityId: TSK_A,
      patch: { title: "U1" },
    });
    const unlockedTaskB = makeRec("op_task_u2", 2, {
      op: "object.patch",
      entityType: "task",
      entityId: TSK_A,
      patch: { title: "U2" },
    });
    expect(packPushBatch([unlockedTaskA, unlockedTaskB], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_task_u1",
      "op_task_u2",
    ]);

    const projectLifecycleFirst = makeRec("op_prj_arch", 1, {
      op: "object.lifecycle",
      entityType: "project",
      entityId: PRJ_A,
      transition: "archive",
      transitionParams: { archived: true },
    });
    const projectPatchSecond = makeRec("op_prj_patch", 2, {
      op: "object.patch",
      entityType: "project",
      entityId: PRJ_A,
      patch: { name: "Renamed" },
    });
    expect(packPushBatch([projectLifecycleFirst, projectPatchSecond], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_prj_arch",
      "op_prj_patch",
    ]);

    const unlockedDocPatch = makeRec("op_doc_unlocked", 2, {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_A,
      patch: { pinned: false },
    });
    expect(packPushBatch([docPatchFirst, unlockedDocPatch], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_doc_patch",
      "op_doc_unlocked",
    ]);
    expect(packPushBatch([docPatchFirst, docLifecycleFirst], { now: 0 }).map((r) => r.mutationId)).toEqual([
      "op_doc_patch",
      "op_doc_restore",
    ]);
  });
});

describe("dependency-graph.ts full op & option boundary coverage", () => {
  test("deriveMutationDependencies supports string excludeId, options.excludeMutationId, and maxClientSeq boundary", () => {
    const spcAUpsert = makeRec("m_spc_1", 4, { op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "A" } });
    const spcAExactSeq5 = makeRec("m_spc_5", 5, { op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "A2" } });
    const spcASeq6 = makeRec("m_spc_6", 6, { op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "A3" } });
    const docOp: SyncMutationOp = {
      op: "object.upsert",
      entityType: "document",
      entityId: DOC_A,
      payload: { spaceId: SPC_A, kind: "article", title: "D", contentMarkdown: "" },
    };

    // String form excludes exact mutationId
    expect(deriveMutationDependencies(docOp, [spcAUpsert, spcAExactSeq5], "m_spc_1")).toEqual(["m_spc_5"]);
    // Options excludeMutationId + maxClientSeq (< maxClientSeq included, >= maxClientSeq excluded!)
    expect(
      deriveMutationDependencies(docOp, [spcAUpsert, spcAExactSeq5, spcASeq6], {
        excludeMutationId: "m_nonexistent",
        maxClientSeq: 5,
      }),
    ).toEqual(["m_spc_1"]);
    // Empty options includes all
    expect(deriveMutationDependencies(docOp, [spcAUpsert, spcAExactSeq5], {})).toEqual(["m_spc_1", "m_spc_5"]);
  });

  test("deriveMutationDependencies covers all V3 entity operations and edge guards", () => {
    const spcAUpsert = makeRec("d_spcA", 1, { op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "A" } });
    const spcBUpsert = makeRec("d_spcB", 2, { op: "object.upsert", entityType: "space", entityId: SPC_B, payload: { name: "B" } });
    const docCreate = makeRec("d_docA", 3, {
      op: "object.upsert",
      entityType: "document",
      entityId: DOC_A,
      payload: { spaceId: SPC_A, kind: "outline", title: "Doc", contentMarkdown: "" },
    });
    const docBCreate = makeRec("d_docB", 4, {
      op: "object.upsert",
      entityType: "document",
      entityId: DOC_B,
      payload: { spaceId: SPC_A, kind: "article", title: "Guide", contentMarkdown: "" },
    });
    const nodeCreate = makeRec(
      "d_nodA",
      5,
      { op: "outline.batch", entityId: DOC_A, operations: [{ op: "create", id: NOD_A, parentNodeId: null, contentMarkdown: "Root" }] },
    );
    const prjCreate = makeRec("d_prjA", 6, { op: "object.upsert", entityType: "project", entityId: PRJ_A, payload: { spaceId: SPC_A, name: "Prj" } });
    const wfUpsert = makeRec("d_wstA", 7, { op: "object.upsert", entityType: "workflow_state", entityId: WST_A, payload: { scopeType: "space", scopeId: SPC_A, name: "Todo", category: "backlog" } });
    const tskCreate = makeRec("d_tskA", 8, { op: "object.upsert", entityType: "task", entityId: TSK_A, payload: { spaceId: SPC_A, projectId: PRJ_A, title: "Task" } });
    const svUpsert = makeRec("d_viewA", 9, { op: "object.upsert", entityType: "saved_view", entityId: VIEW_A, payload: { targetEntityType: "task", name: "V", displayMode: "table" } });
    const tplUpsert = makeRec("d_tplA", 10, { op: "object.upsert", entityType: "document_template", entityId: TPL_A, payload: { name: "Tpl", kind: "article", contentMarkdown: "#" } });
    const annUpsert = makeRec("d_annA", 11, {
      op: "object.upsert",
      entityType: "document_asset",
      entityId: AST_A,
      payload: { annotationId: ANN_A, documentId: DOC_A, page: 1, rects: [{ x: 0, y: 0, width: 0.1, height: 0.1 }], quote: "q" },
    });

    const pool = [spcAUpsert, spcBUpsert, docCreate, docBCreate, nodeCreate, prjCreate, wfUpsert, tskCreate, svUpsert, tplUpsert, annUpsert];

    // document patch with and without spaceId
    expect([...deriveMutationDependencies({ op: "object.patch", entityType: "document", entityId: DOC_A, patch: { spaceId: SPC_B } }, pool)].sort()).toEqual(["d_docA", "d_spcB"]);
    expect(deriveMutationDependencies({ op: "object.patch", entityType: "document", entityId: DOC_A, patch: { title: "X" } }, pool)).toEqual(["d_docA"]);
    expect(deriveMutationDependencies({ op: "object.lifecycle", entityType: "document", entityId: DOC_A, transition: "trash" }, pool)).toEqual(["d_docA"]);

    // daily.append with parentNodeId + embeddedEntity vs bare daily.append
    expect(
      [
        ...deriveMutationDependencies(
          {
            op: "daily.append",
            entityId: "daily:2026-12-11",
            date: "2026-12-11",
            nodeId: asOutlineNodeId("nod_daily"),
            input: { contentMarkdown: "hi", parentNodeId: NOD_A, embeddedEntity: { entityType: "task", entityId: TSK_A } },
          },
          pool,
        ),
      ].sort(),
    ).toEqual(["d_docA", "d_nodA", "d_tskA"]);
    expect(
      deriveMutationDependencies(
        {
          op: "daily.append",
          entityId: "daily:2026-12-11",
          date: "2026-12-11",
          nodeId: asOutlineNodeId("nod_daily_2"),
          input: { contentMarkdown: "bare" },
        },
        pool,
      ),
    ).toEqual([]);

    // space upsert self-parent guard (parentId === entityId ignored, parentId !== entityId + guidanceDocId added)
    expect(
      [
        ...deriveMutationDependencies(
          { op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "Self", parentId: SPC_A, guidanceDocId: DOC_B } },
          pool,
        ),
      ],
    ).toEqual(["d_docB"]);
    expect(
      [
        ...deriveMutationDependencies(
          { op: "object.upsert", entityType: "space", entityId: SPC_A, payload: { name: "Child", parentId: SPC_B, guidanceDocId: DOC_B } },
          pool,
        ),
      ].sort(),
    ).toEqual(["d_docB", "d_spcB"]);
    expect(deriveMutationDependencies({ op: "object.lifecycle", entityType: "space", entityId: SPC_A, transition: "archive", transitionParams: { archived: true } }, pool)).toEqual(["d_spcA"]);

    // saved_view upsert covering all filter branches
    expect(
      [
        ...deriveMutationDependencies(
          {
            op: "object.upsert",
            entityType: "saved_view",
            entityId: VIEW_A,
            payload: {
              targetEntityType: "task",
              name: "V",
              displayMode: "board",
              filter: {
                spaceId: SPC_A,
                projectId: PRJ_A,
                taskFilter: { spaceId: SPC_B, projectId: PRJ_A, statusId: WST_A },
              },
            },
          },
          pool,
        ),
      ].sort(),
    ).toEqual(["d_prjA", "d_spcA", "d_spcB", "d_wstA"]);
    expect(deriveMutationDependencies({ op: "object.lifecycle", entityType: "saved_view", entityId: VIEW_A, transition: "delete" }, pool)).toEqual(["d_viewA"]);
    expect(deriveMutationDependencies({ op: "object.lifecycle", entityType: "document_template", entityId: TPL_A, transition: "delete" }, pool)).toEqual(["d_tplA"]);

    // document_asset annotation upsert & lifecycle delete
    expect(
      [
        ...deriveMutationDependencies(
          {
            op: "object.upsert",
            entityType: "document_asset",
            entityId: AST_A,
            payload: { annotationId: ANN_A, documentId: DOC_A, noteNodeId: NOD_A, page: 1, rects: [{ x: 0, y: 0, width: 0.1, height: 0.1 }], quote: "q" },
          },
          pool,
        ),
      ].sort(),
    ).toEqual(["d_docA", "d_nodA"]);
    expect(
      [
        ...deriveMutationDependencies(
          {
            op: "object.lifecycle",
            entityType: "document_asset",
            entityId: AST_A,
            transition: "delete",
            transitionParams: { annotationId: ANN_A, documentId: DOC_A },
          },
          pool,
        ),
      ].sort(),
    ).toEqual(["d_annA", "d_docA"]);

    // work items + collab ops + static/no-dep ops
    expect(deriveMutationDependencies({ op: "object.patch", entityType: "task", entityId: TSK_A, patch: { title: "u" } }, pool)).toEqual(["d_tskA"]);
    expect([...deriveMutationDependencies({ op: "relation.mutate", relation: "entity_comment", action: "create", entityId: CMT_A, targetType: "document", targetId: DOC_A, spaceId: SPC_A, input: { targetType: "document", targetId: DOC_A, bodyMarkdown: "x" } }, pool)].sort()).toEqual(["d_docA", "d_spcA"]);
    expect([...deriveMutationDependencies({ op: "relation.mutate", relation: "entity_link", action: "create", entityId: LNK_A, input: { srcType: "document", srcId: DOC_A, dstType: "task", dstId: TSK_A } }, pool)].sort()).toEqual(["d_docA", "d_tskA"]);
    expect(deriveMutationDependencies({ op: "object.upsert", entityType: "workspace_tag", entityId: "t", payload: { displayName: "T" } }, pool)).toEqual([]);
    expect(deriveMutationDependencies({ op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: asEntityPropertySchemaId("eps_1"), entityType: "task", scopeType: "project", scopeId: PRJ_A, fields: [] }, pool)).toEqual(["d_prjA"]);
    expect(deriveMutationDependencies({ op: "object.upsert", entityType: "project_milestone", entityId: MS_A, payload: { projectId: PRJ_A, name: "M" } }, pool)).toEqual(["d_prjA"]);

    // P1-8 Edge 1: template-scoped entity_property_schema depends on document_template upsert & tier is not inverted
    const schemaTemplateOp: SyncMutationOp = {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "upsert",
      entityId: asEntityPropertySchemaId("eps_tpl_1"),
      entityType: "document",
      scopeType: "template",
      scopeId: TPL_A,
      fields: [],
    };
    expect(deriveMutationDependencies(schemaTemplateOp, pool)).toEqual(["d_tplA"]);
    expect(getOpTier(schemaTemplateOp)).toBeGreaterThanOrEqual(getOpTier(tplUpsert.op));

    // P1-8 Edge 2: cross-partition daily.append -> outline.batch node references (update/move/delete/parent/after/before)
    const dailyNode = asOutlineNodeId("nod_daily_created");
    const siblingNode = asOutlineNodeId("nod_sibling");
    const dailyAppend = makeRec("d_daily_app", 12, {
      op: "daily.append",
      entityId: "daily:2026-12-11",
      date: "2026-12-11",
      nodeId: dailyNode,
      input: { contentMarkdown: "From daily" },
    });
    const poolWithDaily = [...pool, dailyAppend];
    expect(
      [...deriveMutationDependencies(
        {
          op: "outline.batch",
          entityId: DOC_A,
          operations: [{ op: "update", nodeId: dailyNode, contentMarkdown: "Updated" }],
        },
        poolWithDaily,
      )].sort(),
    ).toEqual(["d_daily_app", "d_docA"]);
    expect(
      [...deriveMutationDependencies(
        {
          op: "outline.batch",
          entityId: DOC_A,
          operations: [
            { op: "create", id: siblingNode, parentNodeId: dailyNode, afterNodeId: dailyNode, beforeNodeId: dailyNode, contentMarkdown: "Child" },
            { op: "update", nodeId: siblingNode, contentMarkdown: "Self edit must not self-dep" },
          ],
        },
        poolWithDaily,
      )].sort(),
    ).toEqual(["d_daily_app", "d_docA"]);
    expect(
      [...deriveMutationDependencies(
        {
          op: "outline.batch",
          entityId: DOC_A,
          operations: [{ op: "move", nodeId: dailyNode, parentNodeId: NOD_A, afterNodeId: NOD_A, beforeNodeId: NOD_A }],
        },
        poolWithDaily,
      )].sort(),
    ).toEqual(["d_daily_app", "d_docA", "d_nodA"]);
    expect(
      [...deriveMutationDependencies(
        {
          op: "outline.batch",
          entityId: DOC_A,
          operations: [{ op: "delete", nodeId: dailyNode }],
        },
        poolWithDaily,
      )].sort(),
    ).toEqual(["d_daily_app", "d_docA"]);

    // P1-8 Edge 3: entity_link update patch.dstId depends on target entity create (entityId or outline node)
    const lnkCreate = makeRec("d_lnkA", 13, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: LNK_A,
      input: { srcType: "document", srcId: DOC_A, dstType: "document", dstId: DOC_B },
    });
    expect(
      [...deriveMutationDependencies(
        {
          op: "relation.mutate",
          relation: "entity_link",
          action: "update",
          entityId: LNK_A,
          patch: { dstId: TSK_A, anchor: { nodeId: dailyNode } },
        },
        [...poolWithDaily, lnkCreate],
      )].sort(),
    ).toEqual(["d_daily_app", "d_lnkA", "d_tskA"]);

    // Space property schemas, null anchor guard, mirrorOfNodeId on create, milestone lifecycle, and object_blob unbind
    const spaceSchemaA = makeRec("d_eps_spc_a", 14, {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "upsert",
      entityId: asEntityPropertySchemaId("eps_mut_spc_a"),
      entityType: "document",
      scopeType: "space",
      scopeId: SPC_A,
      fields: [],
    });
    const spaceSchemaB = makeRec("d_eps_spc_b", 15, {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "upsert",
      entityId: asEntityPropertySchemaId("eps_mut_spc_b"),
      entityType: "document",
      scopeType: "space",
      scopeId: SPC_B,
      fields: [],
    });
    const customDocInSpcA: SyncMutationOp = {
      op: "object.upsert",
      entityType: "custom:mut_asset",
      entityId: asObjectId("obj_mut_1"),
      payload: { spaceId: SPC_A, title: "Obj A" },
    };
    expect(
      deriveMutationDependencies(customDocInSpcA, [spaceSchemaA, spaceSchemaB]),
    ).toEqual(["d_eps_spc_a"]);

    expect(
      deriveMutationDependencies(
        {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: CMT_A,
          targetType: "document",
          targetId: DOC_A,
          input: { targetType: "document", targetId: DOC_A, bodyMarkdown: "hi", anchor: null },
        },
        poolWithDaily,
      ),
    ).toEqual(["d_docA"]);

    expect(
      [...deriveMutationDependencies(
        {
          op: "outline.batch",
          entityId: DOC_A,
          operations: [{ op: "create", id: siblingNode, mirrorOfNodeId: dailyNode, contentMarkdown: "Mirror" }],
        },
        poolWithDaily,
      )].sort(),
    ).toEqual(["d_daily_app", "d_docA"]);

    const msCreate = makeRec("d_msA", 16, {
      op: "object.upsert",
      entityType: "project_milestone",
      entityId: MS_A,
      payload: { projectId: PRJ_A, name: "M1" },
    });
    expect(
      [...deriveMutationDependencies(
        {
          op: "object.lifecycle",
          entityType: "project_milestone",
          entityId: MS_A,
          transition: "delete",
          transitionParams: { projectId: PRJ_A },
        },
        [...poolWithDaily, msCreate],
      )].sort(),
    ).toEqual(["d_msA", "d_prjA"]);

    const blobId = asAttachmentId("att_dep_1");
    const eattId = asEntityAttachmentId("eatt_dep_1");
    const blobBind = makeRec("d_blob_bind", 17, {
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: eattId,
      blobId,
      targetType: "document",
      targetId: DOC_A,
      role: "attachment",
    });
    expect(
      [...deriveMutationDependencies(
        {
          op: "relation.mutate",
          relation: "object_blob",
          action: "unbind",
          entityId: eattId,
          blobId,
          targetType: "document",
          targetId: DOC_A,
        },
        [...poolWithDaily, blobBind],
      )].sort(),
    ).toEqual(["d_blob_bind", "d_docA"]);
  });
});
