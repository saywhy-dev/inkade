import { asTaskId, CORE_ENTITY_TYPES, SYNC_OP_NAMES, type SyncMutationOp, type TaskId } from "@inkade/core";
import {
  useSyncBlockedMutations,
  useSyncConflicts,
  useSyncDeadLetters,
} from "@inkade/client-runtime";
import type {
  BlockedMutationDetail,
  DeadLetterRecord,
  OutboxMutationRecord,
} from "@inkade/sync-engine";
import { useMemo } from "react";

export type TaskSyncIssueKind = "dead_letter" | "conflict" | "blocked";

export interface TaskSyncIssue {
  readonly kind: TaskSyncIssueKind;
  readonly mutationId: string;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}

const ISSUE_PRIORITY: Readonly<Record<TaskSyncIssueKind, number>> = {
  dead_letter: 3,
  conflict: 2,
  blocked: 1,
};

function extractTaskIdFromSyncOp(op: SyncMutationOp): TaskId | null {
  if (
    (op.op === SYNC_OP_NAMES.byKey.ObjectPatch || op.op === SYNC_OP_NAMES.byKey.ObjectUpsert || op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) &&
    op.entityType === CORE_ENTITY_TYPES.byKey.Task
  ) {
    return asTaskId(op.entityId);
  }
  return null;
}

function recordIssue(
  map: Map<TaskId, TaskSyncIssue>,
  taskId: TaskId,
  issue: TaskSyncIssue,
): void {
  const existing = map.get(taskId);
  if (existing && ISSUE_PRIORITY[existing.kind] >= ISSUE_PRIORITY[issue.kind]) {
    return;
  }
  map.set(taskId, issue);
}

/** Projects outbox dead letters, conflicts, and blocked mutations onto their exact task IDs. */
function buildTaskSyncIssueMap(input: {
  readonly deadLetters: readonly DeadLetterRecord[];
  readonly conflicts: readonly OutboxMutationRecord[];
  readonly blockedMutations: readonly BlockedMutationDetail[];
}): ReadonlyMap<TaskId, TaskSyncIssue> {
  const map = new Map<TaskId, TaskSyncIssue>();
  for (const dl of input.deadLetters) {
    const taskId = extractTaskIdFromSyncOp(dl.op);
    if (!taskId) continue;
    recordIssue(map, taskId, {
      kind: "dead_letter",
      mutationId: dl.mutationId,
      errorCode: dl.errorCode,
      errorMessage: dl.errorMessage,
    });
  }
  for (const conflict of input.conflicts) {
    const taskId = extractTaskIdFromSyncOp(conflict.op);
    if (!taskId) continue;
    const issue: TaskSyncIssue = {
      kind: "conflict",
      mutationId: conflict.mutationId,
      ...(typeof conflict.lastErrorCode === "string"
        ? { errorCode: conflict.lastErrorCode }
        : {}),
      ...(typeof conflict.lastErrorMessage === "string"
        ? { errorMessage: conflict.lastErrorMessage }
        : {}),
    };
    recordIssue(map, taskId, issue);
  }
  for (const blocked of input.blockedMutations) {
    const taskId = extractTaskIdFromSyncOp(blocked.mutation.op);
    if (!taskId) continue;
    const issue: TaskSyncIssue = {
      kind: "blocked",
      mutationId: blocked.mutation.mutationId,
      ...(typeof blocked.mutation.lastErrorCode === "string"
        ? { errorCode: blocked.mutation.lastErrorCode }
        : {}),
      ...(typeof blocked.mutation.lastErrorMessage === "string"
        ? { errorMessage: blocked.mutation.lastErrorMessage }
        : {}),
    };
    recordIssue(map, taskId, issue);
  }
  return map;
}

/** Reactively maps each affected task ID to its highest-severity sync issue. */
export function useTaskSyncIssues(): ReadonlyMap<TaskId, TaskSyncIssue> {
  const { deadLetters } = useSyncDeadLetters();
  const { conflicts } = useSyncConflicts();
  const { blockedMutations } = useSyncBlockedMutations();
  return useMemo(
    () => buildTaskSyncIssueMap({ deadLetters, conflicts, blockedMutations }),
    [blockedMutations, conflicts, deadLetters],
  );
}
