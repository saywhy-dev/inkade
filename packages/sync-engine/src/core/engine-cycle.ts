import { runTwoStageBootstrap } from "./engine-bootstrap.ts";
import {
  handleChecksumPhaseError,
  runChecksumRepairPhase,
} from "./engine-checksum-phase.ts";
import {
  blockEngineForProtocolVersionMismatch,
  extractErrorMessage,
  isProtocolVersionMismatchError,
  isQuotaExceededError,
  isTimeoutOrAbortError,
} from "./engine-helpers.ts";
import { handleAuthError } from "./engine-pull-apply.ts";
import { runPullPhase } from "./engine-pull-phase.ts";
import { runPushPhase } from "./engine-push-phase.ts";
import { runAttachmentUploadPhase } from "./engine-push-wire.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";

export async function executeSingleSyncCycle(
  ctx: EngineRuntimeContext,
  scheduleRetryBackoffTimer: () => Promise<void>,
): Promise<void> {
  let bootstrappedInCycle = false;
  try {
    await ctx.flushLocalDraftsNow();
    const meta = await ctx.replicaStore.getMeta();
    if (!meta || !meta.bootstrapComplete) {
      ctx.state.phase = "bootstrapping";
      await ctx.refreshState();
      const bootstrapped = await runTwoStageBootstrap(ctx, 0);
      if (!bootstrapped || !ctx.canHitNetwork() || ctx.state.stopController.signal.aborted) {
        return;
      }
      bootstrappedInCycle = true;
    }

    ctx.state.phase = "syncing";
    await ctx.refreshState();

    await runPushPhase(ctx);
    if (!ctx.canHitNetwork() || ctx.state.stopController.signal.aborted) return;

    await runAttachmentUploadPhase(ctx);
    if (!ctx.canHitNetwork() || ctx.state.stopController.signal.aborted) return;

    await runPullPhase(ctx);
    if (!ctx.canHitNetwork() || ctx.state.stopController.signal.aborted) return;

    // A cycle that just completed a full bootstrap already holds a byte-exact replica,
    // so the checksum verification would only add latency (and trip the server-side
    // 15-minute `/sync/checksums` cooldown right after a replica rebuild).
    if (!bootstrappedInCycle) {
      try {
        await runChecksumRepairPhase(ctx);
      } catch (err) {
        await handleChecksumPhaseError(ctx, err);
      }
      if (!ctx.canHitNetwork() || ctx.state.stopController.signal.aborted) return;
    }
    await ctx.attachmentManager.runOrphanBlobGc({
      nowMs: ctx.now(),
      isInUndoStack: ctx.isAttachmentInUndoStack,
      onAttachmentEvicted: ctx.onAttachmentEvicted,
    });

    if (ctx.state.phase === "syncing" || ctx.state.phase === "bootstrapping") {
      ctx.state.phase = ctx.state.online ? "idle" : "offline";
    }
    ctx.state.lastSyncAt = ctx.nowIso();
    ctx.state.lastError = null;
  } catch (err) {
    if (isProtocolVersionMismatchError(err)) {
      await blockEngineForProtocolVersionMismatch(ctx, "pull", err);
      return;
    }
    if (await handleAuthError(ctx, err)) {
      return;
    }
    if (isQuotaExceededError(err)) {
      await ctx.refreshState();
      return;
    }
    const message = extractErrorMessage(err);
    ctx.state.lastError = message;
    if (ctx.state.phase === "syncing" || ctx.state.phase === "bootstrapping") {
      ctx.state.phase = ctx.state.online ? "idle" : "offline";
    }
    await ctx.recordDiagnostic(
      isTimeoutOrAbortError(err) ? "warn" : "error",
      "pull",
      `Sync cycle interrupted: ${message}`,
    );
  }
  await scheduleRetryBackoffTimer();
  await ctx.refreshState();
}
