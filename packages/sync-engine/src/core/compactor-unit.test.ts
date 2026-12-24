import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asObjectId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  SYNC_JSON_BODY_MAX_BYTES,
  syncMutationEnvelopeSchema,
  asTaskId,
  asUserId,
  asWorkflowStateId,
  sha256Hex,
  type SyncMutationOp,
} from "@inkade/core";
import {
  assertValidSyncMutationOp,
  canCoalesceProsePatch,
  enqueueGroupWithCompaction,
  enqueueWithCompaction,
} from "./compactor.ts";
import { evaluatePushUnitFeasibility, toSyncMutationEnvelope } from "./partitioner.ts";
import { settleAppliedInTx } from "./rebase-outbox.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";

const SPC_ID = asSpaceId("spc_comp_unit");
const NOW_ISO = "2026-12-01T00:00:00.000Z";

function makeProsePatch(
  docId: string,
  overrides: {
    readonly baseVersion?: number;
    readonly baseContentSha256?: string;
    readonly contentMarkdown?: string;
    readonly contentBlobSha256?: string;
    readonly contentSha256?: string;
    readonly referencedAttachmentIds?: readonly ReturnType<typeof asAttachmentId>[];
  } = {},
): Extract<SyncMutationOp, { op: "prose.patch" }> {
  return {
    op: "prose.patch",
    documentId: asDocumentId(docId),
    baseVersion: overrides.baseVersion ?? 1,
    baseContentSha256: overrides.baseContentSha256 ?? "0".repeat(64),
    ...(overrides.contentBlobSha256 !== undefined
      ? { contentBlobSha256: overrides.contentBlobSha256 }
      : { contentMarkdown: overrides.contentMarkdown ?? "# body" }),
    ...(overrides.contentSha256 !== undefined ? { contentSha256: overrides.contentSha256 } : {}),
    referencedAttachmentIds: overrides.referencedAttachmentIds ?? [],
  };
}

