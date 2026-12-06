import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asThreadBindingId,
  asWakeEventId,
  InkadeError,
  type WakeSourcePayload,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "../../index.ts";
import {
  expectInkadeError,
  seedTestDocument,
  seedTestOutlineNode,
  withTestDb,
} from "../../test-helpers/sqlite-harness.ts";

function makeWakeSourcePayload(
  documentId: string,
  overrides: Partial<WakeSourcePayload> = {},
): WakeSourcePayload {
  return {
    kind: "inkade.wake.v1",
    wakeId: asWakeEventId("wke_placeholder"),
    reason: "comment_sent",
    senderKind: "owner",
    senderName: "Alice",
    documentId: asDocumentId(documentId),
    documentTitle: "Spec Doc",
    bindingId: null,
    summary: "Please review",
    createdAt: "2026-12-06T08:00:00.000Z",
    ...overrides,
  };
}

describe("SqliteThreadBindingRepo & SqliteWakeRepo integration contracts", () => {
  test("claimThreadBinding enforces atomic thr_pending_% CAS, duplicate external conflict, and runningSince lifecycle", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;
      const doc = await seedTestDocument(ctx, { kind: "outline", title: "CAS Doc" });
      const node = await seedTestOutlineNode(ctx, doc.id, { contentMarkdown: "Review block" });

      // Missing document or node throws NOT_FOUND
      await expectInkadeError(
        repos.threadBinding.upsertThreadBinding(workspace.id, {
          documentId: asDocumentId("doc_missing"),
          adeKind: "bb",
          externalThreadId: "thr_missing",
          title: "Missing Doc",
        }),
        "NOT_FOUND",
      );

      await expectInkadeError(
        repos.threadBinding.upsertThreadBinding(workspace.id, {
          documentId: doc.id,
          nodeId: asOutlineNodeId("nod_missing"),
          adeKind: "bb",
          externalThreadId: "thr_missing_node",
          title: "Missing Node",
        }),
        "NOT_FOUND",
      );

      // Pending binding starts queued with runningSince = null
      const pending = await repos.threadBinding.upsertThreadBinding(workspace.id, {
        documentId: doc.id,
        nodeId: node.id,
        adeKind: "any",
        externalThreadId: "thr_pending_cas_1",
        title: "Pending Agent Task",
        status: "queued",
      });
      expect(pending.status).toBe("queued");
      expect(pending.runningSince ?? null).toBeNull();

      // Concurrent CAS claims: exactly one succeeds, the rival fails with CONFLICT
      const [claimA, claimB] = await Promise.allSettled([
        repos.threadBinding.claimThreadBinding(workspace.id, pending.id, {
          adeKind: "bb",
          externalThreadId: "thr_real_winner_1",
          externalWorkspaceId: "/repo/a",
          lastSummary: "Claimed by worker A",
        }),
        repos.threadBinding.claimThreadBinding(workspace.id, pending.id, {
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
      const pending2 = await repos.threadBinding.upsertThreadBinding(workspace.id, {
        documentId: doc.id,
        adeKind: "any",
        externalThreadId: "thr_pending_cas_2",
        title: "Second Pending",
      });
      await expectInkadeError(
        repos.threadBinding.claimThreadBinding(workspace.id, pending2.id, {
          adeKind: winner.adeKind,
          externalThreadId: winner.externalThreadId,
        }),
        "CONFLICT",
      );

      // runningSince transitions: running->running preserves original, running->completed clears, completed->running sets new
      const stillRunning = await repos.threadBinding.updateThreadBinding(workspace.id, winner.id, {
        status: "running",
        lastSummary: "Still working",
      });
      expect(stillRunning.runningSince).toBe(firstRunningSince);

      const finished = await repos.threadBinding.updateThreadBinding(workspace.id, winner.id, {
        status: "completed",
        unreadResult: true,
      });
      expect(finished.runningSince ?? null).toBeNull();
      expect(finished.unreadResult).toBe(true);

      const restarted = await repos.threadBinding.updateThreadBinding(workspace.id, winner.id, {
        status: "running",
        runningSince: "2026-12-06T09:00:00.000Z",
      });
      expect(restarted.runningSince).toBe("2026-12-06T09:00:00.000Z");

      // Delete removes binding and subsequent delete throws NOT_FOUND
      await repos.threadBinding.deleteThreadBinding(workspace.id, pending2.id);
      expect(await repos.threadBinding.getThreadBindingById(workspace.id, pending2.id)).toBeNull();
      await expectInkadeError(
        repos.threadBinding.deleteThreadBinding(workspace.id, pending2.id),
        "NOT_FOUND",
      );
    });
  });

  test("SqliteWakeRepo coalesces within window, tracks claim attempts, acks, claims unowned events, and skips trashed docs", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;
      const docLive = await seedTestDocument(ctx, {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Live Wake Doc",
      });
      const docTrash = await seedTestDocument(ctx, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        title: "Trashed Wake Doc",
      });

      const binding = await repos.threadBinding.upsertThreadBinding(workspace.id, {
        documentId: docLive.id,
        adeKind: "bb",
        externalThreadId: "thr_wake_1",
        title: "Wake Target",
        status: "running",
      });

      // 1. Enqueue + coalesce within window with onCoalesce callback
      const first = await repos.wake.enqueueOrCoalesceWakeEvent(workspace.id, {
        bindingId: binding.id,
        documentId: docLive.id,
        targetAdeKind: "bb",
        targetExternalThreadId: "thr_wake_1",
        targetWorkspacePath: "/repo/inkade",
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Comment 1",
        formattedPromptText: "Prompt 1",
        sourcePayload: makeWakeSourcePayload(docLive.id, { bindingId: binding.id }),
        dedupeKey: "dedupe_doc_live_1",
        createdAt: "2026-12-06T08:00:00.000Z",
        coalesceSinceIso: "2026-12-06T07:55:00.000Z",
      });
      expect(first.coalesced).toBe(false);
      expect(first.wake.attemptCount).toBe(0);

      let coalesceSawPreviousSummary = "";
      const second = await repos.wake.enqueueOrCoalesceWakeEvent(workspace.id, {
        bindingId: binding.id,
        documentId: docLive.id,
        targetAdeKind: "bb",
        targetExternalThreadId: "thr_wake_1",
        targetWorkspacePath: "/repo/inkade",
        senderKind: "owner",
        senderName: "Alice",
        reason: "steering",
        summary: "Comment 2",
        formattedPromptText: "Prompt 2",
        sourcePayload: makeWakeSourcePayload(docLive.id, { bindingId: binding.id, reason: "steering" }),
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
      const third = await repos.wake.enqueueOrCoalesceWakeEvent(workspace.id, {
        bindingId: binding.id,
        documentId: docLive.id,
        targetAdeKind: "bb",
        targetExternalThreadId: "thr_wake_1",
        targetWorkspacePath: "/repo/inkade",
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Outside window",
        formattedPromptText: "Prompt 3",
        sourcePayload: makeWakeSourcePayload(docLive.id, { bindingId: binding.id }),
        dedupeKey: "dedupe_doc_live_1",
        createdAt: "2026-12-06T09:00:00.000Z",
        coalesceSinceIso: "2026-12-06T08:30:00.000Z",
      });
      expect(third.coalesced).toBe(false);
      expect(third.wake.id).not.toBe(first.wake.id);

      // 2. claimPendingWakeEvents: peek (markDelivered=false) vs deliver (attemptCount++)
      const peeked = await repos.wake.claimPendingWakeEvents(workspace.id, [first.wake.id], {
        markDelivered: false,
      });
      expect(peeked).toHaveLength(1);
      expect(peeked[0]?.deliveryStatus).toBe("pending");
      expect(peeked[0]?.attemptCount).toBe(0);

      const claimed = await repos.wake.claimPendingWakeEvents(workspace.id, [first.wake.id]);
      expect(claimed).toHaveLength(1);
      expect(claimed[0]?.deliveryStatus).toBe("delivered");
      expect(claimed[0]?.attemptCount).toBe(1);
      expect(claimed[0]?.deliveredAt).not.toBeNull();

      // Re-claiming already delivered wake returns empty
      expect(await repos.wake.claimPendingWakeEvents(workspace.id, [first.wake.id])).toEqual([]);

      // 3. ackWakeEvent (acked & failed & NOT_FOUND)
      const acked = await repos.wake.ackWakeEvent(workspace.id, first.wake.id, { status: "acked" });
      expect(acked.deliveryStatus).toBe("acked");
      expect(acked.ackedAt).not.toBeNull();
      expect(acked.lastError).toBeNull();

      const failed = await repos.wake.ackWakeEvent(workspace.id, third.wake.id, {
        status: "failed",
        error: "Host unreachable",
      });
      expect(failed.deliveryStatus).toBe("failed");
      expect(failed.lastError).toBe("Host unreachable");

      await expectInkadeError(
        repos.wake.ackWakeEvent(workspace.id, asWakeEventId("wke_missing"), { status: "acked" }),
        "NOT_FOUND",
      );

      // 4. claimUnownedWakeEvents auto-creates a new binding and transfers pending unowned events
      const unowned1 = await repos.wake.enqueueOrCoalesceWakeEvent(workspace.id, {
        bindingId: null,
        documentId: docLive.id,
        targetAdeKind: null,
        targetExternalThreadId: null,
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Unowned wake 1",
        formattedPromptText: "Initial prompt",
        sourcePayload: makeWakeSourcePayload(docLive.id),
        dedupeKey: null,
        createdAt: "2026-12-06T09:10:00.000Z",
      });
      expect(await repos.wake.hasPendingUnownedWakeEvents(workspace.id, docLive.id)).toBe(true);

      const transferred = await repos.wake.claimUnownedWakeEvents(workspace.id, {
        documentId: docLive.id,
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
      expect(await repos.wake.hasPendingUnownedWakeEvents(workspace.id, docLive.id)).toBe(false);

      const autoBindingId = transferred[0]!.bindingId!;
      const autoBinding = await repos.threadBinding.getThreadBindingById(
        workspace.id,
        asThreadBindingId(autoBindingId),
      );
      expect(autoBinding?.title).toBe("Auto Codex Binding");

      // Second unowned wake claimed by same external thread reuses existing binding instead of duplicating
      await repos.wake.enqueueOrCoalesceWakeEvent(workspace.id, {
        bindingId: null,
        documentId: docLive.id,
        targetAdeKind: null,
        targetExternalThreadId: null,
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Alice",
        reason: "comment_sent",
        summary: "Unowned wake 2",
        formattedPromptText: "Initial prompt 2",
        sourcePayload: makeWakeSourcePayload(docLive.id),
        dedupeKey: null,
        createdAt: "2026-12-06T09:11:00.000Z",
      });
      const transferred2 = await repos.wake.claimUnownedWakeEvents(workspace.id, {
        documentId: docLive.id,
        bindingId: null,
        adeKind: "codex",
        externalThreadId: "thr_codex_auto_1",
        buildTransferPrompt: (w) => `Reused: ${w.summary}`,
      });
      expect(transferred2).toHaveLength(1);
      expect(transferred2[0]?.bindingId).toBe(autoBindingId);

      // 5. skipPendingWakeEventsOnTrashedDocuments skips wakes on trashed docs while keeping live docs intact
      const trashedWake = await repos.wake.enqueueOrCoalesceWakeEvent(workspace.id, {
        bindingId: null,
        documentId: docTrash.id,
        targetAdeKind: "bb",
        targetExternalThreadId: "thr_trash",
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Alice",
        reason: "steering",
        summary: "Wake on soon-trashed doc",
        formattedPromptText: "Trash prompt",
        sourcePayload: makeWakeSourcePayload(docTrash.id),
        dedupeKey: null,
        createdAt: "2026-12-06T09:12:00.000Z",
      });
      await repos.document.trashDocument(workspace.id, docTrash.id);

      const skippedCount = await repos.wake.skipPendingWakeEventsOnTrashedDocuments(workspace.id, 50);
      expect(skippedCount).toBe(1);
      const skippedRow = await repos.wake.getWakeEventById(workspace.id, trashedWake.wake.id);
      expect(skippedRow?.deliveryStatus).toBe("skipped");

      // Live pending events remain queryable and filtered by allowedSpaceIds
      const livePending = await repos.wake.listPendingWakeEvents(workspace.id, {
        excludeTrashedDocuments: true,
        allowedSpaceIds: [DEFAULT_SPACE_IDS.research],
      });
      expect(livePending.map((w) => w.id)).toContain(unowned1.wake.id);
      expect(
        await repos.wake.listPendingWakeEvents(workspace.id, { allowedSpaceIds: [] }),
      ).toEqual([]);

      // Bridge session heartbeat upsert & listing
      const s1 = await repos.wake.upsertBridgeSession(workspace.id, {
        harnessName: "bb",
        adeKind: "bb",
        externalThreadId: "thr_wake_1",
        workspacePath: "/repo/inkade",
        pid: 1234,
        capabilities: { wake: true },
        status: "online",
      });
      expect(s1.created).toBe(true);
      const s2 = await repos.wake.upsertBridgeSession(workspace.id, {
        harnessName: "bb",
        adeKind: "bb",
        externalThreadId: "thr_wake_1",
        status: "offline",
      });
      expect(s2.created).toBe(false);
      expect(s2.session.id).toBe(s1.session.id);
      expect(
        await repos.wake.listBridgeSessions(workspace.id, { includeOffline: false }),
      ).toEqual([]);
      expect(await repos.wake.listBridgeSessions(workspace.id, { includeOffline: true })).toHaveLength(
        1,
      );
    });
  });
});
