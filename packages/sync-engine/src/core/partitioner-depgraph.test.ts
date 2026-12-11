import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asLinkId,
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
  type SyncMutationOp,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { deriveMutationDependencies } from "./dependency-graph.ts";
import {
  derivePartitionKey,
  findOversizedAtomicGroup,
  getOpTier,
  packPushBatch,
  toSyncMutationEnvelope,
  utf8ByteLength,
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
        kind: "document.create",
        entityId: DOC_A,
        dailyDate: "",
        input: { spaceId: SPC_A, kind: "outline", title: "Blank daily" },
      }),
    ).toBe(`doc:${DOC_A}`);

    expect(
      derivePartitionKey({
        kind: "document.create",
        entityId: DOC_A,
        input: { spaceId: SPC_A, kind: "outline", title: "Daily via input", dailyDate: "2026-12-11" },
      }),
    ).toBe("daily:2026-12-11");

    expect(
      derivePartitionKey({
        kind: "pdf_annotation.delete",
        entityId: ANN_A,
        assetId: AST_A,
        documentId: DOC_A,
      }),
    ).toBe(`doc:${DOC_A}`);

    expect(
      derivePartitionKey({
        kind: "project_milestone.upsert",
        entityId: MS_A,
        projectId: PRJ_A,
        input: { name: "M" },
      }),
    ).toBe(`prj:${PRJ_A}`);

    expect(
      derivePartitionKey({
        kind: "attachment.unbind_entity",
        entityId: asEntityAttachmentId("eatt_1"),
        attachmentId: asAttachmentId("att_1"),
        targetType: "task",
        targetId: TSK_A,
      }),
    ).toBe(`task:${TSK_A}:att:att_1`);

    expect(getOpTier({ kind: "space.archive", entityId: SPC_A, archived: true })).toBe(1);
    expect(getOpTier({ kind: "project.create", entityId: PRJ_A, input: { spaceId: SPC_A, name: "P" } })).toBe(2);
    expect(getOpTier({ kind: "task.create", entityId: TSK_A, input: { spaceId: SPC_A, title: "T" } })).toBe(3);
    expect(getOpTier({ kind: "preferences.patch", entityId: "self", patch: {} })).toBe(4);

    const recEmptyOptionals = makeRec(
      "m_empty",
      1,
      { kind: "preferences.patch", entityId: "self", patch: {} },
      { groupId: "", derivedFromMutationId: "", dependsOn: [] },
    );
    const envEmpty = toSyncMutationEnvelope(recEmptyOptionals);
    expect("groupId" in envEmpty).toBe(false);
    expect("derivedFromMutationId" in envEmpty).toBe(false);
    expect("dependsOn" in envEmpty).toBe(false);

    const recWithOptionals = makeRec(
      "m_full",
      2,
      { kind: "preferences.patch", entityId: "self", patch: {} },
      { groupId: "grp_1", derivedFromMutationId: "m_0", dependsOn: ["m_prev"] },
    );
    const envFull = toSyncMutationEnvelope(recWithOptionals);
    expect(envFull.groupId).toBe("grp_1");
    expect(envFull.derivedFromMutationId).toBe("m_0");
    expect(envFull.dependsOn).toEqual(["m_prev"]);
  });

  test("packPushBatch handles empty input, maxItems <= 0, retry boundaries, same-tier clientSeq tiebreak, and external deps", () => {
    const t1 = makeRec("m1", 10, { kind: "task.update", entityId: TSK_A, patch: { title: "B" } }, { dependsOn: ["external_done"] });
    const t2 = makeRec("m2", 2, { kind: "task.update", entityId: asTaskId("tsk_b"), patch: { title: "A" } });
    expect(packPushBatch([], { now: 100 })).toEqual([]);
    expect(packPushBatch([t1], { now: 100, maxItems: 0 })).toEqual([]);
    expect(packPushBatch([t1], { now: 100, maxItems: -1 })).toEqual([]);

    const packedOrder = packPushBatch([t1, t2], { now: 100 });
    expect(packedOrder.map((r) => r.mutationId)).toEqual(["m2", "m1"]);
    // maxItems: 2 strictly stops at 2 items even when 4 ready items exist (kills < -> <=)
    const m3 = makeRec("m3", 11, { kind: "task.update", entityId: asTaskId("tsk_c"), patch: { title: "C" } });
    const m4 = makeRec("m4", 12, { kind: "task.update", entityId: asTaskId("tsk_d"), patch: { title: "D" } });
    expect(packPushBatch([t1, t2, m3, m4], { now: 100, maxItems: 2 }).map((r) => r.mutationId)).toEqual(["m2", "m1"]);

    // Always emits >= 1 item when batch is empty even if serialized item exceeds maxBytes
    const oversizedSingle = packPushBatch([t1, t2], { now: 100, maxBytes: 10 });
    expect(oversizedSingle.map((r) => r.mutationId)).toEqual(["m2"]);

    // Exact byte boundary between 1st and 2nd non-group item
    const b1 = utf8ByteLength(JSON.stringify(toSyncMutationEnvelope(t2))) + 1;
    const b2 = utf8ByteLength(JSON.stringify(toSyncMutationEnvelope(t1))) + 1;
    const exactFit = packPushBatch([t1, t2], { now: 100, maxBytes: 128 + b1 + b2 });
    expect(exactFit.map((r) => r.mutationId)).toEqual(["m2", "m1"]);
    const oneByteShort = packPushBatch([t1, t2], { now: 100, maxBytes: 128 + b1 + b2 - 1 });
    expect(oneByteShort.map((r) => r.mutationId)).toEqual(["m2"]);

    // Pending known dep blocks child until parent included in round 1
    const depChild = makeRec("m_child", 3, { kind: "task.update", entityId: asTaskId("tsk_c"), patch: { title: "C" } }, { dependsOn: ["m2"] });
    const chained = packPushBatch([depChild, t2], { now: 100 });
    expect(chained.map((r) => r.mutationId)).toEqual(["m2", "m_child"]);
  });

  test("packPushBatch enforces atomic groupId blocking, retryAt boundary, partition HoL, slot/byte caps, and intra-group topo sort", () => {
    const opG1: SyncMutationOp = { kind: "project.create", entityId: PRJ_A, input: { spaceId: SPC_A, name: "P" } };
    const opG2: SyncMutationOp = { kind: "task.create", entityId: TSK_A, input: { spaceId: SPC_A, projectId: PRJ_A, title: "T" } };

    // Group member status != pending blocks unrelated sibling in same group even without dependsOn & nextRetryAt <= now
    const blockedStatus = [
      makeRec("g_bad", 1, opG1, { groupId: "grp_status", status: "blocked_by_dependency", nextRetryAt: 0 }),
      makeRec("g_ok", 2, opG2, { groupId: "grp_status", status: "pending", nextRetryAt: 0 }),
    ];
    expect(packPushBatch(blockedStatus, { now: 1000 })).toEqual([]);

    // Mixed tiers inside group: higher-priority tier 2 (clientSeq=10) must sort BEFORE tier 4 (clientSeq=1),
    // and atomic group is NEVER split when maxItems=1 and batchIsEmpty=true (ships whole group cleanly!).
    const mixedTierLate = makeRec("mt_t4", 1, { kind: "task.update", entityId: TSK_A, patch: { title: "T4" } }, { groupId: "grp_mix" });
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
    const sameTierA = makeRec("st_a", 20, { kind: "task.update", entityId: TSK_A, patch: { title: "20" } }, { groupId: "grp_same" });
    const sameTierB = makeRec(
      "st_b",
      10,
      { kind: "task.update", entityId: asTaskId("tsk_st_b"), patch: { title: "10" } },
      { groupId: "grp_same" },
    );
    expect(packPushBatch([sameTierA, sameTierB], { now: 0 }).map((r) => r.mutationId)).toEqual(["st_b", "st_a"]);

    // Cyclic dependency inside group returns null and skips group cleanly while packing unrelated item
    const cyc1 = makeRec("c1", 1, opG1, { groupId: "grp_cyc", dependsOn: ["c2"] });
    const cyc2 = makeRec("c2", 2, opG2, { groupId: "grp_cyc", dependsOn: ["c1"] });
    const free = makeRec("free", 3, { kind: "preferences.patch", entityId: "self", patch: {} });
    expect(packPushBatch([cyc1, cyc2, free], { now: 0 }).map((r) => r.mutationId)).toEqual(["free"]);

    // Unrelated ungrouped mutation ahead on the SAME partition prevents committing atomic group
    const blockerSamePartition = makeRec(
      "blk",
      1,
      { kind: "task.update", entityId: TSK_A, patch: { title: "Wait" } },
      { nextRetryAt: 9999 },
    );
    const blockedByPartitionHead = [
      blockerSamePartition,
      makeRec("gp1", 2, opG1, { groupId: "grp_hol" }),
      makeRec("gp2", 3, { kind: "task.update", entityId: TSK_A, patch: { title: "InGrp" } }, { groupId: "grp_hol" }),
    ];
    expect(packPushBatch(blockedByPartitionHead, { now: 100 })).toEqual([]);

    // Same-partition group siblings skip past groupIds cleanly (group on same partition commits both!)
    const samePartGrp = [
      makeRec("sp1", 1, { kind: "task.create", entityId: TSK_A, input: { spaceId: SPC_A, title: "S1" } }, { groupId: "grp_sp" }),
      makeRec("sp2", 2, { kind: "task.update", entityId: TSK_A, patch: { title: "S2" } }, { groupId: "grp_sp", dependsOn: ["sp1"] }),
    ];
    expect(packPushBatch(samePartGrp, { now: 100 }).map((r) => r.mutationId)).toEqual(["sp1", "sp2"]);

    // Exact remainingSlots & remainingBytes boundaries when batch is NON-EMPTY (batchIsEmpty = false)
    const tier1Head = makeRec("head1", 1, { kind: "space.upsert", entityId: SPC_A, input: { name: "S" } });
    const twoItemGrp = [
      makeRec("gm1", 2, opG1, { groupId: "grp_fit" }),
      makeRec("gm2", 3, opG2, { groupId: "grp_fit", dependsOn: ["gm1"] }),
    ];
    const headBytes = utf8ByteLength(JSON.stringify(toSyncMutationEnvelope(tier1Head))) + 1;
    const grpBytes = twoItemGrp.reduce(
      (sum, r) => sum + utf8ByteLength(JSON.stringify(toSyncMutationEnvelope(r))) + 1,
      0,
    );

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
      packPushBatch([tier1Head, ...twoItemGrp], { now: 100, maxBytes: 128 + headBytes + grpBytes }).map(
        (r) => r.mutationId,
      ),
    ).toEqual(["head1", "gm1", "gm2"]);
    expect(
      packPushBatch([tier1Head, ...twoItemGrp], { now: 100, maxBytes: 128 + headBytes + grpBytes - 1 }).map(
        (r) => r.mutationId,
      ),
    ).toEqual(["head1"]);
  });

  test("P1-2: refuses over-limit atomic groups without splitting and detects oversized groups cleanly", () => {
    // 1. Atomic group at exact SYNC_MAX_PUSH_BATCH_SIZE commits intact; +1 member is refused & flagged oversized
    const exactCapGroup = Array.from({ length: SYNC_MAX_PUSH_BATCH_SIZE }, (_, idx) =>
      makeRec(
        `cap_${idx}`,
        idx + 1,
        { kind: "task.update", entityId: asTaskId(`tsk_cap_${idx}`), patch: { title: "x" } },
        { groupId: "grp_cap" },
      ),
    );
    expect(packPushBatch(exactCapGroup, { now: 0, maxItems: 1 })).toHaveLength(SYNC_MAX_PUSH_BATCH_SIZE);
    expect(findOversizedAtomicGroup(exactCapGroup, 0)).toBeNull();

    const overCapGroup = [
      ...exactCapGroup,
      makeRec(
        "cap_overflow",
        SYNC_MAX_PUSH_BATCH_SIZE + 1,
        { kind: "task.update", entityId: asTaskId("tsk_cap_over"), patch: { title: "x" } },
        { groupId: "grp_cap" },
      ),
    ];
    expect(packPushBatch(overCapGroup, { now: 0, maxItems: 1 })).toEqual([]);
    expect(findOversizedAtomicGroup(overCapGroup, 0)).toHaveLength(SYNC_MAX_PUSH_BATCH_SIZE + 1);

    // 2. Multi-member group exceeding SYNC_MAX_BATCH_BYTES (512 KB) is refused & flagged oversized (never split!)
    const halfMax = Math.floor(SYNC_MAX_BATCH_BYTES / 2) + 512;
    const hugeA = makeRec(
      "hb_a",
      1,
      { kind: "document.update_content", entityId: DOC_A, baseVersion: 1, contentMarkdown: "a".repeat(halfMax), contentSha256: "a".repeat(64) },
      { groupId: "grp_huge" },
    );
    const hugeB = makeRec(
      "hb_b",
      2,
      { kind: "document.update_content", entityId: DOC_B, baseVersion: 1, contentMarkdown: "b".repeat(halfMax), contentSha256: "b".repeat(64) },
      { groupId: "grp_huge" },
    );
    expect(packPushBatch([hugeA, hugeB], { now: 0 })).toEqual([]);
    expect(findOversizedAtomicGroup([hugeA, hugeB], 0)?.map((m) => m.mutationId)).toEqual(["hb_a", "hb_b"]);

    // Blocked oversized group is ignored by findOversizedAtomicGroup until unblocked
    expect(findOversizedAtomicGroup([{ ...hugeA, status: "blocked_by_dependency" }, hugeB], 0)).toBeNull();

    // Single oversized member group is NOT split or flagged as multi-member group overflow (413 handler handles it)
    expect(packPushBatch([hugeA], { now: 0 })).toHaveLength(1);
    expect(findOversizedAtomicGroup([hugeA], 0)).toBeNull();
  });
});

