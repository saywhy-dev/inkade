import {
  asTaskId,
  CANCEL_ACK_TIMEOUTS_BY_LEVEL,
  resolveCancelAckTimeoutMs,
  type HarnessWakeProfile,
  type WorkspaceId,
} from "@inkade/core";
import { publishEntityChanged } from "../../realtime/entity-events.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import {
  WAKE_PENDING_MAX_AGE_MS,
  WAKE_TRASHED_SWEEP_LIMIT,
  type WakeMaintenanceSweepResult,
  type WakeServiceRepos,
} from "./types.ts";

async function forceCancelTimedOutBinding(params: {
  readonly repos: WakeServiceRepos;
  readonly sseHub: SseHub;
  readonly workspaceId: WorkspaceId;
  readonly bindingId: Parameters<WakeServiceRepos["threadBindingRepo"]["releaseThreadBinding"]>[1];
  readonly nowIso: string;
}): Promise<{ readonly revertedTask: boolean }> {
  const { repos, sseHub, workspaceId, bindingId, nowIso } = params;

  return repos.tx.runInTx(async () => {
    const updatedBinding = await repos.threadBindingRepo.updateThreadBinding(
      workspaceId,
      bindingId,
      {
        status: "canceled",
        lastSummary: "Force-canceled after cancel-ack timeout",
        leaseExpiresAt: null,
        lastSyncedAt: nowIso,
      },
    );
    const releasedBinding = await repos.threadBindingRepo.releaseThreadBinding(
      workspaceId,
      updatedBinding.id,
      nowIso,
    );

    let revertedTask = false;
    if (releasedBinding.target.entityType === "task" && repos.taskRepo) {
      const taskId = asTaskId(releasedBinding.target.entityId);
      const task = await repos.taskRepo.getTaskById(workspaceId, taskId);
      if (task && task.delegatedBindingId === releasedBinding.id) {
        const revertStatusId = task.cancelRevertStatusId ?? undefined;
        const updatedTask = await repos.taskRepo.setTaskDelegation(workspaceId, task.id, {
          bindingId: null,
          ...(revertStatusId ? { nextStatusId: revertStatusId } : {}),
          cancelRevertStatusId: null,
        });
        if (repos.taskAssignmentRepo) {
          await repos.taskAssignmentRepo.releaseActiveAssignment(
            workspaceId,
            task.id,
            "cancel_timeout",
            nowIso,
          );
        }
        revertedTask = true;
        publishEntityChanged(
          sseHub,
          { workspaceId, actorType: "system" },
          {
            entityType: "task",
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
        );
      }
    }

    publishEntityChanged(
      sseHub,
      { workspaceId, actorType: "system" },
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
    );

    return { revertedTask };
  });
}

export async function runWakeMaintenanceSweepOp(params: {
  readonly repos: WakeServiceRepos;
  readonly sseHub: SseHub;
  readonly workspaceIds: readonly WorkspaceId[];
  readonly cancelAckProfiles?:
    | Readonly<Record<string, Pick<HarnessWakeProfile, "level">>>
    | undefined;
  readonly nowMs?: number | undefined;
}): Promise<WakeMaintenanceSweepResult> {
  const { repos, sseHub, workspaceIds, cancelAckProfiles, nowMs = Date.now() } = params;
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

    const { skipped, expired } = await repos.tx.runInTx(async () => {
      const s = await repos.wakeRepo.skipPendingWakeEventsOnTrashedEntities(
        workspaceId,
        WAKE_TRASHED_SWEEP_LIMIT,
      );
      const e = await repos.wakeRepo.expireStalePendingWakeEvents(workspaceId, staleBeforeIso);
      return { skipped: s, expired: e };
    });
    skippedTrashedCount += skipped;
    expiredPendingCount += expired;

    const candidates = await repos.threadBindingRepo.listCancelTimedOutBindings(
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
        repos,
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
