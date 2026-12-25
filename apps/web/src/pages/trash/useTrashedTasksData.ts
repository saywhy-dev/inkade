import {
  executeReplicaFirstQuery,
  readReplicaTaskPage,
  resolveReplicaFirstStaleTime,
  useInkadeMutation,
  useOptionalSyncEngine,
  useRealtimeReplicaFresh,
} from "@inkade/client-runtime";
import type { PaginatedTaskListResponse, TaskId, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys, isInkadeApiError, type ListTasksParams } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { type InfiniteData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";
import type { TrashPartialFailureState } from "./useTrashPageMutations.ts";

const TRASH_TASKS_PAGE_SIZE = 50;
const DELETE_BATCH_SIZE = 10;

const TRASH_TASKS_QUERY_FILTER: ListTasksParams = {
  trashedOnly: true,
  includeCompleted: true,
};
export const TRASH_TASKS_QUERY_KEY = [
  ...inkadeQueryKeys.tasks(TRASH_TASKS_QUERY_FILTER),
  "infinite",
] as const;

export interface TrashedTaskDeleteTarget {
  readonly id: TaskId;
  readonly title: string;
}

class TrashTasksBatchDeleteError extends Error {
  readonly deletedCount: number;
  readonly failedTargets: readonly TrashedTaskDeleteTarget[];
  readonly unattemptedCount: number;
  readonly remainingCount: number;
  readonly firstError: unknown;

  constructor(details: {
    readonly deletedCount: number;
    readonly failedTargets: readonly TrashedTaskDeleteTarget[];
    readonly unattemptedCount: number;
    readonly remainingCount: number;
    readonly firstError: unknown;
  }) {
    super(
      details.firstError instanceof Error
        ? details.firstError.message
        : `Trash tasks batch delete incomplete (${details.remainingCount} remaining)`,
    );
    this.name = "TrashTasksBatchDeleteError";
    this.deletedCount = details.deletedCount;
    this.failedTargets = details.failedTargets;
    this.unattemptedCount = details.unattemptedCount;
    this.remainingCount = details.remainingCount;
    this.firstError = details.firstError;
  }
}

function shouldAbortTaskDeleteBatch(error: unknown): boolean {
  if (!isInkadeApiError(error)) return false;
  return error.status === 401 || error.status === 403 || error.code === "HARD_DELETE_BLOCKED";
}

function removeTasksFromTrashPages(
  old: InfiniteData<PaginatedTaskListResponse, string | null> | undefined,
  removedIds: readonly TaskId[],
  totalDelta = removedIds.length,
): InfiniteData<PaginatedTaskListResponse, string | null> | undefined {
  if (!old || (removedIds.length === 0 && totalDelta <= 0)) return old;
  const removedSet = new Set(removedIds);
  let removedVisible = 0;
  let remainingLoaded = 0;
  const pagesWithRemoval = old.pages.map((page) => {
    const filtered = page.tasks.filter((task) => !removedSet.has(task.id));
    removedVisible += page.tasks.length - filtered.length;
    remainingLoaded += filtered.length;
    return { ...page, tasks: filtered };
  });
  const effectiveDelta = Math.max(removedVisible, totalDelta);
  if (effectiveDelta === 0) return old;
  const nextPages = pagesWithRemoval.map((page, index) => {
    const nextTotal = Math.max(0, page.total - effectiveDelta);
    const exhausted = index === pagesWithRemoval.length - 1 && nextTotal <= remainingLoaded;
    return {
      ...page,
      total: nextTotal,
      hasMore: exhausted ? false : page.hasMore,
      nextCursor: exhausted ? null : page.nextCursor,
    };
  });
  return { ...old, pages: nextPages };
}

/**
 * Collects every soft-deleted task across all keyset pages before opening empty-tasks confirmation.
 * Fails closed on inconsistent totals, duplicate IDs, or missing cursors.
 */
export async function collectEmptyTrashedTasksSnapshot(params: {
  readonly listPage: (input: ListTasksParams) => Promise<PaginatedTaskListResponse>;
}): Promise<readonly TrashedTaskDeleteTarget[]> {
  const { listPage } = params;
  const seenIds = new Set<TaskId>();
  const targets: TrashedTaskDeleteTarget[] = [];
  let expectedTotal: number | null = null;
  let cursor: string | undefined;

  for (;;) {
    const page = await listPage({
      ...TRASH_TASKS_QUERY_FILTER,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    if (!Number.isSafeInteger(page.total) || page.total < 0) {
      throw new Error("Invalid trashed tasks total while preparing snapshot");
    }
    if (expectedTotal === null) {
      expectedTotal = page.total;
    } else if (page.total !== expectedTotal) {
      throw new Error("Trashed tasks changed while preparing snapshot");
    }
    if (page.tasks.length === 0) {
      if (page.hasMore) {
        throw new Error("Incomplete trashed tasks pagination while preparing snapshot");
      }
      break;
    }
    for (const task of page.tasks) {
      if (seenIds.has(task.id)) {
        throw new Error(`Duplicate task "${task.id}" returned while preparing snapshot`);
      }
      seenIds.add(task.id);
      targets.push({ id: task.id, title: task.title });
    }
    if (seenIds.size > expectedTotal || (seenIds.size === expectedTotal && page.hasMore)) {
      throw new Error("Inconsistent trashed tasks pagination while preparing snapshot");
    }
    if (!page.hasMore) break;
    if (!page.nextCursor) {
      throw new Error("Missing nextCursor while preparing trashed tasks snapshot");
    }
    cursor = page.nextCursor;
  }

  if (expectedTotal !== null && seenIds.size !== expectedTotal) {
    throw new Error("Incomplete trashed tasks snapshot: collected count does not match total");
  }
  return targets;
}

async function runTrashedTaskDeleteBatches(params: {
  readonly targets: readonly TrashedTaskDeleteTarget[];
  readonly deleteOne: (target: TrashedTaskDeleteTarget) => Promise<unknown>;
  readonly onBatchSucceeded: (succeeded: readonly TrashedTaskDeleteTarget[]) => void;
}): Promise<number> {
  const { targets, deleteOne, onBatchSucceeded } = params;
  if (targets.length === 0) return 0;
  let deletedCount = 0;
  const failedTargets: TrashedTaskDeleteTarget[] = [];
  let firstError: unknown = null;
  let unattemptedCount = 0;

  for (let i = 0; i < targets.length; i += DELETE_BATCH_SIZE) {
    const batch = targets.slice(i, i + DELETE_BATCH_SIZE);
    const settled = await Promise.allSettled(batch.map((target) => deleteOne(target)));
    const succeeded: TrashedTaskDeleteTarget[] = [];
    let batchFailedCount = 0;
    let abortAfterBatch = false;
    settled.forEach((result, idx) => {
      const target = batch[idx];
      if (!target) return;
      if (result.status === "fulfilled") {
        succeeded.push(target);
      } else {
        batchFailedCount += 1;
        failedTargets.push(target);
        if (firstError === null) firstError = result.reason;
        if (shouldAbortTaskDeleteBatch(result.reason)) abortAfterBatch = true;
      }
    });
    if (succeeded.length > 0) {
      deletedCount += succeeded.length;
      onBatchSucceeded(succeeded);
    }
    if (abortAfterBatch || (succeeded.length === 0 && batchFailedCount === batch.length)) {
      unattemptedCount += targets.length - (i + batch.length);
      break;
    }
  }
  if (failedTargets.length > 0 || unattemptedCount > 0) {
    throw new TrashTasksBatchDeleteError({
      deletedCount,
      failedTargets,
      unattemptedCount,
      remainingCount: failedTargets.length + unattemptedCount,
      firstError,
    });
  }
  return deletedCount;
}

export function useTrashedTasksData(params: {
  readonly enabled: boolean;
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly emptyErrorMessage: string;
}) {
  const { enabled, canHardDelete, hardDeleteReady, emptyErrorMessage } = params;
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);
  const [emptyTasksSnapshotPending, setEmptyTasksSnapshotPending] = useState(false);
  const [tasksPartialFailure, setTasksPartialFailure] = useState<TrashPartialFailureState | null>(null);

  const tasksQuery = useInfiniteQuery<
    PaginatedTaskListResponse,
    Error,
    InfiniteData<PaginatedTaskListResponse, string | null>,
    typeof TRASH_TASKS_QUERY_KEY,
    string | null
  >({
    queryKey: TRASH_TASKS_QUERY_KEY,
    enabled,
    initialPageParam: null,
    staleTime: resolveReplicaFirstStaleTime(isReplicaFresh, "task"),
    queryFn: ({ pageParam, signal }) => {
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : undefined;
      return executeReplicaFirstQuery<PaginatedTaskListResponse>({
        syncCtx,
        entityType: "task",
        forceRemote: true,
        fetchRemote: () =>
          client.tasks.listPage(
            { ...TRASH_TASKS_QUERY_FILTER, limit: TRASH_TASKS_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
            { signal },
          ),
        readReplica: (replicaStore) =>
          readReplicaTaskPage(replicaStore, {
            ...TRASH_TASKS_QUERY_FILTER,
            limit: TRASH_TASKS_PAGE_SIZE,
            ...(cursor ? { cursor } : {}),
          }),
        emptyErrorMessage,
      });
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined,
  });

  const trashedTasks = useMemo<readonly TaskRecord[]>(() => {
    const pages = tasksQuery.data?.pages ?? [];
    const seen = new Set<TaskId>();
    const out: TaskRecord[] = [];
    for (const page of pages) {
      for (const task of page.tasks) {
        if (seen.has(task.id)) continue;
        seen.add(task.id);
        out.push(task);
      }
    }
    return out;
  }, [tasksQuery.data]);

  const totalTrashedTasksCount = useMemo(() => {
    const pages = tasksQuery.data?.pages ?? [];
    if (pages.length === 0) return 0;
    return pages[pages.length - 1]?.total ?? trashedTasks.length;
  }, [tasksQuery.data, trashedTasks.length]);

  const removeFromTasksCache = useCallback(
    (taskIds: readonly TaskId[], delta = taskIds.length) => {
      queryClient.setQueryData<InfiniteData<PaginatedTaskListResponse, string | null>>(
        TRASH_TASKS_QUERY_KEY,
        (old) => removeTasksFromTrashPages(old, taskIds, delta),
      );
    },
    [queryClient],
  );

  const restoreTaskMutation = useInkadeMutation<TaskRecord, TaskId>(
    {
      mutationFn: (sdkClient, taskId) => sdkClient.tasks.restore(taskId),
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.taskChanged(qc),
    },
    {
      onSuccess: (restored) => {
        removeFromTasksCache([restored.id]);
        inkadeNotifier.success(t("trash.taskRestoredToast"));
      },
      onError: (err) => inkadeNotifier.error(t("trash.restoreFailed"), err),
    },
  );

  const hardDeleteTaskMutation = useInkadeMutation<{ readonly deleted: boolean; readonly id: TaskId }, TaskId>(
    {
      mutationFn: (sdkClient, taskId) => sdkClient.tasks.delete(taskId, { hard: true }),
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.taskChanged(qc),
    },
    {
      networkMode: "always",
      onSuccess: (_res, taskId) => {
        removeFromTasksCache([taskId]);
        inkadeNotifier.success(t("trash.taskHardDeletedToast"));
      },
      onError: (err) =>
        inkadeNotifier.error(
          isInkadeApiError(err) && err.status === 403
            ? t("agentControl.hardDeleteBlockedError")
            : t("trash.hardDeleteFailed"),
          err,
        ),
    },
  );

  const emptyTasksMutation = useInkadeMutation<number, readonly TrashedTaskDeleteTarget[]>(
    {
      mutationFn: (sdkClient, snapshot) =>
        runTrashedTaskDeleteBatches({
          targets: snapshot,
          deleteOne: (target) => sdkClient.tasks.delete(target.id, { hard: true }),
          onBatchSucceeded: (succeeded) => {
            removeFromTasksCache(
              succeeded.map((target) => target.id),
              succeeded.length,
            );
          },
        }),
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.taskChanged(qc),
    },
    {
      networkMode: "always",
      onSuccess: (count) => {
        setTasksPartialFailure(null);
        void invalidateQueryKey(queryClient, TRASH_TASKS_QUERY_KEY);
        inkadeNotifier.success(t("trash.emptyTasksToast", { count }));
      },
      onError: (err) => {
        if (err instanceof TrashTasksBatchDeleteError) {
          setTasksPartialFailure({
            deletedCount: err.deletedCount,
            remainingCount: err.remainingCount,
            sampleTitles: err.failedTargets
              .map((target) => target.title.trim())
              .filter((title) => title.length > 0)
              .slice(0, 3),
          });
          const rootErr = err.firstError;
          if (isInkadeApiError(rootErr) && rootErr.status === 403) {
            inkadeNotifier.error(t("agentControl.hardDeleteBlockedError"), rootErr);
            return;
          }
          if (err.deletedCount > 0) {
            inkadeNotifier.error(
              t("trash.partialTasksDeleteFailed", {
                deleted: err.deletedCount,
                remaining: err.remainingCount,
              }),
              rootErr,
            );
            return;
          }
          inkadeNotifier.error(t("trash.emptyTasksFailed"), rootErr);
          return;
        }
        inkadeNotifier.error(
          isInkadeApiError(err) && err.status === 403
            ? t("agentControl.hardDeleteBlockedError")
            : t("trash.emptyTasksFailed"),
          err,
        );
      },
    },
  );

  const emptyTasksConfirm = usePendingConfirm<readonly TrashedTaskDeleteTarget[]>(
    (snapshot) => emptyTasksMutation.mutateAsync(snapshot),
    { externalPending: emptyTasksMutation.isPending },
  );

  const handleRequestEmptyTasks = useCallback(async () => {
    if (!canHardDelete || !hardDeleteReady || emptyTasksSnapshotPending || emptyTasksMutation.isPending) {
      return;
    }
    setEmptyTasksSnapshotPending(true);
    if (syncCtx?.engine && !syncCtx.engine.getState().online) {
      inkadeNotifier.error(t("trash.offlineUnavailable"));
      setEmptyTasksSnapshotPending(false);
      return;
    }
    const settled = await collectEmptyTrashedTasksSnapshot({
      listPage: (input) => client.tasks.listPage(input),
    }).then(
      (snapshot) => ({ ok: true as const, snapshot }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    setEmptyTasksSnapshotPending(false);
    if (!settled.ok) {
      inkadeNotifier.error(t("trash.emptyTasksFailed"), settled.err);
      return;
    }
    if (settled.snapshot.length === 0) {
      void invalidateQueryKey(queryClient, TRASH_TASKS_QUERY_KEY);
      return;
    }
    emptyTasksConfirm.requestOpen(settled.snapshot);
  }, [
    canHardDelete,
    client,
    emptyTasksConfirm,
    emptyTasksMutation.isPending,
    emptyTasksSnapshotPending,
    hardDeleteReady,
    queryClient,
    syncCtx?.engine,
    t,
  ]);

  return {
    tasksQuery,
    trashedTasks,
    totalTrashedTasksCount,
    restoreTaskMutation,
    hardDeleteTaskMutation,
    emptyTasksMutation,
    emptyTasksSnapshotPending,
    emptyTasksConfirm,
    tasksPartialFailure,
    setTasksPartialFailure,
    handleRequestEmptyTasks,
  };
}