describe("dependency-graph.ts full op & option boundary coverage", () => {
  test("deriveMutationDependencies supports string excludeId, options.excludeMutationId, and maxClientSeq boundary", () => {
    const spcAUpsert = makeRec("m_spc_1", 4, { kind: "space.upsert", entityId: SPC_A, input: { name: "A" } });
    const spcAExactSeq5 = makeRec("m_spc_5", 5, { kind: "space.upsert", entityId: SPC_A, input: { name: "A2" } });
    const spcASeq6 = makeRec("m_spc_6", 6, { kind: "space.upsert", entityId: SPC_A, input: { name: "A3" } });
    const docOp: SyncMutationOp = { kind: "document.create", entityId: DOC_A, input: { spaceId: SPC_A, kind: "article", title: "D" } };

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

  test("deriveMutationDependencies covers all V2 entity operations and edge guards", () => {
    const spcAUpsert = makeRec("d_spcA", 1, { kind: "space.upsert", entityId: SPC_A, input: { name: "A" } });
    const spcBUpsert = makeRec("d_spcB", 2, { kind: "space.upsert", entityId: SPC_B, input: { name: "B" } });
    const docCreate = makeRec("d_docA", 3, { kind: "document.create", entityId: DOC_A, input: { spaceId: SPC_A, kind: "outline", title: "Doc" } });
    const docBCreate = makeRec("d_docB", 4, { kind: "document.create", entityId: DOC_B, input: { spaceId: SPC_A, kind: "article", title: "Guide" } });
    const nodeCreate = makeRec(
      "d_nodA",
      5,
      { kind: "outline.batch", entityId: DOC_A, operations: [{ op: "create", id: NOD_A, parentNodeId: null, contentMarkdown: "Root" }] },
    );
    const prjCreate = makeRec("d_prjA", 6, { kind: "project.create", entityId: PRJ_A, input: { spaceId: SPC_A, name: "Prj" } });
    const wfUpsert = makeRec("d_wstA", 7, { kind: "workflow_state.upsert", entityId: WST_A, input: { scopeType: "space", scopeId: SPC_A, name: "Todo", category: "backlog" } });
    const tskCreate = makeRec("d_tskA", 8, { kind: "task.create", entityId: TSK_A, input: { spaceId: SPC_A, projectId: PRJ_A, title: "Task" } });
    const svUpsert = makeRec("d_viewA", 9, { kind: "saved_view.upsert", entityId: VIEW_A, input: { targetEntityType: "task", name: "V", displayMode: "table" } });
    const tplUpsert = makeRec("d_tplA", 10, { kind: "document_template.upsert", entityId: TPL_A, input: { name: "Tpl", kind: "article", contentMarkdown: "#" } });
    const annUpsert = makeRec("d_annA", 11, {
      kind: "pdf_annotation.upsert",
      entityId: ANN_A,
      assetId: AST_A,
      documentId: DOC_A,
      input: { page: 1, rects: [{ x: 0, y: 0, width: 0.1, height: 0.1 }], quote: "q" },
    });

    const pool = [spcAUpsert, spcBUpsert, docCreate, docBCreate, nodeCreate, prjCreate, wfUpsert, tskCreate, svUpsert, tplUpsert, annUpsert];

    // document.patch_meta with and without spaceId
    expect([...deriveMutationDependencies({ kind: "document.patch_meta", entityId: DOC_A, patch: { spaceId: SPC_B } }, pool)].sort()).toEqual(["d_docA", "d_spcB"]);
    expect(deriveMutationDependencies({ kind: "document.patch_meta", entityId: DOC_A, patch: { title: "X" } }, pool)).toEqual(["d_docA"]);
    expect(deriveMutationDependencies({ kind: "document.trash", entityId: DOC_A }, pool)).toEqual(["d_docA"]);

    // daily.append with parentNodeId + embeddedEntity vs bare daily.append
    expect(
      [
        ...deriveMutationDependencies(
          {
            kind: "daily.append",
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
          kind: "daily.append",
          entityId: "daily:2026-12-11",
          date: "2026-12-11",
          nodeId: asOutlineNodeId("nod_daily_2"),
          input: { contentMarkdown: "bare" },
        },
        pool,
      ),
    ).toEqual([]);

    // space.upsert self-parent guard (parentId === entityId ignored, parentId !== entityId + guidanceDocId added)
    expect(
      [
        ...deriveMutationDependencies(
          { kind: "space.upsert", entityId: SPC_A, input: { name: "Self", parentId: SPC_A, guidanceDocId: DOC_B } },
          pool,
        ),
      ],
    ).toEqual(["d_docB"]);
    expect(
      [
        ...deriveMutationDependencies(
          { kind: "space.upsert", entityId: SPC_A, input: { name: "Child", parentId: SPC_B, guidanceDocId: DOC_B } },
          pool,
        ),
      ].sort(),
    ).toEqual(["d_docB", "d_spcB"]);
    expect(deriveMutationDependencies({ kind: "space.archive", entityId: SPC_A, archived: true }, pool)).toEqual(["d_spcA"]);

    // saved_view.upsert covering all filter branches
    expect(
      [
        ...deriveMutationDependencies(
          {
            kind: "saved_view.upsert",
            entityId: VIEW_A,
            input: {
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
    expect(deriveMutationDependencies({ kind: "saved_view.delete", entityId: VIEW_A }, pool)).toEqual(["d_viewA"]);
    expect(deriveMutationDependencies({ kind: "document_template.delete", entityId: TPL_A }, pool)).toEqual(["d_tplA"]);

    // pdf_annotation.upsert & delete
    expect(
      [
        ...deriveMutationDependencies(
          {
            kind: "pdf_annotation.upsert",
            entityId: ANN_A,
            assetId: AST_A,
            documentId: DOC_A,
            noteNodeId: NOD_A,
            input: { page: 1, rects: [{ x: 0, y: 0, width: 0.1, height: 0.1 }], quote: "q" },
          },
          pool,
        ),
      ].sort(),
    ).toEqual(["d_docA", "d_nodA"]);
    expect(
      [
        ...deriveMutationDependencies(
          { kind: "pdf_annotation.delete", entityId: ANN_A, assetId: AST_A, documentId: DOC_A },
          pool,
        ),
      ].sort(),
    ).toEqual(["d_annA", "d_docA"]);

    // work items + collab ops + static/no-dep ops
    expect(deriveMutationDependencies({ kind: "task.update", entityId: TSK_A, patch: { title: "u" } }, pool)).toEqual(["d_tskA"]);
    expect([...deriveMutationDependencies({ kind: "entity_comment.create", entityId: CMT_A, targetType: "document", targetId: DOC_A, spaceId: SPC_A, input: { targetType: "document", targetId: DOC_A, bodyMarkdown: "x" } }, pool)].sort()).toEqual(["d_docA", "d_spcA"]);
    expect([...deriveMutationDependencies({ kind: "entity_link.create", entityId: LNK_A, input: { srcType: "document", srcId: DOC_A, dstType: "task", dstId: TSK_A } }, pool)].sort()).toEqual(["d_docA", "d_tskA"]);
    expect(deriveMutationDependencies({ kind: "tag.upsert_meta", entityId: "t", input: { displayName: "T" } }, pool)).toEqual([]);
    expect(deriveMutationDependencies({ kind: "entity_property_schema.upsert", entityId: asEntityPropertySchemaId("eps_1"), entityType: "task", scopeType: "project", scopeId: PRJ_A, fields: [] }, pool)).toEqual(["d_prjA"]);
    expect(deriveMutationDependencies({ kind: "project_milestone.upsert", entityId: MS_A, projectId: PRJ_A, input: { name: "M" } }, pool)).toEqual(["d_prjA"]);

    // P1-8 Edge 1: template-scoped entity_property_schema depends on document_template.upsert & tier is not inverted
    const schemaTemplateOp: SyncMutationOp = {
      kind: "entity_property_schema.upsert",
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
      kind: "daily.append",
      entityId: "daily:2026-12-11",
      date: "2026-12-11",
      nodeId: dailyNode,
      input: { contentMarkdown: "From daily" },
    });
    const poolWithDaily = [...pool, dailyAppend];
    expect(
      [...deriveMutationDependencies(
        {
          kind: "outline.batch",
          entityId: DOC_A,
          operations: [{ op: "update", nodeId: dailyNode, contentMarkdown: "Updated" }],
        },
        poolWithDaily,
      )].sort(),
    ).toEqual(["d_daily_app", "d_docA"]);
    expect(
      [...deriveMutationDependencies(
        {
          kind: "outline.batch",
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
          kind: "outline.batch",
          entityId: DOC_A,
          operations: [{ op: "move", nodeId: dailyNode, parentNodeId: NOD_A, afterNodeId: NOD_A, beforeNodeId: NOD_A }],
        },
        poolWithDaily,
      )].sort(),
    ).toEqual(["d_daily_app", "d_docA", "d_nodA"]);
    expect(
      [...deriveMutationDependencies(
        {
          kind: "outline.batch",
          entityId: DOC_A,
          operations: [{ op: "delete", nodeId: dailyNode }],
        },
        poolWithDaily,
      )].sort(),
    ).toEqual(["d_daily_app", "d_docA"]);

    // P1-8 Edge 3: entity_link.update patch.dstId depends on target entity create (entityId or outline node)
    const lnkCreate = makeRec("d_lnkA", 13, {
      kind: "entity_link.create",
      entityId: LNK_A,
      input: { srcType: "document", srcId: DOC_A, dstType: "document", dstId: DOC_B },
    });
    expect(
      [...deriveMutationDependencies(
        {
          kind: "entity_link.update",
          entityId: LNK_A,
          patch: { dstId: TSK_A, anchor: { nodeId: dailyNode } },
        },
        [...poolWithDaily, lnkCreate],
      )].sort(),
    ).toEqual(["d_daily_app", "d_lnkA", "d_tskA"]);
  });
});
