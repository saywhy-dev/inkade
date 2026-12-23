import { asTaskId, type TaskId, type TaskRecord } from "@inkade/core";
import { isInkadeApiError, isLikelyNetworkError } from "@inkade/sdk";
import { useInkadeTask } from "@inkade/client-runtime";

export type MobileTaskDetailStatus =
  | "idle"
  | "loading"
  | "ready"
  | "offline_not_cached"
  | "forbidden"
  | "not_found"
  | "trashed"
  | "error";

export interface UseMobileTaskDetailOptions {
  readonly enabled?: boolean | undefined;
  readonly isOnline?: boolean | undefined;
  readonly placeholderTask?: TaskRecord | null | undefined;
}

export interface MobileTaskDetailResult {
  readonly status: MobileTaskDetailStatus;
  readonly task: TaskRecord | null;
  readonly refetch: () => void;
}

interface ResolveMobileTaskDetailStatusInput {
  readonly taskId: string | null;
  readonly task: TaskRecord | null;
  readonly isPending: boolean;
  readonly error: unknown;
  readonly isOnline: boolean;
}

/**
 * Maps a task-detail query into one explicit terminal state. Authoritative API errors
 * (`403`/`404`) always win over a stale list placeholder so a revoked or deleted task can
 * never keep rendering an editable detail.
 */
function resolveMobileTaskDetailStatus({
  taskId,
  task,
  isPending,
  error,
  isOnline,
}: ResolveMobileTaskDetailStatusInput): MobileTaskDetailStatus {
  if (!taskId) return "idle";
  if (isInkadeApiError(error)) {
    if (error.status === 403) return "forbidden";
    if (error.status === 404) return "not_found";
  }
  if (task) {
    return task.trashedAt === null ? "ready" : "trashed";
  }
  if (isPending) return "loading";
  if (error !== null && error !== undefined) {
    return !isOnline || isLikelyNetworkError(error) ? "offline_not_cached" : "error";
  }
  return "loading";
}

/**
 * Fetches one task by ID through `client.tasks.get` with `LocalReplicaStore` offline fallback,
 * completely independent of whichever task-list pages happen to be loaded. A task already
 * present in the list cache is used only as an instant placeholder, never as the source of truth.
 */
export function useMobileTaskDetail(
  taskId: TaskId | string | null | undefined,
  options?: UseMobileTaskDetailOptions,
): MobileTaskDetailResult {
  const normalizedTaskId: TaskId | null = taskId ? asTaskId(taskId) : null;
  const detailQuery = useInkadeTask(normalizedTaskId ?? undefined, {
    enabled: options?.enabled ?? true,
  });
  const task = detailQuery.data ?? options?.placeholderTask ?? null;
  const status = resolveMobileTaskDetailStatus({
    taskId: normalizedTaskId,
    task,
    isPending: detailQuery.isPending,
    error: detailQuery.error,
    isOnline: options?.isOnline ?? true,
  });
  const refetch = () => {
    void detailQuery.refetch();
  };

  return {
    status,
    task: status === "ready" ? task : null,
    refetch,
  };
}
