import {
  asTaskId,
  CANCEL_ACK_TIMEOUTS_BY_LEVEL,
  CORE_ENTITY_TYPES,
  resolveCancelAckTimeoutMs,
  type HarnessWakeProfile,
  type WorkspaceId,
  ACTOR_TYPES,
  ADE_THREAD_STATUSES,
} from "@inkade/core";
import {
  entityChanged,
  type EntityChangedEvent,
} from "../../realtime/entity-events.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import {
  WAKE_PENDING_MAX_AGE_MS,
  WAKE_TRASHED_SWEEP_LIMIT,
  type WakeMaintenanceSweepResult,
  type WakeServiceKernel,
} from "./types.ts";

/**
 * Force-cancels one binding whose cancel acknowledgement timed out.
 *
 * The transaction body only mutates rows and *builds* the entity-change frames it wants emitted;
 * the frames are published strictly after `runInTx` returns, so a rolled-back sweep can never
 * broadcast a cancellation that never committed.
 */
async function forceCancelTimedOutBinding(params: {
  readonly kernel: WakeServiceKernel;
  readonly sseHub: SseHub;
  readonly workspaceId: WorkspaceId;
  readonly bindingId: Parameters<WakeServiceKernel["object"]["releaseThreadBinding"]>[1];
  readonly nowIso: string;
}): Promise<{ readonly revertedTask: boolean }> {
  const { kernel, sseHub, workspaceId, bindingId, nowIso } = params;

  const outcome = await kernel.tx.runInTx(async () => {
    const frames: EntityChangedEvent[] = [];
    const updatedBinding = await kernel.object.updateThreadBinding(
      workspaceId,
      bindingId,
      {
        status: ADE_THREAD_STATUSES.byKey.Canceled,
        lastSummary: "Force-canceled after cancel-ack timeout",
        leaseExpiresAt: null,
        lastSyncedAt: nowIso,
      },
    );
    const releasedBinding = await kernel.object.releaseThreadBinding(
      workspaceId,
      updatedBinding.id,
      nowIso,
    );

    let revertedTask = false;
    if (releasedBinding.target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
      const taskId = asTaskId(releasedBinding.target.entityId);
      const task = await kernel.work.getTaskById(workspaceId, taskId);
      if (task && task.delegatedBindingId === releasedBinding.id) {
        const revertStatusId = task.cancelRevertStatusId ?? undefined;
        const updatedTask = await kernel.work.setTaskDelegation(workspaceId, task.id, {
          bindingId: null,
          ...(revertStatusId ? { nextStatusId: revertStatusId } : {}),
          cancelRevertStatusId: null,
        });
        await kernel.work.releaseActiveAssignment(
          workspaceId,
          task.id,
          "cancel_timeout",
          nowIso,
        );
        revertedTask = true;
        frames.push(
          entityChanged(
            { workspaceId, actorType: ACTOR_TYPES.byKey.System },
            {
              entityType: CORE_ENTITY_TYPES.byKey.Task,
              id: updatedTask.id,
              spaceId: updatedTask.spaceId,
              tags: updatedTask.tags,
            },
            {
              entity: "task",
              action: "revoked",
              entityId: updatedTask.id,
              taskId: updatedTask.id,
              meta: { cancelState: "canceled", reason: "cancel_timeout" },
            },
          ),
        );
      }
    }

    frames.push(
      entityChanged(
        { workspaceId, actorType: ACTOR_TYPES.byKey.System },
        {
          entityType: releasedBinding.target.entityType,
          id: releasedBinding.target.entityId,
          spaceId: releasedBinding.spaceId,
        },
        {
          entity: "thread_binding",
          action: "updated",
          entityId: releasedBinding.id,
          target: releasedBinding.target,
          meta: { reason: "cancel_timeout" },
        },
      ),
    );

    return { revertedTask, frames };
  });

  // Only a committed sweep may broadcast its cancellation frames.
  for (const frame of outcome.frames) {
    sseHub.publish(frame);
  }
  return { revertedTask: outcome.revertedTask };
}

export async function runWakeMaintenanceSweepOp(params: {
  readonly kernel: WakeServiceKernel;
  readonly sseHub: SseHub;
  readonly workspaceIds: readonly WorkspaceId[];
  readonly cancelAckProfiles?:
    | Readonly<Record<string, Pick<HarnessWakeProfile, "level">>>
    | undefined;
  readonly nowMs?: number | undefined;
}): Promise<WakeMaintenanceSweepResult> {
  const { kernel, sseHub, workspaceIds, cancelAckProfiles, nowMs = Date.now() } = params;
  const nowIso = new Date(nowMs).toISOString();
  const staleBeforeIso = new Date(nowMs - WAKE_PENDING_MAX_AGE_MS).toISOString();
  const minCancelCutoffIso = new Date(nowMs - CANCEL_ACK_TIMEOUTS_BY_LEVEL.L1).toISOString();

  let sweptWorkspaces = 0;
  let skippedTrashedCount = 0;
  let expiredPendingCount = 0;
  let forceReleasedBindings = 0;
  let revertedTasks = 0;

  for (const workspaceId of workspaceIds) {
    sweptWorkspaces += 1;

    const { skipped, expired } = await kernel.tx.runInTx(async () => {
      const s = await kernel.object.skipPendingWakeEventsOnTrashedEntities(
        workspaceId,
        WAKE_TRASHED_SWEEP_LIMIT,
      );
      const e = await kernel.object.expireStalePendingWakeEvents(workspaceId, staleBeforeIso);
      return { skipped: s, expired: e };
    });
    skippedTrashedCount += skipped;
    expiredPendingCount += expired;

    const candidates = await kernel.object.listCancelTimedOutBindings(
      workspaceId,
      minCancelCutoffIso,
    );
    for (const binding of candidates) {
      if (!binding.cancelRequestedAt) continue;
      const requestedAtMs = Date.parse(binding.cancelRequestedAt);
      const timeoutMs = resolveCancelAckTimeoutMs(binding.adeKind, cancelAckProfiles);
      if (!Number.isFinite(requestedAtMs) || nowMs - requestedAtMs < timeoutMs) {
        continue;
      }
      const { revertedTask } = await forceCancelTimedOutBinding({
        kernel,
        sseHub,
        workspaceId,
        bindingId: binding.id,
        nowIso,
      });
      forceReleasedBindings += 1;
      if (revertedTask) {
        revertedTasks += 1;
      }
    }
  }

  return {
    sweptWorkspaces,
    skippedTrashedCount,
    expiredPendingCount,
    forceReleasedBindings,
    revertedTasks,
  };
}
