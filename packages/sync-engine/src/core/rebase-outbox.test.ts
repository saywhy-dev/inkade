import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asObjectId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  sha256Hex,
  type DocumentId,
  type SyncMutationOp,
  type TaskId,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { settleMergedInTx } from "./rebase-merge.ts";
import {
  blockTransitiveDependentsInTx,
  settleAppliedInTx,
  settleRejectedInTx,
  settleRedirectedInTx,
} from "./rebase-outbox.ts";

const SHA_A = sha256Hex("previous body");
const SHA_B = sha256Hex("applied body");

function mutation(
  id: string,
  seq: number,
  op: SyncMutationOp,
  overrides: Partial<OutboxMutationRecord> = {},
): OutboxMutationRecord {
  return {
    mutationId: id,
    clientId: "cli_rebase_unit",
    clientSeq: seq,
    partitionKey: "doc:doc_01ARZ3NDEKTSV4RRFFQ69G5FA1",
    dependsOn: [],
    op,
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
    ...overrides,
  };
}

function docPatch(
  documentId: DocumentId,
  patch: Record<string, unknown>,
  expectedVersion?: number,
): SyncMutationOp {
  return {
    op: "object.patch",
    entityType: "document",
    entityId: documentId,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    patch,
  };
}

function taskPatch(taskId: TaskId, patch: Record<string, unknown>, expectedVersion?: number): SyncMutationOp {
  return {
    op: "object.patch",
    entityType: "task",
    entityId: taskId,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    patch,
  };
}

function prosePatch(
  documentId: DocumentId,
  contentMarkdown: string,
  baseVersion: number,
): SyncMutationOp {
  return {
    op: "prose.patch",
    documentId,
    baseVersion,
    baseContentSha256: SHA_A,
    contentMarkdown,
    referencedAttachmentIds: [],
  };
}

async function withTx<T>(store: MemoryOutboxStore, fn: (tx: Parameters<Parameters<MemoryOutboxStore["runAtomicOutboxTx"]>[0]>[0]) => Promise<T>): Promise<T> {
  return store.runAtomicOutboxTx(fn);
}

