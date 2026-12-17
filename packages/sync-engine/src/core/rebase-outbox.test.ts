import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asTaskId,
  sha256Hex,
  type DocumentId,
  type SyncMutationOp,
  type TaskId,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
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
    expect(nextDependent?.derivedFromMutationId).toBeUndefined();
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
});
