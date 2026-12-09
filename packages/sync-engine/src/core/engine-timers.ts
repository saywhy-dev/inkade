import { extractErrorMessage } from "./engine-helpers.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";

export class EngineTimerController {
  draftDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  pushScheduleTimer: ReturnType<typeof setTimeout> | null = null;
  retryBackoffTimer: ReturnType<typeof setTimeout> | null = null;
  fallbackPullTimer: ReturnType<typeof setInterval> | null = null;

  clearDraftTimer(): void {
    if (this.draftDebounceTimer !== null) {
      clearTimeout(this.draftDebounceTimer);
      this.draftDebounceTimer = null;
    }
  }

  clearPushAndRetryTimers(): void {
    if (this.pushScheduleTimer !== null) {
      clearTimeout(this.pushScheduleTimer);
      this.pushScheduleTimer = null;
    }
    if (this.retryBackoffTimer !== null) {
      clearTimeout(this.retryBackoffTimer);
      this.retryBackoffTimer = null;
    }
  }

  clearAllTimers(): void {
    this.clearDraftTimer();
    this.clearPushAndRetryTimers();
    this.stopFallbackPullTimer();
  }

  stopFallbackPullTimer(): void {
    if (this.fallbackPullTimer !== null) {
      clearInterval(this.fallbackPullTimer);
      this.fallbackPullTimer = null;
    }
  }

  startFallbackPullTimer(ctx: EngineRuntimeContext, onSync: () => Promise<void>): void {
    if (this.fallbackPullTimer !== null || ctx.fallbackPullIntervalMs <= 0) {
      return;
    }
    this.fallbackPullTimer = setInterval(() => {
      if (!ctx.state.started || !ctx.state.online || !ctx.state.isLeader || !ctx.canHitNetwork()) {
        return;
      }
      void onSync().catch((err) => {
        void ctx.recordDiagnostic(
          "warn",
          "pull",
          `Fallback pull failed: ${extractErrorMessage(err)}`,
        );
      });
    }, ctx.fallbackPullIntervalMs);
  }

  schedulePushOrPoke(ctx: EngineRuntimeContext, onSync: () => Promise<void>): void {
    if (!ctx.state.started) return;
    if (!ctx.state.isLeader) {
      ctx.leaderElector.broadcast({
        type: "sync_poke",
        sourceClientId: ctx.clientId,
      });
      return;
    }
    if (!ctx.state.online || !ctx.canHitNetwork()) return;
    if (this.pushScheduleTimer !== null) return;

    this.pushScheduleTimer = setTimeout(() => {
      this.pushScheduleTimer = null;
      if (!ctx.state.started || !ctx.state.online || !ctx.state.isLeader || !ctx.canHitNetwork()) {
        return;
      }
      void onSync().catch((err) => {
        void ctx.recordDiagnostic(
          "warn",
          "push",
          `Scheduled push failed: ${extractErrorMessage(err)}`,
        );
      });
    }, 0);
  }

  async scheduleRetryBackoffTimerIfNeeded(
    ctx: EngineRuntimeContext,
    onSync: () => Promise<void>,
  ): Promise<void> {
    if (this.retryBackoffTimer !== null) {
      clearTimeout(this.retryBackoffTimer);
      this.retryBackoffTimer = null;
    }
    if (!ctx.state.started || !ctx.state.online || !ctx.state.isLeader || !ctx.canHitNetwork()) {
      return;
    }
    const all = await ctx.outboxStore.listMutations({ status: "pending" });
    const nowMs = ctx.now();
    let earliestRetryAt: number | null = null;
    for (const m of all) {
      if (m.nextRetryAt > nowMs) {
        if (earliestRetryAt === null || m.nextRetryAt < earliestRetryAt) {
          earliestRetryAt = m.nextRetryAt;
        }
      }
    }
    if (earliestRetryAt === null) {
      return;
    }
    const delayMs = Math.max(50, earliestRetryAt - nowMs);
    this.retryBackoffTimer = setTimeout(() => {
      this.retryBackoffTimer = null;
      if (!ctx.state.started || !ctx.state.online || !ctx.state.isLeader || !ctx.canHitNetwork()) {
        return;
      }
      void onSync().catch((err) => {
        void ctx.recordDiagnostic(
          "warn",
          "push",
          `Deferred backoff retry sync failed: ${extractErrorMessage(err)}`,
        );
      });
    }, delayMs);
  }
}

export async function clearPendingRetryBackoffInOutbox(
  ctx: EngineRuntimeContext,
  timers: EngineTimerController,
): Promise<void> {
  if (timers.retryBackoffTimer !== null) {
    clearTimeout(timers.retryBackoffTimer);
    timers.retryBackoffTimer = null;
  }
  await ctx.serializeOutboxOp(async () => {
    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const nowIso = ctx.nowIso();
      for (const m of all) {
        if (m.status === "pending" && m.nextRetryAt > 0) {
          await tx.putMutation({
            ...m,
            nextRetryAt: 0,
            updatedAt: nowIso,
          });
        }
      }
    });
  });
}

export async function recoverOrphanedInFlightMutations(
  ctx: EngineRuntimeContext,
): Promise<void> {
  await ctx.serializeOutboxOp(async () => {
    const nowIso = ctx.nowIso();
    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      for (const m of all) {
        if (m.status === "in_flight") {
          await tx.putMutation({
            ...m,
            status: "pending",
            updatedAt: nowIso,
          });
        }
      }
    });
  });
}

/**
 * Durability sweep for staged attachment blobs, the blob-side twin of
 * {@link recoverOrphanedInFlightMutations}.
 *
 * `AttachmentSyncManager.flushPendingBlobs` writes `status: "uploading"` durably before the network
 * call and only reverts it in that same call's `catch`. A process death during the upload (tab
 * close, iOS suspension/termination, WebView kill, power loss) therefore stranded the blob in
 * `uploading` forever: the next flush skipped it and the orphan GC treats a still-referenced blob as
 * live, so the attachment never reached the server and its download URL 404'd permanently.
 * Resetting every `uploading` row back to `pending_upload` on engine start makes uploads resumable.
 */
export async function recoverOrphanedPendingBlobs(ctx: EngineRuntimeContext): Promise<void> {
  await ctx.serializeOutboxOp(async () => {
    const blobs = await ctx.outboxStore.listPendingBlobSummaries();
    for (const blob of blobs) {
      if (blob.status !== "uploading") continue;
      await ctx.outboxStore.updatePendingBlob(blob.attachmentId, {
        status: "pending_upload",
      });
    }
  });
}