describe("settleAppliedInTx", () => {
  const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
  const TASK_ID = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FA2");

  test("deletes the settled mutation, unblocks dependents, and re-bases derived task patches onto the new version", async () => {
    const outbox = new MemoryOutboxStore("rebase_applied_task");
    const applied = mutation("mut_applied", 1, taskPatch(TASK_ID, { completed: true }, 3));
    const derived = mutation("mut_derived", 2, taskPatch(TASK_ID, { priority: "p1" }, 3), {
      dependsOn: [applied.mutationId],
      derivedFromMutationId: applied.mutationId,
    });
    const dependent = mutation("mut_dependent", 3, docPatch(DOC_ID, { title: "child" }), {
      dependsOn: [applied.mutationId],
    });
    await outbox.enqueue(applied);
    await outbox.enqueue(derived);
    await outbox.enqueue(dependent);

    await withTx(outbox, async (tx) => {
      await settleAppliedInTx(
        tx,
        await tx.getAllMutations(),
        applied,
        { mutationId: applied.mutationId, status: "applied", newVersion: 7 },
        "2026-12-07T00:00:01.000Z",
      );
    });

    const remaining = await outbox.listMutations();
    expect(remaining.map((m) => m.mutationId).sort()).toEqual(["mut_dependent", "mut_derived"]);
    const nextDerived = remaining.find((m) => m.mutationId === "mut_derived");
    expect(nextDerived?.dependsOn).toEqual([]);
    expect(nextDerived?.derivedFromMutationId).toBeNull();
    expect((nextDerived?.op as { expectedVersion?: number }).expectedVersion).toBe(7);
    const nextDependent = remaining.find((m) => m.mutationId === "mut_dependent");
    expect(nextDependent?.dependsOn).toEqual([]);
    expect(nextDependent?.derivedFromMutationId).toBeNull();
  });

  test("re-bases derived prose patches with the applied content hash and never touches derived document patches", async () => {
    const outbox = new MemoryOutboxStore("rebase_applied_prose");
    const applied = mutation("mut_prose_applied", 1, prosePatch(DOC_ID, "applied body", 2));
    const derivedProse = mutation("mut_prose_derived", 2, prosePatch(DOC_ID, "queued body", 2), {
      derivedFromMutationId: applied.mutationId,
    });
    const derivedDocPatch = mutation("mut_doc_patch_derived", 3, docPatch(DOC_ID, { title: "doc patch" }, 2), {
      derivedFromMutationId: applied.mutationId,
    });
    await outbox.enqueue(applied);
    await outbox.enqueue(derivedProse);
    await outbox.enqueue(derivedDocPatch);

    await withTx(outbox, async (tx) => {
      await settleAppliedInTx(
        tx,
        await tx.getAllMutations(),
        applied,
        {
          mutationId: applied.mutationId,
          status: "applied",
          newVersion: 9,
          entity: { id: DOC_ID, contentMarkdown: "applied body" },
        },
        "2026-12-07T00:00:01.000Z",
      );
    });

    const remaining = await outbox.listMutations();
    const nextProse = remaining.find((m) => m.mutationId === "mut_prose_derived")?.op;
    expect(nextProse).toMatchObject({
      op: "prose.patch",
      baseVersion: 9,
      baseContentSha256: SHA_B,
      contentMarkdown: "queued body",
    });
    const nextDocPatch = remaining.find((m) => m.mutationId === "mut_doc_patch_derived")?.op;
    expect(nextDocPatch).toEqual(docPatch(DOC_ID, { title: "doc patch" }, 2));
  });

  test("re-bases derived document object.patch expectedVersion when upstream document object.patch commits", async () => {
    const outbox = new MemoryOutboxStore("rebase_applied_doc_patch");
    const appliedDocPatch = mutation("mut_doc_meta_applied", 1, docPatch(DOC_ID, { triagePatch: { archived: true } }, 1));
    const derivedDocPatch = mutation(
      "mut_doc_meta_followup",
      2,
      docPatch(DOC_ID, { triagePatch: { archived: false } }, 1),
      {
        dependsOn: [appliedDocPatch.mutationId],
        derivedFromMutationId: appliedDocPatch.mutationId,
      },
    );
    await outbox.enqueue(appliedDocPatch);
    await outbox.enqueue(derivedDocPatch);

    await withTx(outbox, async (tx) => {
      await settleAppliedInTx(
        tx,
        await tx.getAllMutations(),
        appliedDocPatch,
        {
          mutationId: appliedDocPatch.mutationId,
          status: "applied",
          newVersion: 2,
        },
        "2026-12-07T00:00:02.000Z",
      );
    });

    const nextFollowup = (await outbox.listMutations()).find(
      (m) => m.mutationId === "mut_doc_meta_followup",
    );
    expect(nextFollowup?.dependsOn).toEqual([]);
    expect(nextFollowup?.derivedFromMutationId).toBeNull();
    expect(nextFollowup?.op.op === "object.patch" ? nextFollowup.op.expectedVersion : null).toBe(2);
  });

  test("re-bases derived and subsequent pending document object.patch expectedVersion by +1 when prose.patch commits", async () => {
    const outbox = new MemoryOutboxStore("rebase_prose_then_doc_meta");
    const appliedProse = mutation("mut_prose_1", 1, prosePatch(DOC_ID, "applied body", 1));
    const derivedDocMeta = mutation(
      "mut_doc_meta_derived",
      2,
      docPatch(DOC_ID, { title: "derived" }, 1),
      {
        dependsOn: [appliedProse.mutationId],
        derivedFromMutationId: appliedProse.mutationId,
      },
    );
    const queuedArchive = mutation(
      "mut_doc_meta_archive",
      3,
      docPatch(DOC_ID, { triagePatch: { archived: true } }, 1),
    );
    const staleConcurrentDocPatch = mutation(
      "mut_doc_meta_stale",
      4,
      docPatch(DOC_ID, { title: "too old" }, 0),
    );
    await outbox.enqueue(appliedProse);
    await outbox.enqueue(derivedDocMeta);
    await outbox.enqueue(queuedArchive);
    await outbox.enqueue(staleConcurrentDocPatch);

    await withTx(outbox, async (tx) => {
      await settleAppliedInTx(
        tx,
        await tx.getAllMutations(),
        appliedProse,
        {
          mutationId: appliedProse.mutationId,
          status: "applied",
          newVersion: 2,
          entity: { id: DOC_ID, contentMarkdown: "applied body" },
        },
        "2026-12-07T00:00:03.000Z",
      );
    });

    const remaining = await outbox.listMutations();
    const nextDerived = remaining.find((m) => m.mutationId === "mut_doc_meta_derived");
    expect(nextDerived?.dependsOn).toEqual([]);
    expect(nextDerived?.derivedFromMutationId).toBeNull();
    expect(nextDerived?.op.op === "object.patch" ? nextDerived.op.expectedVersion : null).toBe(2);
    const nextArchive = remaining.find((m) => m.mutationId === "mut_doc_meta_archive");
    expect(nextArchive?.op.op === "object.patch" ? nextArchive.op.expectedVersion : null).toBe(2);
    const nextStale = remaining.find((m) => m.mutationId === "mut_doc_meta_stale");
    expect(nextStale?.op.op === "object.patch" ? nextStale.op.expectedVersion : null).toBe(0);
  });

  test("re-bases pending document object.patch expectedVersion after outline.batch or object.lifecycle adjacent commit, skipping version jumps", async () => {
    const outbox = new MemoryOutboxStore("rebase_outline_lifecycle_doc_meta");
    const outlineBatch: Extract<SyncMutationOp, { op: "outline.batch" }> = {
      op: "outline.batch",
      entityId: DOC_ID,
      baseVersion: 1,
      operations: [{ op: "create", id: asOutlineNodeId("nod_1"), parentNodeId: null, contentMarkdown: "Bullet", explicitOrderKey: "a0" }],
    };
    const restoreOp: SyncMutationOp = {
      op: "object.lifecycle",
      entityType: "document",
      entityId: DOC_ID,
      transition: "restore",
    };

    const appliedOutline = mutation("mut_outline_1", 1, outlineBatch);
    const followupMeta = mutation("mut_meta_after_outline", 2, docPatch(DOC_ID, { pinned: true }, 1));
    await outbox.enqueue(appliedOutline);
    await outbox.enqueue(followupMeta);

    await withTx(outbox, async (tx) => {
      await settleAppliedInTx(
        tx,
        await tx.getAllMutations(),
        appliedOutline,
        { mutationId: appliedOutline.mutationId, status: "applied", newVersion: 2 },
        "2026-12-07T00:00:04.000Z",
      );
    });
    expect(
      (await outbox.listMutations()).find((m) => m.mutationId === "mut_meta_after_outline")?.op,
    ).toEqual(docPatch(DOC_ID, { pinned: true }, 2));

    const appliedRestore = mutation("mut_restore_3", 3, restoreOp);
    const followupAfterRestore = mutation("mut_meta_after_restore", 4, docPatch(DOC_ID, { pinned: false }, 2));
    await outbox.enqueue(appliedRestore);
    await outbox.enqueue(followupAfterRestore);

    await withTx(outbox, async (tx) => {
      await settleAppliedInTx(
        tx,
        await tx.getAllMutations(),
        appliedRestore,
        { mutationId: appliedRestore.mutationId, status: "applied", newVersion: 3 },
        "2026-12-07T00:00:05.000Z",
      );
    });
    expect(
      (await outbox.listMutations()).find((m) => m.mutationId === "mut_meta_after_restore")?.op,
    ).toEqual(docPatch(DOC_ID, { pinned: false }, 3));

    // External version jump (newVersion: 5 while expectedVersion was 3): refuse silent rebase
    const jumpedOutline = mutation("mut_outline_jump", 5, {
      ...outlineBatch,
      baseVersion: 3,
    });
    const staleAfterJump = mutation("mut_meta_stale_jump", 6, docPatch(DOC_ID, { title: "stale" }, 3));
    await outbox.enqueue(jumpedOutline);
    await outbox.enqueue(staleAfterJump);

    await withTx(outbox, async (tx) => {
      await settleAppliedInTx(
        tx,
        await tx.getAllMutations(),
        jumpedOutline,
        { mutationId: jumpedOutline.mutationId, status: "applied", newVersion: 5 },
        "2026-12-07T00:00:06.000Z",
      );
    });
    expect(
      (await outbox.listMutations()).find((m) => m.mutationId === "mut_meta_stale_jump")?.op,
    ).toEqual(docPatch(DOC_ID, { title: "stale" }, 3));
  });
});

