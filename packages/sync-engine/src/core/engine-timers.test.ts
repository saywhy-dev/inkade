import { describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId, asSpaceId } from "@inkade/core";
import {
  clearPendingRetryBackoffInOutbox,
  EngineTimerController,
  recoverOrphanedInFlightMutations,
  recoverOrphanedPendingBlobs,
} from "./engine-timers.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";

function makeCtx(overrides?: {
  readonly started?: boolean;
  readonly online?: boolean;
  readonly isLeader?: boolean;
  readonly canHitNetwork?: boolean;
  readonly fallbackPullIntervalMs?: number;
  readonly nowMs?: number;
}) {
  const outboxStore = new MemoryOutboxStore("ns_timers_unit");
  const diagnostics: Array<{ level: string; phase: string; message: string }> = [];
  const broadcasts: unknown[] = [];
  let nowMs = overrides?.nowMs ?? 1_000_000;
  let online = overrides?.online ?? true;
  let started = overrides?.started ?? true;
  let isLeader = overrides?.isLeader ?? true;
  let networkAllowed = overrides?.canHitNetwork ?? true;
  let serial: Promise<unknown> = Promise.resolve();

  const ctx = {
    clientId: "cli_timers",
    outboxStore,
    fallbackPullIntervalMs: overrides?.fallbackPullIntervalMs ?? 10,
    state: {
      get started() {
        return started;
      },
      set started(v: boolean) {
        started = v;
      },
      get online() {
        return online;
      },
      set online(v: boolean) {
        online = v;
      },
      get isLeader() {
        return isLeader;
      },
      set isLeader(v: boolean) {
        isLeader = v;
      },
    },
    leaderElector: {
      get isLeader() {
        return isLeader;
      },
      broadcast: (msg: unknown) => broadcasts.push(msg),
    },
    canHitNetwork: () => networkAllowed,
    now: () => nowMs,
    nowIso: () => new Date(nowMs).toISOString(),
    serializeOutboxOp: <T,>(fn: () => Promise<T>): Promise<T> => {
      const next = serial.then(fn, fn);
      serial = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    recordDiagnostic: (level: string, phase: string, message: string) => {
      diagnostics.push({ level, phase, message });
      return Promise.resolve();
    },
  } as unknown as EngineRuntimeContext;

  return {
    ctx,
    outboxStore,
    diagnostics,
    broadcasts,
    setNow: (v: number) => {
      nowMs = v;
    },
    setStarted: (v: boolean) => {
      started = v;
    },
    setOnline: (v: boolean) => {
      online = v;
    },
    setLeader: (v: boolean) => {
      isLeader = v;
    },
    setCanHitNetwork: (v: boolean) => {
      networkAllowed = v;
    },
  };
}

function makeMutation(id: string, seq: number, nextRetryAt: number, status: "pending" | "in_flight" = "pending") {
  return {
    mutationId: id,
    clientId: "cli_timers",
    clientSeq: seq,
    partitionKey: `doc:doc_${seq}`,
    dependsOn: [],
    op: {
      op: "object.upsert" as const,
      entityType: "document" as const,
      entityId: asDocumentId(`doc_${seq}`),
      payload: {
        spaceId: asSpaceId("spc_timers"),
        kind: "article" as const,
        title: `Doc ${seq}`,
        contentMarkdown: "",
      },
    },
    status,
    retryCount: 0,
    nextRetryAt,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("EngineTimerController and timer recovery helpers", () => {
  test("manages draft, push, retry, and fallback pull timer guards and cleanup", async () => {
    const timers = new EngineTimerController();
    const h = makeCtx({ fallbackPullIntervalMs: 15 });
    try {
      // clearAllTimers cleans active timers when non-null.
      timers.draftDebounceTimer = setTimeout(() => undefined, 10_000);
      timers.pushScheduleTimer = setTimeout(() => undefined, 10_000);
      timers.retryBackoffTimer = setTimeout(() => undefined, 10_000);
      timers.fallbackPullTimer = setInterval(() => undefined, 10_000);
      timers.clearAllTimers();
      expect(timers.draftDebounceTimer).toBeNull();
      expect(timers.pushScheduleTimer).toBeNull();
      expect(timers.retryBackoffTimer).toBeNull();
      expect(timers.fallbackPullTimer).toBeNull();

      // fallbackPullIntervalMs <= 0 disables fallback polling.
      let disabledRuns = 0;
      const disabledCtx = makeCtx({ fallbackPullIntervalMs: 0 });
      timers.startFallbackPullTimer(disabledCtx.ctx, () => {
        disabledRuns += 1;
        return Promise.resolve();
      });
      expect(timers.fallbackPullTimer).toBeNull();
      expect(disabledRuns).toBe(0);

      // Active fallback interval skips when any readiness guard is false, fires when all are true, and does not duplicate.
      let pullRuns = 0;
      const onPull = () => {
        pullRuns += 1;
        return Promise.reject(new Error("pull fail"));
      };
      timers.startFallbackPullTimer(h.ctx, onPull);
      const handle = timers.fallbackPullTimer;
      timers.startFallbackPullTimer(h.ctx, onPull);
      expect(timers.fallbackPullTimer).toBe(handle);

      h.setStarted(false);
      await sleep(25);
      expect(pullRuns).toBe(0);
      h.setStarted(true);
      h.setOnline(false);
      await sleep(25);
      expect(pullRuns).toBe(0);
      h.setOnline(true);
      h.setLeader(false);
      await sleep(25);
      expect(pullRuns).toBe(0);
      h.setLeader(true);
      h.setCanHitNetwork(false);
      await sleep(25);
      expect(pullRuns).toBe(0);

      h.setCanHitNetwork(true);
      await sleep(30);
      expect(pullRuns).toBeGreaterThanOrEqual(1);
      expect(h.diagnostics.some((d) => d.phase === "pull")).toBe(true);
      timers.stopFallbackPullTimer();
    } finally {
      timers.clearAllTimers();
    }
  });

  test("schedulePushOrPoke broadcasts for followers, deduplicates timers, and re-checks guards when firing", async () => {
    const timers = new EngineTimerController();
    const h = makeCtx();
    try {
      let pushRuns = 0;
      const onPush = () => {
        pushRuns += 1;
        return Promise.reject(new Error("push fail"));
      };

      // Not started -> ignored.
      h.setStarted(false);
      timers.schedulePushOrPoke(h.ctx, onPush);
      expect(h.broadcasts).toHaveLength(0);
      expect(timers.pushScheduleTimer).toBeNull();

      // Follower -> broadcasts sync_poke without scheduling timer.
      h.setStarted(true);
      h.setLeader(false);
      timers.schedulePushOrPoke(h.ctx, onPush);
      expect(h.broadcasts).toEqual([{ type: "sync_poke", sourceClientId: "cli_timers" }]);
      expect(timers.pushScheduleTimer).toBeNull();

      // Leader offline or network blocked -> ignored.
      h.setLeader(true);
      h.setOnline(false);
      timers.schedulePushOrPoke(h.ctx, onPush);
      expect(timers.pushScheduleTimer).toBeNull();
      h.setOnline(true);
      h.setCanHitNetwork(false);
      timers.schedulePushOrPoke(h.ctx, onPush);
      expect(timers.pushScheduleTimer).toBeNull();

      // Guard flips false before setTimeout(0) callback fires -> skipped.
      h.setCanHitNetwork(true);
      for (const flip of [
        () => h.setStarted(false),
        () => h.setOnline(false),
        () => h.setLeader(false),
        () => h.setCanHitNetwork(false),
      ]) {
        h.setStarted(true);
        h.setOnline(true);
        h.setLeader(true);
        h.setCanHitNetwork(true);
        timers.schedulePushOrPoke(h.ctx, onPush);
        // Second call while pending must reuse the existing timer handle.
        const pending = timers.pushScheduleTimer;
        timers.schedulePushOrPoke(h.ctx, onPush);
        expect(timers.pushScheduleTimer).toBe(pending);
        flip();
        await sleep(10);
        expect(pushRuns).toBe(0);
      }

      // Happy path executes and records diagnostic on rejection.
      h.setStarted(true);
      h.setOnline(true);
      h.setLeader(true);
      h.setCanHitNetwork(true);
      timers.schedulePushOrPoke(h.ctx, onPush);
      await sleep(15);
      expect(pushRuns).toBe(1);
      expect(h.diagnostics.some((d) => d.phase === "push")).toBe(true);
    } finally {
      timers.clearAllTimers();
    }
  });

  test("scheduleRetryBackoffTimerIfNeeded picks earliest future retry, enforces guards, and skips expired entries", async () => {
    const timers = new EngineTimerController();
    const h = makeCtx({ nowMs: 1_000 });
    try {
      let retryRuns = 0;
      const onRetry = () => {
        retryRuns += 1;
        return Promise.resolve();
      };

      // Existing timer is cleared when guards fail.
      timers.retryBackoffTimer = setTimeout(() => undefined, 10_000);
      h.setStarted(false);
      await timers.scheduleRetryBackoffTimerIfNeeded(h.ctx, onRetry);
      expect(timers.retryBackoffTimer).toBeNull();

      for (const flip of [
        () => h.setOnline(false),
        () => h.setLeader(false),
        () => h.setCanHitNetwork(false),
      ]) {
        h.setStarted(true);
        h.setOnline(true);
        h.setLeader(true);
        h.setCanHitNetwork(true);
        await timers.scheduleRetryBackoffTimerIfNeeded(h.ctx, onRetry);
        flip();
        await timers.scheduleRetryBackoffTimerIfNeeded(h.ctx, onRetry);
        expect(timers.retryBackoffTimer).toBeNull();
      }

      h.setStarted(true);
      h.setOnline(true);
      h.setLeader(true);
      h.setCanHitNetwork(true);

      // Only mutation with nextRetryAt === nowMs must NOT schedule a retry timer.
      await h.outboxStore.enqueue(makeMutation("mut_at_now", 1, 1_000));
      await timers.scheduleRetryBackoffTimerIfNeeded(h.ctx, onRetry);
      expect(timers.retryBackoffTimer).toBeNull();

      // Add later then earlier retry: must pick the earlier one (delay floored at 50ms).
      await h.outboxStore.enqueue(makeMutation("mut_late", 2, 10_000));
      await h.outboxStore.enqueue(makeMutation("mut_soon", 3, 1_020));
      await h.outboxStore.enqueue(makeMutation("mut_mid", 4, 5_000));

      // Guard flip before deferred retry fires skips sync.
      for (const flip of [
        () => h.setStarted(false),
        () => h.setOnline(false),
        () => h.setLeader(false),
        () => h.setCanHitNetwork(false),
      ]) {
        h.setStarted(true);
        h.setOnline(true);
        h.setLeader(true);
        h.setCanHitNetwork(true);
        await timers.scheduleRetryBackoffTimerIfNeeded(h.ctx, onRetry);
        expect(timers.retryBackoffTimer).not.toBeNull();
        flip();
        await sleep(65);
        expect(retryRuns).toBe(0);
      }

      // Active run fires after ~50ms.
      h.setStarted(true);
      h.setOnline(true);
      h.setLeader(true);
      h.setCanHitNetwork(true);
      await timers.scheduleRetryBackoffTimerIfNeeded(h.ctx, onRetry);
      await sleep(75);
      expect(retryRuns).toBe(1);
    } finally {
      timers.clearAllTimers();
    }
  });

  test("recovery helpers clear pending backoff, reset in-flight mutations, and reset uploading blobs", async () => {
    const timers = new EngineTimerController();
    const h = makeCtx({ nowMs: 2_000 });
    try {
      timers.retryBackoffTimer = setTimeout(() => undefined, 10_000);
      await h.outboxStore.enqueue(makeMutation("mut_pending_backoff", 1, 5_000, "pending"));
      await h.outboxStore.enqueue(makeMutation("mut_pending_zero", 2, 0, "pending"));
      await h.outboxStore.enqueue(makeMutation("mut_inflight", 3, 4_000, "in_flight"));

      await clearPendingRetryBackoffInOutbox(h.ctx, timers);
      expect(timers.retryBackoffTimer).toBeNull();
      const afterClear = await h.outboxStore.listMutations({});
      expect(afterClear.find((m) => m.mutationId === "mut_pending_backoff")?.nextRetryAt).toBe(0);
      expect(afterClear.find((m) => m.mutationId === "mut_pending_zero")?.updatedAt).toBe("2026-12-01T00:00:00.000Z");
      expect(afterClear.find((m) => m.mutationId === "mut_inflight")?.nextRetryAt).toBe(4_000);

      await recoverOrphanedInFlightMutations(h.ctx);
      const afterRecover = await h.outboxStore.listMutations({});
      expect(afterRecover.find((m) => m.mutationId === "mut_inflight")?.status).toBe("pending");

      await h.outboxStore.putPendingBlob({
        attachmentId: asAttachmentId("att_uploading"),
        documentId: asDocumentId("doc_1"),
        filename: "a.png",
        mimeType: "image/png",
        byteSize: 1,
        sha256: "a".repeat(64),
        bytes: new Uint8Array([1]),
        status: "uploading",
        createdAt: "2026-12-01T00:00:00.000Z",
        orphanedAt: null,
      });
      await h.outboxStore.putPendingBlob({
        attachmentId: asAttachmentId("att_ready"),
        documentId: asDocumentId("doc_1"),
        filename: "b.png",
        mimeType: "image/png",
        byteSize: 1,
        sha256: "b".repeat(64),
        bytes: new Uint8Array([2]),
        status: "pending_upload",
        createdAt: "2026-12-01T00:00:00.000Z",
        orphanedAt: null,
      });
      await recoverOrphanedPendingBlobs(h.ctx);
      const blobs = await h.outboxStore.listPendingBlobSummaries();
      expect(blobs.find((b) => b.attachmentId === "att_uploading")?.status).toBe("pending_upload");
      expect(blobs.find((b) => b.attachmentId === "att_ready")?.status).toBe("pending_upload");
    } finally {
      timers.clearAllTimers();
    }
  });
});
