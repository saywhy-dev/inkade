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
});