describe("settleMergedInTx", () => {
  const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA5");

  test("re-bases a pending follow-up document object.patch onto the merged version", async () => {
    const outbox = new MemoryOutboxStore("rebase_merged_doc_meta");
    const mergedProse = mutation("mut_prose_merged", 1, prosePatch(DOC_ID, "local body", 1));
    const followupMeta = mutation("mut_meta_after_merged", 2, docPatch(DOC_ID, { pinned: true }, 1), {
      dependsOn: [mergedProse.mutationId],
      derivedFromMutationId: mergedProse.mutationId,
    });
    await outbox.enqueue(mergedProse);
    await outbox.enqueue(followupMeta);

    await withTx(outbox, async (tx) => {
      await settleMergedInTx(
        tx,
        await tx.getAllMutations(),
        mergedProse,
        {
          mutationId: mergedProse.mutationId,
          status: "merged",
          newVersion: 2,
          entity: { id: DOC_ID, contentMarkdown: "merged body", contentSha256: SHA_B },
        },
        "2026-12-07T00:00:07.000Z",
      );
    });

    const remaining = await outbox.listMutations();
    const nextMeta = remaining.find((m) => m.mutationId === followupMeta.mutationId);
    expect(nextMeta?.dependsOn).toEqual([]);
    expect(nextMeta?.derivedFromMutationId).toBeNull();
    expect(nextMeta?.op.op === "object.patch" ? nextMeta.op.expectedVersion : null).toBe(2);
  });

  test("refuses to re-base a follow-up document object.patch across a merged version jump", async () => {
    const outbox = new MemoryOutboxStore("rebase_merged_doc_meta_jump");
    const mergedProse = mutation("mut_prose_merged_jump", 1, prosePatch(DOC_ID, "local body", 1));
    const followupMeta = mutation("mut_meta_after_merged_jump", 2, docPatch(DOC_ID, { title: "stale" }, 1), {
      dependsOn: [mergedProse.mutationId],
    });
    await outbox.enqueue(mergedProse);
    await outbox.enqueue(followupMeta);

    await withTx(outbox, async (tx) => {
      await settleMergedInTx(
        tx,
        await tx.getAllMutations(),
        mergedProse,
        {
          mutationId: mergedProse.mutationId,
          status: "merged",
          newVersion: 4,
          entity: { id: DOC_ID, contentMarkdown: "merged body", contentSha256: SHA_B },
        },
        "2026-12-07T00:00:08.000Z",
      );
    });

    const nextMeta = (await outbox.listMutations()).find(
      (m) => m.mutationId === followupMeta.mutationId,
    );
    expect(nextMeta?.dependsOn).toEqual([]);
    expect(nextMeta?.op).toEqual(docPatch(DOC_ID, { title: "stale" }, 1));
  });
});

describe("settleRedirectedInTx", () => {
  const OLD_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA3");
  const CANONICAL_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA4");

  test("a same-id redirect only cleans up dependencies and returns undefined", async () => {
    const outbox = new MemoryOutboxStore("rebase_redirect_same");
    const applied = mutation("mut_redirect_noop", 1, docPatch(OLD_ID, { title: "x" }));
    const dependent = mutation("mut_redirect_child", 2, docPatch(OLD_ID, { title: "y" }), {
      dependsOn: [applied.mutationId],
      derivedFromMutationId: applied.mutationId,
    });
    await outbox.enqueue(applied);
    await outbox.enqueue(dependent);

    const outcome = await withTx(outbox, async (tx) =>
      settleRedirectedInTx(
        tx,
        await tx.getAllMutations(),
        applied,
        { mutationId: applied.mutationId, status: "redirected", canonicalEntityId: OLD_ID },
        "2026-12-07T00:00:01.000Z",
      ),
    );

    expect(outcome).toBeUndefined();
    expect(await outbox.listAliases()).toEqual([]);
    const [child] = await outbox.listMutations();
    expect(child?.mutationId).toBe("mut_redirect_child");
    expect(child?.dependsOn).toEqual([]);
    expect(child?.derivedFromMutationId).toBeNull();
  });

  test("aliases the canonical id, rewrites pending ops, and merges duplicate pending prose patches", async () => {
    const outbox = new MemoryOutboxStore("rebase_redirect_alias");
    const redirected = mutation("mut_redirect", 1, docPatch(OLD_ID, { title: "x" }));
    const existingProse = mutation("mut_prose_existing", 2, prosePatch(CANONICAL_ID, "existing body", 5));
    const dupProse = mutation("mut_prose_dup", 3, prosePatch(OLD_ID, "dup body", 5), {
      dependsOn: [redirected.mutationId],
      derivedFromMutationId: redirected.mutationId,
    });
    const outline = mutation("mut_doc_patch", 4, docPatch(OLD_ID, { title: "rewritten" }), {
      dependsOn: [redirected.mutationId],
    });
    await outbox.enqueue(redirected);
    await outbox.enqueue(existingProse);
    await outbox.enqueue(dupProse);
    await outbox.enqueue(outline);

    const outcome = await withTx(outbox, async (tx) =>
      settleRedirectedInTx(
        tx,
        await tx.getAllMutations(),
        redirected,
        { mutationId: redirected.mutationId, status: "redirected", canonicalEntityId: CANONICAL_ID },
        "2026-12-07T00:00:01.000Z",
      ),
    );

    expect(outcome).toEqual({ entityType: "document", oldId: OLD_ID, canonicalId: CANONICAL_ID });
    expect(await outbox.listAliases()).toHaveLength(1);
    const remaining = await outbox.listMutations();
    expect(remaining.map((m) => m.mutationId).sort()).toEqual(["mut_doc_patch", "mut_prose_existing"]);
    const mergedProse = remaining.find((m) => m.mutationId === "mut_prose_existing")?.op;
    expect(mergedProse).toMatchObject({
      op: "prose.patch",
      documentId: CANONICAL_ID,
      contentMarkdown: "dup body",
      baseVersion: 5,
    });
    const rewrittenOutline = remaining.find((m) => m.mutationId === "mut_doc_patch");
    expect(rewrittenOutline?.dependsOn).toEqual([]);
    expect((rewrittenOutline?.op as { entityId?: string }).entityId).toBe(CANONICAL_ID);
  });
});

