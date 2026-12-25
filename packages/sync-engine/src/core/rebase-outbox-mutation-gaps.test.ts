import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asTaskId,
  sha256Hex,
  type SyncMutationOp,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { settleAppliedInTx, settleRedirectedInTx } from "./rebase-outbox.ts";

const SHA_A = sha256Hex("base");
const SHA_B = sha256Hex("incoming");
const DOC_1 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const CANON_DOC = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA2");
const TASK_1 = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FA3");

function makeMut(
  id: string,
  seq: number,
  op: SyncMutationOp,
  overrides: Partial<OutboxMutationRecord> = {},
): OutboxMutationRecord {
  return {
    mutationId: id,
    clientId: "cli_ro_gaps",
    clientSeq: seq,
    partitionKey: `doc:${DOC_1}`,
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

describe("rebase-outbox mutation gaps", () => {
  test("only derived document patch rebases across version jump while unrelated patch stays untouched", async () => {
    const outbox = new MemoryOutboxStore("ro_gaps_derived_jump");
    const upstream = makeMut("mut_up", 1, {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_1,
      expectedVersion: 1,
      patch: { title: "v1" },
    });
    const derived = makeMut(
      "mut_der",
      2,
      {
        op: "object.patch",
        entityType: "document",
        entityId: DOC_1,
        expectedVersion: 1,
        patch: { pinned: true },
      },
      { derivedFromMutationId: upstream.mutationId },
    );
    const otherDerived = makeMut(
      "mut_other_der",
      3,
      {
        op: "object.patch",
        entityType: "document",
        entityId: DOC_1,
        expectedVersion: 1,
        patch: { pinned: false },
      },
      { derivedFromMutationId: "mut_unrelated" },
    );
    await outbox.enqueue(upstream);
    await outbox.enqueue(derived);
    await outbox.enqueue(otherDerived);

    await outbox.runAtomicOutboxTx(async (tx) => {
      await settleAppliedInTx(
        tx,
        await tx.getAllMutations(),
        upstream,
        { mutationId: upstream.mutationId, status: "applied", newVersion: 4 },
        "2026-12-07T00:00:01.000Z",
      );
    });

    expect((await outbox.getMutation("mut_der"))?.op).toMatchObject({ expectedVersion: 4 });
    expect((await outbox.getMutation("mut_other_der"))?.op).toMatchObject({ expectedVersion: 1 });
  });

  test("derived object.lifecycle without expectedVersion does not acquire one on settleAppliedInTx", async () => {
    const outbox = new MemoryOutboxStore("ro_gaps_unlocked_lifecycle");
    const upstream = makeMut("mut_task_up", 1, {
      op: "object.patch",
      entityType: "task",
      entityId: TASK_1,
      expectedVersion: 2,
      patch: { completed: true },
    });
    const unlockedLifecycle = makeMut(
      "mut_lifecycle_unlocked",
      2,
      {
        op: "object.lifecycle",
        entityType: "task",
        entityId: TASK_1,
        transition: "trash",
      },
      { derivedFromMutationId: upstream.mutationId },
    );
    await outbox.enqueue(upstream);
    await outbox.enqueue(unlockedLifecycle);

    await outbox.runAtomicOutboxTx(async (tx) => {
      await settleAppliedInTx(
        tx,
        await tx.getAllMutations(),
        upstream,
        { mutationId: upstream.mutationId, status: "applied", newVersion: 5 },
        "2026-12-07T00:00:01.000Z",
      );
    });

    const after = await outbox.getMutation("mut_lifecycle_unlocked");
    expect(after?.op.op).toBe("object.lifecycle");
    if (after?.op.op === "object.lifecycle") {
      expect("expectedVersion" in after.op).toBe(false);
    }
  });

  test("settleRedirectedInTx copies contentSha256 when present and omits it when absent, ignoring non-prose pending ops", async () => {
    const outbox = new MemoryOutboxStore("ro_gaps_redirect_merge");
    const redirectSrc = makeMut("mut_redir", 1, {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_1,
      patch: { title: "redirect" },
    });
    const canonicalDocPatch = makeMut("mut_canon_patch", 2, {
      op: "object.patch",
      entityType: "document",
      entityId: CANON_DOC,
      patch: { pinned: true },
    });
    const canonicalProse = makeMut("mut_canon_prose", 3, {
      op: "prose.patch",
      documentId: CANON_DOC,
      baseVersion: 5,
      baseContentSha256: SHA_A,
      contentMarkdown: "old",
      referencedAttachmentIds: [],
    });
    const incomingWithSha = makeMut("mut_in_sha", 4, {
      op: "prose.patch",
      documentId: DOC_1,
      baseVersion: 5,
      baseContentSha256: SHA_A,
      contentMarkdown: "new with sha",
      contentSha256: SHA_B,
      referencedAttachmentIds: [],
    });
    for (const m of [redirectSrc, canonicalDocPatch, canonicalProse, incomingWithSha]) {
      await outbox.enqueue(m);
    }

    await outbox.runAtomicOutboxTx(async (tx) => {
      await settleRedirectedInTx(
        tx,
        await tx.getAllMutations(),
        redirectSrc,
        { mutationId: redirectSrc.mutationId, status: "redirected", canonicalEntityId: CANON_DOC },
        "2026-12-07T00:00:01.000Z",
      );
    });

    expect(await outbox.getMutation("mut_canon_patch")).not.toBeNull();
    expect((await outbox.getMutation("mut_canon_prose"))?.op).toMatchObject({
      op: "prose.patch",
      contentMarkdown: "new with sha",
      contentSha256: SHA_B,
    });

    const outbox2 = new MemoryOutboxStore("ro_gaps_redirect_no_sha");
    const r2 = makeMut("mut_r2", 1, {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_1,
      patch: { title: "redirect" },
    });
    const c2 = makeMut("mut_c2", 2, {
      op: "prose.patch",
      documentId: CANON_DOC,
      baseVersion: 5,
      baseContentSha256: SHA_A,
      contentMarkdown: "old",
      referencedAttachmentIds: [],
    });
    const inNoSha = makeMut("mut_in_nosha", 3, {
      op: "prose.patch",
      documentId: DOC_1,
      baseVersion: 5,
      baseContentSha256: SHA_A,
      contentMarkdown: "new no sha",
      referencedAttachmentIds: [],
    });
    for (const m of [r2, c2, inNoSha]) await outbox2.enqueue(m);

    await outbox2.runAtomicOutboxTx(async (tx) => {
      await settleRedirectedInTx(
        tx,
        await tx.getAllMutations(),
        r2,
        { mutationId: r2.mutationId, status: "redirected", canonicalEntityId: CANON_DOC },
        "2026-12-07T00:00:01.000Z",
      );
    });
    const mergedOp = (await outbox2.getMutation("mut_c2"))?.op;
    expect(mergedOp?.op).toBe("prose.patch");
    expect(mergedOp && "contentSha256" in mergedOp).toBe(false);
  });
});
