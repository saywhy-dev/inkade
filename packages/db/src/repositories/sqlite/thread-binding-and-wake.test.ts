import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  asWakeEventId,
  asWorkspaceId,
  InkadeError,
  type EntityRef,
  type WakeSourcePayload,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { workspaces } from "../../schema/sqlite.ts";
import { createSqliteDocumentRepo } from "./document.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteOutlineRepo } from "./outline.repo.ts";
import { createSqliteSpaceRepo } from "./space.repo.ts";
import { createSqliteTaskRepo } from "./task.repo.ts";
import { createSqliteThreadBindingRepo } from "./thread-binding.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";
import { createSqliteWakeRepo } from "./wake.repo.ts";

async function expectErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  let actual: string | null = null;
  try {
    await promise;
  } catch (err) {
    actual = err instanceof InkadeError ? err.code : String(err);
  }
  expect(actual).toBe(expectedCode);
}

function setupBindingWakeEnv() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const ctx: SqliteRepoContext = {
    sqlite,
    db,
    tx: new SqliteTransactionRunner(sqlite),
  };
  const ts = "2026-12-06T00:00:00.000Z";
  const wsId = asWorkspaceId("ws_wake_test");
  db.insert(workspaces)
    .values({
      id: wsId,
      slug: "wake-test",
      name: "Wake Test",
      ownerUserId: asUserId("usr_owner"),
      createdAt: ts,
      updatedAt: ts,
    })
    .run();

  return {
    sqlite,
    wsId,
    spaceRepo: createSqliteSpaceRepo(ctx),
    docRepo: createSqliteDocumentRepo(ctx),
    outlineRepo: createSqliteOutlineRepo(ctx),
    taskRepo: createSqliteTaskRepo(ctx),
    threadBindingRepo: createSqliteThreadBindingRepo(ctx),
    wakeRepo: createSqliteWakeRepo(ctx),
  };
}

function makeWakeSourcePayload(
  target: EntityRef,
  targetTitle: string,
  overrides: Partial<WakeSourcePayload> = {},
): WakeSourcePayload {
  return {
    kind: "inkade.wake.v2",
    wakeId: asWakeEventId("wke_placeholder"),
    reason: "comment_sent",
    senderKind: "owner",
    senderName: "Alice",
    target,
    targetTitle,
    bindingId: null,
    hop: 0,
    summary: "Please review",
    createdAt: "2026-12-06T08:00:00.000Z",
    ...overrides,
  };
}