describe("blockTransitiveDependentsInTx", () => {
  test("blocks transitive dependents, same-group siblings, and derived children but never the seeds", async () => {
    const outbox = new MemoryOutboxStore("rebase_block");
    const seed = mutation("mut_seed", 1, docPatch(asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA6"), { title: "a" }));
    const direct = mutation("mut_direct", 2, docPatch(asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA6"), { title: "b" }), {
      dependsOn: [seed.mutationId],
    });
    const transitive = mutation("mut_transitive", 3, docPatch(asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA6"), { title: "c" }), {
      dependsOn: [direct.mutationId],
    });
    const groupSibling = mutation("mut_group", 4, docPatch(asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA7"), { title: "d" }), {
      groupId: "grp_1",
    });
    const derivedChild = mutation("mut_derived_child", 5, docPatch(asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA7"), { title: "e" }), {
      derivedFromMutationId: seed.mutationId,
    });
    const unrelatedInFlight = mutation("mut_inflight", 6, docPatch(asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA8"), { title: "f" }), {
      status: "in_flight",
    });
    for (const item of [seed, direct, transitive, groupSibling, derivedChild, unrelatedInFlight]) {
      await outbox.enqueue(item);
    }

    const blocked = await withTx(outbox, async (tx) =>
      blockTransitiveDependentsInTx(tx, await tx.getAllMutations(), {
        seeds: [seed],
        nowIso: "2026-12-07T00:00:01.000Z",
        errorCode: "DEPENDENCY_DEAD_LETTERED",
        errorMessage: "blocked",
      }),
    );

    expect(blocked.sort()).toEqual(["mut_derived_child", "mut_direct", "mut_transitive"]);
    const byId = new Map((await outbox.listMutations()).map((m) => [m.mutationId, m]));
    expect(byId.get("mut_seed")?.status).toBe("pending");
    expect(byId.get("mut_transitive")?.status).toBe("blocked_by_dependency");
    expect(byId.get("mut_direct")?.status).toBe("blocked_by_dependency");
    expect(byId.get("mut_derived_child")?.status).toBe("blocked_by_dependency");
    expect(byId.get("mut_group")?.status).toBe("pending");
    // In-flight rows are only blocked when the caller opts in.
    expect(byId.get("mut_inflight")?.status).toBe("in_flight");

    // An already blocked row stays blockable, and opting into in-flight rows blocks it too.
    await withTx(outbox, async (tx) => {
      const all = await tx.getAllMutations();
      await tx.putMutation({
        ...byId.get("mut_inflight")!,
        dependsOn: [seed.mutationId],
      });
      const includeInFlight = await blockTransitiveDependentsInTx(tx, [...all, { ...byId.get("mut_inflight")!, dependsOn: [seed.mutationId] }], {
        seeds: [seed],
        nowIso: "2026-12-07T00:00:02.000Z",
        errorCode: "DEPENDENCY_DEAD_LETTERED",
        errorMessage: "blocked",
        includeInFlight: true,
      });
      expect(includeInFlight).toContain("mut_inflight");
    });
    expect((await outbox.listMutations()).find((m) => m.mutationId === "mut_inflight")?.status).toBe(
      "blocked_by_dependency",
    );
  });
});

describe("settleRejectedInTx", () => {
  test("dead-letters permanent rejections and marks transient codes retryable", async () => {
    const outbox = new MemoryOutboxStore("rebase_rejected");
    const permanent = mutation("mut_rej_perm", 1, docPatch(asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA9"), { title: "x" }));
    const transient = mutation("mut_rej_transient", 2, docPatch(asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB1"), { title: "y" }));
    await outbox.enqueue(permanent);
    await outbox.enqueue(transient);

    await withTx(outbox, async (tx) =>
      settleRejectedInTx(
        tx,
        await tx.getAllMutations(),
        permanent,
        { mutationId: permanent.mutationId, status: "rejected", errorCode: "FORBIDDEN", errorMessage: "nope" },
        "2026-12-07T00:00:01.000Z",
      ),
    );
    await withTx(outbox, async (tx) =>
      settleRejectedInTx(
        tx,
        await tx.getAllMutations(),
        transient,
        { mutationId: transient.mutationId, status: "rejected", errorCode: "INTERNAL_ERROR", errorMessage: "boom" },
        "2026-12-07T00:00:01.000Z",
      ),
    );

    expect(await outbox.listMutations()).toEqual([]);
    const dead = await outbox.listDeadLetters();
    expect(dead.find((d) => d.mutationId === permanent.mutationId)?.retryable).toBe(false);
    expect(dead.find((d) => d.mutationId === transient.mutationId)?.retryable).toBe(true);
  });

  test("dead-letters a document version conflict but rebases a stale task patch", async () => {
    const outbox = new MemoryOutboxStore("rebase_rejected_version");
    const replica = new MemoryReplicaStore("rebase_rejected_version");
    const documentId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB2");
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FB3");
    const docRec = mutation("mut_doc_conflict", 1, docPatch(documentId, { title: "stale" }, 2));
    const taskRec = mutation("mut_task_conflict", 2, taskPatch(taskId, { completed: false }, 1));
    const tokenFreeTask = mutation("mut_task_no_token", 3, taskPatch(taskId, { priority: "p1" }));
    await outbox.enqueue(docRec);
    await outbox.enqueue(taskRec);
    await outbox.enqueue(tokenFreeTask);

    const docOutcome = await withTx(outbox, async (tx) =>
      settleRejectedInTx(
        tx,
        await tx.getAllMutations(),
        docRec,
        { mutationId: docRec.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT", errorMessage: "stale" },
        "2026-12-07T00:00:01.000Z",
      ),
    );
    expect(docOutcome).toEqual({ blockedMutationIds: [], rebased: false });
    expect((await outbox.listMutations()).find((m) => m.mutationId === docRec.mutationId)).toBeUndefined();

    const taskOutcome = await withTx(outbox, async (tx) =>
      settleRejectedInTx(
        tx,
        await tx.getAllMutations(),
        taskRec,
        { mutationId: taskRec.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT", errorMessage: "stale" },
        "2026-12-07T00:00:01.000Z",
      ),
    );
    expect(taskOutcome).toEqual({ blockedMutationIds: [], rebased: true });
    const rebased = (await outbox.listMutations()).find((m) => m.mutationId === taskRec.mutationId);
    expect(rebased?.status).toBe("pending");
    expect(rebased?.op).toEqual(taskPatch(taskId, { completed: false }));
    expect(await replica.getEntity("task", taskId)).toBeNull();

    // A token-free task patch cannot be rebased again: it dead-letters.
    await withTx(outbox, async (tx) =>
      settleRejectedInTx(
        tx,
        await tx.getAllMutations(),
        tokenFreeTask,
        { mutationId: tokenFreeTask.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT", errorMessage: "still stale" },
        "2026-12-07T00:00:02.000Z",
      ),
    );
    const dead = await outbox.listDeadLetters();
    expect(dead.map((d) => d.mutationId).sort()).toEqual(["mut_doc_conflict", "mut_task_no_token"]);
  });

  test("strips nested op.patch.expectedVersion on VERSION_CONFLICT for non-document LWW patches (including nested-only and both)", async () => {
    const outbox = new MemoryOutboxStore("rebase_rejected_nested_version");
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FB4");
    const projectId = asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69G5FB5");
    const customId = asObjectId("obj_01ARZ3NDEKTSV4RRFFQ69G5FB6");

    const nestedTaskPatch: Record<string, unknown> = { title: "Nested Task", expectedVersion: 4 };
    const cases: readonly OutboxMutationRecord[] = [
      mutation("mut_nested_task", 1, taskPatch(taskId, nestedTaskPatch)),
      mutation("mut_both_project", 2, {
        op: "object.patch",
        entityType: "project",
        entityId: projectId,
        expectedVersion: 2,
        patch: { name: "Renamed", expectedVersion: 2 },
      }),
      mutation("mut_nested_object_type", 3, {
        op: "object.patch",
        entityType: "object_type",
        entityId: "custom:note_card",
        patch: { name: "Card", expectedVersion: 3 },
      }),
      mutation("mut_nested_custom", 4, {
        op: "object.patch",
        entityType: "custom:note_card",
        entityId: customId,
        patch: { title: "Card Item", expectedVersion: 5 },
      }),
    ];

    for (const rec of cases) await outbox.enqueue(rec);

    for (const rec of cases) {
      const outcome = await withTx(outbox, async (tx) =>
        settleRejectedInTx(
          tx,
          await tx.getAllMutations(),
          rec,
          { mutationId: rec.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT", errorMessage: "stale" },
          "2026-12-07T00:00:01.000Z",
        ),
      );
      expect(outcome, rec.mutationId).toEqual({ blockedMutationIds: [], rebased: true });
      const rebased = (await outbox.listMutations()).find((m) => m.mutationId === rec.mutationId);
      expect(rebased?.status, rec.mutationId).toBe("pending");
      expect(rebased?.op.op, rec.mutationId).toBe("object.patch");
      if (rebased?.op.op === "object.patch") {
        expect(rebased.op.expectedVersion, rec.mutationId).toBeUndefined();
        expect("expectedVersion" in (rebased.op.patch as Record<string, unknown>), rec.mutationId).toBe(false);
      }
    }

    // Original patch object must not be mutated in place.
    expect(nestedTaskPatch.expectedVersion).toBe(4);

    // Second VERSION_CONFLICT after stripping both levels dead-letters cleanly.
    const rebasedTask = (await outbox.listMutations()).find((m) => m.mutationId === "mut_nested_task")!;
    const secondOutcome = await withTx(outbox, async (tx) =>
      settleRejectedInTx(
        tx,
        await tx.getAllMutations(),
        rebasedTask,
        { mutationId: rebasedTask.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT", errorMessage: "still stale" },
        "2026-12-07T00:00:02.000Z",
      ),
    );
    expect(secondOutcome).toEqual({ blockedMutationIds: [], rebased: false });
    expect((await outbox.listDeadLetters()).map((d) => d.mutationId)).toEqual(["mut_nested_task"]);
  });

  test("covers baseContentSha256 fallbacks, derived doc patch rebase across jumps, non-doc lifecycle rebase, blob redirect merge, and LWW rejection guards", async () => {
    const outbox = new MemoryOutboxStore("rebase_outbox_extended");
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FC1");
    const canonicalDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FC2");
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FC3");
    const projectId = asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69G5FC4");

    // 1. prose.patch with empty contentSha256 falls back to sha256Hex(contentMarkdown)
    const proseNoSha = mutation("mut_prose_empty_sha", 1, {
      op: "prose.patch",
      documentId: docId,
      baseVersion: 1,
      baseContentSha256: SHA_A,
      contentMarkdown: "computed body",
      contentSha256: "",
      referencedAttachmentIds: [],
    });
    const derivedFromEmptySha = mutation("mut_prose_after_empty_sha", 2, prosePatch(docId, "next", 1), {
      derivedFromMutationId: proseNoSha.mutationId,
    });
    // 2. prose.patch backed by blob hash (no contentMarkdown)
    const proseBlob = mutation("mut_prose_blob", 3, {
      op: "prose.patch",
      documentId: docId,
      baseVersion: 2,
      baseContentSha256: SHA_A,
      contentBlobSha256: "blob_sha_123",
      referencedAttachmentIds: [],
    });
    const derivedFromBlob = mutation("mut_prose_after_blob", 4, prosePatch(docId, "after blob", 2), {
      derivedFromMutationId: proseBlob.mutationId,
    });
    // 3. document upsert with contentMarkdown vs contentBlobSha256
    const docUpsert = mutation("mut_doc_upsert_md", 5, {
      op: "object.upsert",
      entityType: "document",
      entityId: docId,
      payload: {
        spaceId: "spc_1" as never,
        kind: "article",
        title: "Doc",
        contentMarkdown: "upsert body",
      },
    });
    const derivedFromUpsert = mutation("mut_prose_after_upsert", 6, prosePatch(docId, "after upsert", 1), {
      derivedFromMutationId: docUpsert.mutationId,
    });
    // 4. task upsert sharing an ID string must not be treated as a document mutation target
    const otherDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FC9");
    const taskUpsertSameShape = mutation("mut_task_upsert_id", 7, {
      op: "object.upsert",
      entityType: "task",
      entityId: otherDocId as unknown as TaskId,
      payload: { spaceId: "spc_1" as never, title: "Task" },
    });
    const docPatchAfterTaskUpsert = mutation("mut_doc_patch_after_task", 8, docPatch(otherDocId, { title: "untouched" }, 1));
    // 5. derived document patch rebases across a version jump when upstream is a document patch with matching expectedVersion
    const upstreamDocPatch = mutation("mut_doc_upstream_jump", 9, docPatch(docId, { title: "v1" }, 1));
    const derivedDocJump = mutation("mut_doc_derived_jump", 10, docPatch(docId, { pinned: true }, 1), {
      derivedFromMutationId: upstreamDocPatch.mutationId,
    });
    const nonDerivedEarlierDocPatch = mutation("mut_doc_earlier_seq", 0, docPatch(docId, { title: "earlier" }, 3));
    // 6. upstream object.lifecycle on task rebases subsequent task patch with adjacent expectedVersion
    const taskLifecycle = mutation("mut_task_lifecycle", 11, {
      op: "object.lifecycle",
      entityType: "task",
      entityId: taskId,
      transition: "restore",
      expectedVersion: 2,
    });
    const taskPatchAfterLifecycle = mutation("mut_task_after_lifecycle", 12, taskPatch(taskId, { completed: true }, 2));
    // 7. upstream prose.patch must not rebase a task patch with same version
    const taskPatchUnrelated = mutation("mut_task_unrelated", 13, taskPatch(taskId, { priority: "p2" }, 1));
    // 8. in_flight derived mutation must not be rebased on settleAppliedInTx without newVersion
    const inFlightDerived = mutation("mut_inflight_no_ver", 14, prosePatch(docId, "inflight", 1), {
      status: "in_flight",
      derivedFromMutationId: upstreamDocPatch.mutationId,
    });

    for (const r of [
      proseNoSha,
      derivedFromEmptySha,
      proseBlob,
      derivedFromBlob,
      docUpsert,
      derivedFromUpsert,
      taskUpsertSameShape,
      docPatchAfterTaskUpsert,
      upstreamDocPatch,
      derivedDocJump,
      nonDerivedEarlierDocPatch,
      taskLifecycle,
      taskPatchAfterLifecycle,
      taskPatchUnrelated,
      inFlightDerived,
    ]) {
      await outbox.enqueue(r);
    }

    await withTx(outbox, async (tx) => {
      await settleAppliedInTx(tx, await tx.getAllMutations(), proseNoSha, { mutationId: proseNoSha.mutationId, status: "applied", newVersion: 2 }, "2026-12-07T00:01:00.000Z");
      await settleAppliedInTx(tx, await tx.getAllMutations(), proseBlob, { mutationId: proseBlob.mutationId, status: "applied", newVersion: 3 }, "2026-12-07T00:01:01.000Z");
      await settleAppliedInTx(tx, await tx.getAllMutations(), docUpsert, { mutationId: docUpsert.mutationId, status: "applied", newVersion: 2 }, "2026-12-07T00:01:02.000Z");
      await settleAppliedInTx(tx, await tx.getAllMutations(), taskUpsertSameShape, { mutationId: taskUpsertSameShape.mutationId, status: "applied", newVersion: 2 }, "2026-12-07T00:01:03.000Z");
      await settleAppliedInTx(tx, await tx.getAllMutations(), upstreamDocPatch, { mutationId: upstreamDocPatch.mutationId, status: "applied", newVersion: 4 }, "2026-12-07T00:01:04.000Z");
      await settleAppliedInTx(tx, await tx.getAllMutations(), taskLifecycle, { mutationId: taskLifecycle.mutationId, status: "applied", newVersion: 3 }, "2026-12-07T00:01:05.000Z");
    });

    const byId = new Map((await outbox.listMutations()).map((m) => [m.mutationId, m]));
    expect(byId.get("mut_prose_after_empty_sha")?.op).toMatchObject({ baseContentSha256: sha256Hex("computed body"), baseVersion: 2 });
    expect(byId.get("mut_prose_after_blob")?.op).toMatchObject({ baseContentSha256: "blob_sha_123", baseVersion: 3 });
    expect(byId.get("mut_prose_after_upsert")?.op).toMatchObject({ baseContentSha256: sha256Hex("upsert body"), baseVersion: 2 });
    expect(byId.get("mut_doc_patch_after_task")?.op).toMatchObject({ expectedVersion: 1 });
    expect(byId.get("mut_doc_derived_jump")?.op).toMatchObject({ expectedVersion: 4 });
    expect(byId.get("mut_doc_earlier_seq")?.op).toMatchObject({ expectedVersion: 3 });
    expect(byId.get("mut_task_after_lifecycle")?.op).toMatchObject({ expectedVersion: 3 });
    expect(byId.get("mut_task_unrelated")?.op).toMatchObject({ expectedVersion: 1 });
    expect(byId.get("mut_inflight_no_ver")?.derivedFromMutationId).toBe(upstreamDocPatch.mutationId);

    // 9. settleAppliedInTx with undefined newVersion clears deps without mutating expectedVersion
    const noVerUpstream = mutation("mut_nover_up", 20, taskPatch(taskId, { title: "x" }, 3));
    const noVerDown = mutation("mut_nover_down", 21, taskPatch(taskId, { completed: false }, 3), {
      derivedFromMutationId: noVerUpstream.mutationId,
    });
    await outbox.enqueue(noVerUpstream);
    await outbox.enqueue(noVerDown);
    await withTx(outbox, async (tx) => {
      await settleAppliedInTx(tx, await tx.getAllMutations(), noVerUpstream, { mutationId: noVerUpstream.mutationId, status: "applied" }, "2026-12-07T00:01:06.000Z");
    });
    const noVerNext = await outbox.getMutation("mut_nover_down");
    expect(noVerNext?.derivedFromMutationId).toBeNull();
    expect(noVerNext?.op).toMatchObject({ expectedVersion: 3 });

    // 10. settleRedirectedInTx merges a blob-backed prose.patch into canonical existing pending prose.patch
    const redirOutbox = new MemoryOutboxStore("rebase_redirect_blob");
    const redirSrc = mutation("mut_redir_src", 1, docPatch(docId, { title: "src" }));
    const existingCanonical = mutation("mut_canon_prose", 2, prosePatch(canonicalDocId, "old md", 5));
    const incomingBlob = mutation("mut_incoming_blob", 3, {
      op: "prose.patch",
      documentId: docId,
      baseVersion: 5,
      baseContentSha256: SHA_A,
      contentBlobSha256: "blob_merged_sha",
      referencedAttachmentIds: [],
    });
    await redirOutbox.enqueue(redirSrc);
    await redirOutbox.enqueue(existingCanonical);
    await redirOutbox.enqueue(incomingBlob);
    await withTx(redirOutbox, async (tx) => {
      await settleRedirectedInTx(
        tx,
        await tx.getAllMutations(),
        redirSrc,
        { mutationId: redirSrc.mutationId, status: "redirected", canonicalEntityId: canonicalDocId },
        "2026-12-07T00:01:07.000Z",
      );
    });
    const mergedBlob = await redirOutbox.getMutation("mut_canon_prose");
    expect(mergedBlob?.op).toMatchObject({
      op: "prose.patch",
      documentId: canonicalDocId,
      contentBlobSha256: "blob_merged_sha",
    });
    expect(await redirOutbox.getMutation("mut_incoming_blob")).toBeNull();

    // 11. LWW rejection guards: project/object_type/user_preferences without tokens dead-letter;
    // user_preferences with token rebases; non-VERSION_CONFLICT on task patch with token dead-letters.
    const rejOutbox = new MemoryOutboxStore("rebase_lww_guards");
    const projNoTok = mutation("mut_proj_notok", 1, {
      op: "object.patch",
      entityType: "project",
      entityId: projectId,
      patch: { name: "P" },
    });
    const typeNoTok = mutation("mut_type_notok", 2, {
      op: "object.patch",
      entityType: "object_type",
      entityId: "custom:card",
      patch: { name: "Card" },
    });
    const prefWithTok = mutation("mut_pref_tok", 3, {
      op: "object.patch",
      entityType: "user_preferences",
      entityId: "me",
      expectedVersion: 2,
      patch: { tasks: { viewMode: "list" } },
    });
    const prefNoTok = mutation("mut_pref_notok", 4, {
      op: "object.patch",
      entityType: "user_preferences",
      entityId: "me",
      patch: { tasks: { viewMode: "board" } },
    });
    const taskForbidden = mutation("mut_task_forbidden", 5, taskPatch(taskId, { completed: true }, 1));
    for (const r of [projNoTok, typeNoTok, prefWithTok, prefNoTok, taskForbidden]) {
      await rejOutbox.enqueue(r);
    }
    await withTx(rejOutbox, async (tx) => {
      expect(await settleRejectedInTx(tx, await tx.getAllMutations(), projNoTok, { mutationId: projNoTok.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT" }, "2026-12-07T00:01:08.000Z")).toEqual({ blockedMutationIds: [], rebased: false });
      expect(await settleRejectedInTx(tx, await tx.getAllMutations(), typeNoTok, { mutationId: typeNoTok.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT" }, "2026-12-07T00:01:08.000Z")).toEqual({ blockedMutationIds: [], rebased: false });
      expect(await settleRejectedInTx(tx, await tx.getAllMutations(), prefWithTok, { mutationId: prefWithTok.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT" }, "2026-12-07T00:01:08.000Z")).toEqual({ blockedMutationIds: [], rebased: true });
      expect(await settleRejectedInTx(tx, await tx.getAllMutations(), prefNoTok, { mutationId: prefNoTok.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT" }, "2026-12-07T00:01:08.000Z")).toEqual({ blockedMutationIds: [], rebased: false });
      expect(await settleRejectedInTx(tx, await tx.getAllMutations(), taskForbidden, { mutationId: taskForbidden.mutationId, status: "rejected", errorCode: "FORBIDDEN" }, "2026-12-07T00:01:08.000Z")).toEqual({ blockedMutationIds: [], rebased: false });
    });
    expect((await rejOutbox.getMutation("mut_pref_tok"))?.status).toBe("pending");
    expect((await rejOutbox.listDeadLetters()).map((d) => d.mutationId).sort()).toEqual([
      "mut_pref_notok",
      "mut_proj_notok",
      "mut_task_forbidden",
      "mut_type_notok",
    ]);

    // 12. Remaining rebase-outbox boundaries: mismatched derived doc patch version, upstream task upsert,
    // same clientSeq non-derived doc patch, blob redirect merge without contentSha256, in_flight redirect non-merge,
    // undefined nested expectedVersion, and custom:* top-level-only VERSION_CONFLICT rebase
    const bOutbox = new MemoryOutboxStore("rebase_outbox_bounds2");
    const upDoc = mutation("mut_b_up_doc", 2, docPatch(docId, { title: "v1" }, 1));
    const derivedMismatch = mutation("mut_b_der_mis", 3, docPatch(docId, { pinned: true }, 2), {
      derivedFromMutationId: upDoc.mutationId,
    });
    const sameSeqNonDer = mutation("mut_b_same_seq", 2, docPatch(docId, { icon: "x" }, 3));
    const upTask = mutation("mut_b_up_task", 4, {
      op: "object.upsert",
      entityType: "task",
      entityId: taskId,
      payload: { spaceId: "spc_1" as never, title: "t" },
    });
    const downTask = mutation("mut_b_down_task", 5, taskPatch(taskId, { completed: true }, 3));
    for (const r of [upDoc, derivedMismatch, sameSeqNonDer, upTask, downTask]) await bOutbox.enqueue(r);
    await withTx(bOutbox, async (tx) => {
      await settleAppliedInTx(tx, await tx.getAllMutations(), upDoc, { mutationId: upDoc.mutationId, status: "applied", newVersion: 4 }, "2026-12-07T00:02:00.000Z");
      await settleAppliedInTx(tx, await tx.getAllMutations(), upTask, { mutationId: upTask.mutationId, status: "applied", newVersion: 4 }, "2026-12-07T00:02:00.000Z");
    });
    expect((await bOutbox.getMutation("mut_b_der_mis"))?.op).toMatchObject({ expectedVersion: 2 });
    expect((await bOutbox.getMutation("mut_b_same_seq"))?.op).toMatchObject({ expectedVersion: 3 });
    expect((await bOutbox.getMutation("mut_b_down_task"))?.op).toMatchObject({ expectedVersion: 4 });

    const r2Outbox = new MemoryOutboxStore("rebase_redir_nosha_if");
    const r2Src = mutation("mut_r2_src", 1, docPatch(docId, { title: "src" }));
    const r2Canon = mutation("mut_r2_canon", 2, prosePatch(canonicalDocId, "old", 5));
    const r2BlobNoSha = mutation("mut_r2_blob_nosha", 3, {
      op: "prose.patch",
      documentId: docId,
      baseVersion: 5,
      baseContentSha256: SHA_A,
      contentBlobSha256: "blob_nosha",
      referencedAttachmentIds: [],
    });
    const r2InFlight = mutation("mut_r2_inflight", 4, prosePatch(docId, "inflight", 5), {
      status: "in_flight",
    });
    for (const r of [r2Src, r2Canon, r2BlobNoSha, r2InFlight]) await r2Outbox.enqueue(r);
    await withTx(r2Outbox, async (tx) => {
      await settleRedirectedInTx(
        tx,
        await tx.getAllMutations(),
        r2Src,
        { mutationId: r2Src.mutationId, status: "redirected", canonicalEntityId: canonicalDocId },
        "2026-12-07T00:02:01.000Z",
      );
    });
    const mergedNoShaOp = (await r2Outbox.getMutation("mut_r2_canon"))?.op;
    expect(mergedNoShaOp && "contentSha256" in mergedNoShaOp).toBe(false);
    expect((await r2Outbox.getMutation("mut_r2_inflight"))?.op).toMatchObject({ documentId: canonicalDocId });

    const undefNestedTask = mutation("mut_undef_nested", 1, taskPatch(taskId, { title: "t", expectedVersion: undefined }));
    const customTopLevel = mutation("mut_custom_top", 2, {
      op: "object.patch",
      entityType: "custom:note_card",
      entityId: asObjectId("obj_01ARZ3NDEKTSV4RRFFQ69G5FC8"),
      expectedVersion: 5,
      patch: { title: "TopOnly" },
    });
    await bOutbox.enqueue(undefNestedTask);
    await bOutbox.enqueue(customTopLevel);
    await withTx(bOutbox, async (tx) => {
      expect(await settleRejectedInTx(tx, await tx.getAllMutations(), undefNestedTask, { mutationId: undefNestedTask.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT" }, "2026-12-07T00:02:02.000Z")).toEqual({ blockedMutationIds: [], rebased: false });
      expect(await settleRejectedInTx(tx, await tx.getAllMutations(), customTopLevel, { mutationId: customTopLevel.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT" }, "2026-12-07T00:02:02.000Z")).toEqual({ blockedMutationIds: [], rebased: true });
    });
    expect((await bOutbox.getMutation("mut_custom_top"))?.status).toBe("pending");
  });

  test("F-P1-11: settleRedirectedInTx keeps cross-clientId prose.patch separate with dependsOn", async () => {
    const outbox = new MemoryOutboxStore("rebase_redirect_cross_client");
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD1");
    const canonicalDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD2");
    const src = mutation("mut_redir_x_src", 1, docPatch(docId, { title: "src" }));
    const existingCanonical = {
      ...mutation("mut_redir_x_canon", 2, prosePatch(canonicalDocId, "tab A body", 5)),
      clientId: "tab_a",
    };
    const crossClientIncoming = {
      ...mutation("mut_redir_x_in", 3, prosePatch(docId, "tab B body", 5)),
      clientId: "tab_b",
    };
    await outbox.enqueue(src);
    await outbox.enqueue(existingCanonical);
    await outbox.enqueue(crossClientIncoming);
    await withTx(outbox, async (tx) => {
      await settleRedirectedInTx(
        tx,
        await tx.getAllMutations(),
        src,
        { mutationId: src.mutationId, status: "redirected", canonicalEntityId: canonicalDocId },
        "2026-12-07T00:02:03.000Z",
      );
    });
    const keptCanonical = await outbox.getMutation("mut_redir_x_canon");
    const keptIncoming = await outbox.getMutation("mut_redir_x_in");
    expect(keptCanonical?.op).toMatchObject({ contentMarkdown: "tab A body" });
    expect(keptIncoming?.op).toMatchObject({ documentId: canonicalDocId, contentMarkdown: "tab B body" });
    expect(keptIncoming?.dependsOn).toContain("mut_redir_x_canon");
  });
});