describe("compactor validation, folding, coalescing, chaining, and groups", () => {
  test("outline sequence uses real escaped envelope bytes and cannot split a true atomic group", async () => {
    const store = new MemoryOutboxStore("bytes");
    const nodeId = asOutlineNodeId("nod_first");
    const entityId = asDocumentId("doc_sequence");
    const input = { clientId: "cli_界", nowIso: NOW_ISO, nowMs: 0 };
    const edit = (noteMarkdown: string) => ({ op: "update" as const, nodeId, noteMarkdown });
    const page = (notes: string[]) => ({ op: "outline.batch" as const, entityId, operations: notes.map(edit) });
    const sequence = (notes: string[]) => enqueueGroupWithCompaction(store, {
      ...input, atomicity: "outline_sequence", ops: [page(notes)],
    });
    const chunk = "界\n".repeat(75_000);
    const prefixes = Array.from({ length: 8 }, () => chunk);
    const [probe] = await sequence([...prefixes, "z"]);
    if (!probe) throw new Error("Missing probe");
    const size = evaluatePushUnitFeasibility([probe]);
    if (!size.ok) throw new Error(size.message);
    const tail = "z".repeat(SYNC_JSON_BODY_MAX_BYTES - size.wireBytes + 1);
    const exact = await sequence([...prefixes, tail]);
    expect(exact).toHaveLength(1);
    expect(evaluatePushUnitFeasibility(exact)).toEqual({ ok: true, wireBytes: SYNC_JSON_BODY_MAX_BYTES });
    const split = await sequence([...prefixes, tail + "z"]);
    expect(split).toHaveLength(2);
    if (!split[0]) throw new Error("Missing first page");
    expect(split[1]?.dependsOn).toEqual([split[0].mutationId]);
    for (const item of split) {
      expect(item.groupId).toBeNull();
      expect(syncMutationEnvelopeSchema.safeParse(toSyncMutationEnvelope(item)).success).toBe(true);
      expect(evaluatePushUnitFeasibility([item]).ok).toBe(true);
    }
    const before = await store.listMutations();
    const failure = (promise: Promise<unknown>) => promise.then(() => null, (err: unknown) => err);
    expect(await failure(sequence(["prefix", "界".repeat(1_100_000)]))).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(await failure(enqueueGroupWithCompaction(store, {
      ...input, ops: [page([...prefixes, tail + "z"])], groupId: "atomic",
    }))).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    for (const values of [
      { ops: [page(["a"])], groupId: "not_independent" },
      { ops: [page(["a"]), { ...page(["b"]), entityId: asDocumentId("doc_elsewhere") }] },
      { ops: [makeProsePatch("doc_sequence")] },
      { ops: [page(["a"]), { ...page([]), operations: [{ op: "delete" as const, nodeId }] }] },
    ]) {
      expect(await failure(enqueueGroupWithCompaction(store, {
        ...input, ...values, atomicity: "outline_sequence",
      }))).toBeInstanceOf(Error);
    }
    expect(await store.listMutations()).toEqual(before);
  });

  test("assertValidSyncMutationOp enforces V3 invariants and boundary conditions", () => {
    // baseVersion = 0 is valid; < 0 or float or missing sha or dual/neither prose body fails
    expect(() =>
      assertValidSyncMutationOp(makeProsePatch("doc_0", { baseVersion: 0 })),
    ).not.toThrow();

    expect(() =>
      assertValidSyncMutationOp({ kind: "legacy.op" } as never),
    ).toThrow(/legacy format/i);

    expect(() =>
      assertValidSyncMutationOp(makeProsePatch("doc_neg", { baseVersion: -1 })),
    ).toThrow(/baseVersion/i);

    expect(() =>
      assertValidSyncMutationOp(makeProsePatch("doc_float", { baseVersion: 1.5 })),
    ).toThrow(/baseVersion/i);

    expect(() =>
      assertValidSyncMutationOp(makeProsePatch("doc_blank_sha", { baseContentSha256: "   " })),
    ).toThrow(/baseContentSha256/i);

    expect(() =>
      assertValidSyncMutationOp({
        op: "prose.patch",
        documentId: asDocumentId("doc_dual"),
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        contentMarkdown: "md",
        contentBlobSha256: "b".repeat(64),
        referencedAttachmentIds: [],
      } as never),
    ).toThrow(/mutually exclusive/i);

    expect(() =>
      assertValidSyncMutationOp({
        op: "prose.patch",
        documentId: asDocumentId("doc_neither"),
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
      } as never),
    ).toThrow(/mutually exclusive/i);

    expect(() =>
      assertValidSyncMutationOp({
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_up_neither"),
        payload: { spaceId: SPC_ID, kind: "article", title: "No body" },
      } as never),
    ).toThrow(/mutually exclusive/i);

    expect(() =>
      assertValidSyncMutationOp({
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_up_dual"),
        payload: {
          spaceId: SPC_ID,
          kind: "article",
          title: "Dual",
          contentMarkdown: "md",
          contentBlobSha256: "c".repeat(64),
        },
      } as never),
    ).toThrow(/mutually exclusive/i);

    expect(() =>
      assertValidSyncMutationOp({
        op: "object.lifecycle",
        entityType: "document",
        entityId: asDocumentId("doc_bad_tr"),
        transition: "nonexistent_transition" as never,
      }),
    ).toThrow(/Invalid Sync/i);
  });

  test("folds prose.patch into pending create, coalesces pending prose.patch without leaking undefined contentSha256, and chains onto in_flight create/update", async () => {
    const outbox = new MemoryOutboxStore("ns_comp_prose");
    const docCreateId = asDocumentId("doc_fold_create");
    const created = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 1,
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docCreateId,
        payload: {
          spaceId: SPC_ID,
          kind: "article",
          title: "Init",
          contentMarkdown: "v1",
          referencedAttachmentIds: [asAttachmentId("att_1")],
        },
      },
    });

    const folded = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 2,
      op: makeProsePatch(docCreateId, {
        baseVersion: 1,
        baseContentSha256: sha256Hex("v1"),
        contentBlobSha256: "e".repeat(64),
        referencedAttachmentIds: [asAttachmentId("att_2")],
      }),
    });
    expect(folded.mutationId).toBe(created.mutationId);
    expect(folded.op.op === "object.upsert" && folded.op.entityType === "document" && folded.op.payload.contentBlobSha256).toBe("e".repeat(64));
    expect(folded.op.op === "object.upsert" && folded.op.entityType === "document" && "contentMarkdown" in folded.op.payload).toBe(false);

    // Move pending create to in_flight and enqueue another prose.patch -> chains onto inFlightCreate
    await outbox.updateMutation(created.mutationId, (m) => ({ ...m, status: "in_flight" }));
    const chainedFromCreate = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 3,
      op: makeProsePatch(docCreateId, {
        baseVersion: 1,
        baseContentSha256: "e".repeat(64),
        contentMarkdown: "v3",
      }),
    });
    expect(chainedFromCreate.derivedFromMutationId).toBe(created.mutationId);
    expect(chainedFromCreate.dependsOn).toContain(created.mutationId);

    // Coalesce pending prose.patch without contentSha256 omits contentSha256 key, then with contentSha256 preserves it
    const docPatchId = asDocumentId("doc_coal_patch");
    const p1 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 4,
      op: makeProsePatch(docPatchId, { contentMarkdown: "p1", contentSha256: "1".repeat(64) }),
    });
    const p2 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 5,
      op: makeProsePatch(docPatchId, { contentMarkdown: "p2" }),
    });
    expect(p2.mutationId).toBe(p1.mutationId);
    expect(p2.op.op === "prose.patch" && "contentSha256" in p2.op).toBe(false);

    // Move pending prose.patch to in_flight -> contiguous same-client edit chains; non-contiguous edit keeps original base & no derivedFromMutationId
    await outbox.updateMutation(p1.mutationId, (m) => ({ ...m, status: "in_flight" }));
    const nonContiguous = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 6,
      op: makeProsePatch(docPatchId, { baseVersion: 9, baseContentSha256: "9".repeat(64), contentMarkdown: "p3" }),
    });
    expect(nonContiguous.derivedFromMutationId).toBeNull();
    expect(nonContiguous.dependsOn).toContain(p1.mutationId);
    expect(nonContiguous.op.op === "prose.patch" ? nonContiguous.op.baseVersion : 0).toBe(9);

    const contiguous = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 7,
      op: makeProsePatch(docPatchId, { baseVersion: 2, baseContentSha256: sha256Hex("p2"), contentMarkdown: "p4" }),
    });
    expect(contiguous.derivedFromMutationId).toBe(p1.mutationId);
    expect(contiguous.op.op === "prose.patch" ? contiguous.op.baseVersion : 0).toBe(1);
    expect(contiguous.op.op === "prose.patch" ? contiguous.op.baseContentSha256 : "").toBe("0".repeat(64));
  });

  test("F-P1-11: canCoalesceProsePatch rejects cross-clientId pending and in_flight coalescing", async () => {
    const outbox = new MemoryOutboxStore("ns_comp_cross_client");
    const docId = asDocumentId("doc_cross_tab");
    const baseSha = sha256Hex("base");
    const tabAMd = "tab A edit";
    const tabBMd = "tab B edit";

    const opA = makeProsePatch(docId, {
      baseVersion: 1,
      baseContentSha256: baseSha,
      contentMarkdown: tabAMd,
      contentSha256: sha256Hex(tabAMd),
    });
    const opB = makeProsePatch(docId, {
      baseVersion: 1,
      baseContentSha256: baseSha,
      contentMarkdown: tabBMd,
      contentSha256: sha256Hex(tabBMd),
    });

    expect(canCoalesceProsePatch({ clientId: "tab_a", op: opA }, { clientId: "tab_b", op: opB })).toBe(false);
    expect(canCoalesceProsePatch({ clientId: "tab_a", op: opA }, { clientId: "tab_a", op: opB })).toBe(true);
    expect(
      canCoalesceProsePatch(
        { clientId: "tab_a", op: opA },
        {
          clientId: "tab_a",
          op: makeProsePatch(docId, {
            baseVersion: 2,
            baseContentSha256: sha256Hex(tabAMd),
            contentMarkdown: "linear next",
          }),
        },
      ),
    ).toBe(true);

    const mutA = await enqueueWithCompaction(outbox, {
      clientId: "tab_a",
      nowIso: NOW_ISO,
      nowMs: 1,
      op: opA,
    });
    const mutB = await enqueueWithCompaction(outbox, {
      clientId: "tab_b",
      nowIso: NOW_ISO,
      nowMs: 2,
      op: opB,
    });
    expect(mutB.mutationId).not.toBe(mutA.mutationId);
    expect(mutB.dependsOn).toContain(mutA.mutationId);
    expect(await outbox.listMutations()).toHaveLength(2);

    // Move A to in_flight and remove B -> cross-client enqueue must not rewrite base or set derivedFromMutationId
    await outbox.updateMutation(mutA.mutationId, (m) => ({ ...m, status: "in_flight" }));
    await outbox.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutation(mutB.mutationId);
    });
    const crossInFlight = await enqueueWithCompaction(outbox, {
      clientId: "tab_b",
      nowIso: NOW_ISO,
      nowMs: 3,
      op: makeProsePatch(docId, {
        baseVersion: 2,
        baseContentSha256: sha256Hex(tabAMd),
        contentMarkdown: tabBMd,
      }),
    });
    expect(crossInFlight.derivedFromMutationId).toBeNull();
    expect(crossInFlight.dependsOn).toContain(mutA.mutationId);
    expect(crossInFlight.op.op === "prose.patch" ? crossInFlight.op.baseVersion : 0).toBe(2);
    expect(crossInFlight.op.op === "prose.patch" ? crossInFlight.op.baseContentSha256 : "").toBe(sha256Hex(tabAMd));
  });

  test("coalesces document meta patches unless blocked by intervening lifecycle, coalesces user_preferences, and executes atomic groups", async () => {
    const outbox = new MemoryOutboxStore("ns_comp_meta");
    const docId = asDocumentId("doc_meta_1");

    const m1 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 1,
      op: { op: "object.patch", entityType: "document", entityId: docId, patch: { title: "T1" } },
    });
    const m2 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 2,
      op: { op: "object.patch", entityType: "document", entityId: docId, patch: { pinned: true } },
    });
    expect(m2.mutationId).toBe(m1.mutationId);

    // Intervening trash/restore/delete/hard_delete lifecycles block coalescing, while archive or other-doc lifecycle does not
    await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 3,
      op: { op: "object.lifecycle", entityType: "document", entityId: docId, transition: "trash" },
    });
    const m3 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 4,
      op: { op: "object.patch", entityType: "document", entityId: docId, patch: { title: "AfterTrash" } },
    });
    expect(m3.mutationId).not.toBe(m1.mutationId);

    await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 4,
      op: { op: "object.lifecycle", entityType: "document", entityId: asDocumentId("doc_other_meta"), transition: "trash" },
    });
    const m3Coalesced = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 4,
      op: { op: "object.patch", entityType: "document", entityId: docId, patch: { pinned: false } },
    });
    expect(m3Coalesced.mutationId).toBe(m3.mutationId);

    // user_preferences deep patch coalescing (ungrouped only)
    const userId = asUserId("usr_pref_1");
    const pref1 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 5,
      op: {
        op: "object.patch",
        entityType: "user_preferences",
        entityId: userId,
        patch: { daily: { viewMode: "outline", focusRailOpen: false } },
      },
    });
    const pref2 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 6,
      op: {
        op: "object.patch",
        entityType: "user_preferences",
        entityId: userId,
        patch: { daily: { focusRailOpen: true } },
      },
    });
    expect(pref2.mutationId).toBe(pref1.mutationId);
    expect(pref2.op.op === "object.patch" && pref2.op.entityType === "user_preferences" && pref2.op.patch).toEqual({
      daily: { viewMode: "outline", focusRailOpen: true },
    });

    // Grouped patch does NOT coalesce
    const prefGrouped = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 7,
      groupId: "grp_explicit",
      op: {
        op: "object.patch",
        entityType: "user_preferences",
        entityId: userId,
        patch: { daily: { viewMode: "document" } },
      },
    });
    expect(prefGrouped.mutationId).not.toBe(pref1.mutationId);

    // enqueueGroupWithCompaction: empty returns [], invalid second op aborts entire group, valid generates shared groupId + dependsOn
    expect(
      await enqueueGroupWithCompaction(outbox, {
        clientId: "c1",
        ops: [],
        nowIso: NOW_ISO,
        nowMs: 8,
      }),
    ).toEqual([]);

    const beforeCount = (await outbox.listMutations()).length;
    let invalidGroupErr: unknown = null;
    try {
      await enqueueGroupWithCompaction(outbox, {
        clientId: "c1",
        ops: [
          {
            op: "object.upsert",
            entityType: "task",
            entityId: asTaskId("tsk_atomic_bad"),
            payload: { spaceId: SPC_ID, title: "Valid", statusId: asWorkflowStateId("wst_1") },
          },
          { kind: "bad_op" } as never,
        ],
        nowIso: NOW_ISO,
        nowMs: 9,
      });
    } catch (err) {
      invalidGroupErr = err;
    }
    expect(invalidGroupErr).toBeInstanceOf(Error);
    expect(invalidGroupErr instanceof Error ? invalidGroupErr.message : "").toMatch(/legacy format/i);
    expect((await outbox.listMutations()).length).toBe(beforeCount);

    await outbox.putAlias("document", "doc_tmp_grp", "doc_canon_grp");
    const grpRecords = await enqueueGroupWithCompaction(outbox, {
      clientId: "c1",
      ops: [
        {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId("doc_tmp_grp"),
          payload: { spaceId: SPC_ID, kind: "article", title: "G", contentMarkdown: "body" },
        },
        makeProsePatch("doc_tmp_grp", { contentMarkdown: "body2" }),
      ],
      nowIso: NOW_ISO,
      nowMs: 10,
    });
    expect(grpRecords).toHaveLength(2);
    expect(grpRecords[0]?.groupId).toBe(grpRecords[1]?.groupId);
    expect(grpRecords[1]?.dependsOn).toContain(grpRecords[0]?.mutationId ?? "");
    expect(grpRecords[1]?.op.op === "prose.patch" ? grpRecords[1].op.documentId : null).toBe(
      asDocumentId("doc_canon_grp"),
    );
  });

  test("conserves earliest unacknowledged expectedVersion across coalesced object.patch ops and chains onto in_flight patches", async () => {
    const outbox = new MemoryOutboxStore("ns_comp_version_base");
    const docId = asDocumentId("doc_meta_ver_1");

    // First pending patch sets baseline expectedVersion: 1; follow-up optimistic writes must preserve 1
    const p1 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 1,
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        expectedVersion: 1,
        patch: { triagePatch: { archived: true } },
      },
    });
    const p2 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 2,
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        expectedVersion: 2,
        patch: { pinned: true },
      },
    });
    const p3 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 3,
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        patch: { title: "Updated Offline" },
      },
    });
    expect(p2.mutationId).toBe(p1.mutationId);
    expect(p3.mutationId).toBe(p1.mutationId);
    expect(p3.op.op === "object.patch" ? p3.op.expectedVersion : null).toBe(1);

    // If initial pending patch omitted expectedVersion and follow-up supplies it, adopt follow-up's version
    const docNoVer = asDocumentId("doc_meta_no_ver");
    const u1 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 4,
      op: { op: "object.patch", entityType: "document", entityId: docNoVer, patch: { pinned: true } },
    });
    const u2 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 5,
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docNoVer,
        expectedVersion: 4,
        patch: { title: "Has Lock" },
      },
    });
    expect(u2.mutationId).toBe(u1.mutationId);
    expect(u2.op.op === "object.patch" ? u2.op.expectedVersion : null).toBe(4);

    // user_preferences also preserves earliest expectedVersion across coalesces
    const userId = asUserId("usr_pref_ver");
    const pref1 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 6,
      op: {
        op: "object.patch",
        entityType: "user_preferences",
        entityId: userId,
        expectedVersion: 3,
        patch: { daily: { viewMode: "outline" } },
      },
    });
    const pref2 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 7,
      op: {
        op: "object.patch",
        entityType: "user_preferences",
        entityId: userId,
        expectedVersion: 4,
        patch: { daily: { focusRailOpen: false } },
      },
    });
    expect(pref2.mutationId).toBe(pref1.mutationId);
    expect(pref2.op.op === "object.patch" ? pref2.op.expectedVersion : null).toBe(3);

    // Moving pending document patch to in_flight chains subsequent patch with derivedFromMutationId & dependsOn
    await outbox.updateMutation(p1.mutationId, (m) => ({ ...m, status: "in_flight" }));
    const chained = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 8,
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        expectedVersion: 1,
        patch: { triagePatch: { archived: false } },
      },
    });
    expect(chained.mutationId).not.toBe(p1.mutationId);
    expect(chained.derivedFromMutationId).toBe(p1.mutationId);
    expect(chained.dependsOn).toContain(p1.mutationId);

    // Offline prose edit in_flight chains subsequent document metadata object.patch cleanly
    const proseDocId = asDocumentId("doc_chain_prose");
    const proseInFlight = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 9,
      op: makeProsePatch(proseDocId, { baseVersion: 1, contentMarkdown: "offline prose body" }),
    });
    await outbox.updateMutation(proseInFlight.mutationId, (m) => ({ ...m, status: "in_flight" }));
    const archivedAfterProse = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 10,
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: proseDocId,
        expectedVersion: 1,
        patch: { triagePatch: { archived: true } },
      },
    });
    expect(archivedAfterProse.mutationId).not.toBe(proseInFlight.mutationId);
    expect(archivedAfterProse.derivedFromMutationId).toBe(proseInFlight.mutationId);
    expect(archivedAfterProse.dependsOn).toContain(proseInFlight.mutationId);
  });

  test("independent batch compacts repeated task/project/custom patches and chains in_flight updates to rebase expectedVersion", async () => {
    const outbox = new MemoryOutboxStore("ns_comp_indep_batch");
    const taskId = asTaskId("tsk_batch_self_1");
    const projectId = asProjectId("prj_batch_self_1");
    const customId = asObjectId("obj_batch_self_1");

    // Two consecutive offline independent batches editing the same task coalesce and keep earliest expectedVersion
    const batch1 = await enqueueGroupWithCompaction(outbox, {
      clientId: "c1",
      atomicity: "independent",
      nowIso: NOW_ISO,
      nowMs: 1,
      ops: [
        { op: "object.patch", entityType: "task", entityId: taskId, expectedVersion: 1, patch: { title: "v1" } },
        { op: "object.patch", entityType: "task", entityId: taskId, expectedVersion: 1, patch: { priority: "p1" } },
      ],
    });
    expect(batch1).toHaveLength(1);
    expect(batch1[0]?.op).toMatchObject({
      op: "object.patch",
      entityType: "task",
      entityId: taskId,
      expectedVersion: 1,
      patch: { title: "v1", priority: "p1" },
    });

    const batch2 = await enqueueGroupWithCompaction(outbox, {
      clientId: "c1",
      atomicity: "independent",
      nowIso: NOW_ISO,
      nowMs: 2,
      ops: [
        { op: "object.patch", entityType: "task", entityId: taskId, expectedVersion: 1, patch: { dueDate: "2026-12-25" } },
      ],
    });
    expect(batch2).toHaveLength(1);
    expect(batch2[0]?.mutationId).toBe(batch1[0]?.mutationId);
    expect(batch2[0]?.op).toMatchObject({
      expectedVersion: 1,
      patch: { title: "v1", priority: "p1", dueDate: "2026-12-25" },
    });

    // While batch1 is in_flight, another independent batch chains derivedFromMutationId and rebases to newVersion=2
    await outbox.updateMutation(batch1[0]!.mutationId, (m) => ({ ...m, status: "in_flight" }));
    const batch3 = await enqueueGroupWithCompaction(outbox, {
      clientId: "c1",
      atomicity: "independent",
      nowIso: NOW_ISO,
      nowMs: 3,
      ops: [
        { op: "object.patch", entityType: "task", entityId: taskId, expectedVersion: 1, patch: { estimate: 3 } },
      ],
    });
    expect(batch3).toHaveLength(1);
    expect(batch3[0]?.derivedFromMutationId).toBe(batch1[0]?.mutationId);
    expect(batch3[0]?.dependsOn).toContain(batch1[0]?.mutationId);

    await outbox.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const settled = all.find((m) => m.mutationId === batch1[0]!.mutationId)!;
      await settleAppliedInTx(
        tx,
        all,
        settled,
        { mutationId: settled.mutationId, status: "applied", newVersion: 2, syncSeq: 10 },
        NOW_ISO,
      );
    });
    const afterSettle = await outbox.listMutations();
    expect(afterSettle).toHaveLength(1);
    expect(afterSettle[0]?.op).toMatchObject({ expectedVersion: 2, patch: { estimate: 3 } });
    expect(afterSettle[0]?.derivedFromMutationId).toBeNull();

    // project and custom:* patches also coalesce pending and chain in_flight (blocked by intervening lifecycle)
    const proj1 = await enqueueGroupWithCompaction(outbox, {
      clientId: "c1",
      atomicity: "independent",
      nowIso: NOW_ISO,
      nowMs: 4,
      ops: [
        { op: "object.patch", entityType: "project", entityId: projectId, expectedVersion: 3, patch: { name: "P1" } },
        { op: "object.patch", entityType: "project", entityId: projectId, expectedVersion: 3, patch: { summary: "D1" } },
      ],
    });
    expect(proj1).toHaveLength(1);
    expect(proj1[0]?.op).toMatchObject({ expectedVersion: 3, patch: { name: "P1", summary: "D1" } });

    await outbox.updateMutation(proj1[0]!.mutationId, (m) => ({ ...m, status: "in_flight" }));
    const proj2 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 5,
      op: { op: "object.patch", entityType: "project", entityId: projectId, expectedVersion: 3, patch: { name: "P2" } },
    });
    expect(proj2.derivedFromMutationId).toBe(proj1[0]!.mutationId);
    expect(proj2.dependsOn).toContain(proj1[0]!.mutationId);

    const cust1 = await enqueueGroupWithCompaction(outbox, {
      clientId: "c1",
      atomicity: "independent",
      nowIso: NOW_ISO,
      nowMs: 6,
      ops: [
        { op: "object.patch", entityType: "custom:note", entityId: customId, expectedVersion: 5, patch: { title: "N1" } },
        { op: "object.patch", entityType: "custom:note", entityId: customId, expectedVersion: 5, patch: { summary: "S1" } },
      ],
    });
    expect(cust1).toHaveLength(1);
    expect(cust1[0]?.op).toMatchObject({ expectedVersion: 5, patch: { title: "N1", summary: "S1" } });
    await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 7,
      op: { op: "object.lifecycle", entityType: "custom:note", entityId: customId, transition: "trash" },
    });
    const custAfterTrash = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 8,
      op: { op: "object.patch", entityType: "custom:note", entityId: customId, expectedVersion: 6, patch: { title: "After" } },
    });
    expect(custAfterTrash.mutationId).not.toBe(cust1[0]?.mutationId);

    // Non-lifecycle or earlier lifecycle on the same custom entity does NOT block coalescing
    const custCoalesced = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 9,
      op: { op: "object.patch", entityType: "custom:note", entityId: customId, expectedVersion: 6, patch: { summary: "S2" } },
    });
    expect(custCoalesced.mutationId).toBe(custAfterTrash.mutationId);

    // Different custom entity with same partition prefix does not collide
    const otherCustomId = asObjectId("obj_batch_self_2");
    const otherCust = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 10,
      op: { op: "object.patch", entityType: "custom:note", entityId: otherCustomId, expectedVersion: 1, patch: { title: "Other" } },
    });
    expect(otherCust.mutationId).not.toBe(custAfterTrash.mutationId);

    // Intervening lifecycle AFTER an in_flight project patch prevents chaining back onto the in_flight patch
    const projBarrierId = asProjectId("prj_barrier_1");
    const projInFlight = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 11,
      op: { op: "object.patch", entityType: "project", entityId: projBarrierId, expectedVersion: 1, patch: { name: "Init" } },
    });
    await outbox.updateMutation(projInFlight.mutationId, (m) => ({ ...m, status: "in_flight" }));
    await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 12,
      op: { op: "object.lifecycle", entityType: "project", entityId: projBarrierId, transition: "archive", transitionParams: { archived: true } },
    });
    const projAfterBarrier = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 13,
      op: { op: "object.patch", entityType: "project", entityId: projBarrierId, expectedVersion: 2, patch: { name: "Unchained" } },
    });
    expect(projAfterBarrier.derivedFromMutationId).toBeNull();
    expect(projAfterBarrier.mutationId).not.toBe(projInFlight.mutationId);

    // Also verify lifecycle barrier after pending custom patch blocks pending coalesce while keeping in_flight empty
    const custInFlightId = asObjectId("obj_batch_inflight_3");
    const custPending = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 14,
      op: { op: "object.patch", entityType: "custom:note", entityId: custInFlightId, expectedVersion: 1, patch: { title: "Before" } },
    });
    await outbox.updateMutation(custPending.mutationId, (m) => ({ ...m, status: "in_flight" }));
    const custChained = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 15,
      op: { op: "object.patch", entityType: "custom:note", entityId: custInFlightId, expectedVersion: 1, patch: { summary: "Chained" } },
    });
    expect(custChained.derivedFromMutationId).toBe(custPending.mutationId);
    expect(custChained.dependsOn).toContain(custPending.mutationId);
  });

  test("isolates unrelated pending/in_flight mutations and blocks document patch coalescing on restore and hard_delete", async () => {
    const outbox = new MemoryOutboxStore("ns_comp_barriers");
    const docRestoreId = asDocumentId("doc_barrier_restore");
    const docHardDelId = asDocumentId("doc_barrier_hdel");
    const docOtherId = asDocumentId("doc_other_inflight");
    const userId = asUserId("usr_pref_iso");

    // Unrelated pending task ahead of user_preferences & in_flight create isolation
    await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 1,
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: asTaskId("tsk_noise"),
        payload: { spaceId: SPC_ID, title: "Noise", statusId: asWorkflowStateId("wst_1") },
      },
    });
    const otherCreate = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 2,
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docOtherId,
        payload: { spaceId: SPC_ID, kind: "article", title: "Other", contentMarkdown: "x" },
      },
    });
    await outbox.updateMutation(otherCreate.mutationId, (m) => ({ ...m, status: "in_flight" }));
    const unrelatedProse = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 3,
      op: makeProsePatch("doc_unrelated_prose", { baseVersion: 1, contentMarkdown: "standalone" }),
    });
    expect(unrelatedProse.derivedFromMutationId).toBeNull();

    // Non-matching pending doc patch ahead of first user_preferences patch must not coalesce
    const prefFirst = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 4,
      op: {
        op: "object.patch",
        entityType: "user_preferences",
        entityId: userId,
        patch: { daily: { viewMode: "outline" } },
      },
    });
    expect(prefFirst.op.op === "object.patch" && prefFirst.op.entityType === "user_preferences").toBe(true);

    // Intervening restore blocks document patch coalescing
    const r1 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 5,
      op: { op: "object.patch", entityType: "document", entityId: docRestoreId, patch: { title: "BeforeRestore" } },
    });
    await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 6,
      op: { op: "object.lifecycle", entityType: "document", entityId: docRestoreId, transition: "restore" },
    });
    const r2 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 7,
      op: { op: "object.patch", entityType: "document", entityId: docRestoreId, patch: { pinned: true } },
    });
    expect(r2.mutationId).not.toBe(r1.mutationId);

    // Intervening hard_delete blocks document patch coalescing
    const h1 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 8,
      op: { op: "object.patch", entityType: "document", entityId: docHardDelId, patch: { title: "BeforeHardDel" } },
    });
    await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 9,
      op: {
        op: "object.lifecycle",
        entityType: "document",
        entityId: docHardDelId,
        transition: "hard_delete",
        transitionParams: { expectedTrashGeneration: "30a8082f-42be-44f2-8ef6-761aa38baac2" },
      },
    });
    const h2 = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 10,
      op: { op: "object.patch", entityType: "document", entityId: docHardDelId, patch: { pinned: false } },
    });
    expect(h2.mutationId).not.toBe(h1.mutationId);

    // Review #4 P1-1 & P2-4 regressions: tempId refs allowed, malformed payloads rejected, PAYLOAD_TOO_LARGE ignores earlier issues.
    expect(() =>
      assertValidSyncMutationOp({
        op: "outline.batch",
        entityId: asDocumentId("doc_temp_refs"),
        operations: [
          { op: "create", tempId: "tmp_p", contentMarkdown: "parent" },
          { op: "create", parentNodeId: "tmp_p", contentMarkdown: "child" },
          { op: "move", nodeId: asOutlineNodeId("nod_1"), parentNodeId: "tmp_p" },
        ],
      }),
    ).not.toThrow();

    expect(() =>
      assertValidSyncMutationOp({
        op: "object.upsert",
        entityType: "custom:note",
        entityId: asObjectId("obj_missing_title"),
        payload: { summary: "missing title" },
      } as never),
    ).toThrow(/Invalid Sync/i);

    expect(() =>
      assertValidSyncMutationOp({
        op: "relation.mutate",
        relation: "thread_binding",
        action: "upsert",
        entityId: "bnd_missing_target",
        input: { title: "Missing target" },
      } as never),
    ).toThrow(/Invalid Sync/i);

    expect(() =>
      assertValidSyncMutationOp({
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: "eat_missing_role",
        blobId: asAttachmentId("att_1"),
        targetType: "document",
        targetId: "doc_1",
      } as never),
    ).toThrow(/Invalid Sync/i);

    let badNodeTooBigErr: unknown = null;
    try {
      assertValidSyncMutationOp({
        op: "outline.batch",
        entityId: asDocumentId("doc_bad_node_big"),
        operations: [{ op: "update", nodeId: "bad" as never, contentMarkdown: "x".repeat(300_000) }],
      });
    } catch (err) {
      badNodeTooBigErr = err;
    }
    expect(badNodeTooBigErr).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });

    // Unrelated pending document patch ahead of prose.patch does not interfere with same-doc metadata coalesce
    const docMetaA = await enqueueWithCompaction(outbox, {
      clientId: "c1",
      nowIso: NOW_ISO,
      nowMs: 11,
      op: { op: "object.patch", entityType: "document", entityId: docRestoreId, patch: { title: "MetaA" } },
    });
    expect(docMetaA.mutationId).toBe(r2.mutationId);
  });
});