describe("SqliteThreadBindingRepo & SqliteWakeRepo integration contracts", () => {
  test("claimThreadBinding enforces atomic thr_pending_% CAS, duplicate external conflict, runningSince & lease/release lifecycle", async () => {
    const env = setupBindingWakeEnv();
    try {
      const space = await env.spaceRepo.createSpace(
        env.wsId,
        { slug: "research", name: "Research" },
        { id: asSpaceId("spc_research") },
      );
      const doc = await env.docRepo.createDocument(env.wsId, {
        spaceId: space.id,
        kind: "outline",
        title: "CAS Doc",
      });
      const node = await env.outlineRepo.createOutlineNode(env.wsId, {
        documentId: doc.id,
        contentMarkdown: "Review block",
      });

      // Missing document or outline_node throws NOT_FOUND
      await expectErrorCode(
        env.threadBindingRepo.upsertThreadBinding(env.wsId, {
          target: { entityType: "document", entityId: asDocumentId("doc_missing") },
          adeKind: "bb",
          externalThreadId: "thr_missing",
          title: "Missing Doc",
        }),
        "NOT_FOUND",
      );

      await expectErrorCode(
        env.threadBindingRepo.upsertThreadBinding(env.wsId, {
          target: { entityType: "outline_node", entityId: asOutlineNodeId("nod_missing") },
          adeKind: "bb",
          externalThreadId: "thr_missing_node",
          title: "Missing Node",
        }),
        "NOT_FOUND",
      );

      // Pending binding targeted at outline_node starts queued with runningSince = null
      const pending = await env.threadBindingRepo.upsertThreadBinding(env.wsId, {
        target: { entityType: "outline_node", entityId: node.id },
        adeKind: "any",
        externalThreadId: "thr_pending_cas_1",
        title: "Pending Agent Task",
        status: "queued",
      });
      expect(pending.status).toBe("queued");
      expect(pending.spaceId).toBe(space.id);
      expect(pending.runningSince ?? null).toBeNull();

      // Concurrent CAS claims: exactly one succeeds, the rival fails with CONFLICT
      const [claimA, claimB] = await Promise.allSettled([
        env.threadBindingRepo.claimThreadBinding(env.wsId, pending.id, {
          adeKind: "bb",
          externalThreadId: "thr_real_winner_1",
          externalWorkspaceId: "/repo/a",
          lastSummary: "Claimed by worker A",
        }),
        env.threadBindingRepo.claimThreadBinding(env.wsId, pending.id, {
          adeKind: "cursor",
          externalThreadId: "thr_real_loser_2",
          externalWorkspaceId: "/repo/b",
          lastSummary: "Claimed by worker B",
        }),
      ]);

      const fulfilled = [claimA, claimB].filter((r) => r.status === "fulfilled");
      const rejected = [claimA, claimB].filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(InkadeError);
      expect(((rejected[0] as PromiseRejectedResult).reason as InkadeError).code).toBe("CONFLICT");

      const winner = (fulfilled[0] as PromiseFulfilledResult<typeof pending>).value;
      expect(winner.status).toBe("running");
      expect(winner.runningSince).not.toBeNull();
      const firstRunningSince = winner.runningSince!;

      // Duplicate externalThreadId conflict when claiming another pending binding
      const pending2 = await env.threadBindingRepo.upsertThreadBinding(env.wsId, {
        target: { entityType: "document", entityId: doc.id },
        adeKind: "any",
        externalThreadId: "thr_pending_cas_2",
        title: "Second Pending",
      });
      await expectErrorCode(
        env.threadBindingRepo.claimThreadBinding(env.wsId, pending2.id, {
          adeKind: winner.adeKind,
          externalThreadId: winner.externalThreadId,
        }),
        "CONFLICT",
      );

      // runningSince transitions: running->running preserves original, running->completed clears, completed->running sets new
      const stillRunning = await env.threadBindingRepo.updateThreadBinding(env.wsId, winner.id, {
        status: "running",
        lastSummary: "Still working",
        leaseExpiresAt: "2026-12-06T08:05:00.000Z",
        cancelRequestedAt: "2026-12-06T08:00:00.000Z",
      });
      expect(stillRunning.runningSince).toBe(firstRunningSince);
      expect(
        (await env.threadBindingRepo.listExpiredLeaseBindings(env.wsId, "2026-12-06T08:10:00.000Z")).map((b) => b.id),
      ).toContain(winner.id);
      expect(
        (await env.threadBindingRepo.listCancelTimedOutBindings(env.wsId, "2026-12-06T08:01:00.000Z")).map((b) => b.id),
      ).toContain(winner.id);

      const finished = await env.threadBindingRepo.updateThreadBinding(env.wsId, winner.id, {
        status: "completed",
        unreadResult: true,
      });
      expect(finished.runningSince ?? null).toBeNull();
      expect(finished.unreadResult).toBe(true);

      const restarted = await env.threadBindingRepo.updateThreadBinding(env.wsId, winner.id, {
        status: "running",
        runningSince: "2026-12-06T09:00:00.000Z",
      });
      expect(restarted.runningSince).toBe("2026-12-06T09:00:00.000Z");

      // Releasing removes binding from active list unless includeReleased is set
      const released = await env.threadBindingRepo.releaseThreadBinding(
        env.wsId,
        winner.id,
        "2026-12-06T09:30:00.000Z",
      );
      expect(released.releasedAt).toBe("2026-12-06T09:30:00.000Z");
      const activeList = await env.threadBindingRepo.listThreadBindings(env.wsId);
      expect(activeList.some((b) => b.id === winner.id)).toBe(false);
      const withReleased = await env.threadBindingRepo.listThreadBindings(env.wsId, { includeReleased: true });
      expect(withReleased.some((b) => b.id === winner.id)).toBe(true);

      // Delete removes binding and subsequent delete throws NOT_FOUND
      await env.threadBindingRepo.deleteThreadBinding(env.wsId, pending2.id);
      expect(await env.threadBindingRepo.getThreadBindingById(env.wsId, pending2.id)).toBeNull();
      await expectErrorCode(env.threadBindingRepo.deleteThreadBinding(env.wsId, pending2.id), "NOT_FOUND");
    } finally {
      env.sqlite.close();
    }
  });

  test("SqliteWakeRepo coalesces within window, tracks claim attempts, acks, claims unowned events, and skips trashed entities", async () => {
    const env = setupBindingWakeEnv();
    try {
      const researchSpace = await env.spaceRepo.createSpace(
        env.wsId,
        { slug: "research", name: "Research" },
        { id: asSpaceId("spc_research") },
      );
      const inboxSpace = await env.spaceRepo.createSpace(
        env.wsId,
        { slug: "inbox", name: "Inbox" },
        { id: asSpaceId("spc_inbox") },
      );

      const docLive = await env.docRepo.createDocument(env.wsId, {
        spaceId: researchSpace.id,
        kind: "article",
        title: "Live Wake Doc",
      });
      const taskTrash = await env.taskRepo.createTask(env.wsId, {
        spaceId: inboxSpace.id,
        title: "Trashed Wake Task",
      });

      const docTarget: EntityRef = { entityType: "document", entityId: docLive.id };
      const taskTarget: EntityRef = { entityType: "task", entityId: taskTrash.id };

      const binding = await env.threadBindingRepo.upsertThreadBinding(env.wsId, {
        target: docTarget,
        adeKind: "bb",
        externalThreadId: "thr_wake_1",
        title: "Wake Target",
        status: "running",
      });

      // 1. Enqueue + coalesce within window with onCoalesce callback
      const first = await env.wakeRepo.enqueueOrCoalesceWakeEvent(env.wsId, {
        bindingId: binding.id,
        targetType: "document",
        targetId: docLive.id,
        targetTitle: docLive.title,
        targetAdeKind: "bb",
        targetExternalThreadId: "thr_wake_1",
        targetWorkspacePath: "/repo/inkade",
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Comment 1",
        formattedPromptText: "Prompt 1",
        sourcePayload: makeWakeSourcePayload(docTarget, docLive.title, { bindingId: binding.id }),
        dedupeKey: "dedupe_doc_live_1",
        createdAt: "2026-12-06T08:00:00.000Z",
        coalesceSinceIso: "2026-12-06T07:55:00.000Z",
      });
      expect(first.coalesced).toBe(false);
      expect(first.wake.attemptCount).toBe(0);

      let coalesceSawPreviousSummary = "";
      const second = await env.wakeRepo.enqueueOrCoalesceWakeEvent(env.wsId, {
        bindingId: binding.id,
        targetType: "document",
        targetId: docLive.id,
        targetTitle: docLive.title,
        targetAdeKind: "bb",
        targetExternalThreadId: "thr_wake_1",
        targetWorkspacePath: "/repo/inkade",
        senderKind: "owner",
        senderName: "Alice",
        reason: "steering",
        summary: "Comment 2",
        formattedPromptText: "Prompt 2",
        sourcePayload: makeWakeSourcePayload(docTarget, docLive.title, { bindingId: binding.id, reason: "steering" }),
        dedupeKey: "dedupe_doc_live_1",
        createdAt: "2026-12-06T08:02:00.000Z",
        coalesceSinceIso: "2026-12-06T07:58:00.000Z",
        onCoalesce: (existing) => {
          coalesceSawPreviousSummary = existing.summary;
          return {
            senderKind: "owner",
            senderName: "Alice",
            summary: `${existing.summary} + Comment 2`,
            formattedPromptText: `${existing.formattedPromptText}\nPrompt 2`,
            sourcePayload: existing.sourcePayload,
          };
        },
      });
      expect(second.coalesced).toBe(true);
      expect(second.wake.id).toBe(first.wake.id);
      expect(coalesceSawPreviousSummary).toBe("Comment 1");
      expect(second.wake.summary).toBe("Comment 1 + Comment 2");

      // Outside coalesce window inserts a distinct event
      const third = await env.wakeRepo.enqueueOrCoalesceWakeEvent(env.wsId, {
        bindingId: binding.id,
        targetType: "document",
        targetId: docLive.id,
        targetTitle: docLive.title,
        targetAdeKind: "bb",
        targetExternalThreadId: "thr_wake_1",
        targetWorkspacePath: "/repo/inkade",
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Outside window",
        formattedPromptText: "Prompt 3",
        sourcePayload: makeWakeSourcePayload(docTarget, docLive.title, { bindingId: binding.id }),
        dedupeKey: "dedupe_doc_live_1",
        createdAt: "2026-12-06T09:00:00.000Z",
        coalesceSinceIso: "2026-12-06T08:30:00.000Z",
      });
      expect(third.coalesced).toBe(false);
      expect(third.wake.id).not.toBe(first.wake.id);

      // 2. claimPendingWakeEvents: peek (markDelivered=false) vs deliver (attemptCount++)
      const peeked = await env.wakeRepo.claimPendingWakeEvents(env.wsId, [first.wake.id], {
        markDelivered: false,
      });
      expect(peeked).toHaveLength(1);
      expect(peeked[0]?.deliveryStatus).toBe("pending");
      expect(peeked[0]?.attemptCount).toBe(0);

      const claimed = await env.wakeRepo.claimPendingWakeEvents(env.wsId, [first.wake.id]);
      expect(claimed).toHaveLength(1);
      expect(claimed[0]?.deliveryStatus).toBe("delivered");
      expect(claimed[0]?.attemptCount).toBe(1);
      expect(claimed[0]?.deliveredAt).not.toBeNull();

      expect(await env.wakeRepo.claimPendingWakeEvents(env.wsId, [first.wake.id])).toEqual([]);

      // 3. ackWakeEvent (acked & failed & NOT_FOUND)
      const acked = await env.wakeRepo.ackWakeEvent(env.wsId, first.wake.id, { status: "acked" });
      expect(acked.deliveryStatus).toBe("acked");
      expect(acked.ackedAt).not.toBeNull();
      expect(acked.lastError).toBeNull();

      const failed = await env.wakeRepo.ackWakeEvent(env.wsId, third.wake.id, {
        status: "failed",
        error: "Host unreachable",
      });
      expect(failed.deliveryStatus).toBe("failed");
      expect(failed.lastError).toBe("Host unreachable");

      await expectErrorCode(
        env.wakeRepo.ackWakeEvent(env.wsId, asWakeEventId("wke_missing"), { status: "acked" }),
        "NOT_FOUND",
      );

      // 4. claimUnownedWakeEvents auto-creates a new binding and transfers pending unowned events
      const unowned1 = await env.wakeRepo.enqueueOrCoalesceWakeEvent(env.wsId, {
        bindingId: null,
        targetType: "document",
        targetId: docLive.id,
        targetTitle: docLive.title,
        targetAdeKind: null,
        targetExternalThreadId: null,
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Unowned wake 1",
        formattedPromptText: "Initial prompt",
        sourcePayload: makeWakeSourcePayload(docTarget, docLive.title),
        dedupeKey: null,
        createdAt: "2026-12-06T09:10:00.000Z",
      });
      expect(await env.wakeRepo.hasPendingUnownedWakeEvents(env.wsId, docTarget)).toBe(true);

      const transferred = await env.wakeRepo.claimUnownedWakeEvents(env.wsId, {
        target: docTarget,
        bindingId: null,
        adeKind: "codex",
        externalThreadId: "thr_codex_auto_1",
        workspacePath: "/repo/codex",
        fallbackBindingTitle: "Auto Codex Binding",
        buildTransferPrompt: (w) => `Transferred: ${w.summary}`,
      });
      expect(transferred).toHaveLength(1);
      expect(transferred[0]?.id).toBe(unowned1.wake.id);
      expect(transferred[0]?.bindingId).not.toBeNull();
      expect(transferred[0]?.targetAdeKind).toBe("codex");
      expect(transferred[0]?.targetExternalThreadId).toBe("thr_codex_auto_1");
      expect(transferred[0]?.formattedPromptText).toBe("Transferred: Unowned wake 1");
      expect(transferred[0]?.sourcePayload.bindingId).toBe(transferred[0]?.bindingId);
      expect(await env.wakeRepo.hasPendingUnownedWakeEvents(env.wsId, docTarget)).toBe(false);

      const autoBindingId = transferred[0]!.bindingId!;
      const autoBinding = await env.threadBindingRepo.getThreadBindingById(
        env.wsId,
        asThreadBindingId(autoBindingId),
      );
      expect(autoBinding?.title).toBe("Auto Codex Binding");

      // Second unowned wake claimed by same external thread reuses existing binding instead of duplicating
      await env.wakeRepo.enqueueOrCoalesceWakeEvent(env.wsId, {
        bindingId: null,
        targetType: "document",
        targetId: docLive.id,
        targetTitle: docLive.title,
        targetAdeKind: null,
        targetExternalThreadId: null,
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Unowned wake 2",
        formattedPromptText: "Initial prompt 2",
        sourcePayload: makeWakeSourcePayload(docTarget, docLive.title),
        dedupeKey: null,
        createdAt: "2026-12-06T09:11:00.000Z",
      });
      const transferred2 = await env.wakeRepo.claimUnownedWakeEvents(env.wsId, {
        target: docTarget,
        bindingId: null,
        adeKind: "codex",
        externalThreadId: "thr_codex_auto_1",
        buildTransferPrompt: (w) => `Reused: ${w.summary}`,
      });
      expect(transferred2).toHaveLength(1);
      expect(transferred2[0]?.bindingId).toBe(autoBindingId);

      // 5. skipPendingWakeEventsOnTrashedEntities skips wakes on trashed tasks while keeping live entities intact
      const trashedWake = await env.wakeRepo.enqueueOrCoalesceWakeEvent(env.wsId, {
        bindingId: null,
        targetType: "task",
        targetId: taskTrash.id,
        targetTitle: taskTrash.title,
        targetAdeKind: "bb",
        targetExternalThreadId: "thr_trash",
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Alice",
        reason: "steering",
        summary: "Wake on soon-trashed task",
        formattedPromptText: "Trash prompt",
        sourcePayload: makeWakeSourcePayload(taskTarget, taskTrash.title),
        dedupeKey: null,
        createdAt: "2026-12-06T09:12:00.000Z",
      });
      await env.taskRepo.trashTaskTree(env.wsId, taskTrash.id);

      const skippedCount = await env.wakeRepo.skipPendingWakeEventsOnTrashedEntities(env.wsId, 50);
      expect(skippedCount).toBe(1);
      const skippedRow = await env.wakeRepo.getWakeEventById(env.wsId, trashedWake.wake.id);
      expect(skippedRow?.deliveryStatus).toBe("skipped");

      // Live pending events remain queryable and filtered by allowedSpaceIds
      const livePending = await env.wakeRepo.listPendingWakeEvents(env.wsId, {
        excludeTrashedEntities: true,
        allowedSpaceIds: [researchSpace.id],
      });
      expect(livePending.map((w) => w.id)).toContain(unowned1.wake.id);
      expect(await env.wakeRepo.listPendingWakeEvents(env.wsId, { allowedSpaceIds: [] })).toEqual([]);

      // Bridge session heartbeat upsert & listing
      const s1 = await env.wakeRepo.upsertBridgeSession(env.wsId, {
        harnessName: "bb",
        adeKind: "bb",
        externalThreadId: "thr_wake_1",
        workspacePath: "/repo/inkade",
        pid: 1234,
        capabilities: { wake: true },
        status: "online",
      });
      expect(s1.created).toBe(true);
      const s2 = await env.wakeRepo.upsertBridgeSession(env.wsId, {
        harnessName: "bb",
        adeKind: "bb",
        externalThreadId: "thr_wake_1",
        status: "offline",
      });
      expect(s2.created).toBe(false);
      expect(s2.session.id).toBe(s1.session.id);
      expect(await env.wakeRepo.listBridgeSessions(env.wsId, { includeOffline: false })).toEqual([]);
      expect(await env.wakeRepo.listBridgeSessions(env.wsId, { includeOffline: true })).toHaveLength(1);
    } finally {
      env.sqlite.close();
    }
  });
});
